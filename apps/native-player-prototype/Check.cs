internal sealed partial class Game
{
    // Normal snapshots use settled frames. Exercise DirectWrite's reveal path
    // separately so partial words and the first advance can be checked too.
    public void PreviewTyping()
    {
        letterStarts=System.Globalization.StringInfo.ParseCombiningCharacters(Story.Dialogue);
        Snapshot("typing");
    }
}

// Integration checks run through the real Win32 message procedure. No substitute scene runner.
internal static class Check
{
    static void Require(bool condition,string context)
    {
        if (!condition) throw new InvalidOperationException("Check failed: " + context);
    }
    public static void Run(Game g, string mode)
    {
        var s = g.Story;
        Require((mode is "night" or "scripted")==g.Scripted, "script deployment");
        Console.WriteLine($"Game {s.Title} scripted={g.Scripted}");
        int total=0, rounds=mode switch { "night"=>3, "canteen"=>4, _=>2 };
        bool actors=false;
        var seen = new HashSet<string>();
        g.BeginMeasurements();
        if (g.Memory != null && mode == "night" &&
            Environment.GetEnvironmentVariable("VISUNOVIA_NATIVE_TITLE_CYCLES") is string repeats)
        {
            Require(int.TryParse(repeats, out int cycles) && cycles is >= 1 and <= 100, "title cycle limit");
            TitleCycles(g, cycles);
            return;
        }
        g.Snapshot("title");
        if (g.EnhancedMenu && g.HasButton("about"))
        {
            var about=g.ButtonPosition("about");
            Window.Click(about.X,about.Y);
            Require(g.AtTitle && g.OverlayOpen,"about opened on title");
            g.Snapshot("about");
            Window.Key(27);
            g.Draw();
            Require(g.AtTitle && !g.OverlayOpen,"return from about");
        }
        for (int route=0;route<rounds;route++)
        {
            if (route>0 && !g.AtTitle)
            {
                g.MemoryBefore("end", "");
                Window.Key(13);
                Require(g.AtTitle,"end -> title");
                g.MemoryUnloaded();
                g.Draw();
            }
            if (g.Memory != null) g.Memory.Route = route + 1;
            if (route==0)
            {
                var click=g.ButtonPosition("start");
                Window.Click(click.X,click.Y);
            }
            else Window.Key(13);
            Require(!g.AtTitle,"start from menu");
            int steps=0, selections=0;
            var visited = new HashSet<string>();
            bool scriptLine=false;
            while (!g.AtTitle && !s.Ended)
            {
                Require(++steps<400, "loop guard " + s.Node);
                if (s.WaitingDelay)
                {
                    g.Draw();
                    var before = s.Save();
                    if (!g.AutoPlaying && !g.FastForward)
                    {
                        Window.Key(13);
                        Window.Key('S');
                        Require(g.SlotsOpen, "delay allows saving");
                        g.Tick(s.RemainingMs);
                        Window.Key(27);
                        Require(!g.SlotsOpen && s.Save()==before, "input and save menu cannot consume a delay");
                    }
                    g.Tick(s.RemainingMs);
                    continue;
                }
                visited.Add(s.Node);
                seen.Add(s.Scene);
                bool hasSprites=s.Sprites.Count!=0;
                if (hasSprites) actors=true;
                if (route==0 && steps==1)
                {
                    if (g.EnhancedMenu && s.Choices.Count==0 && !s.WaitingInput && s.Dialogue.Length>1)
                    {
                        var original=s.Save();
                        g.PreviewTyping();
                        Window.Key(13);
                        Require(s.Save()==original,"first advance reveals remaining dialogue");
                    }
                    g.Snapshot("opening");
                }
                else if (hasSprites && !File.Exists(Path.Combine(g.Saves,"dialogue.bmp"))) g.Snapshot("dialogue");
                else if (s.Sprites.Count>=2 && !File.Exists(Path.Combine(g.Saves,"characters.bmp")))
                {
                    g.Snapshot("characters");
                    if (g.EnhancedMenu && s.Choices.Count==0 && !s.WaitingInput) CheckStoryMenu(g);
                }
                else g.Draw();
                if (s.Choices.Count>0)
                {
                    int choice=mode switch {
                        "night" => route==0?0:1,
                        "canteen" => (route>>selections)&1,
                        _ => route
                    };
                    Require(s.Choices.Count==2,"expected two options");
                    if (route==0 && selections==0)
                    {
                        g.Snapshot("choices");
                        CheckSave(g);
                        CheckSlots(g);
                    }
                    if (route==2 && mode=="night") Require(s.Node=="vns-209","persistent unlock");
                    selections++;
                    Window.Key(49+choice);
                }
                else
                {
                    if (s.Node=="d1") Require(s.Dialogue.Contains("本地化"),"sample locale");
                    if (s.Node=="jit_weather")
                    {
                        Require(s.Speaker=="Weather" && s.Dialogue=="7","inspector override + Awake/OnEvent");
                        Require(s.ExportVariables().Contains("\"initial\":7"),"command setVariable");
                        scriptLine=true;
                    }
                    if (mode=="night" && s.Speaker=="夜行记录")
                    {
                        string marker=route<2 ? $"路线进度 {route+1}/2" : "夜班归档完成";
                        Require(s.Dialogue.Contains(marker),"script response: "+marker);
                        scriptLine=true;
                    }
                    if (scriptLine && (s.Node=="jit_weather" || s.Speaker=="夜行记录"))
                    {
                        g.Snapshot("script-"+(route+1));
                        g.MemoryPoint("script");
                        if (route==0) CheckSave(g);
                    }
                    if (s.Node=="d_final")
                    {
                        // Returning directly to the title closes the scene and clears local variables.
                        if (mode is "sample" or "scripted")
                            Require(s.ExportVariables().Contains("\"custom_event_ran\":1"),"custom event");
                        if (route==0) g.Snapshot("sunset");
                    }
                    if (g.EnhancedMenu && mode=="sample" && route==0 && s.Node=="d1")
                    {
                        CheckStoryMenu(g);
                        Window.Key('A');
                        g.Tick(5100);
                        Require(s.Node=="d2" && g.AutoPlaying,"timed automatic advance");
                        Window.Key('A');
                    }
                    else if (g.EnhancedMenu && mode=="sample" && route==0 && s.Node is "d2" or "d_yes")
                    {
                        if (!g.FastForward) { Window.Key('K'); Window.Key(13); }
                        g.Tick(125);
                        Require(s.Choices.Count==0 ? g.FastForward : !g.FastForward,"skip stops at choices");
                    }
                    else Window.Key(13);
                }
            }
            Require(selections==(mode=="canteen"?2:1),"choices visited");
            if (mode=="canteen")
            {
                Require(visited.Contains((route&1)==0?"local-result":"radio-result"),"first branch");
                Require(visited.Contains((route&2)==0?"ticket-end":"number-end"),"last branch");
                Require(seen.SetEquals(["start","platform","signals"]),"three scenes");
            }
            if (mode is "sample" or "scripted")
            {
                Require(visited.Contains(route==0?"d_lib":"d_food") && visited.Contains("d_yes"),"sample branches");
                Require(visited.Contains("input") && visited.Contains("d_final"),"input + next scene");
            }
            if (g.AtTitle)
            {
                Require(s.Scene=="" && s.Node=="" && s.Sprites.Count==0 && s.Background=="" && !s.WaitingDelay,
                    "return_to_menu releases the active scene");
                Console.WriteLine("Returned directly to title");
            }
            if (g.Scripted) Require(scriptLine && g.Invocations==route+1,"exactly one OnEvent per route");
            else Require(g.Invocations==0,"no script calls");
            Console.WriteLine($"Route {route+1}/{rounds} complete ({steps} stops), scene={s.Scene}, node={s.Node}");
            total+=steps;
            g.Draw();
        }
        if(mode=="night") Require(s.ExportPersistent().Contains("\"ximeizhi_archive_opened\":true"),"archive persisted");
        Require(actors,"no character artwork");
        Require(g.AudioCount>0,"no decoded audio");
        g.Snapshot("end");
        if (g.Memory != null && !g.AtTitle)
        {
            g.MemoryBefore("end", "");
            Window.Key(13);
            Require(g.AtTitle,"final end -> title");
            g.MemoryUnloaded();
            g.Draw();
        }
        Console.WriteLine($"PASS {mode} routes={rounds} stops={total} scenes={seen.Count} AOT={g.Invocations} audio={g.AudioCount}");
    }

