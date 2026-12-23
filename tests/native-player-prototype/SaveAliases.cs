using System.Text.Json.Nodes;
using Visunovia.Playback;

static class SaveAliases
{
    public static void Check(string root)
    {
        string folder = Path.Combine(root, "save-aliases");
        Directory.CreateDirectory(Path.Combine(folder, "Scripts/Main"));
        string project = Path.Combine(folder, "project.json");
        string scene = Path.Combine(folder, "Scripts/Main/start.lor");
        const string graph = """
            {
              "nodes":[
                {"id":"s","type":"StartNode"},
                {"id":"call","type":"LogicNode","data":{"subType":"call","targetLabel":"sub"}},
                {"id":"after","type":"DialogueNode","data":{"text":"after return"}},
                {"id":"end","type":"EndNode"},
                {"id":"label","type":"LabelNode","data":{"labelName":"sub"}},
                {"id":"line","type":"DialogueNode","data":{"text":"in call"}},
                {"id":"return","type":"LogicNode","data":{"subType":"return"}},
                {"id":"instant","type":"LogicNode","data":{"subType":"delay","duration":-1}}
              ],
              "edges":[
                {"source":"s","target":"call"},{"source":"call","target":"after"},
                {"source":"after","target":"end"},{"source":"label","target":"line"},
                {"source":"line","target":"return"}
              ]
            }
            """;
        File.WriteAllText(project, """{"title":"Alias test"}""");
        File.WriteAllText(scene, graph);
        var original = new Story(folder);
        original.Start();
        string save = original.Save();

        File.WriteAllText(scene, graph.Replace("\"line\"", "\"newLine\"").Replace("\"after\"", "\"newAfter\""));
        File.WriteAllText(project, """
            {"title":"Alias test","saveAliases":{
              "start":{"line":"newLine","after":"newAfter","newLine":"end","broken":"missing"},
              "elsewhere":{"other":"newLine"}
            }}
            """);
        var current = new Story(folder);
        current.Load(save);
        string migrated = current.Save();
        if (current.Node != "newLine" || JsonNode.Parse(migrated)!["stack"]![0]!.ToString() != "newAfter")
            throw new Exception("The current and return nodes must both migrate");
        current.Load(migrated);
        if (current.Node != "newLine") throw new Exception("An existing node takes precedence over its alias");
        int released = 0;
        current.SceneUnloading = () => released++;
        foreach (var (point, frame) in new[] { ("other", "after"), ("line", "broken"), ("line", "absent"), ("instant", "after") })
        {
            var bad = JsonNode.Parse(save)!.AsObject();
            bad["node"] = point;
            bad["stack"]![0] = frame;
            Reject(bad);
        }
        var queued = JsonNode.Parse(save)!.AsObject();
        queued["commands"] = JsonNode.Parse("""[{"kind":"say","args":["line",""]}]""");
        Reject(queued);

        void Reject(JsonObject bad)
        {
            try
            {
                current.Load(bad.ToJsonString());
                throw new Exception("Invalid saved position accepted");
            }
            catch (InvalidDataException)
            {
                if (released != 0 || current.Save() != migrated)
                    throw new Exception("A failed migration must leave the current session intact");
            }
        }
        current.Advance();
        if (current.Node != "newAfter" || current.Dialogue != "after return")
            throw new Exception("Returning after load did not use the new node");
        Console.WriteLine("PASS: old saves remap active and return nodes without discarding a live session on failure");
    }
}
