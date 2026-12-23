using Visunovia.Playback;
using Visunovia.Playback.Contracts;
using System.Text.Json.Nodes;

// Exercise the same project.json / .lor loader as the player without a window or clock.
var game = Directory.CreateTempSubdirectory("visunovia-timers-");
int passed = 0;
try
{
    Directory.CreateDirectory(Path.Combine(game.FullName, "Scripts/Main"));
    File.WriteAllText(Path.Combine(game.FullName, "project.json"),
        """{"title":"Timers","entryScene":"start"}""");

    TestChoices();
    TestInput();
    TestDelayAndMenu();
    TestHiddenOptions();
    TestInvalidData();
    TestLegacyGraphs();
    TestConditions();
    TestScriptCommands();
    TestSceneLifetime();
    SaveAliases.Check(game.FullName);
    Console.WriteLine($"{passed} checks passed.");
}
finally
{
    game.Delete(recursive: true);
}

void Check(bool condition, string title)
{
    if (!condition) throw new Exception("FAIL: " + title);
    passed++;
    Console.WriteLine("PASS: " + title);
}

static JsonObject Node(JsonObject graph, string id) =>
    graph["nodes"]!.AsArray().OfType<JsonObject>().Single(n => n["id"]!.ToString() == id);

Story Start(Action<JsonObject, JsonObject>? edit = null)
{
    // Only options 2 and 4 are available. The author's preferred #3 is initially disabled.
    var graph = JsonNode.Parse("""
        {
          "nodes": [
            {"id":"start", "type":"StartNode"},
            {"id":"trust", "type":"LogicNode", "data":{"subType":"setVariable","varName":"trust","value":"1"}},
            {"id":"choice", "type":"ChoiceNode", "data":{
              "optionCount":"4", "timeoutSeconds":"1.25", "defaultOption":"3",
              "choiceText_1":"Closed", "condition_1":"trust >= 5",
              "choiceText_2":"Food", "condition_2":"trust >= 1",
              "choiceText_3":"Locked", "condition_3":"missing",
              "choiceText_4":"Library", "condition_4":"(trust + 2) * 3 == 9 && not trust >= 2"
            }},
            {"id":"food", "type":"DialogueNode", "data":{"text":"Market"}},
            {"id":"library", "type":"DialogueNode", "data":{"text":"Library"}},
            {"id":"input", "type":"InputNode", "data":{"timeoutSeconds":0.5,"prompt":"点击继续"}},
            {"id":"end", "type":"EndNode"}
          ],
          "connections": [
            {"from":{"nodeId":"start","port":"execOut"}, "to":{"nodeId":"trust"}},
            {"from":{"nodeId":"trust","port":"execOut"}, "to":{"nodeId":"choice"}},
            {"from":{"nodeId":"choice","port":"execOut_1"}, "to":{"nodeId":"end"}},
            {"from":{"nodeId":"choice","port":"execOut_2"}, "to":{"nodeId":"food"}},
            {"from":{"nodeId":"choice","port":"execOut_3"}, "to":{"nodeId":"end"}},
            {"from":{"nodeId":"choice","port":"execOut_4"}, "to":{"nodeId":"library"}},
            {"from":{"nodeId":"library","port":"execOut"}, "to":{"nodeId":"input"}},
            {"from":{"nodeId":"food","port":"execOut"}, "to":{"nodeId":"input"}},
            {"from":{"nodeId":"input","port":"execOut"}, "to":{"nodeId":"end"}}
          ]
        }
        """)!.AsObject();
    edit?.Invoke(graph, Node(graph, "choice")["data"]!.AsObject());
    File.WriteAllText(Path.Combine(game.FullName, "Scripts/Main/start.lor"), graph.ToJsonString());
    var story = new Story(game.FullName);
    story.Start();
    return story;
}