    static void TitleCycles(Game g, int cycles)
    {
        g.Draw();
        g.MemoryPoint("ready");
        int expected = 0;
        for (int i = 1; i <= cycles; i++)
        {
            g.Memory!.Route = i;
            Require(g.AtTitle, "cycle starts at title");
            g.MemoryPoint("enter");
            Window.Key(13);
            int steps = 0, choices = 0;
            while (!g.AtTitle && !g.Story.Ended && ++steps <= 180)
            {
                g.Draw();
                g.ObservePlayerMemory();
                if (g.Story.WaitingDelay) { g.Tick(g.Story.RemainingMs); continue; }
                if (g.Story.Speaker == "夜行记录") break;
                if (g.Story.Choices.Count > 0)
                {
                    Require(g.Story.Node == "vns-34", "unexpected route selection");
                    choices++;
                    Window.Key(49);
                }
                else Window.Key(13);
            }
            Require(choices == 1 && g.Story.Node == "vns-213" && g.Story.Dialogue.Contains("路线进度 1/2") &&
                g.Invocations == i && (expected == 0 || steps == expected), "same night route and script event");
            expected = steps;
            g.MemoryBefore("cycle", "");
            Window.Key(27);
            Require(g.AtTitle && g.Story.Scene == "", "cycle returned to title");
            g.MemoryUnloaded();
            g.Draw();
            Console.WriteLine($"Title cycle {i}/{cycles} steps={steps} AOT={g.Invocations}");
        }
        Require(g.AudioCount > 0, "cycle playback");
        g.FinishMeasurements();
        Console.WriteLine($"PASS title-cycles night cycles={cycles} AOT={g.Invocations}");
    }

