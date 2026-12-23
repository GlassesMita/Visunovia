using System.Text.Json.Nodes;
using Visunovia.Playback.Contracts;

namespace Visunovia.ScriptBridge;

// One VNScript lifecycle in a separate host. No executable,
// process handle or game directory is exposed through this layer.
internal sealed class ScriptSession : IDisposable
{
    readonly ScriptProtocol protocol;
    readonly JsonObject references;
    readonly Dictionary<string, HashSet<string>> hooks = new(StringComparer.Ordinal);
    readonly HashSet<string> started = new(StringComparer.Ordinal);

    public ScriptSession(ScriptBundle bundle, IScriptTransport transport)
    {
        protocol = new ScriptProtocol(transport);
        references = bundle.References;
        try
        {
            var hello = protocol.Call("hello");
            if (hello["protocol"] is not JsonValue version || !version.TryGetValue<int>(out var protocolVersion) || protocolVersion != 1 ||
                hello["rid"] is not JsonValue platform || !platform.TryGetValue<string>(out var rid) || rid != "win-x64" ||
                hello["aot"] is not JsonValue backend || !backend.TryGetValue<bool>(out var aot) || !aot)
                throw new InvalidDataException("Expected NativeAOT script host protocol 1 on win-x64");
            Console.WriteLine($"Non-IL NativeAOT {hello["runtime"]} {rid}");
            var loaded = protocol.Call("loadStatic");
            foreach (var item in loaded["scripts"]!.AsArray())
            {
                string id = item!["id"]!.GetValue<string>();
                hooks.Add(id, item["hooks"]!.AsArray().Select(n => n!.GetValue<string>()).ToHashSet(StringComparer.Ordinal));
            }
            foreach (var entry in references)
                if (!hooks.ContainsKey(entry.Value!.GetValue<string>()))
                    throw new InvalidDataException("Script not registered by VNScriptHost: " + entry.Key);
            foreach (var pair in bundle.Values)
            {
                var preset = protocol.Call("setValues", new JsonObject {
                    ["script"] = pair.Key, ["values"] = pair.Value!.DeepClone()
                });
                if (preset["errors"] is not JsonArray { Count: 0 })
                    throw new InvalidDataException("VNScript inspector values rejected: " + pair.Key);
                Console.WriteLine($"AOT setValues {pair.Key} {preset["values"]?.ToJsonString()}");
            }
        }
        catch
        {
            protocol.Abort();
            throw;
        }
    }

    public ScriptCommands Invoke(ScriptInvocation invocation)
    {
        string key = invocation.Reference.Replace('\\', '/');
        string id = references[key]?.GetValue<string>() ?? throw new InvalidDataException("Unknown VNScript: " + key);
        var state = invocation.CreateEventData();
        var actions = new List<ScriptCommands>(3);
        string[] phases = started.Contains(id) ? ["OnEvent"] : ["Awake", "Start", "OnEvent"];
        foreach (string method in phases)
        {
            if (!hooks[id].Contains(method)) continue;
            var response = protocol.Call("invoke", new JsonObject {
                ["script"] = id, ["method"] = method, ["eventData"] = state.DeepClone()
            });
            Console.WriteLine($"AOT invoke {id}.{method}");
            if (!response.TryGetPropertyValue("commands", out var field)) continue;
            if (field is not JsonArray batch) throw new InvalidDataException("Invalid VNScript command list");
            var parsed = ScriptCommands.ReadHook(batch);
            foreach (var entry in parsed)
            {
                // Awake and Start feed subsequent hooks. Do not commit the
                // changes to Story until the entire invocation has succeeded.
                if (entry is ScriptCommand.SetValue change)
                {
                    var table = state[change.Persistent ? "persistent" : "variables"]!.AsObject();
                    table[change.Name] = change.CopyValue();
                }
            }
            actions.Add(parsed);
        }
        started.Add(id);
        return ScriptCommands.Combine(actions);
    }

    public void Abort() => protocol.Abort();
    public void Dispose() => protocol.Dispose();
}