void TestSceneLifetime()
{
    var events = new List<string>();
    byte[]? lastRead = null;
    byte[] Read(string path)
    {
        string name = Path.GetFileName(path);
        events.Add("read " + name);
        string json = name switch
        {
            "project.json" => """{"entryScene":"first","cover":""}""",
            "first.lor" => """
                {"nodes":[{"id":"s","type":"StartNode"},{"id":"d","type":"DialogueNode","data":{"text":"Hello"}},
                  {"id":"e","type":"EndNode","data":{"eventType":"jump_to_scene","sceneId":"second"}}],
                  "edges":[{"source":"s","target":"d"},{"source":"d","target":"e"}]}
                """,
            "second.lor" => """
                {"nodes":[{"id":"s","type":"StartNode"},{"id":"c","type":"ChoiceNode","data":{"choiceText_1":"Bye","choiceText_2":"Stay"}}],
                  "edges":[{"source":"s","target":"c"}]}
                """,
            _ => throw new IOException("Unexpected asset " + name)
        };
        return lastRead = System.Text.Encoding.UTF8.GetBytes(json);
    }
    var story = new Story(game.FullName, Read, _ => false);
    story.SceneUnloading = () => events.Add("close " + story.Scene);
    var transitions = new List<(string From, string To, bool Released, string Current, int EventCount)>();
    story.SceneTransition = (from, to, done) => transitions.Add((from, to, done, story.Scene, events.Count));
    Check(story.FindCover() == "" && events.SequenceEqual(["read project.json"]), "title does not open scene graphs");
    story.Start();
    Check(story.Dialogue == "Hello" && events.Last() == "read first.lor" && lastRead!.All(b => b == 0),
        "only the active scene is read and its source buffer is wiped");
    story.Advance();
    Check(events.SequenceEqual(["read project.json","read first.lor","close first","read second.lor"]) &&
        story.Choices.Count == 2, "old scene is released before loading the next graph");
    story.CloseScene();
    Check(transitions.SequenceEqual([("first","second",false,"first",2), ("first","second",true,"",3)]),
        "memory callbacks bracket graph release and exclude startup and return to title");
    Check(events.Last() == "close second" && story.Scene == "" && story.Node == "" && story.Dialogue == "" &&
        story.Choices.Count == 0 && story.Sprites.Count == 0 && story.Background == "", "return to title releases scene state");
}

void TestChoices()
{
    var s = Start();
    Check(s.Choices.Count == 4 && s.DefaultChoice == 1 && s.TimeoutMs == 1250 && s.RemainingMs == 1250,
        "unavailable default falls back to original option #2");
    Check(!s.IsChoiceEnabled(0) && s.IsChoiceEnabled(1) && !s.IsChoiceEnabled(2) && s.IsChoiceEnabled(3)
        && !s.IsChoiceEnabled(-1) && !s.IsChoiceEnabled(4), "visibility and enablement");
    Check(s.StepChoice(-1, 1) == 1 && s.StepChoice(1, 1) == 3 && s.StepChoice(3, 1) == 1
        && s.StepChoice(1, -1) == 3 && s.StepChoice(-1, -1) == 3, "keyboard wraps and skips disabled");
    foreach (int invalid in new[] { 0, 2, 4, -1 }) s.Advance(invalid);
    Check(s.Node == "choice" && !s.Tick(0) && !s.Tick(-20) && s.RemainingMs == 1250,
        "disabled or invalid commands do not progress");
    Check(!s.Tick(500) && s.RemainingMs == 750, "elapsed active time only");
    var save = s.Save();
    s = new Story(game.FullName);
    s.Load(save);
    Check(s.Save() == save && s.RemainingMs == 750 && s.DefaultChoice == 1, "timed save is stable");
    var old = JsonNode.Parse(save)!.AsObject();
    old.Remove("remainingMs");
    s.Load(old.ToJsonString());
    Check(s.RemainingMs == 1250, "pre-timer v1 save receives a fresh deadline");
    s.Load(save);
    Check(!s.Tick(749) && s.Tick(1) && s.Node == "food" && s.TimeoutMs == 0 && !s.Tick(100),
        "correct timeout boundary, fallback and no double advance");
    s.Load(save);
    s.Advance(3);
    Check(s.Node == "library" && !s.Tick(1000), "manual choice overrides a pending default");
    s.Start();
    Check(s.Node == "choice" && s.RemainingMs == 1250, "restart resets the choice timer");
}

