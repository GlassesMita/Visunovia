using System;
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Collections.ObjectModel;

namespace Visunovia.Playback.Contracts;

// Only the contract parser can construct an action. Keep the validated wire
// representation private so that v1 saves can round-trip arbitrary JSON values.
public abstract class ScriptCommand
{
    readonly JsonObject source;
    private ScriptCommand(JsonObject source) => this.source = source;
    internal JsonNode ToJson() => source.DeepClone();

    public sealed class Say : ScriptCommand
    {
        internal Say(JsonObject source, string text, string speaker) : base(source)
            => (Text, Speaker) = (text, speaker);
        public string Text { get; }
        public string Speaker { get; }
    }

    public sealed class SetValue : ScriptCommand
    {
        internal SetValue(JsonObject source, string name, bool persistent) : base(source)
            => (Name, Persistent) = (name, persistent);
        public string Name { get; }
        public bool Persistent { get; }
        public JsonNode? CopyValue() => source["args"]![1]?.DeepClone();
    }

    public sealed class Audio : ScriptCommand
    {
        internal Audio(JsonObject source, string path, double gain, bool background, bool loop) : base(source)
            => (Path, Gain, Background, Loop) = (path, gain, background, loop);
        public string Path { get; }
        public double Gain { get; }
        public bool Background { get; }
        public bool Loop { get; }
    }
}

// Validate a whole batch before even its first command can change the story.
// The SDK emits optional C# arguments explicitly, including the default speaker,
// volume and loop flag. Variable values can be any JSON value, including null.
public sealed class ScriptCommands : ReadOnlyCollection<ScriptCommand>
{
    const int MaxPerHook = 256; // Visunovia.Scripting/ScriptActions.Add
    ScriptCommands(ScriptCommand[] items) : base(items) { }
    public new static ScriptCommands Empty { get; } = new([]);

    public static ScriptCommands ReadHook(JsonArray commands) => Read(commands, MaxPerHook);

    // One saved queue may include unconsumed actions from Awake, Start and OnEvent.
    public static ScriptCommands ReadQueue(JsonArray commands) => Read(commands, 3 * MaxPerHook);

    public static ScriptCommands Combine(IReadOnlyList<ScriptCommands> hooks)
    {
        if (hooks.Count > 3 || hooks.Any(h => h.Count > MaxPerHook))
            throw new InvalidDataException("Invalid VNScript hook batches.");
        return new(hooks.SelectMany(h => h).ToArray());
    }

    public JsonArray ToJson(int start = 0)
    {
        if ((uint)start > (uint)Count) throw new ArgumentOutOfRangeException(nameof(start));
        var result = new JsonArray();
        for (int i = start; i < Count; ++i) result.Add(this[i].ToJson());
        return result;
    }

    static ScriptCommands Read(JsonArray commands, int limit)
    {
        if (commands is null || commands.Count > limit)
            throw new InvalidDataException("Invalid VNScript command count.");

        var result = new ScriptCommand[commands.Count];
        for (int i = 0; i < commands.Count; i++)
        {
            try
            {
                if (commands[i]?.DeepClone() is JsonObject command && command.Count == 2 &&
                    command["kind"] is JsonValue tag && tag.TryGetValue<string>(out var kind) &&
                    command["args"] is JsonArray args && Parse(command, kind, args) is { } action)
                {
                    result[i] = action;
                    continue;
                }
            }
            catch (Exception e) when (e is ArgumentException or InvalidOperationException or JsonException)
            {
                // JsonNode lazily materializes keys and decodes escaped strings.
                throw new InvalidDataException($"Malformed VNScript command at index {i}.", e);
            }
            throw new InvalidDataException($"Invalid VNScript command or arguments at index {i}.");
        }
        return new(result);
    }

    static ScriptCommand? Parse(JsonObject source, string kind, JsonArray args)
    {
        if (args.Count < 2 || args[0] is not JsonValue first || !first.TryGetValue<string>(out var text))
            return null;
        return kind switch
        {
            "say" when args.Count == 2 && args[1] is JsonValue speaker && speaker.TryGetValue<string>(out var name)
                => new ScriptCommand.Say(source, text, name),
            "setVariable" or "setPersistent" when args.Count == 2 && !string.IsNullOrWhiteSpace(text)
                => new ScriptCommand.SetValue(source, text, kind == "setPersistent"),
            "playSfx" when args.Count == 2 && AudioPath(text) && Gain(args[1]) is double sfx
                => new ScriptCommand.Audio(source, text, sfx, false, false),
            // Story.Music("") stops the current background track.
            "playBgm" when args.Count == 3 && (text.Length == 0 || AudioPath(text)) && Gain(args[1]) is double bgm
                && args[2] is JsonValue flag && flag.TryGetValue<bool>(out var loop)
                => new ScriptCommand.Audio(source, text, bgm, true, loop),
            _ => null
        };
    }

    static double? Gain(JsonNode? node)
    {
        if (node is not JsonValue value) return null;
        if (value.TryGetValue<double>(out var gain) && gain is >= 0 and <= 1) return gain;
        return value.TryGetValue<int>(out var integer) && integer is 0 or 1 ? integer : null;
    }

    static bool AudioPath(string path)
    {
        if (path.Length > 4096 || !(path.EndsWith(".wav", StringComparison.OrdinalIgnoreCase)
                                || path.EndsWith(".mp3", StringComparison.OrdinalIgnoreCase))) return false;
        foreach (string part in path.Replace('\\', '/').Split('/'))
        {
            if (part.Length == 0 || part.EndsWith('.') || part.EndsWith(' ')) return false;
            foreach (char c in part)
                if (c is < ' ' or ':' or '*' or '?' or '"' or '<' or '>' or '|') return false;

            // A filename extension does not make a Windows device a regular file.
            int dot = part.IndexOf('.');
            string stem = (dot < 0 ? part : part[..dot]).TrimEnd(' ').ToUpperInvariant();
            if (stem is "CON" or "PRN" or "AUX" or "NUL" or "CONIN$" or "CONOUT$") return false;
            if (stem.Length == 4 && stem[..3] is "COM" or "LPT" &&
                stem[3] is >= '1' and <= '9' or '¹' or '²' or '³') return false;
        }
        return true;
    }
}
