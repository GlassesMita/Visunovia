using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;

using Visunovia.Playback.Contracts;

namespace Visunovia.Playback;

// A synchronous, resumable subset of Visunovia.Core's graph runner.
// No dynamic code generation, browser, script host or asset payload is baked into the player.
public sealed partial class Story
{
    readonly string root, entry;
    readonly Dictionary<string, string> translations = new();
    readonly Dictionary<string, JsonNode> characters = new();
    readonly JsonObject? saveAliases;
    Dictionary<string, JsonNode> nodes = new();
    Dictionary<(string Node, string Port), string> exits = new();
    Dictionary<string, string> labels = new();
    readonly List<string> choices = new();
    // A hidden option leaves a gap in the graph's one-based port numbers.
    readonly List<(int Number, bool Enabled)> options = new();
    readonly List<SpriteView> sprites = new();
    JsonObject variables = new(), persistent = new(), slots = new();
    JsonArray callStack = new();
    ScriptCommands commands = ScriptCommands.Empty;
    int nextCommand;
    string bgm = "", backdrop = "";
    uint randomState;
    bool loop;
    double musicGain = 1;

    public string Title { get; }
    public string WindowClass { get; }
    public JsonObject? Theme { get; }
    public string EntryFile => Local("Scripts/Main/" + entry + ".lor");
    public string Scene { get; private set; } = "";
    public string Node { get; private set; } = "";
    public string Speaker { get; private set; } = "";
    public string Dialogue { get; private set; } = "";
    public string Location { get; private set; } = "";
    public string Background => Asset(backdrop);
    public string Sprite => sprites.Count == 0 ? "" : sprites[0].Path;
    public IReadOnlyList<SpriteView> Sprites { get; }
    public bool Ended { get; private set; }
    public bool ReturnToMenu => Ended && nodes.TryGetValue(Node, out var current) &&
        Str(current["type"]) == "EndNode" && Str(current["data"]?["eventType"]) == "return_to_menu";
    public bool WaitingInput { get; private set; }
    public bool WaitingDelay { get; private set; }
    public IReadOnlyList<string> Choices { get; }
    public int DefaultChoice { get; private set; } = -1;
    public long TimeoutMs { get; private set; }
    public long RemainingMs { get; private set; }
    public Action<string, bool, bool, double>? PlayAudio { get; set; }
    public Action<string, double>? PlayVoice { get; set; }
    public IEnumerable<string> DialogueVoices()
    {
        if (!nodes.TryGetValue(Node,out var current) || Str(current["type"])!="DialogueNode" ||
            current["data"] is not JsonObject data) yield break;
        int count=Math.Clamp((int)Number(data["voiceCount"],1),0,5);
        for (int i=1;i<=count;i++)
        {
            string path=Str(data["voice"+i]);
            if (path.Length!=0) yield return Asset(path);
        }
    }
    public Action? StopBgm { get; set; }
    public Action<string, double>? Effect { get; set; }
    public ScriptCallback? CustomEvent { get; set; }
    public Action? SceneUnloading { get; set; }
    // Bracket actual graph changes only. A session reset also releases assets,
    // but must not be counted as a transition to the next chapter.
    public Action<string, string, bool>? SceneTransition { get; set; }

    public Func<string, byte[]>? ReadAsset { get; }
    public Func<string, Stream>? StreamAsset { get; }
    readonly string? cover;
    readonly Func<string, bool> exists;
    public bool Exists(string path) => exists(path);
    public Stream OpenAsset(string path) => StreamAsset != null ? StreamAsset(path) :
        ReadAsset != null ? new MemoryStream(ReadAsset(path), writable: false) : File.OpenRead(path);
    public string ReadText(string path)
    {
        if (ReadAsset == null) return File.ReadAllText(path);
        var bytes = ReadAsset(path);
        try { return System.Text.Encoding.UTF8.GetString(bytes).TrimStart('\uFEFF'); }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }
    public Story Fork() => new(root, ReadAsset, exists, StreamAsset);

    public Story(string projectDir, Func<string, byte[]>? readAsset = null, Func<string, bool>? contains = null,
        Func<string, Stream>? streamAsset = null)
    {
        Sprites = sprites.AsReadOnly();
        Choices = choices.AsReadOnly();
        root = Path.GetFullPath(projectDir);
        ReadAsset = readAsset;
        StreamAsset = streamAsset;
        exists = contains ?? File.Exists;
        var project = Read(Local("project.json"));
        saveAliases = project["saveAliases"]?.AsObject();
        cover = project["cover"]?.GetValue<string>();
        Title = Str(project["title"], Path.GetFileName(root));
        WindowClass = Str(project["windowClass"]);
        Theme = project["themeSchema"]?.GetValue<int>() switch
        {
            null => project["theme"] as JsonObject,
            1 => Read(Local("Theme/Stage.json")),
            _ => throw new InvalidDataException("Unsupported stage theme schema")
        };
        ThemeScriptEnabled = Theme?["scriptBridge"]?.GetValueKind() == JsonValueKind.True;
        entry = Str(project["entryScene"], "start").Trim();
        var manifest = Local("Assets/Characters/Manifest.resona");
        if (Exists(manifest) && Read(manifest)["characters"] is JsonArray list)
            foreach (var item in list.OfType<JsonObject>()) characters[Str(item["id"])] = item;
        var locale = Local("Locales/zh-CN.po");
        if (Exists(locale)) ReadTranslations(locale);
    }

