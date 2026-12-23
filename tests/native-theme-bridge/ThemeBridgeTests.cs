using System.Text;
using System.Text.Json.Nodes;
using Visunovia;
using Visunovia.Playback.Contracts;

// Exercise real SDK commands, the playback queue and the theme without a
// window, a compiler, or a child process. The graph repeats the same event.
string root = Path.GetFullPath(".");
Story MakeStory(string enabled)
{
    byte[] Read(string file) => Encoding.UTF8.GetBytes(Path.GetFileName(file) switch
    {
        "project.json" => """{"title":"Theme","theme":{"colors":{"text":"#010203"},"scriptBridge":FLAG}}"""
            .Replace("FLAG", enabled),
        "start.lor" => """
            {"nodes":[{"id":"s","type":"StartNode"},{"id":"d","type":"DialogueNode","data":{"text":"Hi"}},
              {"id":"e","type":"CustomEventNode","data":{"vnScript":"VNScripts/Theme.vnscript"}}],
              "edges":[{"source":"s","target":"d"},{"source":"d","target":"e"},{"source":"e","target":"e"}]}
            """,
        _ => throw new IOException(file)
    });
    var story = new Story(root, Read, _ => false);
    story.Start();
    return story;
}

void Check(bool ok, string message)
{
    if (!ok) throw new Exception("FAIL: " + message);
    Console.WriteLine("PASS: " + message);
}

foreach (var disabled in new[] { "false", "null", "1", "\"true\"" })
{
    var legacy = MakeStory(disabled);
    legacy.ReportUiAction("settings");
    legacy.CustomEvent = invocation =>
    {
        using var actions = new ScriptActions(invocation.CreateEventData());
        Game.SetVariable("ui.action", "legacy");
        Game.SetVariable("ui.text", "#334455");
        Dialog.Say("Legacy");
        return ScriptCommands.ReadHook(actions.Commands);
    };
    legacy.Advance();
    var legacyTheme = new NativeTheme(legacy, root);
    legacyTheme.RefreshScriptColors();
    Check(!legacy.ThemeScriptEnabled && legacyTheme.Color("text", 0).Rgb == 0x010203 &&
        JsonNode.Parse(legacy.ExportVariables())!["ui.action"]!.ToString() == "legacy",
        "non-boolean or disabled bridge preserves old projects: " + disabled);
}

var story = MakeStory("true");
var theme = new NativeTheme(story, root);
var received = new List<string>();
story.CustomEvent = invocation =>
{
    using var actions = new ScriptActions(invocation.CreateEventData());
    received.Add(Game.GetVariable<string>("ui.action"));
    try
    {
        Game.SetVariable("ui.action", "fake");
        throw new Exception("ui.action accepted a script write");
    }
    catch (InvalidOperationException) { }
    Game.SetVariable("ui.text", "#ee880080");
    Game.SetVariable("ui.name-text", "#223344");
    Game.SetVariable("ui.choice-text", "#345678");
    Game.SetVariable("ui.dialogue-accent", "#556677");
    Game.SetVariable("ui.location-color", "#778899");
    Game.SetVariable("ui.background", "#8899aa");
    Dialog.Say("First");
    Game.SetVariable("ui.text", "#xxxxxx");
    Game.SetVariable("ui.name-text", new JsonObject());
    Game.SetVariable("ui.choice-text", "url(https://example.invalid/x)");
    Dialog.Say("Second");
    return ScriptCommands.ReadHook(actions.Commands);
};
story.ReportUiAction("settings");
story.ReportUiAction("history");
story.ReportUiAction("anything");
story.Advance();
theme.RefreshScriptColors();
Check(received.SequenceEqual(["history"]) && !story.Save().Contains("ui.action"), "action is transient and latest wins");
Check(theme.Color("text", 0) == new Tint(0xee8800, 128 / 255f) && theme.Color("name-text", 0).Rgb == 0x223344 &&
    theme.Color("choice-text", 0).Rgb == 0x345678 && theme.Color("dialogue-accent", 0).Rgb == 0x556677 &&
    theme.Color("location-color", 0).Rgb == 0x778899 && !theme.HasColor("background"), "only supported colors apply at Say");
string save = story.Save();
story.Advance();
theme.RefreshScriptColors();
Check(story.Dialogue == "Second" && theme.Color("text", 0).Rgb == 0x010203 && !theme.HasColor("name-text") &&
    !theme.HasColor("choice-text"), "invalid values fall back after advancing");
story.Advance();
Check(received.SequenceEqual(["history", ""]), "notification consumed once");
story.ReportUiAction("auto");
story.Load(save);
theme.RefreshScriptColors();
Check(story.Dialogue == "First" && theme.Color("text", 0).Rgb == 0xee8800, "loading restores color and queued commands");
story.Advance();
story.Advance();
Check(received.SequenceEqual(["history", "", ""]), "loading discards pending actions");
story.ReportUiAction("hide");
story.CloseScene();
theme.RefreshScriptColors();
Check(theme.Color("text", 0).Rgb == 0x010203, "title uses the static palette");
story.Start();
story.Advance();
Check(received[^1] == "", "new game does not inherit the previous session's action");

// This test never initializes DirectWrite.
internal sealed class Graphics2D
{
    public void ConfigureFont(string[] families, byte[]? data) => throw new NotSupportedException();
}
