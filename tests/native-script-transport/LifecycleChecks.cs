using Visunovia.Playback.Contracts;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

// Exercise the real runtime, packaged manifest parser and static host protocol.
internal static class LifecycleChecks
{
    const string Reference = @"VNScripts\probe.vnscript";
    const string Manifest = """
        {"version":1,"rid":"win-x64","backend":"aot","dlls":[],
         "refs":{"VNScripts/probe.vnscript":"probe"},"values":{"probe":{"Intensity":7}}}
        """;
    static readonly string[] First = ["hello", "loadStatic", "setValues", "Awake", "Start", "OnEvent"];

    public static void Run()
    {
        AuthorizationAndHooks();
        foreach (var fault in new[] { "protocol", "rid", "sequence", "duplicate", "missing-aot", "false-aot", "string-aot" })
            RejectHandshake(fault);
        RejectRegistration("missing-script", ["hello", "loadStatic"]);
        RejectRegistration("preset", ["hello", "loadStatic", "setValues"]);
        FailedHook();
        CheckManifest();
    }

    static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception("FAIL " + message);
    }
    static T Expect<T>(Action action) where T : Exception
    {
        try { action(); }
        catch (T expected) { return expected; }
        throw new Exception("Expected " + typeof(T).Name);
    }

    static ScriptInvocation State() => new(Reference, "start", "weather", new(), new());
    static ScriptBundle Packed() => ScriptBundle.Read(AppContext.BaseDirectory, (file, limit) =>
    {
        Check(file == Path.Combine(AppContext.BaseDirectory, "Runtime", "VNScript", "bundle.json"),
            "only the package manifest may be read");
        Check(limit == 1 << 20, "bounded package read");
        return Encoding.UTF8.GetBytes(Manifest);
    });

    static void AuthorizationAndHooks()
    {
        int prompts = 0, reads = 0;
        var hosts = new List<MockHost>();
        using var runtime = new ScriptRuntime(() => ++prompts > 1,
            () => { reads++; return Packed(); },
            () => { var host = new MockHost(); hosts.Add(host); return host; });
        Check(!runtime.Authorize(), "deny approval");
        Expect<InvalidOperationException>(() => runtime.Invoke(State()));
        Check(reads == 0 && hosts.Count == 0, "denial prevents reads and launches");
        Check(runtime.Authorize() && reads == 0 && hosts.Count == 0, "authorization alone is lazy");

        var actions = runtime.Invoke(State());
        var first = hosts.Single();
        Check(first.Calls.SequenceEqual(First), "first invocation order");
        Check(actions is [ScriptCommand.SetValue { Persistent: false }, ScriptCommand.SetValue { Persistent: true }, ScriptCommand.Say],
            "actions returned in hook order");
        Check(first.Events[0]["variables"]!["counter"] == null &&
              first.Events[1]["variables"]!["counter"]!.GetValue<int>() == 7 &&
              first.Events[2]["variables"]!["counter"]!.GetValue<int>() == 7 &&
              first.Events[2]["persistent"]!["ready"]!.GetValue<bool>(), "Awake and Start feed later hooks");
        Check(runtime.Invoke(State()).Count == 1 && first.Calls.SequenceEqual(First.Append("OnEvent")),
            "lifecycle hooks run once per session");
        runtime.Reset();
        Check(first.Disposals == 1 && first.Calls.Last() == "dispose", "orderly reset");
        Check(runtime.Authorize() && prompts == 2 && reads == 1, "normal reset retains approval without eagerly loading");
        runtime.Invoke(State());
        Check(reads == 2 && hosts.Count == 2 && hosts[1].Calls.SequenceEqual(First), "new session gets its own hooks");
        runtime.Dispose();
        Expect<ObjectDisposedException>(() => runtime.Authorize());
        Expect<ObjectDisposedException>(() => runtime.Invoke(State()));
        Console.WriteLine("PASS approval, lazy load, inspector, hook propagation and reset");
    }

    static void RejectHandshake(string fault)
    {
        var host = new MockHost(fault);
        using var runtime = new ScriptRuntime(() => true, Packed, () => host);
        runtime.Authorize();
        var failure = Expect<ScriptFailureException>(() => runtime.Invoke(State()));
        Check(failure.InnerException is InvalidDataException or JsonException, "protocol rejection for " + fault);
        Check(host.Calls.SequenceEqual(["hello"]) && host.Disposals == 1, "abort before static registration for " + fault);
        Expect<InvalidOperationException>(() => runtime.Invoke(State()));
        Console.WriteLine("PASS rejected hello " + fault);
    }

    static void RejectRegistration(string fault, string[] expected)
    {
        var host = new MockHost(fault);
        using var runtime = new ScriptRuntime(() => true, Packed, () => host);
        runtime.Authorize();
        var failure = Expect<ScriptFailureException>(() => runtime.Invoke(State()));
        Check(failure.InnerException is InvalidDataException, "registration failed for " + fault);
        Check(host.Calls.SequenceEqual(expected) && host.Disposals == 1, "abort before any hook for " + fault);
        Console.WriteLine("PASS rejected static registration " + fault);
    }

    static void FailedHook()
    {
        var bad = new MockHost("commands");
        var good = new MockHost();
        int prompts = 0, starts = 0;
        using var runtime = new ScriptRuntime(() => { prompts++; return true; }, Packed, () => ++starts == 1 ? bad : good);
        runtime.Authorize();
        var state = State();
        var failure = Expect<ScriptFailureException>(() => runtime.Invoke(state));
        Check(failure.InnerException is InvalidDataException && state.CreateEventData()["variables"]!.AsObject().Count == 0 && state.CreateEventData()["persistent"]!.AsObject().Count == 0,
            "reject entire malformed command batch");
        Check(bad.Calls.SequenceEqual(First) && bad.Disposals == 1, "abort without retrying a failed hook");
        runtime.Reset();
        Expect<InvalidOperationException>(() => runtime.Invoke(State()));
        Check(starts == 1 && runtime.Authorize() && prompts == 2, "failure revokes prior approval");
        Check(runtime.Invoke(State()).Count == 3 && starts == 2 && good.Calls.SequenceEqual(First),
            "explicit reapproval opens a fresh session");
        Console.WriteLine("PASS atomic validation, no retry and reapproval");
    }

    static void CheckManifest()
    {
        foreach (var invalid in new[] {
            Manifest.Replace("\"backend\":\"aot\",", ""),
            Manifest.Replace("\"aot\"", "\"il\""),
            Manifest.Replace("\"dlls\":[],", ""),
            Manifest.Replace("\"dlls\":[]", "\"dlls\":[\"Probe.dll\"]"),
            Manifest.Replace("\"probe\":{", "\"unregistered\":{"),
            Manifest.Replace("\"win-x64\"", "\"linux-x64\"")
        })
        {
            byte[] buffer = Encoding.UTF8.GetBytes(invalid);
            Expect<InvalidDataException>(() => ScriptBundle.Read(AppContext.BaseDirectory, (path, _) =>
                Path.GetFileName(path) == "bundle.json" ? buffer : throw new Exception("Unexpected package entry")));
            Check(buffer.All(b => b == 0), "manifest discarded after failed validation");
        }
        foreach (int size in new[] { 0, (1 << 20) + 1 })
            Expect<InvalidDataException>(() => ScriptBundle.Read(AppContext.BaseDirectory, (_, _) => new byte[size]));

        using var runtime = new ScriptRuntime(() => true, () => ScriptBundle.Read(AppContext.BaseDirectory, null),
            () => throw new Exception("Unexpected host launch"));
        runtime.Authorize();
        var failure = Expect<ScriptFailureException>(() => runtime.Invoke(State()));
        Check(failure.InnerException is InvalidDataException, "reject loose game before host launch");
        Console.WriteLine("PASS rejected loose games, non-AOT manifests, assemblies and invalid presets");
    }

    sealed class MockHost(string fault = "") : IScriptTransport
    {
        public readonly List<string> Calls = [];
        public readonly List<JsonObject> Events = [];
        public int Disposals;
        public void Dispose() => Disposals++;
        public string Exchange(string request, TimeSpan timeout)
        {
            var envelope = JsonNode.Parse(request)!.AsObject();
            int id = envelope["id"]!.GetValue<int>();
            Check(Disposals == 0 && id == Calls.Count + 1, "sequential, active channel");
            var args = envelope["params"]!.AsObject();
            string method = envelope["method"]!.GetValue<string>();
            string call = method == "invoke" ? args["method"]!.GetValue<string>() : method;
            Calls.Add(call);
            if (call == "hello")
            {
                Check(args.Count == 0, "no data sent during handshake");
                if (fault == "sequence") id++;
                if (fault == "duplicate")
                    return """{"id":1,"id":1,"ok":true,"result":{"protocol":1,"rid":"win-x64","aot":true}}""";
            }
            if (call == "loadStatic")
                Check(args.Count == 0, "static host must not receive script bytes or paths");
            if (call == "setValues")
                Check(args["values"]!["Intensity"]!.GetValue<int>() == 7, "inspector preset");
            if (method == "invoke") Events.Add(args["eventData"]!.AsObject());
            var result = call switch
            {
                "hello" => new JsonObject { ["protocol"] = fault == "protocol" ? 2 : 1,
                    ["rid"] = fault == "rid" ? "win-arm64" : "win-x64", ["runtime"] = "mock" },
                "loadStatic" when fault == "missing-script" => JsonNode.Parse("""{"scripts":[]}"""),
                "loadStatic" => JsonNode.Parse("""{"scripts":[{"id":"probe","hooks":["Awake","Start","OnEvent"]}]}"""),
                "setValues" when fault == "preset" => JsonNode.Parse("""{"errors":[{"code":"UNKNOWN_FIELD"}]}"""),
                "setValues" => JsonNode.Parse("""{"errors":[],"values":{"Intensity":7}}"""),
                "Awake" => JsonNode.Parse("""{"commands":[{"kind":"setVariable","args":["counter",7]}]}"""),
                "Start" => JsonNode.Parse("""{"commands":[{"kind":"setPersistent","args":["ready",true]}]}"""),
                "OnEvent" when fault == "commands" => JsonNode.Parse("""
                    {"commands":[{"kind":"setVariable","args":["partial",true]},{"kind":"unknown","args":["x",0]}]}
                    """),
                "OnEvent" => JsonNode.Parse("""{"commands":[{"kind":"say","args":["对白","测试"]}]}"""),
                "dispose" => new JsonObject(),
                _ => throw new Exception("Unexpected host call " + method)
            };
            if (call == "hello" && fault != "missing-aot")
            {
                result!["aot"] = fault != "false-aot";
                if (fault == "string-aot") result["aot"] = "true";
            }
            return new JsonObject { ["id"] = id, ["ok"] = true, ["result"] = result }.ToJsonString();
        }
    }
}
