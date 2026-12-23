using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using Microsoft.Win32.SafeHandles;

// Only the explicit --test path can install this probe. Sample the current
// player and the exact child launched by this session, never unrelated hosts.
internal sealed class SceneMemory
{
    // Windows x64 PROCESS_MEMORY_COUNTERS_EX. PrivateUsage is commit, not RSS.
    [StructLayout(LayoutKind.Sequential)]
    struct Counters
    {
        public uint Size, PageFaultCount;
        public long PeakWorkingSet, WorkingSet, PeakPagedPool, PagedPool;
        public long PeakNonPagedPool, NonPagedPool, Pagefile, PeakPagefile, PrivateUsage;
    }

    [DllImport("kernel32", SetLastError = true, ExactSpelling = true)]
    static extern int K32GetProcessMemoryInfo(SafeProcessHandle process, ref Counters info, uint size);
    [DllImport("kernel32", SetLastError = true, ExactSpelling = true)]
    static extern int GetProcessHandleCount(SafeProcessHandle process, out uint count);
    [DllImport("user32", ExactSpelling = true)]
    static extern uint GetGuiResources(SafeProcessHandle process, uint flags);
    static readonly SafeProcessHandle self = new(-1, ownsHandle: false);

    static Counters Read(SafeProcessHandle process)
    {
        var c = new Counters { Size = (uint)Marshal.SizeOf<Counters>() };
        if (K32GetProcessMemoryInfo(process, ref c, c.Size) == 0)
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return c;
    }

    readonly record struct Sample(int Id, int Route, string Kind, string From, string To,
        string Phase, long Time, int Images, int Clips, Counters Player, Counters Host,
        long Managed, long Committed, long Alloc, int Gen2, uint Handles, uint Gdi, uint User,
        int Cursors, int Voices, int Formats, long ImageBytes, long ImagePeak, int Decodes,
        long MaxWs, long MaxPrivate);

    readonly long started = Stopwatch.GetTimestamp();
    readonly List<Sample> samples = new(160);
    long maxWs, maxPrivate;
    public SafeProcessHandle? Host { get; set; }
    public int Route { get; set; }
    public bool AwaitingFrame { get; private set; }
    int id;
    string kind = "", from = "", to = "";

    public void Begin(string type, string previous, string next)
    {
        id++;
        kind = type;
        if (type == "enter") maxWs = maxPrivate = 0;
        from = previous;
        to = next;
    }

    public void Observe()
    {
        var c = Read(self);
        maxWs = Math.Max(maxWs, c.WorkingSet);
        maxPrivate = Math.Max(maxPrivate, c.PrivateUsage);
    }

    public void Record(string phase, Graphics2D graphics, Sound sound)
    {
        long time = Stopwatch.GetTimestamp();
        Counters player = Read(self);
        Counters host = Host is { IsClosed: false } handle ? Read(handle) : default;
        if (GetProcessHandleCount(self, out uint handles) == 0)
            throw new Win32Exception(Marshal.GetLastWin32Error());
        samples.Add(new Sample(id, Route, kind, from, to, phase, time, graphics.SceneAssetCount,
            sound.SceneClipCount, player, host, GC.GetTotalMemory(false), GC.GetGCMemoryInfo().TotalCommittedBytes,
            GC.GetTotalAllocatedBytes(false), GC.CollectionCount(2), handles, GetGuiResources(self, 0),
            GetGuiResources(self, 1), AssetComStream.CursorCount, sound.LiveVoices, graphics.FormatCount,
            graphics.SceneBytes, graphics.ScenePeakBytes, graphics.SceneDecodes, maxWs, maxPrivate));
        AwaitingFrame = phase == "unloaded";
    }

    // Serialize only after the test has finished. Don't trim working sets or
    // force collections as either would change normal scene lifetime behaviour.
    public void Write(string output)
    {
        var rows = new JsonArray();
        foreach (var s in samples)
            rows.Add((JsonNode)new JsonObject {
                ["id"] = s.Id, ["route"] = s.Route, ["kind"] = s.Kind, ["from"] = s.From, ["to"] = s.To,
                ["phase"] = s.Phase, ["ms"] = Stopwatch.GetElapsedTime(started, s.Time).TotalMilliseconds,
                ["images"] = s.Images, ["clips"] = s.Clips,
                ["managed"] = s.Managed, ["heapCommitted"] = s.Committed, ["alloc"] = s.Alloc, ["gen2"] = s.Gen2,
                ["handles"] = s.Handles, ["gdi"] = s.Gdi, ["user"] = s.User, ["cursors"] = s.Cursors,
                ["voices"] = s.Voices, ["formats"] = s.Formats, ["imageBytes"] = s.ImageBytes,
                ["imagePeak"] = s.ImagePeak, ["decodes"] = s.Decodes, ["maxWs"] = s.MaxWs, ["maxPrivate"] = s.MaxPrivate,
                ["playerWs"] = s.Player.WorkingSet, ["playerPrivate"] = s.Player.PrivateUsage,
                ["hostWs"] = s.Host.WorkingSet, ["hostPrivate"] = s.Host.PrivateUsage
            });
        File.WriteAllText(Path.Combine(output, "memory.json"), rows.ToJsonString());
    }
}

internal sealed partial class Game
{
    internal SceneMemory? Memory { get; init; }

    public void BeginMeasurements()
    {
        if (Memory == null) return;
        Story.SceneTransition = (previous, next, released) => {
            if (released) MemoryUnloaded();
            else MemoryBefore("scene", next);
        };
        MemoryPoint("initial");
    }

    void Measure(string phase) => Memory?.Record(phase, graphics, sound);

    internal void ObservePlayerMemory() => Memory?.Observe();

    // Control observations only after every normal title cycle has completed.
    internal void FinishMeasurements()
    {
        MemoryPoint("final");
        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();
        MemoryPoint("diagnosticGc");
        graphics.RecreateTestTarget();
        Draw();
        MemoryPoint("diagnosticTarget");
    }

    public void MemoryPoint(string kind)
    {
        Memory?.Begin(kind, Story.Scene, "");
        Measure("current");
    }

    public void MemoryBefore(string kind, string target)
    {
        Memory?.Begin(kind, Story.Scene, target);
        Measure("before");
    }

    public void MemoryUnloaded() => Measure("unloaded");

    void SampleFrame()
    {
        Measure("frame");
        Thread.Sleep(250); // Keep this first frame on screen without advancing the test.
        Measure("after250ms");
    }
}
