internal sealed partial class Game
{
    // Only the current playthrough is visible. Loading a slot starts a fresh list
    // and records the restored line without re-running the script that produced it.
    sealed record HistoryLine(string Speaker, string Text, string? Avatar, uint Color,string[] Voices)
    {
        public float Height;
    }

    readonly List<HistoryLine> history = new();
    const float HistoryWidth = 1600*Unit;
    float PortraitWidth => Math.Clamp(theme.Style("portrait").Width??200*Unit,16,112);
    float PortraitHeight => Math.Clamp(theme.Style("portrait").Height??200*Unit,16,112);
    float BylineHeight => Math.Max(18,(theme.Style("byline").Font??35*Unit)*1.3f);
    // Share any remaining pixels between complete rows. A short history should
    // not start with just the last speaker label of the preceding row.
    float HistoryRow
    {
        get
        {
            float min=Math.Max(theme.Style("entry").Height??300*Unit,PortraitHeight+BylineHeight+8);
            return min>Viewport ? min : Viewport/Math.Max(1,MathF.Floor(Viewport/min));
        }
    }
    float HistoryFont => theme.Style("entry").Font??50*Unit;
    const float HistoryTop = 202, Viewport = 681*Unit;
    float historyScroll, historyScale;
    public int HistoryCount => history.Count;

    void ResetHistory()
    {
        history.Clear();
        historyScroll = 0;
    }

    void RememberLine()
    {
        if (!theme.StoryMenu || AtTitle || StageView.Ended || StageView.WaitingDelay ||
            StageView.Choices.Count != 0 || StageView.WaitingInput || string.IsNullOrWhiteSpace(StageView.Dialogue)) return;
        var actor = StageView.SpeakerInfo;
        string? avatar = actor?.Avatar;
        if (avatar == null || !avatar.StartsWith("Assets/Characters/",StringComparison.OrdinalIgnoreCase) ||
            !avatar.EndsWith(".png",StringComparison.OrdinalIgnoreCase) || avatar.IndexOfAny(['\\',':','\0']) >= 0 ||
            avatar.Split('/').Any(p => p.Length == 0 || p.EndsWith('.') || p.EndsWith(' '))) avatar = null;
        else
        {
            avatar = Path.Combine(Folder,avatar);
            if (!Story.Exists(avatar)) avatar = null;
        }
        uint color = Tint.Parse(actor?.Color)?.Rgb ?? 0x3c3c3c;
        if (history.Count == 200) history.RemoveAt(0);
        history.Add(new HistoryLine(StageView.Speaker,StageView.Dialogue,avatar,color,StageView.DialogueVoices().ToArray()));
        historyScroll = 0;
    }

    public void ScrollHistory(int rows)
        => historyScroll = Math.Max(0,historyScroll + rows*HistoryRow);

    // Use the existing rectangular D2D clip stack to follow the inside of the
    // seven-sided portrait frame. Its brass edge covers the ends of the bands.
    void HistoryPortrait(string file,uint color,float x,float y)
    {
        float ratio = Ratio(file);
        if (!(ratio > 0) || !float.IsFinite(ratio)) return;
        float pw=PortraitWidth, ph=PortraitHeight;
        float w = MathF.Max(pw,ph*ratio), h = MathF.Max(ph,pw/ratio);
        for (int j=2;j<68;j+=2)
        {
            float t=(j+1)/70f;
            float inset=t < .35f ? .28f-(t-.03f)*(.25f/.32f)
                : t < .80f ? .03f+(t-.35f)*(.09f/.45f)
                : .12f+(t-.80f)*(.38f/.17f);
            float left=pw*inset;
            PushClip(x+left,y+j*ph/70,pw-2*left,2*ph/70);
            try
            {
                Box(x,y,pw,ph,color);
                Picture(file,x+(pw-w)/2,y,w,h);
            }
            finally { PopClip(); }
        }
        Skin("log-portrait",x,y,pw,ph);
    }

