using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json.Nodes;

namespace Visunovia.Playback;

// Equality controls entrance animation reuse. A change of speaker only changes lighting.
public readonly record struct SpriteView(string Slot, string Id, string DisplayName,
    string Path, string Position, string Transition, int Duration)
{
    public void Deconstruct(out string path, out string position) => (path, position) = (Path, Position);
}

public readonly record struct SpeakerView(string? Color, string? Affiliation, string? Avatar);

// Live state for the renderer. History copies the current line before the story advances.
public interface IStageView
{
    string Title { get; }
    string FindCover();
    string Location { get; }
    string Background { get; }
    IReadOnlyList<SpriteView> Sprites { get; }
    bool IsSpeaker(SpriteView actor);
    string Speaker { get; }
    SpeakerView? SpeakerInfo { get; }
    string Dialogue { get; }
    IEnumerable<string> DialogueVoices();
    bool Ended { get; }
    bool WaitingInput { get; }
    bool WaitingDelay { get; }
    IReadOnlyList<string> Choices { get; }
    int DefaultChoice { get; }
    int ChoiceNumber(int index);
    bool IsChoiceEnabled(int index);
    long TimeoutMs { get; }
    long RemainingMs { get; }
}

public sealed partial class Story : IStageView
{
    // The bridge is opt-in. A theme can only read these five presentation
    // values, never arbitrary story variables, CSS, URLs or filesystem paths.
    static readonly (string Token, string Variable)[] uiColors =
    [
        ("text", "ui.text"), ("name-text", "ui.name-text"),
        ("dialogue-accent", "ui.dialogue-accent"), ("choice-text", "ui.choice-text"),
        ("location-color", "ui.location-color")
    ];

    public bool ThemeScriptEnabled { get; }
    public IEnumerable<(string Token, string Value)> ThemeColors()
    {
        if (!ThemeScriptEnabled) yield break;
        foreach (var (token, key) in uiColors)
            if (variables[key] is JsonValue v && v.TryGetValue<string>(out var value) &&
                value.Length is 7 or 9 && value[0] == '#')
                yield return (token, value);
    }

    // A single transient notification. Dismissal of a popup is intentionally
    // silent so closing the history still lets the next script see "history".
    string uiAction = "";
    public void ReportUiAction(string action)
    {
        if (!ThemeScriptEnabled || Ended || Scene.Length == 0) return;
        if (action is "menu" or "settings" or "history" or "hide" or "show"
            or "auto" or "auto-off" or "skip" or "skip-off" or "save")
            uiAction = action;
    }

    public string FindCover()
    {
        if (cover != null)
        {
            if (cover.Length == 0 || !cover.EndsWith(".png", StringComparison.OrdinalIgnoreCase)) return "";
            string image = Local(cover);
            return Exists(image) ? image : "";
        }
        // Legacy projects did not record the title background separately.
        var path = EntryFile;
        if (!Exists(path) || JsonNode.Parse(ReadText(path))?["nodes"] is not JsonArray entries) return "";
        foreach (var node in entries)
        {
            if (node?["data"]?["imagePath"]?.ToString() is not string relative) continue;
            var file = Path.GetFullPath(relative, root);
            if (file.StartsWith(Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) &&
                file.EndsWith(".png", StringComparison.OrdinalIgnoreCase) && Exists(file)) return file;
        }
        return "";
    }

    public SpeakerView? SpeakerInfo
    {
        get
        {
            if (Speaker.Length == 0) return null;
            JsonNode? actor = null;
            if (nodes.TryGetValue(Node, out var node) && Str(node["type"]) == "DialogueNode" &&
                node["data"] is JsonObject data)
            {
                string characterId = Str(data["speakerCharacterId"]).Trim();
                if (characterId.Length > 0)
                    characters.TryGetValue(characterId, out actor);
                if (actor == null)
                {
                    string slot = ResolveSpeakerSlot(data);
                    if (slot != "6") characters.TryGetValue(Str(slots[slot]?["id"]), out actor);
                }
            }
            actor ??= characters.GetValueOrDefault(Speaker) ??
                characters.Values.FirstOrDefault(value => Str(value["displayId"]) == Speaker);
            return actor == null ? null : new SpeakerView(actor["color"]?.ToString(),
                actor["affiliation"]?.ToString(), actor["avatar"]?.ToString());
        }
    }

    public bool IsSpeaker(SpriteView actor)
    {
        string name = Speaker.Trim();
        if (name.Length == 0) return false;
        if (nodes.TryGetValue(Node, out var node) && Str(node["type"]) == "DialogueNode" &&
            node["data"] is JsonObject data)
        {
            string slot = ResolveSpeakerSlot(data);
            if (slot.Length > 0 && slot != "6")
                return actor.Slot == slot;
            if (Str(data["speakerCharacterId"]).Trim().Length > 0)
                return false;
        }
        return name == actor.Id || name == actor.DisplayName ||
            name == translations.GetValueOrDefault("character." + actor.Id + ".name");
    }
}
