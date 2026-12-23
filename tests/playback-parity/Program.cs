using System.Text.Json.Nodes;
using Visunovia.Playback;
using Visunovia.Playback.Contracts;

// Headless native driver. The Node test supplies exactly the same scenes and
// script result to GameSession and compares both traces to the expected story.
var root = args.Single();
var trace = new JsonArray();
var story = new Story(root);
var calls = 0;
story.CustomEvent = _ => {
    calls++;
    return ScriptCommands.ReadHook(JsonNode.Parse(File.ReadAllText(Path.Combine(root, "commands.json")))!.AsArray());
};

void Record(string point)
{
    var actors = new JsonArray();
    foreach (var actor in story.Sprites)
        actors.Add(JsonValue.Create($"{actor.Slot}:{actor.Id}:{actor.Position}:{Path.GetFileName(actor.Path)}"));
    trace.Add(new JsonObject {
        ["point"] = point, ["actors"] = actors, ["calls"] = calls,
        ["vars"] = JsonNode.Parse(story.ExportVariables())
    });
}

story.Start();
if (!story.WaitingDelay) throw new Exception("Expected delay");
story.Tick(750);
var save = JsonNode.Parse(story.Save())!.AsObject();
save["node"] = "oldPause";
story.Load(save.ToJsonString());
story.Advance();
Record("delay:" + story.RemainingMs);
if (story.Tick(story.RemainingMs - 1) || !story.Tick(1)) throw new Exception("Early or late delay");
for (int i = 0; i < 12 && !story.Ended; i++) {
    Record($"{story.Scene}/{story.Node}:{story.Speaker}:{story.Dialogue}");
    if (story.Dialogue == "first") {
        string scriptSave = story.Save();
        trace[trace.Count - 1]!["pending"] = JsonNode.Parse(scriptSave)!["commands"]!.DeepClone();
        story.Load(scriptSave);
    }
    story.Advance();
}
if (!story.Ended) throw new Exception("No terminal action");
Record(story.ReturnToMenu ? "title" : "end");
Console.WriteLine("TRACE " + trace.ToJsonString());