void TestInput()
{
    var s = Start();
    s.Advance(1);
    s.Advance();
    Check(s.WaitingInput && s.RemainingMs == 500 && s.Dialogue == "点击继续" && s.StepChoice(-1, 1) == -1,
        "input timer and prompt");
    s.Tick(399);
    var save = s.Save();
    s = new Story(game.FullName);
    s.Load(save);
    Check(s.Save() == save && s.RemainingMs == 101 && s.Tick(101) && s.Ended
        && !s.WaitingInput && s.RemainingMs == 0 && !s.Tick(100), "input resumes and expires once");
    s.Load(save);
    s.Advance();
    Check(s.Ended && !s.Tick(2000), "manual input clears old timer");
    s = Start((graph, choice) =>
    {
        choice["timeoutSeconds"] = 0.001;
        var edge = graph["connections"]!.AsArray().Single(e => e!["from"]!["port"]!.ToString() == "execOut_2");
        edge!["to"]!["nodeId"] = "input";
    });
    Check(s.Tick(3000) && s.WaitingInput && s.RemainingMs == 500,
        "large elapsed delta consumes only the first interaction");
}

void TestDelayAndMenu()
{
    string file = Path.Combine(game.FullName, "Scripts/Main/start.lor");
    File.WriteAllText(file, """
        {"nodes":[
          {"id":"s","type":"StartNode"},
          {"id":"wait","type":"LogicNode","data":{"subType":"delay","duration":"8.037"}},
          {"id":"voice","type":"EventNode","data":{"subType":"playVoice","voicePath":"line.wav"}},
          {"id":"script","type":"CustomEventNode","data":{"vnScript":"VNScripts/Story.vnscript"}},
          {"id":"pause","type":"LogicNode","data":{"subType":"delay","duration":0}},
          {"id":"menu","type":"EndNode","data":{"eventType":"return_to_menu"}}
        ],"edges":[
          {"source":"s","target":"wait"},{"source":"wait","target":"voice"},
          {"source":"voice","target":"script"},{"source":"script","target":"pause"},
          {"source":"pause","target":"menu"}
        ]}
        """);
    var events = new List<string>();
    Story Create() => new(game.FullName) {
        PlayVoice = (path, _) => events.Add(Path.GetFileName(path)),
        CustomEvent = invocation => {
            events.Add(invocation.NodeId);
            return ScriptCommands.ReadHook(JsonNode.Parse("""
                [{"kind":"say","args":["First",""]},{"kind":"setPersistent","args":["unlocked",true]}]
                """)!.AsArray());
        }
    };
    var story = Create();
    story.Start();
    story.Advance();
    Check(story.WaitingDelay && !story.WaitingInput && story.Node == "wait" && story.TimeoutMs == 8037 &&
        !story.Tick(0) && !story.Tick(-1) && !story.Tick(7012) && story.RemainingMs == 1025 && events.Count == 0,
        "delay blocks manual advance, voice and script beyond five seconds");
    string saved = story.Save();
    story = Create();
    story.Load(saved);
    Check(story.WaitingDelay && story.Save() == saved && !story.Tick(1024) && events.Count == 0,
        "saved delay resumes at the exact remaining time without running subsequent nodes");
    Check(story.Tick(1) && !story.WaitingDelay && story.RemainingMs == 0 && story.Dialogue == "First" &&
        events.SequenceEqual(["line.wav", "script"]) && story.ExportPersistent() == "{}" && !story.Tick(1000),
        "voice and script follow expiration once and stop on a scripted line");
    story.Advance();
    Check(story.WaitingDelay && story.RemainingMs == 1000 && story.Node == "pause" &&
        JsonNode.Parse(story.ExportPersistent())!["unlocked"]!.GetValue<bool>(),
        "script tail runs before the next delay and zero duration uses the Core default");
    story.Load(story.Save());
    Check(story.Tick(1000) && story.Ended && story.ReturnToMenu && !story.WaitingDelay &&
        !story.Tick(1) && events.Count == 2, "delay resumes into return_to_menu without replaying a script");
    story.Load(story.Save());
    Check(story.ReturnToMenu, "return_to_menu survives save and load");
    story.Start();
    Check(!story.Ended && !story.ReturnToMenu && story.RemainingMs == 8037, "restart clears the terminal action");
    story.CloseScene();
    Check(!story.WaitingDelay && !story.Tick(9000) && events.Count == 2, "closing a scene cancels its delay");
    var regular = Start();
    regular.Advance(1);
    regular.Advance();
    regular.Advance();
    Check(regular.Ended && !regular.ReturnToMenu, "normal endings stay on the ending screen");
}