    public static void Restore(Game g, string mode)
    {
        string saved=File.ReadAllText(Path.Combine(g.Saves,"slot-1.json"));
        Window.Key(0x78);
        Require(!g.AtTitle && g.Story.Save()==saved && g.Invocations==0,"restore after process restart");
        if (mode=="night")
        {
            Require(g.Story.ExportPersistent().Contains("\"ximeizhi_archive_opened\":true"),"newer permanent progress lost");
            Require(g.Story.Dialogue.Contains("路线进度 1/2"),"first receipt not restored");
        }
        if (mode=="scripted") Require(g.Story.Dialogue=="7","weather output not restored");
        if (!g.Scripted) Require(g.Story.Choices.Count==2,"choice not restored");
        g.Snapshot("restored");
        Window.Key(13);
        g.Draw();
        Require(g.Invocations==0,"script called again on resume");
        Console.WriteLine("PASS restart " + mode);
    }

    static void CheckStoryMenu(Game g)
    {
        var before=g.Story.Save();
        int calls=g.Invocations, entries=g.HistoryCount;
        void Click(string id)
        {
            g.Draw();
            var (x,y)=g.ButtonPosition(id);
            Window.Click(x,y);
        }
        var badge=g.ButtonPosition("strip");
        Window.MoveMouse(badge.X,badge.Y);
        g.Draw();
        Require(g.HasButton("log"),"hover opens quick menu");
        Window.LeaveMouse();
        g.Draw();
        Require(!g.HasButton("log"),"leaving client area folds quick menu");
        Click("strip");
        Window.LeaveMouse();
        g.Snapshot("quick-menu");
        Require(g.HasButton("log"),"click pins quick menu");
        Click("strip");
        Window.MoveMouse(badge.X+1,badge.Y);
        g.Draw();
        Require(!g.HasButton("log"),"manual close stays folded");
        Window.LeaveMouse();
        Click("strip");
        Click("log");
        Require(g.OverlayOpen && entries>0,"history opened");
        g.Snapshot("history");
        if (g.Story.DialogueVoices().Any())
        {
            int played=g.AudioCount;
            Click("voice-"+(entries-1));
            Require(g.AudioCount>played,"history voice replay");
        }
        Window.Key(38);
        g.Snapshot("history-scroll");
        Click("overlay-close");
        Click("strip");
        Click("settings");
        Require(g.OverlayOpen,"settings opened");
        Click("music-");
        g.Snapshot("settings");
        Window.Key(27);
        Click("strip");
        Click("settings");
        Click("apply");
        Require(File.Exists(Path.Combine(g.Saves,"preferences.json")),"confirm settings");
        Click("strip");
        Click("hide");
        Require(g.UiHidden,"hide UI");
        g.Snapshot("hidden");
        Window.Click(560,420);
        Click("strip");
        Click("auto");
        Require(g.AutoPlaying,"autoplay enabled");
        Window.Key(13);
        Require(!g.AutoPlaying,"autoplay cancelled");
        Click("skip");
        g.Snapshot("skip");
        Click("skip-confirm");
        Require(g.FastForward,"skip enabled");
        Window.Key(13);
        Window.Key('M');
        g.Snapshot("game-menu");
        Click("overlay-close");
        Require(!g.UiHidden && !g.OverlayOpen && !g.FastForward && before==g.Story.Save() &&
            entries==g.HistoryCount && calls==g.Invocations,"controls must not advance the story");
        Console.WriteLine($"Theme menu OK history={entries}");
    }

