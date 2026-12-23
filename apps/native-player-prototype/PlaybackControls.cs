using System.Text.Json;
using System.Text.Json.Nodes;

internal sealed partial class Game
{
    enum Overlay { None, Menu, History, Settings, Skip, About }
    Overlay overlay;
    public bool OverlayOpen => overlay!=Overlay.None;
    public bool EnhancedMenu => theme.StoryMenu;
    public bool UiHidden => hidden;
    public bool AutoPlaying => automatic;
    public bool FastForward => skipping;
    bool hidden, automatic, skipping;
    long advanceLeft;
    int masterLevel=100, musicLevel=100, effectsLevel=100, voiceLevel=100, autoDelay=2000;
    (int Master,int Music,int Effects,int Voice,int Text,int Delay) previousSettings;
    void ApplyLevels() => sound.SetLevels(masterLevel,musicLevel,effectsLevel,voiceLevel);
    string PreferencesPath => Path.Combine(Saves,"preferences.json");

    void ReadPreferences()
    {
        if (!File.Exists(PreferencesPath)) return;
        try
        {
            var prefs=JsonNode.Parse(File.ReadAllText(PreferencesPath)) as JsonObject;
            int Read(string name,int fallback,int min,int max) =>
                prefs?[name] is JsonValue v && v.TryGetValue<int>(out int value) ? Math.Clamp(value,min,max) : fallback;
            masterLevel=Read("master",100,0,100);
            musicLevel=Read("music",100,0,100);
            effectsLevel=Read("effects",100,0,100);
            voiceLevel=Read("voice",100,0,100);
            SkinTextDelay=Read("textDelay",30,0,80);
            autoDelay=Read("autoDelay",2000,500,5000);
            ApplyLevels();
        }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException)
        { Console.Error.WriteLine("Ignored preferences: "+ex.Message); }
    }

    void ChangeSetting(string key,int direction,int? selectedValue=null)
    {
        int Level(int current) => Math.Clamp(selectedValue??current+direction*10,0,100);
        switch (key)
        {
            case "master": masterLevel=Level(masterLevel); break;
            case "music": musicLevel=Level(musicLevel); break;
            case "effects": effectsLevel=Level(effectsLevel); break;
            case "voice": voiceLevel=Level(voiceLevel); break;
            case "text": SkinTextDelay=Math.Clamp(selectedValue??SkinTextDelay+direction*10,0,80); break;
            case "delay": autoDelay=Math.Clamp(selectedValue??autoDelay+direction*500,500,5000); break;
            default: return;
        }
        ApplyLevels();
    }
    void SavePreferences()
    {
        try
        {
            var data=new JsonObject { ["master"]=masterLevel,["music"]=musicLevel,["effects"]=effectsLevel,
                ["voice"]=voiceLevel,["textDelay"]=SkinTextDelay,["autoDelay"]=autoDelay };
            WriteState(PreferencesPath,data.ToJsonString());
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        { Toast("无法保存偏好设置"); }
    }

    void ResetAdvanceTimer() => advanceLeft=skipping?100:autoDelay;
    void StopAdvance(bool manual=false)
    {
        if (manual && (automatic || skipping)) Story.ReportUiAction(automatic ? "auto-off" : "skip-off");
        skipping=automatic=false;
        ResetAdvanceTimer();
    }
    void AdvancePlayback(long elapsed)
    {
        if ((!skipping && !automatic) || Story.Choices.Count!=0 || Story.WaitingInput || TypingSkinText) return;
        advanceLeft-=elapsed;
        if (advanceLeft<=0) Next();
    }
    void ManualAdvance(int choice=0)
    {
        if (skipping || automatic) { StopAdvance(manual:true); return; }
        if (theme.Framed && Story.Choices.Count==0 && RevealSkinText()) return;
        Next(choice);
    }

    void ResetControls()
    {
        overlay=Overlay.None;
        hidden=false;
        StopAdvance();
        ResetStrip();
    }
    void SetOverlay(Overlay next,bool apply=false)
    {
        if (overlay==Overlay.Settings)
        {
            if (apply) SavePreferences();
            else
            {
                (masterLevel,musicLevel,effectsLevel,voiceLevel,SkinTextDelay,autoDelay)=previousSettings;
                ApplyLevels();
            }
        }
        if (next==Overlay.Settings)
            previousSettings=(masterLevel,musicLevel,effectsLevel,voiceLevel,SkinTextDelay,autoDelay);
        if (next!=Overlay.None) StopAdvance();
        if (next==Overlay.History) historyScroll=0;
        if (next==Overlay.History) Story.ReportUiAction("history");
        else if (next==Overlay.Settings) Story.ReportUiAction("settings");
        else if (next==Overlay.Menu) Story.ReportUiAction("menu");
        overlay=next;
        ResetStrip();
        buttons.Clear();
        hovered="";
        ResetClock();
    }
    void SetHidden(bool value)
    {
        hidden=value;
        Story.ReportUiAction(hidden ? "hide" : "show");
        StopAdvance();
        ResetStrip();
        hovered="";
        buttons.Clear();
        ResetClock();
    }
    public void ContextMenu()
    {
        if (!theme.StoryMenu || SlotsOpen) return;
        if (OverlayOpen) SetOverlay(Overlay.None);
        else if (hidden) SetHidden(false);
        else if (Playing) SetOverlay(Overlay.Menu);
    }
    public void Wheel(int delta)
    {
        if (!theme.StoryMenu || SlotsOpen || delta==0) return;
        if (overlay==Overlay.History) ScrollHistory(Math.Sign(delta)*Math.Max(1,Math.Abs(delta)/120));
        else if (Playing && delta>0) SetOverlay(Overlay.History);
    }
    void ToggleAuto()
    {
        if (Story.Choices.Count>0 || Story.WaitingInput) { Toast("请先确认当前选项"); return; }
        automatic=!automatic;
        Story.ReportUiAction(automatic ? "auto" : "auto-off");
        skipping=false;
        ResetAdvanceTimer();
        ResetClock();
    }

    // A popup owns all clicks. A click outside it must not advance the scene.
    bool HandleControl(string action)
    {
        if (hidden) { SetHidden(false); return true; }
        if (OverlayOpen)
        {
            switch (action)
            {
                case "overlay-close": SetOverlay(Overlay.None); break;
                case "apply": SetOverlay(Overlay.None,true); break;
                case "save": OpenSlots(SlotMode.Save); break;
                case "load": OpenSlots(SlotMode.Load); break;
                case "menu": ReturnToTitle(); break;
                case "settings": SetOverlay(Overlay.Settings); break;
                case "log": SetOverlay(Overlay.History); break;
                case "skip-confirm":
                    SetOverlay(Overlay.None);
                    skipping=true;
                    Story.ReportUiAction("skip");
                    RevealSkinText();
                    ResetAdvanceTimer();
                    ResetClock();
                    break;
                default:
                    if (overlay==Overlay.History && action.StartsWith("voice-") &&
                        int.TryParse(action.AsSpan(6),out int index) && (uint)index<history.Count)
                        foreach (string file in history[index].Voices) sound.PlayVoice(file,1);
                    if (overlay==Overlay.Settings && action.Length>1 && action[^1] is '+' or '-')
                        ChangeSetting(action[..^1],action[^1]=='+' ? 1 : -1);
                    else if (overlay==Overlay.Settings && action.IndexOf('=') is int eq && eq>0 &&
                        int.TryParse(action.AsSpan(eq+1),out int level)) ChangeSetting(action[..eq],0,level);
                    break;
            }
            return true;
        }
        switch (action)
        {
            case "strip": ToggleStrip(); break;
            case "strip-space": break;
            case "log": SetOverlay(Overlay.History); break;
            case "settings": SetOverlay(Overlay.Settings); break;
            case "about": SetOverlay(Overlay.About); break;
            case "hide": SetHidden(true); break;
            case "auto": ToggleAuto(); break;
            case "skip":
                if (skipping) StopAdvance(manual:true);
                else if (Story.Choices.Count>0 || Story.WaitingInput) Toast("请先确认当前选项");
                else SetOverlay(Overlay.Skip);
                break;
            default: return false;
        }
        return true;
    }

    bool ControlKey(int key)
    {
        if (hidden) { SetHidden(false); return true; }
        if (OverlayOpen)
        {
            if (key==27 || (overlay==Overlay.History && key=='H')) SetOverlay(Overlay.None);
            else if (key==13) HandleControl(overlay switch {
                Overlay.Skip=>"skip-confirm", Overlay.Settings=>"apply", _=>"overlay-close" });
            else if (overlay==Overlay.History && key is 38 or 40 or 33 or 34)
                ScrollHistory(key switch {38=>1,40=>-1,33=>2,_=>-2});
            return true;
        }
        if (!Playing) return false;
        switch (key)
        {
            case 'M': SetOverlay(Overlay.Menu); return true;
            case 'H': SetOverlay(Overlay.History); return true;
            case 'A': ToggleAuto(); return true;
            case 'K': return HandleControl("skip");
            case 9: SetHidden(true); return true;
            case 27 when automatic || skipping: StopAdvance(manual:true); return true;
            case 27 when stripPinned: ResetStrip(); return true;
            default: return false;
        }
    }
}