void TestHiddenOptions()
{
    var s = Start((_, choice) => { choice["hideUnavailable"] = true; choice["defaultOption"] = 4; });
    Check(s.Choices.SequenceEqual(["Food", "Library"]) && s.DefaultChoice == 1
        && s.ChoiceNumber(0) == 2 && s.ChoiceNumber(1) == 4, "hidden options retain original port identities");
    var save = s.Save();
    Check(s.Tick(9999) && s.Node == "library", "valid non-first timeout default routed by original port");
    s.Load(save);
    s.Advance(0);
    Check(s.Node == "food", "manual choice of first visible row after reload");
    s = Start((_, choice) => choice["hideUnavailable"] = true);
    Check(s.DefaultChoice == 0 && s.Tick(1250) && s.Node == "food", "hidden default falls back to #2");
}

void TestInvalidData()
{
    var originalError = Console.Error;
    using var diagnostics = new StringWriter();
    Story s;
    try
    {
        Console.SetError(diagnostics);
        s = Start((_, choice) =>
        {
            choice["timeoutSeconds"] = -1;
            choice["defaultOption"] = 9;
            choice["condition_1"] = "trust ;= 1";
        });
    }
    finally
    {
        Console.SetError(originalError);
    }
    Check(diagnostics.ToString().Contains("start/choice"), "malformed condition identifies the node");
    Check(!s.IsChoiceEnabled(0) && s.DefaultChoice == 3 && s.TimeoutMs == 0 && !s.Tick(10000),
        "invalid condition isolated, default clamped, negative timer disabled");
    foreach (bool hide in new[] { false, true })
    {
        try
        {
            Start((_, choice) =>
            {
                choice["hideUnavailable"] = hide;
                choice["condition_2"] = "false";
                choice["condition_4"] = "false";
            });
            throw new Exception("Expected all-disabled choice to fail");
        }
        catch (InvalidDataException err)
        {
            Check(err.Message.Contains("No available"), "all disabled fail fast / hide=" + hide);
        }
    }
    try
    {
        Start((_, choice) => choice["optionCount"] = 9);
        throw new Exception("Expected choice count limit");
    }
    catch (InvalidDataException err)
    {
        Check(err.Message.Contains("8"), "choice #9 rejected");
    }
}