    string Local(string name)
    {
        var path = name.Replace('\\', '/');
        if (path.Contains(':') || path.StartsWith('/') || path.Split('/').Any(p => p is "." or ".."))
            throw new InvalidDataException("Expected a project-relative path: " + name);
        var full = Path.GetFullPath(path, root);
        if (!full.StartsWith(Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Asset outside project: " + name);
        return full;
    }

    string Asset(string relative) => relative.Length == 0 ? "" : Local(relative);

    JsonObject Read(string path)
    {
        if (ReadAsset == null) return JsonNode.Parse(File.ReadAllText(path))?.AsObject()
            ?? throw new InvalidDataException("Expected an object in " + path);
        // Avoid keeping a second, UTF-16 copy of the entire scene as a string.
        byte[] data = ReadAsset(path);
        try
        {
            ReadOnlySpan<byte> json = data;
            if (json.StartsWith(System.Text.Encoding.UTF8.Preamble)) json = json[3..];
            return JsonNode.Parse(json)?.AsObject() ?? throw new InvalidDataException("Expected an object in " + path);
        }
        finally { CryptographicOperations.ZeroMemory(data); }
    }
    static string Str(JsonNode? value, string fallback = "") => value?.ToString() ?? fallback;
    static double Number(JsonNode? value, double fallback = 0) =>
        double.TryParse(Str(value), NumberStyles.Float, CultureInfo.InvariantCulture, out var n) && double.IsFinite(n) ? n : fallback;
    static bool IsTrue(JsonNode? n) => n?.GetValueKind() switch {
        JsonValueKind.Null or JsonValueKind.False or null => false,
        JsonValueKind.Number => Number(n) != 0, JsonValueKind.String => Str(n).Length != 0, _ => true
    };
    static JsonNode? Literal(string s) => s.Trim() switch
    {
        "" => "", "true" => true, "false" => false, "null" or "undefined" => null,
        _ when double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var n) && double.IsFinite(n) => JsonValue.Create(n),
        _ => s
    };

    void ReadTranslations(string path)
    {
        string key = "", val = "";
        bool readingValue = false;
        foreach (var input in ReadText(path).Split('\n').Append(""))
        {
            string line = input.Trim();
            if (line.Length == 0 || line.StartsWith("msgid ", StringComparison.Ordinal))
            {
                if (key.Length != 0 && val.Length != 0) translations[key] = val;
                key = val = "";
                readingValue = false;
            }
            if (line.StartsWith("msgid ", StringComparison.Ordinal)) line = line[6..].Trim();
            else if (line.StartsWith("msgstr ", StringComparison.Ordinal)) { readingValue = true; line = line[7..].Trim(); }
            if (!line.StartsWith('"')) continue;
            using var json = JsonDocument.Parse(line);
            if (readingValue) val += json.RootElement.GetString();
            else key += json.RootElement.GetString();
        }
    }

    string Translate(JsonNode? key, string fallback)
    {
        var id = Str(key);
        return translations.GetValueOrDefault(id) ?? translations.GetValueOrDefault(id.ToLowerInvariant(), fallback);
    }

    // Accept the graph aliases used in older projects, including wait / waitInput.
    static readonly string[] nodeTypes = [
        "StartNode", "EndNode", "EventNode", "CustomEventNode", "DialogueNode", "CharacterControlNode",
        "BranchNode", "LogicNode", "ChoiceNode", "JumpNode", "LabelNode", "ResourceNode", "InputNode", "RandomNode"
    ];

    static string NodeType(string raw)
    {
        string key = raw.Trim().Replace("_", "").Replace("-", "").Replace(" ", "").ToLowerInvariant();
        if (key is "wait" or "waitinput") return "InputNode";
        if (!key.EndsWith("node", StringComparison.Ordinal)) key += "node";
        return Array.Find(nodeTypes, n => n.Equals(key, StringComparison.OrdinalIgnoreCase)) ?? raw;
    }

    void ReleaseGraph()
    {
        SceneUnloading?.Invoke();
        nodes.Clear();
        exits.Clear();
        labels.Clear();
        // Clearing a node loaded from a save leaves its parent document alive.
        if (callStack.Parent != null) callStack = new();
        else callStack.Clear();
        Scene = Node = "";
    }

    void ClearStageSlots()
    {
        sprites.Clear();
        if (slots.Parent != null) slots = new();
        else slots.Clear();
    }

    string? FindSlotByCharacter(string characterId)
    {
        foreach (var pair in slots)
        {
            if (pair.Value is not JsonObject actor) continue;
            if (Str(actor["id"]) == characterId || Str(actor["name"]) == characterId) return pair.Key;
        }
        return null;
    }

    string ResolveSpeakerSlot(JsonObject data)
    {
        string characterId = Str(data["speakerCharacterId"]).Trim();
        if (characterId.Length > 0) return FindSlotByCharacter(characterId) ?? "6";
        return Str(data["speakerSlot"]);
    }

    public void CloseScene()
    {
        uiAction = "";
        ReleaseGraph();
        ResetInteraction();
        ClearStageSlots();
        if (variables.Parent != null) variables = new();
        else variables.Clear();
        commands = ScriptCommands.Empty;
        nextCommand = 0;
        Speaker = Dialogue = Location = backdrop = bgm = "";
        Ended = false;
    }

    sealed record SceneGraph(string Start, Dictionary<string, JsonNode> Nodes,
        Dictionary<(string Node, string Port), string> Exits, Dictionary<string, string> Labels);

    void OpenScene(string id, SceneGraph? prepared = null)
    {
        if (Scene.Length != 0)
        {
            string previous = Scene;
            SceneTransition?.Invoke(previous, id, false);
            ReleaseGraph();
            SceneTransition?.Invoke(previous, id, true);
        }
        (Node, nodes, exits, labels) = prepared ?? ReadScene(id);
        Scene = id;
    }

    SceneGraph ReadScene(string id)
    {
        var graph = Read(Local("Scripts/Main/" + id + ".lor"));
        var nodes = new Dictionary<string, JsonNode>();
        var exits = new Dictionary<(string Node, string Port), string>();
        var labels = new Dictionary<string, string>();
        string start = "";
        foreach (var item in graph["nodes"]!.AsArray().OfType<JsonObject>())
        {
            string name = Str(item["id"] ?? item["uuid"], $"{id}-node-{nodes.Count + 1}");
            string type = NodeType(Str(item["type"] ?? item["nodeType"]));
            item["type"] = type;
            if (item["data"] is not JsonObject) item["data"] = (item["properties"] as JsonObject)?.DeepClone() ?? new JsonObject();
            var data = item["data"]!.AsObject();
            if (Str(item["subType"]).Length > 0) data["subType"] = Str(item["subType"]);
            nodes.Add(name, item);
            if (type == "StartNode" && start == "") start = name;
            if (type == "LabelNode") labels[Str(data["labelName"] ?? data["label"] ?? data["name"]).Trim()] = name;
        }
        static string Endpoint(JsonNode? n) => n is JsonObject p ? Str(p["nodeId"] ?? p["id"]) : Str(n);
        // Some editors store both lists. Keep the first valid edge per port.
        foreach (var source in new[] { graph["connections"], graph["edges"] }.OfType<JsonArray>())
        foreach (var edge in source.OfType<JsonObject>())
        {
            var from = edge["from"] ?? edge["source"];
            var origin = Endpoint(from);
            var target = Endpoint(edge["to"] ?? edge["target"]);
            if (!nodes.ContainsKey(origin) || !nodes.ContainsKey(target)) continue;
            string port = from is JsonObject p ? Str(p["port"] ?? p["name"], "execOut") : "execOut";
            exits.TryAdd((origin, port.ToLowerInvariant()), target);
        }
        if (start.Length == 0) throw new InvalidDataException($"Scene {id} has no StartNode");
        return new(start, nodes, exits, labels);
    }

    string Next(string port = "execOut")
    {
        if (exits.TryGetValue((Node, port.ToLowerInvariant()), out var target)) return target;
        // A legacy, unnamed single exit is never a safe fallback for a branch.
        if (Str(nodes[Node]["type"]) is not ("BranchNode" or "LogicNode" or "ChoiceNode" or "RandomNode"))
        {
            var single = exits.Where(e => e.Key.Node == Node).Take(2).ToArray();
            if (single.Length == 1) return single[0].Value;
        }
        throw new InvalidDataException($"Missing connection {Scene}/{Node}/{port}");
    }

    public void Start()
    {
        uiAction = "";
        if (bgm != "") StopBgm?.Invoke();
        variables.Clear();
        slots.Clear();
        sprites.Clear();
        commands = ScriptCommands.Empty;
        nextCommand = 0;
        randomState = (uint)Random.Shared.NextInt64(1L << 32);
        bgm = backdrop = Speaker = Dialogue = Location = "";
        loop = false;
        musicGain = 1;
        Ended = false;
        OpenScene(entry);
        Run();
    }

    // All input indices refer to visible rows. Only ChoiceNumber is one-based.
    public bool IsChoiceEnabled(int index) => (uint)index < (uint)options.Count && options[index].Enabled;
    public int ChoiceNumber(int index) => options[index].Number;

    public int StepChoice(int current, int direction)
    {
        int step = direction < 0 ? -1 : 1;
        if ((uint)current >= (uint)options.Count) current = step < 0 ? 0 : -1;
        for (int i = 0; i < options.Count; i++)
        {
            current = (current + step + options.Count) % options.Count;
            if (options[current].Enabled) return current;
        }
        return -1;
    }

    // Consume only active time supplied by the UI. A single slow frame cannot
    // resolve a second prompt that the player hasn't even seen yet.
    public bool Tick(long elapsedMs)
    {
        if (RemainingMs == 0 || elapsedMs <= 0 || Ended) return false;
        if (elapsedMs < RemainingMs)
        {
            RemainingMs -= elapsedMs;
            return false;
        }
        if (WaitingDelay)
        {
            Node = Next();
            Run();
        }
        else Advance(DefaultChoice);
        return true;
    }

    public void Advance(int choice = 0, string input = "")
    {
        if (Ended || WaitingDelay || (options.Count != 0 && !IsChoiceEnabled(choice))) return;
        if (ReadCommands()) return;
        Node = Next(options.Count == 0 ? "execOut" : "execOut_" + ChoiceNumber(choice));
        Run();
    }

    void ResetInteraction()
    {
        WaitingInput = false;
        WaitingDelay = false;
        choices.Clear();
        options.Clear();
        DefaultChoice = -1;
        RemainingMs = TimeoutMs = 0;
    }

    void BeginInteraction(JsonObject data, bool input)
    {
        if (input)
        {
            WaitingInput = true;
            Speaker = "";
            Dialogue = Str(data["prompt"]);
        }
        else ShowChoices(data);

        SetTimeout(Number(data["timeoutSeconds"]));
    }

    void SetTimeout(double seconds)
    {
        var milliseconds = Math.Max(0, seconds) * 1000;
        // A whole millisecond such as 8.037 s can land one ULP above its integer.
        // Preserve the round-up rule for fractional milliseconds without adding a spurious tick.
        TimeoutMs = RemainingMs = milliseconds >= long.MaxValue
            ? long.MaxValue : (long)Math.Ceiling(Math.BitDecrement(milliseconds));
    }

    void BeginDelay(JsonObject data)
    {
        // Core uses one second for a missing, invalid or zero duration. A negative wait is immediate.
        double seconds = Number(data["duration"]);
        SetTimeout(seconds == 0 ? 1 : seconds);
        WaitingDelay = RemainingMs > 0;
    }

    void Run()
    {
        ResetInteraction();
        for (int steps = 0; steps < 10000; steps++)
        {
            if (!nodes.TryGetValue(Node, out var current)) throw new InvalidDataException($"Missing node {Scene}/{Node}");
            var d = current["data"] as JsonObject ?? new JsonObject();
            string port = "execOut";
            switch (Str(current["type"]))
            {
                case "StartNode": case "LabelNode": case "ResourceNode": break;
                case "EventNode": HandleEvent(d); break;
                case "CharacterControlNode":
                    var raw = d["characterControlsJson"] ?? d["characterControls"];
                    var controls = raw as JsonArray ?? JsonNode.Parse(Str(raw, "[]"))!.AsArray();
                    // Each move reads the same pre-batch stage, even when two actors exchange slots.
                    var before = slots.DeepClone().AsObject();
                    foreach (var change in controls.OfType<JsonObject>()) UpdateCharacter(change, before);
                    RefreshSprites();
                    break;
                case "DialogueNode":
                    var characterId = Str(d["speakerCharacterId"]).Trim();
                    var slot = ResolveSpeakerSlot(d);
                    if (slots[slot] is JsonObject person && Str(d["speakerEmotion"]).Length > 0)
                    {
                        person["sprite"] = ResolveSprite(Str(person["id"]), Str(d["speakerEmotion"]), Str(person["sprite"]));
                        RefreshSprites();
                    }
                    string fallbackSpeaker = slot == "6"
                        ? (Str(d["unmanagedCharacter"]).Length > 0
                            ? Str(d["unmanagedCharacter"])
                            : characterId.Length > 0 ? Str(characters.GetValueOrDefault(characterId)?["displayId"], characterId) : "")
                        : Str(slots[slot]?["name"]);
                    Speaker = Translate(d["speakerKey"], fallbackSpeaker);
                    Dialogue = Translate(d["textKey"], Str(d["text"]));
                    foreach (var voice in DialogueVoices()) Voice(voice,1);
                    return;
                case "ChoiceNode": BeginInteraction(d, false); return;
                case "RandomNode": port = Draw(d); break;
                case "InputNode": BeginInteraction(d, true); return;
                case "BranchNode": port = CheckCondition(Str(d["condition"])) ? "execTrue" : "execFalse"; break;
                case "JumpNode": Node = labels[Str(d["targetLabel"]).Trim()]; continue;
                case "LogicNode":
                    switch (Str(d["subType"]))
                    {
                        case "call":
                            if (callStack.Count >= 64) throw new InvalidDataException("Call depth exceeded");
                            JsonNode? returnTo = Next();
                            callStack.Add(returnTo);
                            Node = labels[Str(d["targetLabel"]).Trim()];
                            continue;
                        case "return":
                            if (callStack.Count == 0) throw new InvalidDataException($"No matching call for return at {Scene}/{Node}");
                            Node = Str(callStack[callStack.Count - 1]);
                            callStack.RemoveAt(callStack.Count - 1);
                            continue;
                        case "delay":
                            BeginDelay(d);
                            if (WaitingDelay) return;
                            break;
                        case "conditional":
                            try { port = Compare(Get(Str(d["variable"])), Str(d["operator"], "=="), d["compareValue"] ?? "") ? "execTrue" : "execFalse"; }
                            catch (InvalidDataException error)
                            {
                                Console.Error.WriteLine($"Comparison failed at {Scene}/{Node}: {error.Message}");
                                port = "execFalse";
                            }
                            break;
                        case "setVariable": case "setPersistent":
                            var dest = Str(d["subType"]) == "setVariable" ? variables : persistent;
                            var key = Str(d["varName"]);
                            dest[key] = Str(d["operation"]) switch {
                                "add" => JsonValue.Create(Number(dest[key]) + Number(d["value"])),
                                "subtract" => JsonValue.Create(Number(dest[key]) - Number(d["value"])),
                                _ => Literal(Str(d["value"]))
                            };
                            break;
                        default: throw new NotSupportedException($"Unsupported logic {d["subType"]}");
                    }
                    break;
                case "CustomEventNode":
                    RunCustom(d);
                    if (ReadCommands()) return;
                    break;
                case "EndNode":
                    if (Str(d["eventType"]) == "jump_to_scene")
                    {
                        ClearStageSlots();
                        OpenScene(Str(d["sceneId"]));
                        continue;
                    }
                    Ended = true;
                    return;
                default: throw new NotSupportedException($"Unsupported node {current["type"]} at {Node}");
            }
            Node = Next(port);
        }
        throw new InvalidDataException($"Execution limit in {Scene}/{Node}");
    }

    void ShowChoices(JsonObject data)
    {
        double declared = Math.Floor(Number(data["optionCount"], 2));
        if (declared > 8) throw new InvalidDataException($"Choice {Scene}/{Node} has more than 8 options");
        int count = declared < 1 ? 2 : (int)declared;
        int preferred = (int)Math.Clamp(Math.Round(Number(data["defaultOption"], 1), MidpointRounding.AwayFromZero), 1, count);
        bool hideUnavailable = IsTrue(data["hideUnavailable"]);
        for (int index = 1; index <= count; index++)
        {
            string when = Str(data["condition_" + index]).Trim();
            bool available = when.Length == 0 || CheckCondition(when);
            if (!available && hideUnavailable) continue;
            if (available && (DefaultChoice == -1 || index == preferred)) DefaultChoice = options.Count;
            string key = "choiceText_" + index;
            choices.Add(Translate(data[key + "Key"], Str(data[key])));
            options.Add((index, available));
        }
        if (DefaultChoice == -1) throw new InvalidDataException($"No available choices at {Scene}/{Node}");
    }

    bool CheckCondition(string expression)
    {
        try { return Condition(expression); }
        catch (InvalidDataException error)
        {
            Console.Error.WriteLine($"Condition failed at {Scene}/{Node} ({expression}): {error.Message}");
            return false;
        }
    }

    // Same weighted branch selection and replayable seed as Visunovia.Core GameRuntime.random.
    string Draw(JsonObject data)
    {
        Span<double> weights = stackalloc double[Math.Clamp((int)Number(data["branchCount"], 2), 2, 6)];
        double total = 0;
        for (int i = 0; i < weights.Length; i++)
        {
            weights[i] = Math.Max(0, Number(data["weight_" + (i + 1)], 1));
            total += weights[i];
        }
        uint v = unchecked(randomState += 0x6d2b79f5);
        v = unchecked((v ^ (v >> 15)) * (v | 1));
        v ^= unchecked(v + ((v ^ (v >> 7)) * (v | 61)));
        double draw = (v ^ (v >> 14)) / 4294967296d;
        if (total == 0) return "execOut_" + (1 + (int)(draw * weights.Length));
        double roll = draw * total;
        for (int i = 0; i < weights.Length; i++)
            if ((roll -= weights[i]) < 0) return "execOut_" + (i + 1);
        return "execOut_" + weights.Length;
    }

    void Sound(string name, double volume = 1)
    {
        if (name.Length != 0) PlayAudio?.Invoke(Asset(name), false, false, volume);
    }

    void Voice(string path,double volume)
    {
        if (path.Length==0) return;
        if (PlayVoice!=null) PlayVoice(path,volume);
        else PlayAudio?.Invoke(path,false,false,volume);
    }

    void Music(string name, bool repeat, double volume = 1)
    {
        if (bgm.Length != 0) StopBgm?.Invoke();
        bgm = name;
        loop = repeat;
        musicGain = volume;
        if (name.Length != 0) PlayAudio?.Invoke(Asset(name), true, repeat, volume);
    }

    void VisualEffect(string name, double seconds)
    {
        if (Effect != null) Effect(name, seconds);
        else Console.WriteLine($"Visual effect skipped: {name} ({seconds}s)");
    }

    void HandleEvent(JsonObject d)
    {
        switch (Str(d["subType"]))
        {
            case "changeBackground": backdrop = Str(d["imagePath"]); break;
            case "playBgm": Music(Str(d["bgmPath"]), d["loop"]?.GetValueKind() != JsonValueKind.False, Number(d["volume"], 1)); break;
            case "stopBgm": Music("", false); break;
            case "playSfx": Sound(Str(d["sfxPath"]), Number(d["volume"], 1)); break;
            case "playVoice": Voice(Asset(Str(d["voicePath"])), Number(d["volume"], 1)); break;
            case "setLocation": Location = Str(d["mapName"], Str(d["location"])); break;
            case "cameraShake": VisualEffect("cameraShake", Number(d["duration"], .5)); break;
            case "fadeScreen": VisualEffect(Str(d["fadeType"]) == "in" ? "fadeIn" : "fadeOut", Number(d["duration"], 1)); break;
            case "showCharacter": case "hideCharacter":
                var id = Str(d["characterId"]);
                string? key = slots.FirstOrDefault(p => Str(p.Value?["id"]) == id).Key;
                if (Str(d["subType"]) == "hideCharacter")
                {
                    if (key != null) slots.Remove(key);
                }
                else
                {
                    key ??= new[] { "1", "2", "3", "4", "5" }.FirstOrDefault(k => !slots.ContainsKey(k)) ?? "5";
                    Show(key, id, Str(d["expression"]), Str(d["sprite"]), Str(d["position"], "center"), d);
                }
                RefreshSprites();
                break;
            default: Console.WriteLine($"Event skipped: {d["subType"]}"); break;
        }
    }

    void UpdateCharacter(JsonObject change, JsonObject before)
    {
        string key = Str(change["slot"]).Trim();
        if (key.Length == 0) return;
        string mode = Str(change["mode"]);
        if (mode.Length == 0) mode = Str(change["action"]);
        mode = mode.Trim().ToLowerInvariant();
        switch (mode)
        {
            case "none": case "": return;
            case "hide": slots.Remove(key); return;
            case "expression":
                if (slots[key] is JsonObject current)
                    current["sprite"] = ResolveSprite(Str(current["id"]), Str(change["expression"]), Str(current["sprite"]));
                return;
        }
        var id = Str(change["character"]).Trim();
        if (id.Length == 0) id = Str(change["unmanagedCharacter"]).Trim();
        string target = Str(change["toPosition"]).Trim();
        if (target == "none") target = "";
        string position = Str(change["position"]).Trim();
        string sprite = Str(change["sprite"]);
        string expression = Str(change["expression"]);
        if (mode == "move")
        {
            var previous = id.Length == 0 ? before[key] :
                before.FirstOrDefault(pair => Str(pair.Value?["id"]) == id).Value;
            if (previous == null && id.Length == 0 && sprite.Length == 0) return;
            if (target.Length != 0) position = target;
            if (position.Length == 0) position = Str(previous?["position"]);
            if (id.Length == 0) id = Str(previous?["id"]);
            if (sprite.Length == 0 && previous != null && expression is "" or "default")
            {
                // Keep the currently displayed expression, including a restored save's sprite.
                var moved = previous.DeepClone().AsObject();
                moved["position"] = position.Length > 0 ? position : "center";
                moved.Remove("transition");
                moved.Remove("duration");
                slots[key] = moved;
                Sound(Str(change["sfx"]));
                return;
            }
        }
        Show(key, id, expression, sprite, position.Length > 0 ? position : target.Length > 0 ? target : "center");
        Sound(Str(change["sfx"]));
    }

    void Show(string key, string id, string expression, string sprite, string position, JsonObject? appearance = null)
    {
        slots[key] = new JsonObject {
            ["id"] = id, ["name"] = Str(characters.GetValueOrDefault(id)?["displayId"], id),
            ["sprite"] = ResolveSprite(id, expression, sprite), ["position"] = position
        };
        string transition = Str(appearance?["transition"]).ToLowerInvariant();
        if (transition is "fade" or "slide" or "zoom")
        {
            slots[key]!["transition"] = transition;
            // showCharacter durations are milliseconds, unlike fadeScreen.
            double duration = Number(appearance?["duration"]);
            slots[key]!["duration"] = duration > 0 ? (int)Math.Clamp(duration, 1, 10000) : 300;
        }
    }

    string ResolveSprite(string id, string emotion, string fallback)
    {
        if (!characters.TryGetValue(id, out var person)) return fallback;
        if (person["expressions"]?[emotion] is JsonNode explicitAsset) return Str(explicitAsset);
        if (person["sprites"] is not JsonArray list || list.Count == 0) return fallback;
        if (emotion.Length != 0)
        {
            foreach (var item in list)
            {
                string name = Path.GetFileNameWithoutExtension(Str(item));
                if (name.Equals(emotion, StringComparison.OrdinalIgnoreCase) ||
                    name.EndsWith("_" + emotion, StringComparison.OrdinalIgnoreCase)) return Str(item);
            }
            // Some loose projects only list normal.png in the manifest, with expressions alongside it.
            string adjacent = Path.Combine(Path.GetDirectoryName(Str(list[0])) ?? "", emotion + ".png");
            if (Exists(Asset(adjacent))) return adjacent;
        }
        return Str(list[0]);
    }

    void RefreshSprites()
    {
        sprites.Clear();
        foreach (var pair in slots.OrderBy(p => p.Key, StringComparer.Ordinal))
        {
            string path = Asset(Str(pair.Value?["sprite"]));
            if (path.Length == 0 || pair.Value is not JsonObject actor) continue;
            sprites.Add(new SpriteView(pair.Key, Str(actor["id"]), Str(actor["name"]), path,
                Str(actor["position"], "center"), Str(actor["transition"]),
                (int)Math.Clamp(Number(actor["duration"], 300), 1, 10000)));
        }
    }

    void RunCustom(JsonObject d)
    {
        string script = Str(d["vnScript"]);
        bool isManaged = script.Length != 0;
        if (!isManaged) script = Str(d["scriptRef"]);
        if (isManaged || script.EndsWith(".vnscript", StringComparison.OrdinalIgnoreCase))
        {
            if (CustomEvent == null) throw new InvalidOperationException("No static script host for " + script);
            if (nextCommand < commands.Count) throw new InvalidOperationException("Pending VNScript commands");
            commands = CustomEvent(new ScriptInvocation(script, Scene, Node, variables, persistent,
                ThemeScriptEnabled ? uiAction : null))
                ?? throw new InvalidDataException("Missing VNScript response");
            uiAction = "";
            nextCommand = 0;
            return;
        }
        // Support the sample's two literal calls, without running any JavaScript.
        var code = script.Length == 0 ? Str(d["code"]) : ReadText(Local(script));
        foreach (var raw in code.Split('\n'))
        {
            var line = raw.Trim().TrimEnd(';');
            if (line == "" || line.StartsWith("//", StringComparison.Ordinal)) continue;
            if (line.StartsWith("visunovia.setVar(", StringComparison.Ordinal) && line.EndsWith(')'))
            {
                string[] parts = line["visunovia.setVar(".Length..^1].Split(',', 2);
                if (parts.Length == 2)
                {
                    string name = Unquote(parts[0].Trim()), value = parts[1].Trim();
                    variables[name] = value.StartsWith('\'') || value.StartsWith('"') ? JsonValue.Create(Unquote(value)) : Literal(value);
                    continue;
                }
            }
            if (line.StartsWith("visunovia.log(", StringComparison.Ordinal) && line.EndsWith(')'))
                Console.WriteLine("Literal log: " + Unquote(line["visunovia.log(".Length..^1].Trim()));
            else throw new NotSupportedException($"Unsupported JavaScript in {script} at {Node}");
        }
    }

    static string Unquote(string s) => s.Length >= 2 && s[0] is '"' or '\'' && s[^1] == s[0]
        ? s[1..^1] : throw new InvalidDataException("Expected quoted string");

    // Stop on each say. A save here includes only the unconsumed tail, never the script invocation.
    bool ReadCommands()
    {
        while (nextCommand < commands.Count)
        {
            switch (commands[nextCommand++])
            {
                case ScriptCommand.Say line:
                    Speaker = line.Speaker;
                    Dialogue = line.Text;
                    return true;
                case ScriptCommand.SetValue change:
                    if (ThemeScriptEnabled && !change.Persistent && change.Name == "ui.action") break;
                    (change.Persistent ? persistent : variables)[change.Name] = change.CopyValue();
                    break;
                case ScriptCommand.Audio audio:
                    if (audio.Background) Music(audio.Path, audio.Loop, audio.Gain);
                    else Sound(audio.Path, audio.Gain);
                    break;
                default: throw new InvalidDataException("Unsupported VNScript command");
            }
        }
        commands = ScriptCommands.Empty;
        nextCommand = 0;
        return false;
    }

    public string ExportVariables() => variables.ToJsonString();
    public string ExportPersistent() => persistent.ToJsonString();
    public void ImportPersistent(string json) => persistent = JsonNode.Parse(json)?.AsObject() ?? new JsonObject();

    public string Save()
    {
        var save = new JsonObject {
            ["version"] = 1, ["title"] = Title, ["scene"] = Scene, ["node"] = Node,
            ["randomState"] = randomState,
            ["variables"] = variables.DeepClone(), ["slots"] = slots.DeepClone(), ["commands"] = commands.ToJson(nextCommand),
            ["stack"] = callStack.DeepClone(), ["speaker"] = Speaker, ["text"] = Dialogue, ["ended"] = Ended,
            ["background"] = backdrop, ["location"] = Location, ["bgm"] = bgm, ["loop"] = loop, ["gain"] = musicGain
        };
        if (RemainingMs > 0) save["remainingMs"] = RemainingMs;
        return save.ToJsonString();
    }

    public void Load(string data)
    {
        var save = JsonNode.Parse(data)?.AsObject() ?? throw new InvalidDataException("Invalid save data");
        if (Number(save["version"]) != 1 || Str(save["title"]) != Title) throw new InvalidDataException("Incompatible save");
        // Resolve the whole continuation against one snapshot before releasing the active graph.
        var scene = Str(save["scene"]);
        var graph = ReadScene(scene);
        var aliases = saveAliases?[scene] as JsonObject;
        string Resolve(JsonNode? value)
        {
            if (value is not JsonValue id || !id.TryGetValue<string>(out var old) || string.IsNullOrWhiteSpace(old))
                throw new InvalidDataException("Invalid saved node in " + scene);
            if (graph.Nodes.ContainsKey(old)) return old;
            if (aliases?[old] is JsonValue alias && alias.TryGetValue<string>(out var target) && graph.Nodes.ContainsKey(target))
                return target;
            throw new InvalidDataException($"Missing saved node {scene}/{old}");
        }
        var active = Resolve(save["node"]);
        var current = graph.Nodes[active];
        string type = Str(current["type"]);
        var properties = current["data"]!.AsObject();
        bool delay = type == "LogicNode" && Str(properties["subType"]) == "delay";
        if (delay && Number(properties["duration"]) < 0)
            throw new InvalidDataException("The saved delay no longer has a duration");
        if (save["stack"] is not JsonArray stack || stack.Count > 64)
            throw new InvalidDataException("Invalid saved call stack");
        for (int i = 0; i < stack.Count; i++) stack[i] = Resolve(stack[i]);
        var queue = ScriptCommands.ReadQueue(save["commands"] as JsonArray ?? throw new InvalidDataException("Missing saved commands"));
        if (queue.Count > 0 && type != "CustomEventNode")
            throw new InvalidDataException("Saved commands require a script node");
        if (save["variables"] is not JsonObject savedVariables || save["slots"] is not JsonObject savedSlots)
            throw new InvalidDataException("Invalid saved state");
        OpenScene(scene, graph);
        uiAction = "";
        Node = active;
        variables = savedVariables;
        randomState = (uint)Number(save["randomState"]);
        slots = savedSlots;
        commands = queue;
        nextCommand = 0;
        callStack = stack;
        Speaker = Str(save["speaker"]);
        Dialogue = Str(save["text"]);
        Ended = IsTrue(save["ended"]);
        backdrop = Str(save["background"]);
        Location = Str(save["location"]);
        RefreshSprites();
        ResetInteraction();
        if (!Ended)
        {
            if (type is "ChoiceNode" or "InputNode") BeginInteraction(properties, type == "InputNode");
            else if (delay) BeginDelay(properties);
            // Earlier v1 saves have no remainingMs, so they start with the author's full timeout.
            if (TimeoutMs > 0 && save["remainingMs"] is JsonValue duration && duration.TryGetValue<long>(out var ms))
                RemainingMs = Math.Clamp(ms, 1, TimeoutMs);
        }
        Music(Str(save["bgm"]), IsTrue(save["loop"]), Number(save["gain"], 1));
    }

    JsonNode? Get(string name) => variables.TryGetPropertyValue(name, out var value) ? value : persistent[name];

    static bool Compare(JsonNode? left, string op, JsonNode? right)
    {
        string a = Str(left), b = Str(right);
        if (op == "contains") return a.Contains(b, StringComparison.Ordinal);
        if (op == "startsWith") return a.StartsWith(b, StringComparison.Ordinal);
        if (op == "isEmpty") return a.Trim().Length == 0;
        int order;
        if (left == null || right == null)
        {
            bool both = left == null && right == null;
            return op == "==" ? both : op == "!=" && !both;
        }
        if (left.GetValueKind() is JsonValueKind.True or JsonValueKind.False ||
            right.GetValueKind() is JsonValueKind.True or JsonValueKind.False)
        {
            if (op is "==" or "!=")
                order = IsTrue(Literal(a)).CompareTo(IsTrue(Literal(b)));
            else
            {
                double AsNumber(JsonNode n) => n.GetValueKind() switch {
                    JsonValueKind.True => 1, JsonValueKind.False => 0, _ => Number(n, double.NaN)
                };
                var x = AsNumber(left);
                var y = AsNumber(right);
                if (double.IsNaN(x) || double.IsNaN(y)) return false;
                order = x.CompareTo(y);
            }
        }
        else
        {
            double x = Number(left, double.NaN), y = Number(right, double.NaN);
            order = double.IsFinite(x) && double.IsFinite(y) ? x.CompareTo(y) : string.CompareOrdinal(a, b);
        }
        return op switch {
            "==" => order == 0, "!=" => order != 0, ">" => order > 0, "<" => order < 0,
            ">=" => order >= 0, "<=" => order <= 0, _ => throw new InvalidDataException("Unknown operator " + op)
        };
    }

    // Parse conditions as data, including the project's low-precedence "not" keyword.
    bool Condition(string source)
    {
        int pos = 0;
        string NextToken()
        {
            while (pos < source.Length && char.IsWhiteSpace(source[pos])) pos++;
            if (pos == source.Length) return "";
            int start = pos;
            char c = source[pos++];
            if (c is '"' or '\'')
            {
                while (pos < source.Length)
                {
                    if (source[pos++] == c) return source[start..pos];
                    if (source[pos - 1] == '\\' && pos < source.Length) pos++;
                }
                throw new InvalidDataException("Unclosed quotation in " + source);
            }
            const string ops = "()<>+-*/%!&|=";
            if (ops.Contains(c))
            {
                if (pos < source.Length && source[start..(pos + 1)] is "<=" or ">=" or "==" or "!=" or "&&" or "||") pos++;
            }
            else while (pos < source.Length && !char.IsWhiteSpace(source[pos]) && !ops.Contains(source[pos])) pos++;
            return source[start..pos];
        }

        string token = NextToken();
        string Pop() { string current = token; token = NextToken(); return current; }
        JsonNode? Parse(int min, int depth)
        {
            if (depth > 64) throw new InvalidDataException("Condition nesting exceeded");
            string atom = Pop();
            JsonNode? value;
            if (atom == "") throw new InvalidDataException("Unexpected end of expression: " + source);
            if (atom == "(")
            {
                value = Parse(1, depth + 1);
                if (Pop() != ")") throw new InvalidDataException("Missing closing parenthesis in " + source);
            }
            else if (atom is "!" or "not") value = !IsTrue(Parse(atom == "not" ? 3 : 6, depth + 1));
            else if (atom == "-") value = -Number(Parse(6, depth + 1));
            else if (atom[0] is '"' or '\'') value = Unquote(atom).Replace("\\\"", "\"").Replace("\\'", "'").Replace("\\\\", "\\");
            else if (atom is "true" or "false" or "null" or "undefined" || char.IsAsciiDigit(atom[0])) value = Literal(atom);
            else value = Get(atom);

            while (true)
            {
                int precedence = token switch {
                    "||" or "or" => 1, "&&" or "and" => 2, "==" or "!=" or ">" or "<" or ">=" or "<=" => 3,
                    "+" or "-" => 4, "*" or "/" or "%" => 5, _ => 0
                };
                if (precedence < min) return value;
                var op = Pop();
                var right = Parse(precedence + 1, depth + 1);
                value = op switch {
                    "||" or "or" => IsTrue(value) || IsTrue(right), "&&" or "and" => IsTrue(value) && IsTrue(right),
                    "+" => Number(value) + Number(right), "-" => Number(value) - Number(right),
                    "*" => Number(value) * Number(right), "/" => Number(value) / Number(right),
                    "%" => Number(value) % Number(right), _ => Compare(value, op, right)
                };
            }
        }
        var result = Parse(1, 0);
        if (token != "") throw new InvalidDataException("Unexpected token " + token);
        return IsTrue(result);
    }
}