    static void CheckSlots(Game g)
    {
        var saved=g.Story.Save();
        int calls=g.Invocations;
        Window.Key('S');
        Require(g.SlotsOpen,"save menu");
        g.Draw();
        var slot=g.SlotPosition(2);
        Window.Click(slot.X,slot.Y);
        string file=Path.Combine(g.Saves,"slot-2.json");
        Require(!g.SlotsOpen && File.ReadAllText(file)==saved,"click save slot 2");
        Window.Key('S');
        Window.Key('2');
        Require(g.ConfirmingOverwrite,"confirm slot overwrite");
        g.Snapshot("overwrite");
        Window.Key(27);
        Require(g.SlotsOpen && !g.ConfirmingOverwrite,"cancel overwrite");
        Window.Key('2');
        Window.Key(13);
        Require(!g.SlotsOpen && File.ReadAllText(file)==saved,"confirm overwrite");
        Window.Key(27);
        Require(g.AtTitle,"load from title");
        Window.Key('L');
        Require(g.SlotsOpen,"load menu");
        g.Snapshot("slots");
        Window.Key('2');
        Require(!g.AtTitle && !g.SlotsOpen && g.Story.Save()==saved && g.Invocations==calls,"slot 2 restore");
        Console.WriteLine("Slots OK " + g.Story.Scene + "/" + g.Story.Node);
    }

    static void CheckSave(Game g)
    {
        var s=g.Story;
        string saved=s.Save();
        int count=g.Invocations;
        Window.Key(0x74);
        g.MemoryBefore("title", "");
        Window.Key(27);
        Require(g.AtTitle,"return to title");
        g.MemoryUnloaded();
        if (g.Memory != null) g.Draw();
        Window.Key(0x78);
        Require(!g.AtTitle && s.Save()==saved && g.Invocations==count,"disk save/restore");
        Console.WriteLine("Restore OK " + s.Scene + "/" + s.Node);
    }
}