void TestLegacyGraphs()
{
    var s = Start((graph, choice) =>
    {
        choice["optionCount"] = 0;
        choice["timeoutSeconds"] = 0;
        Node(graph, "input")["data"]!["timeoutSeconds"] = 0;
    });
    Check(s.Choices.Count == 2 && !s.Tick(100000) && s.RemainingMs == 0, "legacy count and untimed choice");
    s.Advance(1);
    s.Advance();
    Check(s.WaitingInput && !s.Tick(100000) && !s.Save().Contains("remainingMs"), "untimed input save layout");
    s = Start((graph, choice) =>
    {
        Node(graph, "input")["type"] = "WAIT_INPUT";
        Node(graph, "choice")["type"] = "Choice";
        Node(graph, "choice")["properties"] = choice.DeepClone();
        Node(graph, "choice").Remove("data");
        var edges = new JsonArray();
        foreach (var old in graph["connections"]!.AsArray().OfType<JsonObject>())
        {
            string source = old["from"]!["nodeId"]!.ToString();
            string name = source == "input" ? "oldPort" : old["from"]!["port"]!.ToString();
            edges.Add((JsonNode)new JsonObject {
                ["source"] = new JsonObject { ["id"] = source, ["name"] = name },
                ["target"] = old["to"]!["nodeId"]!.ToString()
            });
        }
        graph["edges"] = edges;
        graph.Remove("connections");
    });
    Check(s.Choices.Count == 4 && s.DefaultChoice == 1 && s.Tick(1250) && s.Node == "food",
        "legacy edge and property aliases");
    s.Advance();
    Check(s.WaitingInput && s.Tick(500) && s.Ended, "legacy waitInput type and nonstandard single port");
}

void TestConditions()
{
    string[] expressions = [
        "false == 0", "false == 'false'", "false < 1", "true >= 1", "true && !missing",
        "!gift && missing == null", "'left' != 'right'", "false == ''", "'route-a' == 'route-a'",
        "trust >= 1 and (trust+2)*3==9", "not trust > 1"
    ];
    foreach (var expression in expressions)
    {
        var s = Start((_, choice) => choice["condition_1"] = expression);
        Check(s.IsChoiceEnabled(0), "condition " + expression);
    }
}

