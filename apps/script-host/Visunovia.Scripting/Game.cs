using System;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;

namespace Visunovia;

public sealed class ScriptActions : IDisposable
{
    private static readonly AsyncLocal<ScriptActions> Current = new();
    private readonly ScriptActions previous;
    private readonly JsonObject variables;
    private readonly JsonObject persistent;
    private readonly bool uiActionReadOnly;

    public ScriptActions(JsonObject state)
    {
        previous = Current.Value;
        variables = state?["variables"]?.DeepClone() as JsonObject ?? new JsonObject();
        persistent = state?["persistent"]?.DeepClone() as JsonObject ?? new JsonObject();
        uiActionReadOnly = state?["uiActionReadOnly"]?.GetValueKind() == JsonValueKind.True;
        Current.Value = this;
    }

    public JsonArray Commands { get; } = new();

    internal static ScriptActions Active => Current.Value
        ?? throw new InvalidOperationException("Game APIs must be called from a runtime script event.");

    internal void Add(string kind, params object[] arguments)
    {
        if (Commands.Count >= 256) throw new InvalidOperationException("Script event emitted too many actions.");
        JsonNode args;
        if (RuntimeFeature.IsDynamicCodeSupported && JsonSerializer.IsReflectionEnabledByDefault)
            args = JsonSerializer.SerializeToNode(arguments);
        else
        {
            var array = new JsonArray();
            foreach (var argument in arguments) array.Add(StaticValue(argument));
            args = array;
        }
        Commands.Add((JsonNode)new JsonObject { ["kind"] = kind, ["args"] = args });
    }

    internal T Read<T>(string key, bool acrossGames)
    {
        var table = acrossGames ? persistent : variables;
        if (table[key] is not JsonNode value) return default;
        if (RuntimeFeature.IsDynamicCodeSupported && JsonSerializer.IsReflectionEnabledByDefault)
            return value.Deserialize<T>();
        if (typeof(T) == typeof(JsonElement) || typeof(T) == typeof(object))
            return (T)(object)JsonElement.Parse(value.ToJsonString());
        if (value is T) return (T)(object)value.DeepClone();
        // A just-written value is strongly typed. Parsed numbers, in contrast,
        // can be read as any compatible numeric type (e.g. int -> double).
        if (value is JsonValue primitive)
        {
            if (primitive.TryGetValue<T>(out var typed)) return typed;
            if (primitive.GetValueKind() == JsonValueKind.Number)
                return JsonNode.Parse(primitive.ToJsonString()).GetValue<T>();
        }
        return value.GetValue<T>();
    }

    internal void Set(string key, object value, bool acrossGames)
    {
        if (string.IsNullOrWhiteSpace(key)) throw new ArgumentException("A variable name is required.", nameof(key));
        if (uiActionReadOnly && !acrossGames && key == "ui.action")
            throw new InvalidOperationException("ui.action is read-only when the native theme script bridge is enabled.");
        var table = acrossGames ? persistent : variables;
        table[key] = RuntimeFeature.IsDynamicCodeSupported && JsonSerializer.IsReflectionEnabledByDefault
            ? JsonSerializer.SerializeToNode(value) : StaticValue(value);
        Add(acrossGames ? "setPersistent" : "setVariable", key, value);
    }

    // AOT scripts pass primitives or explicit JSON trees. Clone nodes so command
    // arguments and the script's state table never share ownership.
    private static JsonNode StaticValue(object value) => value switch
    {
        null => null,
        JsonNode node => node.DeepClone(),
        JsonElement element => JsonNode.Parse(element.GetRawText()),
        string s => s, bool b => b,
        byte b => b, sbyte b => b, short n => n, ushort n => n,
        int n => n, uint n => n, long n => n, ulong n => n,
        float f => f, double d => d, decimal d => d,
        _ => throw new NotSupportedException("AOT variables must be primitives or JSON nodes.")
    };

    public void Dispose() => Current.Value = previous;
}

public static class Game
{
    public static T GetVariable<T>(string name) => ScriptActions.Active.Read<T>(name, false);
    public static T GetPersistent<T>(string name) => ScriptActions.Active.Read<T>(name, true);
    public static void SetVariable(string name, object value) => ScriptActions.Active.Set(name, value, false);
    public static void SetPersistent(string name, object value) => ScriptActions.Active.Set(name, value, true);
}

public static class Dialog
{
    public static void Say(string text, string speaker = "") => ScriptActions.Active.Add("say", text, speaker);
}

public static class Audio
{
    public static void PlaySfx(string path, double volume = 1) => ScriptActions.Active.Add("playSfx", path, volume);
    public static void PlayBgm(string path, double volume = 1, bool loop = true) => ScriptActions.Active.Add("playBgm", path, volume, loop);
}
