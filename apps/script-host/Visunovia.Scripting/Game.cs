using System;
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

    public ScriptActions(JsonObject state)
    {
        previous = Current.Value;
        variables = state?["variables"]?.DeepClone() as JsonObject ?? new JsonObject();
        persistent = state?["persistent"]?.DeepClone() as JsonObject ?? new JsonObject();
        Current.Value = this;
    }

    public JsonArray Commands { get; } = new();

    internal static ScriptActions Active => Current.Value
        ?? throw new InvalidOperationException("Game APIs must be called from a runtime script event.");

    internal void Add(string kind, params object[] arguments)
    {
        if (Commands.Count >= 256) throw new InvalidOperationException("Script event emitted too many actions.");
        Commands.Add(new JsonObject { ["kind"] = kind, ["args"] = JsonSerializer.SerializeToNode(arguments) });
    }

    internal T Read<T>(string key, bool acrossGames)
    {
        var table = acrossGames ? persistent : variables;
        return table[key] is JsonNode value ? value.Deserialize<T>() : default;
    }

    internal void Set(string key, object value, bool acrossGames)
    {
        if (string.IsNullOrWhiteSpace(key)) throw new ArgumentException("A variable name is required.", nameof(key));
        var table = acrossGames ? persistent : variables;
        table[key] = JsonSerializer.SerializeToNode(value);
        Add(acrossGames ? "setPersistent" : "setVariable", key, value);
    }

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
