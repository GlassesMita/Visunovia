using System.Runtime.Loader;
using System.Text.Json.Nodes;
using Visunovia.ScriptEngine;

int checks = 0;
var root = AppContext.BaseDirectory;
var payload = new JsonObject();
foreach (var file in new[] { "WeatherScripts.dll", "Visunovia.Scripting.dll" })
    payload[file] = Convert.ToBase64String(File.ReadAllBytes(Path.Combine(root, file)));

Check(!typeof(ScriptContext).Assembly.GetReferencedAssemblies()
    .Any(a => a.Name is "VNScriptHost" || a.Name!.StartsWith("Microsoft.CodeAnalysis")),
    "execution library is independent of compiler and host");

using var disk = new ScriptContext();
using var memory = new ScriptContext();
int baseline = CountContexts();
Check(Loaded(disk.Load(root)) && Loaded(memory.LoadMemory(payload)), "load both ways with a shared SDK");
Check(CountContexts() == baseline + 2, "each session owns a separate collectible context");

var applied = disk.SetValues("weather", new JsonObject { ["current"] = "rain", ["Chance"] = 2.0 });
Check(applied["errors"]!.AsArray().Count == 0 && applied["values"]!["Chance"]!.GetValue<double>() == 1,
    "inspector values and ranges");
Check(Describe(disk).StartsWith("rain ") && Describe(memory).StartsWith("clear "),
    "concurrent sessions have separate script instances");
memory.Unload();
Check(CountContexts() == baseline + 1 && Describe(disk).StartsWith("rain "), "unload only this session");
Expect<InvalidOperationException>(() => memory.Schema("weather"));
Check(Loaded(memory.LoadMemory(payload)), "load again after unload");
Check(Loaded(disk.Load(root)) && Describe(disk).StartsWith("clear "), "reload starts from defaults");

var corrupt = payload.DeepClone().AsObject();
corrupt["broken.dll"] = "AQID";
Expect<InvalidDataException>(() => memory.LoadMemory(corrupt));
Expect<InvalidOperationException>(() => memory.Invoke("weather", "Describe", null));
Check(CountContexts() == baseline + 1, "failed memory load drops partial and previous state");
Expect<DirectoryNotFoundException>(() => disk.Load(Path.Combine(root, Guid.NewGuid().ToString("N"))));
Expect<InvalidOperationException>(() => disk.Schema("weather"));
Check(CountContexts() == baseline, "failed directory load retires the session assemblies");
memory.LoadMemory(payload);
memory.Dispose();
memory.Dispose();
Expect<ObjectDisposedException>(() => memory.LoadMemory(payload));
Expect<ObjectDisposedException>(() => memory.Load(root));
Expect<ObjectDisposedException>(() => memory.Schema("weather"));
Check(CountContexts() == baseline, "disposal is final and idempotent");
Console.WriteLine($"{checks} script engine checks passed.");

static int CountContexts() => AssemblyLoadContext.All.Count(c => c.IsCollectible);
static bool Loaded(JsonObject result) => result["scripts"] is JsonArray { Count: 1 } list
    && list[0]!["id"]!.GetValue<string>() == "weather"
    && list[0]!["hooks"]!.AsArray().Any(h => h!.GetValue<string>() == "OnValidate");
static string Describe(ScriptContext context) => context.Invoke("weather", "Describe", null)["value"]!.GetValue<string>();

void Check(bool passed, string name)
{
    if (!passed) throw new Exception("FAIL: " + name);
    checks++;
    Console.WriteLine("PASS: " + name);
}

void Expect<T>(Action action) where T : Exception
{
    try { action(); }
    catch (T) { checks++; return; }
    throw new Exception("Expected " + typeof(T).Name);
}