void TestScriptCommands()
{
    void Reject(Action action, string title)
    {
        try { action(); }
        catch (InvalidDataException) { Check(true, title); return; }
        throw new Exception("FAIL: " + title);
    }

    var valid = JsonNode.Parse("""
        [
          {"kind":"setVariable","args":["key",null]},
          {"kind":"setPersistent","args":["state",{"items":[1,false,"中文"]}]},
          {"kind":"playSfx","args":["Assets\\Sfx\\提示.WAV",0]},
          {"kind":"playBgm","args":["theme.mp3",0.5,false]},
          {"kind":"playBgm","args":["",1,true]},
          {"kind":"say","args":["下一句",""]}
        ]
        """)!.AsArray();
    var original = valid.ToJsonString();
    ScriptCommands.ReadHook(valid);
    Check(valid.ToJsonString() == original, "SDK command shapes and JSON values preserved");

    foreach (string bad in new[]
    {
        "null", "{}",
        """{"kind":"unknown","args":["text",""]}""",
        """{"kind":"say","args":["text",false]}""",
        """{"kind":"setVariable","args":["name"]}""",
        """{"kind":"setPersistent","args":[" ",null]}""",
        """{"kind":"playSfx","args":["sound.wav","0.5"]}""",
        """{"kind":"playSfx","args":["sound.wav",-0.1]}""",
        """{"kind":"playSfx","args":["sound.wav",1e999]}""",
        """{"kind":"playBgm","args":["theme.mp3",1.01,false]}""",
        """{"kind":"playBgm","args":["theme.mp3",0.5,1]}"""
    })
        Reject(() => ScriptCommands.ReadHook(new JsonArray(JsonNode.Parse(bad))), "reject bad script command " + bad);

    foreach (string path in new[]
    {
        @"C:\absolute.wav", @"\\server\file.wav", "/root.wav", @"Assets\..\file.wav",
        "Assets/audio.mp3:stream.wav", "Assets/CON.wav", "Assets/LPT².mp3", "bad./sound.wav", "text.txt"
    })
    {
        var test = valid.DeepClone().AsArray();
        test[2]!["args"]![0] = path;
        Reject(() => ScriptCommands.ReadHook(test), "reject invalid script audio path " + path);
    }

    var batch = new JsonArray();
    for (int i = 0; i < 256; i++) batch.Add(valid[5]!.DeepClone());
    ScriptCommands.ReadHook(batch);
    batch.Add(valid[5]!.DeepClone());
    Reject(() => ScriptCommands.ReadHook(batch), "one hook accepts 256 commands and rejects 257");
    while (batch.Count < 768) batch.Add(valid[5]!.DeepClone());
    ScriptCommands.ReadQueue(batch);
    batch.Add(valid[5]!.DeepClone());
    Reject(() => ScriptCommands.ReadQueue(batch), "three hooks accept 768 commands and reject 769");

    var story = Start((graph, _) =>
    {
        var node = Node(graph, "food");
        node["type"] = "CustomEventNode";
        node["data"] = new JsonObject { ["vnScript"] = "VNScripts/Story.vnscript" };
    });
    IStageView stage = story;
    Check(stage.Choices is IList<string> { IsReadOnly: true } && stage.Sprites is IList<SpriteView> { IsReadOnly: true },
        "stage collections are read-only");
    story.CustomEvent = invocation =>
    {
        var context = invocation.CreateEventData();
        Check(invocation.Reference == "VNScripts/Story.vnscript" && invocation.SceneId == "start" && invocation.NodeId == "food",
            "typed invocation carries only the location and script identity with the variable snapshot");
        context["variables"]!["trust"] = 99;
        Check(invocation.CreateEventData()["variables"]!["trust"]!.ToString() == "1",
            "each hook sequence gets an independent working copy");
        var actions = valid.DeepClone().AsArray();
        actions.Insert(0, JsonNode.Parse("""{"kind":"say","args":["第一句","旁白"]}"""));
        var batch = ScriptCommands.ReadHook(actions);
        actions.Clear();
        batch.ToJson().Clear();
        Check(batch[0] is ScriptCommand.Say { Text: "第一句", Speaker: "旁白" } &&
              batch[3] is ScriptCommand.Audio { Background: false, Gain: 0 } &&
              batch[4] is ScriptCommand.Audio { Background: true, Gain: .5, Loop: false },
              "typed batch survives changes to the input and exported JSON");
        return batch;
    };
    Check(story.Fork().CustomEvent == null, "a save preview cannot invoke scripts");
    story.Advance(1);
    var save = JsonNode.Parse(story.Save())!.AsObject();
    Check(story.Dialogue == "第一句" && JsonNode.DeepEquals(save["commands"], valid),
        "saved script queue includes only the unconsumed tail");
    var restored = new Story(game.FullName);
    restored.Load(save.ToJsonString());
    restored.Advance();
    Check(restored.Dialogue == "下一句" && restored.Speaker == "" &&
        JsonNode.DeepEquals(JsonNode.Parse(restored.ExportPersistent())!["state"], valid[1]!["args"]![1]),
        "valid saved commands resume in order");
    var commands = save["commands"]!.AsArray();
    commands.Add(JsonNode.Parse("""{"kind":"playBgm","args":["../outside.wav",1,true]}"""));
    Reject(() => new Story(game.FullName).Load(save.ToJsonString()), "reject tampered command after a saved say");
    story.Start();
    story.CustomEvent = _ => ScriptCommands.ReadHook(commands);
    var variables = story.ExportVariables();
    var persistent = story.ExportPersistent();
    Reject(() => story.Advance(1), "reject bad command after a live say");
    Check(story.ExportVariables() == variables && story.ExportPersistent() == persistent,
        "bad trailing command prevents earlier variable and persistent changes");
    save["commands"] = new JsonObject();
    Reject(() => new Story(game.FullName).Load(save.ToJsonString()), "reject non-array saved command queue");
    save["commands"] = batch;
    Reject(() => new Story(game.FullName).Load(save.ToJsonString()), "reject oversized saved command queue");
}
