using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Visunovia;

internal static partial class Program
{
    private static partial Script[] CreateScripts();
    private static readonly Dictionary<string, Script> scripts = new(StringComparer.Ordinal);

    private static void Main()
    {
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        var output = Console.Out;
        Console.SetOut(Console.Error);

        while (Console.ReadLine() is { } line)
        {
            if (line.Length == 0) continue;
            JsonNode id = null;
            JsonObject reply;
            try
            {
                var request = JsonNode.Parse(line, documentOptions: new JsonDocumentOptions {
                    AllowDuplicateProperties = false
                }).AsObject();
                id = request["id"]?.DeepClone();
                string method = request["method"]?.GetValue<string>() ?? "";
                var args = request["params"]?.AsObject() ?? new JsonObject();
                var result = method switch {
                    "hello" => new JsonObject {
                        ["protocol"] = 1, ["runtime"] = Environment.Version.ToString(),
                        ["rid"] = RuntimeInformation.RuntimeIdentifier, ["aot"] = !RuntimeFeature.IsDynamicCodeSupported
                    },
                    "loadStatic" => LoadStatic(args),
                    "setValues" => scripts[args["script"].GetValue<string>()].SetValues(args["values"]?.AsObject() ?? new()),
                    "invoke" => scripts[args["script"].GetValue<string>()].Invoke(args["method"].GetValue<string>(), args["eventData"]),
                    "dispose" => Unload(),
                    _ => null
                };
                reply = result is null ? Error(id, "UNKNOWN_METHOD", method) :
                    new JsonObject { ["id"] = id, ["ok"] = true, ["result"] = result };
            }
            catch (Exception ex)
            {
                reply = Error(id, "INTERNAL", ex.Message);
            }
            output.WriteLine(reply.ToJsonString());
            output.Flush();
        }
    }

    private static JsonObject Error(JsonNode id, string code, string message) => new() {
        ["id"] = id, ["ok"] = false, ["error"] = new JsonObject { ["code"] = code, ["message"] = message }
    };

    private static JsonObject LoadStatic(JsonObject args)
    {
        if (args.Count != 0) throw new ArgumentException("loadStatic does not accept arguments.");
        scripts.Clear();
        var entries = CreateScripts();
        var list = new JsonArray();
        foreach (var script in entries)
        {
            scripts.Add(script.Id, script);
            var hooks = new JsonArray();
            foreach (var name in script.Hooks.Keys) hooks.Add((JsonNode)name);
            list.Add((JsonNode)new JsonObject { ["id"] = script.Id, ["type"] = script.TypeName, ["hooks"] = hooks });
        }
        return new JsonObject { ["scripts"] = list };
    }

    private static JsonObject Unload()
    {
        scripts.Clear();
        return new JsonObject { ["ok"] = true };
    }
}

internal sealed class Script(string id, string typeName)
{
    internal string Id => id;
    internal string TypeName => typeName;
    internal readonly Dictionary<string, Func<JsonNode, object>> Hooks = new(StringComparer.Ordinal);
    internal readonly Dictionary<string, (Action<JsonNode> Write, Func<JsonNode> Read)> Fields = new(StringComparer.Ordinal);

    internal JsonObject Invoke(string name, JsonNode data)
    {
        if (!Hooks.TryGetValue(name, out var call)) throw new MissingMethodException(TypeName, name);
        using var actions = new ScriptActions(data as JsonObject);
        var result = new JsonObject { ["value"] = call(data)?.ToString() };
        if (actions.Commands.Count > 0) result["commands"] = actions.Commands;
        return result;
    }

    internal JsonObject SetValues(JsonObject values)
    {
        var applied = new JsonArray();
        var errors = new JsonArray();
        var actual = new JsonObject();
        foreach (var (name, value) in values)
        {
            void Reject(string code, string message) =>
                errors.Add((JsonNode)new JsonObject { ["name"] = name, ["code"] = code, ["message"] = message });

            if (!Fields.TryGetValue(name, out var field)) Reject("UNKNOWN_FIELD", "字段不存在");
            else if (field.Write == null) Reject("READ_ONLY", "只读字段");
            else
            {
                try
                {
                    field.Write(value);
                    applied.Add((JsonNode)name);
                }
                catch (Exception ex) { Reject("TYPE", ex.Message); }
            }
        }
        if (Hooks.TryGetValue("OnValidate", out var validate)) validate(null);
        foreach (var key in applied)
        {
            string name = key.GetValue<string>();
            if (Fields[name].Read is { } read) actual[name] = read();
        }
        return new JsonObject { ["applied"] = applied, ["errors"] = errors, ["values"] = actual };
    }
}
