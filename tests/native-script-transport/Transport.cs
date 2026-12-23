using System.Diagnostics;
using System.Text;

// Windows integration tests with real redirected pipes and no game code.
const string fixture = "Transport.Fixture.exe";
const int limit = 1 << 20;
var normalTimeout = TimeSpan.FromSeconds(8);
string host = Path.Combine(AppContext.BaseDirectory, fixture);

if (Path.GetFileName(Environment.ProcessPath) == fixture)
{
    RunFixture();
    return;
}
if (args is ["--owner"])
{
    // Exit without disposing anything. The host is sleeping and cannot
    // notice stdin closing, so its lifetime depends on the Windows job.
    var child = new ScriptProcess(host);
    string pid = child.Exchange("pid", normalTimeout);
    Check(child.Exchange("park", normalTimeout) == "parked", "park fixture");
    Console.WriteLine(pid);
    Console.Out.Flush();
    Console.ReadLine();
    GC.KeepAlive(child);
    Environment.Exit(0);
}

Expect<InvalidDataException>(() => { using var _ = new ScriptProcess(fixture); });
Expect<InvalidDataException>(() => { using var _ = new ScriptProcess(Path.ChangeExtension(host, "dll")); });
Environment.SetEnvironmentVariable("VISUNOVIA_GAME_PASSPHRASE", "fixture-only");
Environment.SetEnvironmentVariable("VISUNOVIA_NATIVE_TEST", "fixture-only");
using (var client = new ScriptProcess(host))
using (var child = Observe(client))
{
    Check(client.Exchange("env", normalTimeout) == "clean", "passphrase and test approval removed");
    Check(client.Exchange("对白 🎬", normalTimeout) == "对白 🎬", "UTF-8 and CRLF round trip");
    Check(client.Exchange("limit", normalTimeout) == new string('x', limit), "exactly 1 MiB plus CRLF");
    Check(client.Exchange("lf", normalTimeout) == "ok", "next LF response after full buffer");
    client.Dispose();
    client.Dispose();
    Check(child.WaitForExit(3000), "normal close");
    Expect<ObjectDisposedException>(() => client.Exchange("pid", normalTimeout));
    Console.WriteLine("PASS path, environment, UTF-8 framing, byte limit and disposal");
}

Reject<EndOfStreamException>("eof");
Reject<EndOfStreamException>("partial");
Reject<InvalidDataException>("multiline-request");
Reject<InvalidDataException>("empty");
Reject<InvalidDataException>("bare-cr");
Reject<InvalidDataException>("oversize");
Reject<InvalidDataException>("invalid-utf8");
Reject<TimeoutException>("blocked-read");
Reject<TimeoutException>("blocked-write");
TestOwnerExit();
LifecycleChecks.Run();
Console.WriteLine("Windows script transport checks passed.");

Process Observe(IScriptTransport client)
{
    var process = Process.GetProcessById(int.Parse(client.Exchange("pid", normalTimeout)));
    // Hold a handle before provoking failure, even if the child exits quickly.
    _ = process.Handle;
    return process;
}

void Reject<T>(string scenario) where T : Exception
{
    using var client = new ScriptProcess(host);
    using var child = Observe(client);
    string request = scenario == "multiline-request" ? "first\r\nsecond" : scenario;
    if (scenario == "blocked-write")
    {
        Check(client.Exchange("park", normalTimeout) == "parked", "park fixture before write");
        request = new string('w', 2 * limit);
    }
    bool timed = typeof(T) == typeof(TimeoutException);
    var timeout = timed ? TimeSpan.FromMilliseconds(500) : normalTimeout;
    var watch = Stopwatch.StartNew();
    Expect<T>(() => client.Exchange(request, timeout));
    if (timed) Check(watch.ElapsedMilliseconds is >= 300 and < 4000, "bounded deadline for " + scenario);
    Check(child.WaitForExit(3000), "no surviving host after " + scenario);
    Expect<ObjectDisposedException>(() => client.Exchange("pid", normalTimeout));
    Console.WriteLine("PASS " + scenario);
}

void TestOwnerExit()
{
    using var owner = Process.Start(new ProcessStartInfo(Path.Combine(AppContext.BaseDirectory, "Transport.exe"), "--owner")
    {
        CreateNoWindow = true, UseShellExecute = false,
        RedirectStandardInput = true, RedirectStandardOutput = true
    })!;
    try
    {
        string? line = owner.StandardOutput.ReadLineAsync().WaitAsync(normalTimeout).GetAwaiter().GetResult();
        Check(int.TryParse(line, out int pid), "get child PID before owner exit");
        using var child = Process.GetProcessById(pid);
        _ = child.Handle;
        owner.StandardInput.WriteLine("exit");
        Check(owner.WaitForExit(3000) && owner.ExitCode == 0, "owner exit");
        Check(child.WaitForExit(3000), "job terminated host on owner exit");
        Console.WriteLine("PASS owner exit");
    }
    finally { owner.StandardInput.Close(); }
}

static void Check(bool ok, string context)
{
    if (!ok) throw new Exception("FAIL " + context);
}

static void Expect<T>(Action action) where T : Exception
{
    try { action(); }
    catch (T) { return; }
    throw new Exception("Expected " + typeof(T).Name);
}

static void RunFixture()
{
    Console.InputEncoding = new UTF8Encoding(false, true);
    using var output = Console.OpenStandardOutput();
    void Write(string value)
    {
        output.Write(Encoding.UTF8.GetBytes(value));
        output.Flush();
    }
    while (Console.ReadLine() is string line)
    {
        switch (line)
        {
            case "pid": Write(Environment.ProcessId + "\r\n"); break;
            case "env":
                bool clean = Environment.GetEnvironmentVariable("VISUNOVIA_GAME_PASSPHRASE") == null &&
                             Environment.GetEnvironmentVariable("VISUNOVIA_NATIVE_TEST") == null;
                Write(clean ? "clean\n" : "leaked\n");
                break;
            case "limit": Write(new string('x', limit) + "\r\n"); break;
            case "lf": Write("ok\n"); break;
            case "empty": Write("\r\n"); break;
            case "bare-cr": Write("early\rreturn\n"); break;
            case "oversize": Write(new string('字', limit / 3 + 1) + "\n"); break;
            case "invalid-utf8": output.Write([0xc3, 0x28, 0x0a]); output.Flush(); break;
            case "partial": Write("partial"); return;
            case "eof": return;
            case "park": Write("parked\n"); goto case "blocked-read";
            case "blocked-read": Thread.Sleep(10000); return;
            default: Write(line + "\r\n"); break;
        }
    }
}