    const float HistoryIndent = 300*Unit;

    static float HistoryTextWidth(HistoryLine line) =>
        HistoryWidth-HistoryIndent-(line.Voices.Length==0?16:190*Unit);

    void DrawHistoryLine(HistoryLine line,float y,int index)
    {
        const float x=295.5f;
        float mid=y+line.Height/2;
        if (line.Speaker.Length != 0)
        {
            bool portrait = line.Avatar != null;
            if (line.Avatar is string file)
            {
                try { HistoryPortrait(file,line.Color,x+135*Unit-PortraitWidth/2,mid-(PortraitHeight+BylineHeight+2)/2); }
                catch (Exception error) when (error is IOException or InvalidOperationException or InvalidDataException)
                {
                    portrait = false;
                }
            }
            var byline=theme.Style("byline");
            var name=theme.Color("history-speaker",0x040001);
            Label(Elide(line.Speaker,12),x-15*Unit,mid+(portrait?PortraitHeight+2:0)/2-BylineHeight/2,300*Unit,BylineHeight,
                byline.Font??35*Unit,name.Rgb,byline.Bold??false,true,name.Alpha);
        }
        var ink=theme.Color("history-text",0x040001);
        Label(line.Text,x+HistoryIndent,y+10,HistoryTextWidth(line),line.Height-20,HistoryFont,ink.Rgb,
            theme.Style("entry").Bold??false,opacity:ink.Alpha);
        if (line.Voices.Length!=0 && mid>=HistoryTop+22 && mid<=HistoryTop+Viewport-22)
        {
            float left=x+1430*Unit;
            PaperButton("voice-"+index,"",left,mid-50*Unit,100*Unit,100*Unit);
            Box(left+7,mid-6,7,12,0x040001);
            for (int k=0;k<15;k++)
                Box(left+15+k,mid-6-k*.54f,1.1f,12+k*1.08f,0x040001);
        }
        Box(x,y+line.Height-1,HistoryWidth,1,0x140c06,.8f);
    }

    void HistoryEntries()
    {
        const float top=HistoryTop, viewport=Viewport;
        float total=0;
        foreach (var line in history)
        {
            if (line.Height==0 || historyScale!=scale)
            {
                float width=HistoryTextWidth(line);
                float height=graphics.MeasureTextHeight(line.Text,width*scale,MathF.Round(HistoryFont*scale,1),theme.Style("entry").Bold??false);
                line.Height=MathF.Max(HistoryRow,MathF.Ceiling(height/scale)+28);
            }
            total+=line.Height;
        }
        historyScale=scale;
        float overflow=Math.Max(0,total-viewport);
        historyScroll=Math.Clamp(historyScroll,0,overflow);
        float y=top-overflow+historyScroll;
        PushClip(286,top,708,viewport);
        try
        {
            if (history.Count==0) Label("暂无历史记录",286,top,708,viewport,18,0x3d2c1e,true,true);
            for (int i=0;i<history.Count && y<top+viewport;i++)
            {
                var line=history[i];
                if (y+line.Height>top) DrawHistoryLine(line,y,i);
                y+=line.Height;
            }
        }
        finally { PopClip(); }
        if (overflow<=0) return;
        const float track=262;
        float thumb=MathF.Max(24,track*viewport/total);
        float pos=top+viewport-track+(track-thumb)*(1-historyScroll/overflow);
        Box(984,top+viewport-track,7,track,0x5a3d24,.65f);
        Panel(983,pos,9,thumb,new Tint(0xebcaa2),border:new Tint(0x140c06));
    }

    void DrawHistory()
    {
        HangingPanel("记录",1910*Unit,1041*Unit);
        HistoryEntries();
        PaperButton("overlay-close","✓  确认",640-362.5f*Unit,503.25f,725*Unit,100*Unit);
    }
}
