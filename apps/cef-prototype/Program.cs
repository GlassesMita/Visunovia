using System.Diagnostics;
using System.Text;
using CefSharp;
using CefSharp.WinForms;

static class Program
{
    static readonly string Root = AppContext.BaseDirectory;

    [STAThread]
    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        try
        {
            string? Option(string name)
            {
                int i = Array.IndexOf(args, name);
                return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
            }
            string? dev = Option("--dev") is string p ? Path.GetFullPath(p) : null;
            bool credits = args.Contains("--credits");
            bool test = credits || args.Contains("--test");
            bool raw = args.Contains("--raw");
            string mode = credits ? "credits" : dev == null ? File.ReadAllText(Path.Combine(Root, "mode.txt")).Trim() : Option("--mode") ?? "player";
            if (!credits && mode is not ("editor" or "player" or "web")) throw new ArgumentException("Use editor, player or web.");
            string work = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Visunovia-Cef-Probe", mode, test ? Guid.NewGuid().ToString("N") : raw ? "raw" : "interactive");
            Directory.CreateDirectory(work);
            string output = Path.GetFullPath(Option("--out") ?? work);
            Directory.CreateDirectory(output);
            Console.WriteLine($"Mode={mode}, test={test}, raw={raw}, output={output}");
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            Application.EnableVisualStyles();
            using var site = credits ? null : new LocalSite(mode, dev, work, test, raw);
            using var settings = new CefSettings
            {
                RootCachePath = work,
                CachePath = Path.Combine(work, "profile"),
                LogFile = Path.Combine(work, "cef.log"),
                LogSeverity = LogSeverity.Warning,
                Locale = "zh-CN"
            };
            settings.CefCommandLineArgs["disable-extensions"] = "1";
            if (test)
            {
                // Automated windows stay off the desktop. Keep their timers and compositor running.
                settings.CefCommandLineArgs["disable-backgrounding-occluded-windows"] = "1";
                settings.CefCommandLineArgs["disable-renderer-backgrounding"] = "1";
                settings.CefCommandLineArgs["disable-background-timer-throttling"] = "1";
                settings.CefCommandLineArgs["mute-audio"] = "1";
            }
            if (Cef.Initialize(settings) != true) throw new Exception("CEF initialization failed. See " + settings.LogFile);
            try
            {
                Console.WriteLine($"CEF {Cef.CefVersion} / Chromium {Cef.ChromiumVersion} / CefSharp {Cef.CefSharpVersion}");
                using var form = new Form
                {
                    Text = "Visunovia · CEF · " + mode,
                    ClientSize = new Size(1440, 850),
                    StartPosition = test ? FormStartPosition.Manual : FormStartPosition.CenterScreen,
                    ShowInTaskbar = !test
                };
                if (test) form.Location = new Point(-22000, -22000);
                using var browser = new ChromiumWebBrowser(site?.Entry ?? "chrome://credits/") { Dock = DockStyle.Fill };
                browser.ConsoleMessage += (_, e) =>
                {
                    if (e.Message.StartsWith("[probe]") || e.Level is LogSeverity.Warning or LogSeverity.Error)
                        Console.WriteLine($"JS[{e.Level}] {e.Message}");
                };
                browser.LoadError += (_, e) => Console.Error.WriteLine($"Page load {e.ErrorCode}: {e.ErrorText}");
                form.Controls.Add(browser);
                int result = test ? 2 : 0;
                if (test) form.Shown += async (_, _) =>
                {
                    try
                    {
                        await browser.WaitForInitialLoadAsync().WaitAsync(TimeSpan.FromSeconds(24));
                        if (credits)
                        {
                            // Extract third-party notices from the exact Chromium binary used for this package.
                            var html = await browser.GetSourceAsync();
                            if (!html.Contains("Chromium", StringComparison.OrdinalIgnoreCase) || html.Length < 100000)
                                throw new Exception("Incomplete chrome://credits/ content: " + html.Length + " " + html[..Math.Min(200, html.Length)]);
                            File.WriteAllText(Path.Combine(output, "CREDITS.html"), html);
                            Console.WriteLine("Extracted Chromium credits, " + html.Length + " characters");
                            result = 0;
                        }
                        else result = await RunProbe(browser, mode, output);
                    }
                    catch (Exception ex) { Console.Error.WriteLine(ex); }
                    finally { if (!form.IsDisposed) form.Close(); }
                };
                Application.Run(form);
                return result;
            }
            finally { Cef.Shutdown(); }
        }
        catch (Exception ex) { Console.Error.WriteLine(ex); return 2; }
    }

    static async Task<int> RunProbe(ChromiumWebBrowser browser, string mode, string output)
    {
        string probe = File.ReadAllText(Path.Combine(Root, "probe.js"));
        using var tools = browser.GetDevToolsClient();
        async Task<string> Eval(string js)
        {
            var response = await browser.EvaluateScriptAsync(js, TimeSpan.FromSeconds(8));
            if (!response.Success) throw new Exception("JavaScript: " + response.Message);
            return response.Result?.ToString() ?? "undefined";
        }
        async Task Shot(string label)
        {
            await Task.Delay(350);
            var capture = await tools.Page.CaptureScreenshotAsync(CefSharp.DevTools.Page.CaptureScreenshotFormat.Png);
            if (capture.Data == null || capture.Data.Length < 1000) throw new Exception("Missing screenshot");
            await File.WriteAllBytesAsync(Path.Combine(output, mode + "-" + label + ".png"), capture.Data);
        }
        async Task ActivatePage()
        {
            if (mode == "editor") return;
            // Exercise Chromium's normal user activation path. DOM .click() alone cannot unlock playback.
            var host = browser.GetBrowserHost();
            var pos = new CefSharp.MouseEvent(5, 5, CefEventFlags.None);
            // A completed navigation may precede the first interactive compositor frame.
            // Never send a click to the outgoing document or past the title screen.
            for (int i = 0; i < 60; i++)
            {
                await Task.Delay(125);
                var state = await Eval("""
                  document.readyState === 'complete' && !window.__vnProbe &&
                    document.querySelector('[data-testid="game-title"]')
                    ? (navigator.userActivation.hasBeenActive ? 'active' : 'ready') : 'loading'
                  """);
                if (state == "active")
                {
                    Console.WriteLine("Chromium user activation confirmed");
                    return;
                }
                if (state == "ready" && i % 3 == 0)
                {
                    host.SendMouseClickEvent(pos, MouseButtonType.Left, false, 1);
                    host.SendMouseClickEvent(pos, MouseButtonType.Left, true, 1);
                }
            }
            throw new Exception("The page did not receive an input event");
        }
        await ActivatePage();
        Console.WriteLine(await Eval("""
          JSON.stringify({audio:typeof Audio, audioContext:typeof AudioContext,
            clipboard:typeof navigator.clipboard, wasm:typeof WebAssembly,
            worker:typeof Worker, webgl:!!document.createElement('canvas').getContext('webgl'),
            formats:Object.fromEntries(['audio/wav','audio/mpeg','audio/ogg; codecs=vorbis','audio/aac','audio/mp4; codecs="mp4a.40.2"']
              .map(t=>[t,document.createElement('audio').canPlayType(t)]))})
          """));
        var sw = Stopwatch.StartNew();
        string last = "";
        bool reloaded = false;
        while (sw.Elapsed.TotalSeconds < 55)
        {
            var status = await Eval($"window.__vnMode='{mode}';window.__vnReloaded={(reloaded ? "true" : "false")};\n" + probe);
            if (last != status) Console.WriteLine($"[{sw.ElapsedMilliseconds} ms] {status}");
            last = status;
            if (status.StartsWith("pass:")) return 0;
            if (status.StartsWith("fail:")) break;
            if (status.StartsWith("shot:")) await Shot(status[5..]);
            if (status.StartsWith("reload:"))
            {
                var loaded = browser.WaitForNavigationAsync(TimeSpan.FromSeconds(14));
                browser.Reload();
                await loaded;
                await ActivatePage();
                reloaded = true;
            }
            await Task.Delay(170);
        }
        Console.Error.WriteLine("FAIL " + last);
        Console.Error.WriteLine(await Eval("document.body && document.body.innerText.slice(0,500)"));
        await Shot("failed");
        return 1;
    }
}
