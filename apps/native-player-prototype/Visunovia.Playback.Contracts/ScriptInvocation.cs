using System.Text.Json.Nodes;

namespace Visunovia.Playback.Contracts;

// Neither the bridge nor later callbacks can retain a live view of the story.
public sealed class ScriptInvocation(string reference, string sceneId, string nodeId,
    JsonObject variables, JsonObject persistent, string? uiAction = null)
{
    public string Reference { get; } = reference;
    public string SceneId { get; } = sceneId;
    public string NodeId { get; } = nodeId;
    readonly JsonObject local = variables.DeepClone().AsObject();
    readonly JsonObject saved = persistent.DeepClone().AsObject();

    public JsonObject CreateEventData()
    {
        var snapshot = new JsonObject {
            ["sceneId"] = SceneId, ["nodeId"] = NodeId,
            ["variables"] = local.DeepClone(), ["persistent"] = saved.DeepClone()
        };
        // null preserves the old protocol. An empty string means opted in,
        // with no action since the previous invocation.
        if (uiAction != null)
        {
            snapshot["variables"]!["ui.action"] = uiAction;
            snapshot["uiActionReadOnly"] = true;
        }
        return snapshot;
    }
}

public delegate ScriptCommands ScriptCallback(ScriptInvocation invocation);
