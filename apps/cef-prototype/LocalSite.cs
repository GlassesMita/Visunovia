using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

// A per-run loopback site. The renderer sees a same-origin site, never the Node API token.
// Web exports need only static files. Desktop modes keep the project's two Node servers.
sealed class LocalSite : IDisposable
{
    readonly HttpListener server = new();
    readonly HttpClient client = new(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false, UseCookies = false });
    readonly string ticket = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    readonly string cookie = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    readonly string origin, ui, start, mode;
    Process? child;
    int claimed;
    readonly string cookieName;
    public string Entry => origin + "/begin/" + ticket;

    public LocalSite(string mode, string? dev, string work, bool test, bool raw)
    {
        this.mode = mode;
        string root = AppContext.BaseDirectory;
        ui = dev == null ? Path.Combine(root, "ui") : Path.Combine(dev, mode);
        if (!File.Exists(Path.Combine(ui, "index.html"))) throw new FileNotFoundException("Missing UI in " + ui);
        start = test ? "/?fast=1" : "/";
        if (mode != "web")
        {
            var sample = Path.Combine(work, "sample");
            if (!Directory.Exists(sample))
            {
                CopyDirectory(Path.Combine(dev ?? root, "sample"), sample);
                // JumpNode has no output. Only correct the disposable editor control copy.
                if (mode == "editor" && !raw)
                {
                    string scene = Path.Combine(sample, "Scripts/Main/start.lor");
                    var data = JsonNode.Parse(File.ReadAllText(scene))!;
                    var links = data["connections"]!.AsArray();
                    var edge = links.Single(e => e!["id"]!.GetValue<string>() == "e_jump_back_execOut_label");
                    links.Remove(edge);
                    File.WriteAllText(scene, data.ToJsonString());
                    Console.WriteLine("Editor control sample: removed invalid e_jump_back_execOut_label.");
                }
            }
            if (mode == "editor") start = "/?project=" + Uri.EscapeDataString(Path.Combine(sample, "Project.tlor"));
        }
        // Keep the origin stable for interactive Web localStorage. Tests use isolated ports.
        using var temp = new TcpListener(IPAddress.Loopback, mode == "web" && !test ? 37550 : 0);
        temp.Start();
        origin = "http://127.0.0.1:" + ((IPEndPoint)temp.LocalEndpoint).Port;
        cookieName = "vn_" + ((IPEndPoint)temp.LocalEndpoint).Port;
        temp.Stop();
        server.Prefixes.Add(origin + "/");
        try
        {
            server.Start();
            if (mode != "web")
            {
                var script = dev == null ? Path.Combine(root, "sidecar.cjs") :
                    Path.GetFullPath(Path.Combine(dev, "../../apps/cef-prototype/sidecar.cjs"));
                var startInfo = new ProcessStartInfo(dev == null ? Path.Combine(root, "node.exe") : "node.exe")
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    WorkingDirectory = work,
                    ArgumentList = { "--no-global-search-paths", script, mode, ui, work }
                };
                startInfo.Environment.Remove("NODE_OPTIONS");
                startInfo.Environment.Remove("NODE_PATH");
                child = Process.Start(startInfo) ?? throw new Exception("Could not start backend");
                var hello = child.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(15)).GetAwaiter().GetResult();
                if (hello?.Split(' ') is not [var url, var token] || !url.StartsWith("http://127.0.0.1:"))
                    throw new Exception("Missing backend startup message");
                client.BaseAddress = new Uri(url);
                client.DefaultRequestHeaders.Add(mode == "editor" ? "Authorization" : "X-Visunovia-Session",
                    mode == "editor" ? "Bearer " + token : token);
                _ = child.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
            }
            _ = Task.Run(Listen);
        }
        catch { Dispose(); throw; }
    }

    static void CopyDirectory(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (var entry in new DirectoryInfo(from).EnumerateFileSystemInfos())
        {
            if (entry.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new IOException("Links in sample are not supported.");
            var dest = Path.Combine(to, entry.Name);
            if (entry is DirectoryInfo) CopyDirectory(entry.FullName, dest);
            else File.Copy(entry.FullName, dest);
        }
    }

    async Task Listen()
    {
        while (server.IsListening)
        {
            try { var request = await server.GetContextAsync(); _ = Handle(request); }
            catch (Exception) when (!server.IsListening) { return; }
        }
    }

    async Task Handle(HttpListenerContext context)
    {
        var req = context.Request;
        using var res = context.Response;
        try
        {
            if (req.Url == null || req.Url.GetLeftPart(UriPartial.Authority) != origin ||
                (req.Headers["Origin"] is string source && source != origin)) { res.StatusCode = 403; return; }
            // A cookie on localhost spans ports. Do not authorize another local site.
            if (req.Headers["Sec-Fetch-Site"] is string site && site is not ("same-origin" or "none"))
            { res.StatusCode = 403; return; }
            res.Headers["Cache-Control"] = "no-store";
            if (req.HttpMethod == "GET" && req.Url.AbsoluteUri == Entry && Interlocked.Exchange(ref claimed, 1) == 0)
            {
                res.Headers["Set-Cookie"] = $"{cookieName}={cookie}; Path=/; HttpOnly; SameSite=Strict";
                res.Headers["Referrer-Policy"] = "no-referrer";
                res.Redirect(origin + start);
                return;
            }
            if (req.Cookies[cookieName]?.Value != cookie) { res.StatusCode = 403; Console.Error.WriteLine("Rejected unauthenticated request"); return; }
            string path = req.Url.AbsolutePath;
            if (mode == "web")
            {
                await ServeStatic(req, res, path);
                return;
            }
            // Only proxy to the private child server, never to a client-specified host.
            var target = new Uri(client.BaseAddress!, req.Url.PathAndQuery);
            if (target.Authority != client.BaseAddress!.Authority || target.Scheme != "http" || path.StartsWith("/mcp"))
            { res.StatusCode = 403; return; }
            using var msg = new HttpRequestMessage(new HttpMethod(req.HttpMethod), target);
            if (req.HasEntityBody)
            {
                msg.Content = new StreamContent(req.InputStream);
                if (req.ContentType != null) msg.Content.Headers.TryAddWithoutValidation("Content-Type", req.ContentType);
            }
            if (req.Headers["Range"] is string range) msg.Headers.TryAddWithoutValidation("Range", range);
            if (req.Headers["Sec-Fetch-Site"] is string fetch) msg.Headers.TryAddWithoutValidation("Sec-Fetch-Site", fetch);
            using var upstream = await client.SendAsync(msg, HttpCompletionOption.ResponseHeadersRead);
            res.StatusCode = (int)upstream.StatusCode;
            if (res.StatusCode >= 400 || req.HttpMethod != "GET" || path.Contains("scenegraphs") || req.Headers["Range"] != null || path.EndsWith(".wav", StringComparison.OrdinalIgnoreCase))
                Console.WriteLine($"{req.HttpMethod} {path} -> {res.StatusCode}");
            foreach (var key in new[] { "Content-Security-Policy", "X-Frame-Options", "X-Content-Type-Options", "Referrer-Policy", "Accept-Ranges" })
                if (upstream.Headers.TryGetValues(key, out var vals)) res.Headers[key] = string.Join(", ", vals);
            res.ContentType = upstream.Content.Headers.ContentType?.ToString();
            if (upstream.Content.Headers.ContentRange != null) res.Headers["Content-Range"] = upstream.Content.Headers.ContentRange.ToString();
            if (upstream.Content.Headers.ContentLength is long length) res.ContentLength64 = length;
            else res.SendChunked = true;
            if (req.HttpMethod != "HEAD") await upstream.Content.CopyToAsync(res.OutputStream);
        }
        catch (Exception ex) { Console.Error.WriteLine("HTTP: " + ex.Message); res.Abort(); }
    }

    // Chromium uses single byte ranges for media playback and seeks.
    async Task ServeStatic(HttpListenerRequest req, HttpListenerResponse res, string path)
    {
        if (req.HttpMethod is not ("GET" or "HEAD")) { res.StatusCode = 405; return; }
        string relative = path == "/" ? "index.html" : Uri.UnescapeDataString(path.TrimStart('/'));
        if (Path.IsPathRooted(relative) || relative.Contains(':')) { res.StatusCode = 403; return; }
        string file = Path.GetFullPath(relative, ui);
        if (!file.StartsWith(ui + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(file))
        { res.StatusCode = 404; return; }
        res.ContentType = Path.GetExtension(file).ToLowerInvariant() switch
        {
            ".js" or ".mjs" => "text/javascript",
            ".css" => "text/css",
            ".html" => "text/html; charset=utf-8",
            ".json" => "application/json",
            ".png" => "image/png",
            ".wav" => "audio/wav",
            ".ogg" or ".oga" or ".opus" => "audio/ogg",
            ".mp3" => "audio/mpeg",
            ".flac" => "audio/flac",
            ".aac" => "audio/aac",
            ".m4a" => "audio/mp4",
            ".webm" => "video/webm",
            ".svg" => "image/svg+xml",
            ".jpeg" or ".jpg" => "image/jpeg",
            ".webp" => "image/webp",
            ".woff2" => "font/woff2",
            _ => "application/octet-stream"
        };
        using var stream = File.OpenRead(file);
        long total = stream.Length;
        res.Headers["Accept-Ranges"] = "bytes";
        res.ContentLength64 = total;
        if (req.HttpMethod == "HEAD") return;
        if (req.Headers["Range"] is string raw && RangeHeaderValue.TryParse(raw, out var range)
            && range.Unit.Equals("bytes", StringComparison.OrdinalIgnoreCase) && range.Ranges.Count == 1)
        {
            var item = range.Ranges.Single();
            long from = item.From ?? Math.Max(0, total - item.To.GetValueOrDefault());
            long to = item.From == null ? total - 1 : Math.Min(item.To ?? total - 1, total - 1);
            if (from > to)
            {
                res.StatusCode = 416;
                res.Headers["Content-Range"] = $"bytes */{total}";
                res.ContentLength64 = 0;
                return;
            }
            res.StatusCode = 206;
            res.Headers["Content-Range"] = $"bytes {from}-{to}/{total}";
            res.ContentLength64 = to - from + 1;
            stream.Position = from;
        }
        if (res.StatusCode == 206 || res.ContentType.StartsWith("audio/"))
            Console.WriteLine($"GET {path} -> {res.StatusCode}");
        if (stream.Position + res.ContentLength64 == total)
        {
            await stream.CopyToAsync(res.OutputStream);
            return;
        }
        var buffer = new byte[65536];
        for (long left = res.ContentLength64; left > 0;)
        {
            int read = await stream.ReadAsync(buffer.AsMemory(0, (int)Math.Min(left, buffer.Length)));
            if (read == 0) throw new EndOfStreamException();
            await res.OutputStream.WriteAsync(buffer.AsMemory(0, read));
            left -= read;
        }
    }

    public void Dispose()
    {
        server.Close();
        client.Dispose();
        if (child != null)
        {
            child.StandardInput.Close();
            if (!child.WaitForExit(2000)) child.Kill(entireProcessTree: true);
            child.Dispose();
        }
    }
}
