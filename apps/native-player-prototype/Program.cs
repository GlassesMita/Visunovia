using System.Runtime.CompilerServices;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        bool restore = args.Length is 3 or 4 && args[0] == "--restore-test";
        bool benchmark = args.Length == 3 && args[0] == "--benchmark";
        string? test = args.Length is 3 or 4 && (args[0] == "--test" || restore || benchmark) ? args[1] : null;
        StreamWriter? trace = null;
        try
        {
#if VISUNOVIA_RECIPIENT_TEST
            if (args is ["--create-test-recipient", var outputPem])
#else
            if (args is ["--create-recipient", var outputPem])
#endif
            {
                DeviceRecipient.ExportRequest(outputPem);
                return 0;
            }
            var root = AppContext.BaseDirectory;
            if (test != null)
            {
                if (test is not ("sample" or "scripted" or "canteen" or "night"))
                    throw new ArgumentException("Invalid test name");
                var output = Path.GetFullPath(args[2]);
                Directory.CreateDirectory(output);
                trace = new StreamWriter(Path.Combine(output, restore ? "restore.log" : "run.log"), false, new UTF8Encoding(false)) { AutoFlush = true };
                Console.SetOut(trace);
                Console.SetError(trace);
                Console.WriteLine($"NativeAOT={!RuntimeFeature.IsDynamicCodeSupported} / {test} / Direct2D + DirectWrite");
                if (RuntimeFeature.IsDynamicCodeSupported) throw new NotSupportedException("Publish the NativeAOT executable before testing");
            }
            var folder = Path.Combine(root, "game");
            var started = Stopwatch.GetTimestamp();
            using var package = OpenGame(root, folder, test == null ? args : args[3..], test != null, out bool cancelled);
            if (cancelled) return 0;
            if (benchmark)
            {
                var output = Path.GetFullPath(args[2]);
                if (!string.Equals(Environment.GetEnvironmentVariable("VISUNOVIA_NATIVE_TEST"), output, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("Missing benchmark approval.");
                MeasureAssets(package, folder, output, Stopwatch.GetElapsedTime(started).TotalMilliseconds);
                return 0;
            }
            var story = package == null ? new Story(folder) : new Story(folder, package.Read, package.Exists, package.OpenStream);
            bool scripted = package?.Scripted == true;
            if (package == null && File.Exists(Path.Combine(folder,"Runtime","VNScript","bundle.json")))
                throw new InvalidDataException("明文模式不允许加载脚本。");
            if (package != null) Console.WriteLine($"VNPN/{package.Version} NativeAOT package opened; scripted={scripted}");
            string host = Path.Combine(root, "Script.Host", "VNScriptHost.exe");
            if (scripted && !File.Exists(host))
                throw new FileNotFoundException("该作品含有 C# 脚本，缺少配套的脚本宿主。");
            // Only the explicit test runner may authorize a scripted fixture in a hidden window.
            if (scripted && test != null &&
                !string.Equals(Environment.GetEnvironmentVariable("VISUNOVIA_NATIVE_TEST"),
                    Path.GetFullPath(args[2]), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Missing test-runner approval for VNScript.");
            string saves = test != null ? Path.GetFullPath(args[2]) : Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Visunovia-Native-Probe",
                package == null ? SaveDirectory(root, story.Title, scripted) : "Game-VNPN-" + package.SaveId);
            Directory.CreateDirectory(saves);
            var memory = test != null && !restore && Environment.GetEnvironmentVariable("VISUNOVIA_NATIVE_MEMORY") == "1"
                ? new SceneMemory() : null;
            using IScriptRuntime? scripts = scripted ? new ScriptRuntime(
                () => test != null || Window.ConfirmScripts(),
                () => ScriptBundle.Read(folder, package!.Read),
                () => {
                    var process = PlayerModules.StartHost(host, package!.HostDigest!);
                    if (memory != null) memory.Host = process.MeasurementHandle;
                    return process;
                }) : null;
            using var game = new Game(story, folder, saves, test != null, scripts) { Memory = memory };
            try { Window.Run(game, test, restore); }
            finally { memory?.Write(saves); }
            return 0;
        }
        catch (Exception e)
        {
            if (test != null || args.FirstOrDefault() is "--create-recipient" or "--create-test-recipient") Console.Error.WriteLine("FAIL " + e);
            else Window.MessageBoxW(0,e.Message,"Visunovia · 运行错误",0x10);
            return 1;
        }
        finally { trace?.Dispose(); }
    }

    static NativePackage? OpenGame(string root, string folder, string[] args, bool testing, out bool cancelled)
    {
        cancelled = false;
        Span<byte> slot = stackalloc byte[NativePackage.BindingSize];
        try
        {
            bool bound = NativePackage.ReadBinding(slot);
            var adjacent = Path.Combine(root, "game.vnpkg");
            string? path = args switch {
                [] when File.Exists(adjacent) => adjacent,
                [] when bound => throw new FileNotFoundException("请将配套的 game.vnpkg 与播放器放在同一目录。"),
                [] when File.Exists(Path.Combine(folder, "project.json")) => null,
                [] when !testing => PackageDialogs.PickPackage(),
                ["--open"] when !testing => PackageDialogs.PickPackage(),
                [string file] when file.EndsWith(".vnpkg", StringComparison.OrdinalIgnoreCase) => Path.GetFullPath(file),
                _ => throw new ArgumentException("请指定一个 .vnpkg 文件，或用 --open 选择游戏包。")
            };
            if (path == null)
            {
                cancelled = bound || args.Length != 0 || !File.Exists(Path.Combine(folder, "project.json"));
                return null;
            }
            var package = NativePackage.Open(path, folder, testing, bound ? slot : default);
            cancelled = package == null;
            return package;
        }
        finally { CryptographicOperations.ZeroMemory(slot); }
    }

    // Test fixtures only. No script execution, rendering, asset names or payloads in the report.
    static void MeasureAssets(NativePackage? package, string folder, string output, double openMs)
    {
        long bytes = 0;
        int entries = 0;
        long allocated = GC.GetAllocatedBytesForCurrentThread();
        var started = Stopwatch.GetTimestamp();
        var files = package == null
            ? Directory.EnumerateFiles(folder, "*", new EnumerationOptions {
                RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = false })
            : package.EntryNames.Select(name => Path.Combine(folder, name));
        string largest = "";
        long length = 0;
        int last = -1;
        Span<byte> boundary = stackalloc byte[2];
        byte[] buffer = new byte[64 * 1024];
        try
        {
            foreach (string name in files)
            {
                using Stream source = package == null ? File.OpenRead(name) : package.OpenStream(name);
                bool record = source.Length > length;
                if (record) { length = source.Length; largest = name; }
                int n;
                while ((n = source.Read(buffer)) > 0)
                {
                    bytes += n;
                    if (!record) continue;
                    last = buffer[n-1];
                    long start = source.Position - n;
                    int split = (int)(NativePackage.BlockSize - start);
                    if (split > 0 && split <= n) boundary[0] = buffer[split-1];
                    if (split >= 0 && split < n) boundary[1] = buffer[split];
                }
                entries++;
            }
        }
        finally { CryptographicOperations.ZeroMemory(buffer); }
        double readMs = Stopwatch.GetElapsedTime(started).TotalMilliseconds;
        allocated = GC.GetAllocatedBytesForCurrentThread() - allocated;
        long blocks = package?.BlocksRead ?? 0, seekBlocks = 0, seekBytes = 0;
        if (package != null && length > 0)
        {
            long decoded = package.DecodedBytes;
            using Stream tail = package.OpenStream(largest);
            tail.Seek(-1, SeekOrigin.End);
            if (package.BlocksRead != blocks || tail.ReadByte() != last)
                throw new InvalidDataException("Tail seek disagrees with sequential read.");
            seekBlocks = package.BlocksRead - blocks;
            seekBytes = package.DecodedBytes - decoded;
            if (seekBlocks != 1 || seekBytes != (length - 1) % NativePackage.BlockSize + 1)
                throw new InvalidDataException("Expected only the final block.");
            if (length > NativePackage.BlockSize)
            {
                tail.Seek(NativePackage.BlockSize - 1, SeekOrigin.Begin);
                Span<byte> crossing = stackalloc byte[2];
                tail.ReadExactly(crossing);
                if (!crossing.SequenceEqual(boundary)) throw new InvalidDataException("Incorrect cross-block read.");
                CryptographicOperations.ZeroMemory(crossing);
                if (package.BlocksRead - blocks != 3) throw new InvalidDataException("Expected two adjacent blocks.");
            }
        }
        CryptographicOperations.ZeroMemory(boundary);
        File.WriteAllText(Path.Combine(output, "bench.json"), new JsonObject {
            ["readAllocated"] = allocated,
            ["openMs"] = openMs, ["readMs"] = readMs, ["bytes"] = bytes, ["entries"] = entries,
            ["blocks"] = blocks, ["largest"] = length, ["seekBlocks"] = seekBlocks, ["seekBytes"] = seekBytes
        }.ToJsonString());
    }

    internal static string SaveDirectory(string root, string title, bool scripted)
    {
        var config = Path.Combine(root, "native.json");
        if (File.Exists(config) && JsonNode.Parse(File.ReadAllText(config))?["saveId"] is JsonNode id)
        {
            if (id is not JsonValue value || !value.TryGetValue<string>(out var text) ||
                text.Length is <1 or >80 || !text.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-'))
                throw new InvalidDataException("native.json 的 saveId 格式无效。");
            return "Game-" + text;
        }
        string safeName = new(title.Where(c => !Path.GetInvalidFileNameChars().Contains(c)).Take(48).ToArray());
        return "Game-" + safeName + (scripted ? "-scripts" : "-plain");
    }
}

internal sealed partial class Game : IDisposable
{
    public Story Story { get; }
    public bool Test { get; }
    public bool Scripted => scripts != null;
    public string Folder { get; }
    public int Invocations { get; private set; }
    public int AudioCount => sound.ValidatedClips;
    public bool AtTitle { get; private set; } = true;
    public string Saves { get; }
    const int SlotCount = 6;
    enum SlotMode { Closed, Save, Load }
    readonly record struct SlotInfo(bool Used, bool Readable, string Scene, string Text, string Date);
    readonly SlotInfo[] slots = new SlotInfo[SlotCount];
    SlotMode mode;
    int selectedSlot = 1;
    public bool SlotsOpen => mode != SlotMode.Closed;
    public bool ConfirmingOverwrite { get; private set; }
    string SlotPath(int slot) => Path.Combine(Saves,$"slot-{slot}.json");
    string ProgressPath => Path.Combine(Saves,"progress.json");
    readonly Sound sound;
    readonly IScriptRuntime? scripts;
    Graphics2D graphics = null!;
    string savedProgress = "{}";
    int selected;
    int width, height;
    long fadeEnd, shakeEnd, noticeEnd;
    float fadeMs;
    string notice = "";
    long lastTick;
    bool focused = true;
    bool Playing => !SlotsOpen && !AtTitle && !Story.Ended && !OverlayOpen && !hidden;
    bool Timing => focused && Playing && Story.RemainingMs > 0;
    public bool Animating => !Test && focused && (Timing || (Playing && (SkinAnimating || ControlsAnimating)) ||
        Math.Max(Math.Max(fadeEnd,shakeEnd),noticeEnd)>Environment.TickCount64);

    public Game(Story story,string folder,string saves,bool test,IScriptRuntime? scripts)
    {
        Story = story;
        theme = new NativeTheme(story,folder);
        Folder = folder;
        Saves = saves;
        this.scripts = scripts;
        Test = test;
        sound = new Sound(test, story.ReadAsset, story.StreamAsset);
        story.SceneUnloading = () =>
        {
            int oldImages = graphics?.SceneAssetCount ?? 0, oldClips = sound.SceneClipCount;
            sound.StopSceneAudio();
            ReleaseSceneGraphics();
            if (Test)
            {
                int images = graphics?.SceneAssetCount ?? 0;
                if (images != 0 || sound.SceneClipCount != 0) throw new InvalidOperationException("Scene still owns resources");
                Console.WriteLine($"Scene resources released {story.Scene} before={oldImages}/{oldClips} images={images} clips={sound.SceneClipCount}");
            }
        };
        if (theme.StoryMenu) ReadPreferences();
        story.PlayAudio = sound.Play;
        story.PlayVoice = sound.PlayVoice;
        story.StopBgm = sound.StopBgm;
        story.Effect = Effect;
        if (scripts != null) story.CustomEvent = invocation =>
        {
            var commands = scripts.Invoke(invocation);
            Invocations++;
            return commands;
        };
        LoadProgress();
    }

    public void Attach(nint handle,int w,int h)
    {
        graphics = new Graphics2D(handle,w,h,Story.ReadAsset,Story.StreamAsset);
        theme.ConfigureFont(graphics);
        Resize(w,h);
        SelectCover();
    }
    public void DetachPresenter() => graphics?.DetachPresenter();
    public void Resize(int w,int h)
    {
        if (w == width && h == height) return;
        width=w; height=h;
        graphics.Resize(w,h);
        scale = Math.Min(width/1280f,height/720f);
        ox = (w-1280*scale)/2;
        oy = (h-720*scale)/2;
    }

    void Effect(string kind,double seconds)
    {
        if (Test) return;
        var ms = (long)Math.Clamp(seconds*1000,0,5000);
        if (kind == "cameraShake") shakeEnd = Environment.TickCount64 + ms;
        else if (kind is "fadeIn" or "fadeOut")
        {
            fadeEnd = Environment.TickCount64 + ms;
            fadeMs = ms;
        }
        Window.Animate();
    }
    void Toast(string message)
    {
        if (Test) { Console.WriteLine("Notice " + message); return; }
        notice=message;
        noticeEnd=Environment.TickCount64+1400;
        Window.Animate();
    }
    static void WriteState(string path,string text)
    {
        var tmp = path + "." + Environment.ProcessId + ".tmp";
        File.WriteAllText(tmp,text);
        File.Move(tmp,path,true);
    }
    public void LoadProgress()
    {
        savedProgress = File.Exists(ProgressPath) ? File.ReadAllText(ProgressPath) : "{}";
        Story.ImportPersistent(savedProgress);
    }
    void Changed(bool restored=false)
    {
        theme.RefreshScriptColors();
        selected = Story.Choices.Count == 0 ? 0 : Story.StepChoice(-1, 1);
        hovered = "";
        buttons.Clear();
        if (theme.Framed) BeginSkinLine(restored || skipping);
        if (theme.StoryMenu)
        {
            RememberLine();
            ResetAdvanceTimer();
            if (Story.Ended || Story.WaitingInput || Story.Choices.Count!=0) StopAdvance();
        }
        ResetClock();
        var data = Story.ExportPersistent();
        if (savedProgress != data)
        {
            WriteState(ProgressPath,data);
            savedProgress=data;
            Console.WriteLine("Persistent " + data);
        }
        if (Test) Console.WriteLine($"Step {Story.Scene}/{Story.Node} {Story.Speaker} {Story.Dialogue.Replace('\n',' ')} Choices={Story.Choices.Count} Characters={Story.Sprites.Count}");
        // Persist the last commands before closing the scene and its script session.
        if (Story.ReturnToMenu) ReturnToTitle();
    }
    void ResetClock()
    {
        lastTick = Environment.TickCount64;
        if (Animating) Window.Animate();
    }
    public void Focus(bool active)
    {
        if (Test) return;
        focused = active;
        ResetClock();
    }
    public void PollClock()
    {
        var now = Environment.TickCount64;
        var elapsed = now - lastTick;
        lastTick = now;
        Tick(elapsed);
    }
    public void Tick(long elapsedMs)
    {
        if (elapsedMs <= 0 || !focused || !Playing) return;
        if (Timing)
        {
            if (Story.Tick(elapsedMs)) Changed();
        }
        else if (theme.StoryMenu) AdvancePlayback(elapsedMs);
    }
    void ResetSession()
    {
        scripts?.Reset();
        sound.StopBgm();
        Story.CloseScene();
        theme.RefreshScriptColors();
        ResetControls();
        ResetHistory();
        shakeEnd=fadeEnd=noticeEnd=0;
    }
    void Enter(bool load, int slot = 1)
    {
        string? data = null;
        if (load)
        {
            if (!File.Exists(SlotPath(slot))) { Toast($"存档 {slot:00} 为空"); return; }
            try
            {
                data = File.ReadAllText(SlotPath(slot));
                // Validate in a separate story before discarding the ongoing playthrough.
                var preview = Story.Fork();
                preview.ImportPersistent(savedProgress);
                preview.Load(data);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                Console.Error.WriteLine("Unreadable save: " + ex.Message);
                Toast($"无法读取存档 {slot:00}，请尝试较早的存档");
                return;
            }
        }
        if (scripts != null && !scripts.Authorize()) return;
        CloseSlots();
        ResetSession();
        LoadProgress();
        AtTitle=false;
        if (data != null)
        {
            Story.Load(data);
            Console.WriteLine($"LOAD {Story.Node} slot={slot}");
            Toast($"已读取存档 {slot:00}");
        }
        else Story.Start();
        Changed(data!=null);
    }
    void Save(int slot = 1)
    {
        if (AtTitle || Story.Ended) return;
        try { WriteState(SlotPath(slot),Story.Save()); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            Console.Error.WriteLine("Save failed: " + ex.Message);
            Toast("保存失败，请检查存储空间和权限");
            return;
        }
        CloseSlots();
        Story.ReportUiAction("save");
        Console.WriteLine($"SAVE {Story.Node} slot={slot}");
        Toast($"进度已保存到 {slot:00}");
    }

    SlotInfo ReadSlot(int slot)
    {
        var path = SlotPath(slot);
        if (!File.Exists(path)) return default;
        string date = "";
        try
        {
            date = File.GetLastWriteTime(path).ToString("yyyy-MM-dd  HH:mm");
            var data = JsonNode.Parse(File.ReadAllText(path)) as JsonObject;
            if (data == null || data["scene"] is not JsonValue value || !value.TryGetValue<string>(out var chapter))
                return new(true, false, "存档无法读取", "", date);
            if (data["title"]?.ToString() != Story.Title || data["version"]?.ToString() != "1")
                return new(true, false, "版本不兼容", "", date);
            var place = data["location"]?.ToString();
            if (!string.IsNullOrEmpty(place)) chapter += "  ·  " + place;
            var line = data["text"]?.ToString()?.ReplaceLineEndings(" ").Trim();
            var speaker = data["speaker"]?.ToString();
            if (string.IsNullOrEmpty(line)) line = "节点 " + data["node"];
            else if (!string.IsNullOrEmpty(speaker)) line = speaker + "　" + line;
            return new(true, true, chapter, line, date);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException)
        {
            return new(true, false, "存档无法读取", "", date);
        }
    }
    void OpenSlots(SlotMode next)
    {
        if (next == SlotMode.Save && (AtTitle || Story.Ended)) return;
        ResetControls();
        mode = next;
        ConfirmingOverwrite = false;
        noticeEnd = 0;
        hovered = "";
        buttons.Clear();
        for (int slot = 1; slot <= SlotCount; slot++) slots[slot - 1] = ReadSlot(slot);
        selectedSlot = 1;
        if (next == SlotMode.Load)
        {
            int index = Array.FindIndex(slots, slot => slot.Readable);
            if (index >= 0) selectedSlot = index + 1;
        }
        ResetClock();
    }
    void CloseSlots()
    {
        ConfirmingOverwrite = false;
        mode = SlotMode.Closed;
        hovered = "";
        buttons.Clear();
        ResetClock();
    }
    void ChooseSlot(int slot)
    {
        if (slot is <1 or >SlotCount || !SlotsOpen || ConfirmingOverwrite) return;
        selectedSlot = slot;
        hovered = "";
        if (mode == SlotMode.Load) Enter(true, slot);
        else if ((slots[slot-1] = ReadSlot(slot)).Used)
        {
            ConfirmingOverwrite = true;
            buttons.Clear();
        }
        else Save(slot);
    }
    void SlotKey(int key)
    {
        hovered = "";
        if (ConfirmingOverwrite)
        {
            if (key == 13) Save(selectedSlot);
            if (key == 27) { ConfirmingOverwrite = false; buttons.Clear(); }
            return;
        }
        switch (key)
        {
            case 27: CloseSlots(); break;
            case 13: case 32: ChooseSlot(selectedSlot); break;
            case >=49 and <=54: ChooseSlot(key - 48); break;
            case 37: case 38: case 39: case 40:
                int step = key switch { 37 => -1, 38 => -2, 39 => 1, _ => 2 };
                selectedSlot = (selectedSlot - 1 + SlotCount + step) % SlotCount + 1;
                break;
            case 'S': OpenSlots(SlotMode.Save); break;
            case 'L': OpenSlots(SlotMode.Load); break;
        }
    }
    void ReturnToTitle()
    {
        ResetSession();
        CloseSlots();
        AtTitle=true;
        selected=0;
        hovered="";
    }
    public void ScriptFailed(ScriptFailureException error)
    {
        Console.Error.WriteLine(error);
        ReturnToTitle();
        Window.ScriptError(error.Message);
    }
    void Next(int choice=0)
    {
        if (AtTitle || Story.Ended || Story.WaitingDelay) return;
        if (Story.Choices.Count>0 && !Story.IsChoiceEnabled(choice)) return;
        Story.Advance(choice);
        Changed();
    }
    public bool Key(int key)
    {
        if (key is >=0x61 and <=0x69) key -= 0x30; // numpad
        if (SlotsOpen) { SlotKey(key); return true; }
        if (theme.StoryMenu && ControlKey(key)) return true;
        if (key==27) { if (AtTitle) return false; ReturnToTitle(); return true; }
        if (key=='S') { OpenSlots(SlotMode.Save); return true; }
        if (key=='L') { OpenSlots(SlotMode.Load); return true; }
        if (key==0x74) { Save(); return true; }
        if (key==0x78) { Enter(true); return true; }
        if (AtTitle || Story.Ended)
        {
            if (key is 13 or 32)
            {
                if (AtTitle) Enter(false);
                else ReturnToTitle();
            }
            return true;
        }
        int count=Story.Choices.Count;
        if (count>0 && key is >=49 and <=57)
        {
            for (int i=0;i<count;i++) if (Story.ChoiceNumber(i)==key-48) { Next(i); break; }
        }
        else if (count>0 && key is 38 or 40)
        {
            selected=Story.StepChoice(selected, key==38 ? -1 : 1);
            hovered="";
        }
        else if (key is 13 or 32 || (count==0 && key==39)) ManualAdvance(selected);
        return true;
    }

    public void Dispose()
    {
        Story.CustomEvent = null;
        Story.SceneUnloading = null;
        Story.SceneTransition = null;
        graphics?.Dispose();
        sound.Dispose();
    }
}
