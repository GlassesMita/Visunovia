internal sealed partial class Game
{
    readonly NativeTheme theme;
    IStageView StageView => Story;
    uint Ink => theme.Color("backdrop",0x10141e).Rgb;
    uint Gold => theme.Color("dialogue-accent",0xffcb80).Rgb;
    uint Paper => theme.Color("text",0xfff9ec).Rgb;
    uint Grey => theme.Color("text-muted",0xc4cbd3).Rgb;
    static uint Contrast(uint rgb) =>
        ((rgb>>16)*299 + (rgb>>8&255)*587 + (rgb&255)*114) > 138000 ? 0x10141eu : 0xfff9ecu;
    float ox, oy, scale;
    string cover = "", hovered = "";
    readonly List<(float X,float Y,float W,float H,string Action)> buttons = new();

    void SelectCover() => cover = StageView.FindCover();
    void ReleaseSceneGraphics()
    {
        graphics?.ReleaseSceneAssets();
        ResetSkinScene();
        hovered = "";
        buttons.Clear();
        fadeEnd = shakeEnd = 0;
        fadeMs = 0;
    }
    void Box(float x,float y,float w,float h,uint rgb,float alpha=1,float radius=0)
        => graphics.Rect(ox+x*scale,oy+y*scale,w*scale,h*scale,rgb,alpha,radius*scale);
    void Panel(float x,float y,float w,float h,Tint fill,float radius=0,Tint border=default,float opacity=1)
    {
        Box(x,y,w,h,fill.Rgb,fill.Alpha*opacity,radius);
        if (border.Alpha>0)
            graphics.Outline(ox+x*scale,oy+y*scale,w*scale,h*scale,radius*scale,MathF.Max(1,scale),
                border.Rgb,border.Alpha*opacity);
    }
    void Label(string text,float x,float y,float w,float h,float size,uint? color=null,bool bold=false,bool center=false,
        float opacity=1,bool right=false)
        => graphics.Text(text,ox+x*scale,oy+y*scale,w*scale,h*scale,MathF.Round(size*scale,1),color??Paper,bold,center,opacity,right);
    void Rotate(float degrees=0,float x=0,float y=0) => graphics.Rotate(degrees,ox+x*scale,oy+y*scale);
    bool Skin(string key,float x,float y,float w,float h,float opacity=1,float slice=0,float border=0,uint? tint=null,bool contain=false)
    {
        if (theme.Skin(key) is not string file) return false;
        try
        {
            if (contain)
            {
                float ratio=graphics.AspectRatio(file, skin: true);
                if (float.IsFinite(ratio) && ratio>0)
                {
                    float fitW=Math.Min(w,h*ratio), fitH=Math.Min(h,w/ratio);
                    x+=(w-fitW)/2; y+=(h-fitH)/2; w=fitW; h=fitH;
                }
            }
            graphics.Skin(file,ox+x*scale,oy+y*scale,w*scale,h*scale,opacity,slice,border*scale,tint);
            return true;
        }
        catch (Exception error) when (error is InvalidOperationException or InvalidDataException or IOException)
        {
            theme.Disable(key,error);
            return false;
        }
    }
    void Picture(string file,float x,float y,float w,float h)
        => graphics.Image(file,ox+x*scale,oy+y*scale,w*scale,h*scale);
    float Ratio(string path) => graphics.AspectRatio(path);
    void Button(string id,string text,float x,float y,float w,float h,bool primary=false,float font=17)
    {
        if (theme.StoryMenu) { BrassButton(id,text,x,y,w,h,primary,font); return; }
        buttons.Add((x,y,w,h,id));
        bool active=hovered==id || (primary && hovered=="");
        bool title=!SlotsOpen && (AtTitle || StageView.Ended);
        bool hud=!SlotsOpen && !title && id is "save" or "load" or "menu";
        uint accent=title ? theme.Palette("accent",Gold) : Gold;
        uint paper=title ? theme.Palette("text",Paper) : Paper;
        var fill=active ? new Tint(accent) : new Tint(title ? theme.Palette("background",0x171e2b) : 0x171e2b,.93f);
        Tint ink=new(active ? Contrast(accent) : paper);
        Tint border=default;
        if (hud)
        {
            if (!active) { fill=theme.Color("hud-bg",fill.Rgb,fill.Alpha); ink=theme.Color("hud-text",paper); }
        }
        else if (!title)
        {
            var normal=theme.Color("choice-bg",0x171e2b,.93f);
            fill=active ? theme.Color("choice-hover",accent) : normal;
            border=theme.Color("choice-border",0,0);
            ink=theme.Color("choice-text",active?Contrast(fill.Rgb):paper);
            if (active && fill.Alpha<1) Panel(x,y,w,h,normal,theme.Radius??5);
        }
        Panel(x,y,w,h,fill,theme.Radius??5,border);
        if (!hud)
            Skin(active && theme.Has("popup-hover") ? "popup-hover" : "popup-btn",x-2,y-2,w+4,h+4,1,34,13);
        Label(Elide(text,Math.Max(5,(int)((w-12)/font*1.8f))),x+6,y+1,w-12,h-2,font,ink.Rgb,true,true,ink.Alpha);
    }
    string Target(int x,int y)
    {
        float px=(x-ox)/scale, py=(y-oy)/scale;
        foreach (var b in buttons)
            if (px>=b.X && px<b.X+b.W && py>=b.Y && py<b.Y+b.H) return b.Action;
        return "";
    }
    public bool Hover(int x,int y)
    {
        bool stripChanged=HoverStrip((x-ox)/scale,(y-oy)/scale);
        var next=Target(x,y);
        if (next==hovered) return stripChanged;
        hovered=next;
        if (next.StartsWith("slot-") && int.TryParse(next.AsSpan(5), out int slot)) selectedSlot=slot;
        else if (int.TryParse(next, out int choice)) selected=choice;
        return true;
    }
    public void Click(int x,int y)
    {
        if (x<ox || y<oy || x>=ox+1280*scale || y>=oy+720*scale) return;
        if (buttons.Count == 0) Draw();
        var action=Target(x,y);
        if (SlotsOpen)
        {
            if (action == "back") SlotKey(27);
            else if (ConfirmingOverwrite)
            {
                if (action == "confirm") SlotKey(13);
            }
            else if (action == "save") OpenSlots(SlotMode.Save);
            else if (action == "load") OpenSlots(SlotMode.Load);
            else if (action.StartsWith("slot-") && int.TryParse(action.AsSpan(5), out int slot)) ChooseSlot(slot);
            return;
        }
        if (theme.StoryMenu && HandleControl(action)) return;
        switch (action)
        {
            case "start": Enter(false); break;
            case "save": OpenSlots(SlotMode.Save); break;
            case "load": OpenSlots(SlotMode.Load); break;
            case "menu": ReturnToTitle(); break;
            case "quit": Window.Quit(); break;
            case "next": ManualAdvance(); break;
            default:
                if (int.TryParse(action,out var index)) Next(index);
                else if (!AtTitle && !StageView.Ended && StageView.Choices.Count==0) ManualAdvance();
                break;
        }
    }

    void Backdrop(string file,float x=0)
    {
        if (file=="") return;
        Picture(file,x,0,1280,720);
    }
    void TitlePage(bool end)
    {
        if (theme.StoryMenu) { StoryTitle(end); return; }
        Backdrop(end ? StageView.Background : cover);
        uint bg=theme.Palette("background",0x060c17), paper=theme.Palette("text",Paper), accent=theme.Palette("accent",Gold);
        string align=theme.Text("title","align","left");
        bool center=align=="center", right=align=="right";
        float dy=theme.Text("title","position") switch { "top"=>-118, "bottom"=>114, _=>0 };
        Box(0,0,1280,720,bg,center?.66f:.28f);
        if (!center)
            for (int i=0;i<80;i++)
                Box((right?79-i:i)*16,0,16.25f,720,bg,.81f*MathF.Max(0,1-i/65f));
        Skin("logo",right?115:856,133,315,362,.32f);
        float x=102;
        string heading=end?theme.Text("ending","heading","故事完结"):theme.Text("title","heading",StageView.Title);
        string subtitle=end?StageView.Title:theme.Text("title","subtitle");
        if (!theme.HasLayout)
        {
            Box(x,95,24,3,accent);
            Label("V I S U N O V I A",x+37,81,300,30,14,accent,true);
        }
        Label(Elide(heading,56),x,188+dy,1076,138,heading.Length>16?40:64,paper,true,center,1,right);
        Box(center?604:right?1106:x,336+dy,72,3,accent);
        Label(Elide(subtitle,98),x,349+dy,1076,64,20,theme.HasLayout?paper:Grey,false,center,1,right);
        var menu=new List<(string Id,string Label)>();
        if (end)
        {
            menu.Add(("menu",theme.Text("ending","returnLabel","返回标题")));
            menu.Add(("start","重新开始"));
            if (theme.EndingQuit) menu.Add(("quit",theme.Text("ending","quitLabel","退出游戏")));
        }
        else
        {
            menu.Add(("start",theme.ButtonLabel("start","开始游戏")));
            if (theme.Visible("load")) menu.Add(("load",theme.ButtonLabel("load","读取存档")));
            if (theme.Visible("quit")) menu.Add(("quit",theme.ButtonLabel("quit","退出游戏")));
        }
        float y=dy+(subtitle.Length==0?402:444);
        float width=menu.Count*210-14;
        float start=center?(1280-width)/2:right?1178-width:x;
        for (int i=0;i<menu.Count;i++)
            Button(menu[i].Id,menu[i].Label,start+i*210,y,196,56,i==0,19);
        Label("Enter   确认       L   读取存档       F9   快速读取       F11   全屏       Esc   "+(end?"返回":"退出"),
            x,641,1076,32,15,theme.HasLayout?paper:Grey,false,center,1,right);
    }
    static (float X,float Y) SlotOrigin(int slot) =>
        (106 + ((slot-1)%2)*544, 156 + ((slot-1)/2)*149);
    public (int X, int Y) SlotPosition(int slot)
    {
        var (x,y) = SlotOrigin(slot);
        return ((int)(ox+(x+262)*scale), (int)(oy+(y+66)*scale));
    }
    static string Elide(string text, int max)
    {
        if (text.Length <= max) return text;
        if (char.IsHighSurrogate(text[max-1])) max--;
        return text[..max] + "…";
    }
    void Slots()
    {
        buttons.Clear();
        var shade=theme.Color("history-bg",0x080e19,.93f);
        Panel(0,0,1280,720,theme.Color("screen-fill",shade.Rgb,shade.Alpha));
        if (theme.StoryMenu)
        {
            Skin("vignette",0,0,1280,720,1,68,116);
            Skin("log-chain",168,-85,20,172);
            Skin("log-chain",298,-85,20,172);
            Skin("log-title",87,73,294,58);
        }
        Skin("logo",484,178,312,359,.16f);
        bool saving = mode == SlotMode.Save;
        if (!theme.StoryMenu) Box(106,58,30,3,Gold);
        Label(saving ? "保存进度" : "读取进度",theme.StoryMenu?94:104,70,280,62,theme.StoryMenu?24:38,Paper,true,theme.StoryMenu);
        Label(Elide(StageView.Title,19),theme.StoryMenu?404:304,86,theme.StoryMenu?448:495,36,17,Grey);
        if (!AtTitle && !StageView.Ended)
            Button(saving?"load":"save",saving?"切换读取   L":"切换保存   S",864,84,170,44,false,16);
        Button("back","返回   Esc",1046,84,128,44,false,16);
        for (int i=1; i<=SlotCount; i++)
        {
            var info = slots[i-1];
            var (x,y) = SlotOrigin(i);
            var key = "slot-" + i;
            buttons.Add((x,y,524,132,key));
            bool active = hovered==key || (hovered=="" && selectedSlot==i);
            uint slotInk=theme.Color("slot-text",Paper).Rgb;
            uint accent = active ? Gold : info.Used ? slotInk : Grey;
            var fill=theme.Color("choice-bg",active?0x282c34u:0x151e2du);
            Panel(x,y,524,132,theme.Color("slot-fill",fill.Rgb,fill.Alpha),theme.Radius??6,
                active ? new Tint(Gold) : theme.Color("choice-border",0x596579,.53f));
            if (theme.StoryMenu && !active) Skin("popup-panel",x-3,y-3,530,138,.65f,36,14);
            if (active) Skin("popup-hover",x,y,524,132,.6f,34,16);
            Box(x+22,y+21,52,37,active?Gold:theme.Color("name",0x303c4f).Rgb,1,theme.Radius??4);
            Label(i.ToString("00"),x+22,y+21,52,37,18,active?Contrast(Gold):Paper,true,true);
            Label(i==1?"快速存档":"手动存档",x+87,y+21,118,37,16,accent,true);
            if (info.Used)
            {
                Label(info.Date,x+322,y+21,184,37,15,Grey,false,true);
                Label(Elide(info.Scene,29),x+22,y+63,480,25,16,info.Readable?slotInk:0xff9c90,true);
                Label(Elide(info.Text,30),x+22,y+89,480,26,15,Grey);
            }
            else Label(saving?"保存至此位置":"暂无存档",x+22,y+69,476,35,17,Grey);
        }
        Box(106,610,1068,1,theme.Color("dialogue-border",0x485162).Rgb,.74f);
        Label("1 – 6   选择槽位       方向键   移动       Enter   确认       Esc   返回",106,623,730,38,16,Grey);
        Label("01 为 F5 / F9 快速存读档位",907,623,316,38,15,Gold);
        if (!ConfirmingOverwrite) return;

        buttons.Clear();
        Box(0,0,1280,720,Ink,.74f);
        if (!theme.StoryMenu) Box(369,222,542,275,0x222d3f,1,8);
        Panel(370,223,540,273,theme.Color("dialogue-bg",0x121b2a),theme.Radius??7);
        Skin("popup-panel",369,222,542,275,1,36,24);
        Label($"覆盖存档 {selectedSlot:00}？",411,250,455,47,26,Paper,true);
        Label("此位置的旧进度将被替换。",411,305,450,32,17,Grey);
        var old = slots[selectedSlot-1];
        Label(old.Date+"    "+Elide(old.Scene,15),411,342,455,32,16,Gold);
        Button("back","取消   Esc",411,406,214,51,false,17);
        Button("confirm","确认覆盖   Enter",642,406,226,51,true,17);
    }
    void Countdown()
    {
        if (StageView.WaitingDelay || StageView.TimeoutMs <= 0) return;
        float progress = Math.Clamp((float)StageView.RemainingMs/StageView.TimeoutMs,0f,1f);
        uint color = progress <= .25f ? 0xff9781 : Gold;
        Box(411,86,458,47,Ink,.92f,5);
        string timeout = StageView.WaitingInput ? "自动继续" : "自动选择 " + StageView.ChoiceNumber(StageView.DefaultChoice);
        Label(timeout,430,86,139,47,15,Paper,true);
        Box(568,107,197,5,theme.Color("name",0x445164).Rgb,1,2);
        Box(568,107,197*progress,5,color,1,2);
        Label($"{Math.Ceiling(StageView.RemainingMs/100d)/10:0.0} s",769,86,83,47,16,color,true,true);
    }

    void Hud()
    {
        var bg=theme.Color("hud-bg",Ink,.83f);
        var fg=theme.Color("hud-text",Paper);
        if (StageView.Location.Length!=0)
        {
            float size=MathF.Min(665,56+StageView.Location.Length*18);
            if (theme.Has("location")) LocationPlaque();
            else
            {
                Panel(34,26,size,42,bg,theme.Radius??4);
                Box(48,40,3,14,Gold);
                Label(StageView.Location,64,26,size-32,42,16,fg.Rgb,opacity:fg.Alpha);
            }
        }
        if (theme.StoryMenu) { DrawStrip(); return; }
        bool icon=theme.Has("btn-menu");
        Skin("menu-bar",914,26,366,38);
        Skin("menu-deco",841,15,102,58);
        Button("save","存档  S",935,26,96,36,false,14);
        Button("load","读档  L",1040,26,96,36,false,14);
        if (icon && Skin(hovered=="menu" && theme.Has("btn-menu-on")?"btn-menu-on":"btn-menu",1174,10,68,66))
        {
            buttons.Add((1136,10,106,66,"menu"));
            Label("标题",1136,26,46,36,14,fg.Rgb,true,true);
        }
        else Button("menu","标题",1145,26,91,36,false,14);
    }

    void Dialogue()
    {
        string text=StageView.Dialogue;
        string speaker=StageView.Speaker.Length==0?"旁白":StageView.Speaker;
        var actor=StageView.SpeakerInfo;
        var actorColor=Tint.Parse(actor?.Color);
        var name=actorColor ?? theme.Color("name",Gold);
        var ink=theme.Color("text",Paper);
        var next=theme.Color("advance-icon",Gold);
        var accent=theme.Color("dialogue-accent",Gold);
        var fill=theme.Color("dialogue-bg",0x0a101c,.92f);
        var border=theme.Color("dialogue-border",0,0);
        // The web stage applies dialogue opacity to the backdrop, leaving text legible.
        bool skinned=theme.Has("dialogue");
        bool tag=theme.Has("name-tag");
        float tx=tag ? 252 : 114, tw=tag ? 770 : 1046;
        float font=theme.FontSize is float px ? Math.Clamp(px*1.33f,14,42) : text.Length>85?22:24;
        // Grow the dialogue region upward to keep longer localized lines clear of the prompt.
        int lines=0;
        foreach (string part in text.Split('\n')) lines+=Math.Max(1,(int)Math.Ceiling(part.Length*font/tw));
        float th=Math.Clamp(lines*font*1.55f,skinned?72:80,344);
        float top=(skinned?605:589)-th;
        if (!skinned || !Skin("dialogue",108,top,1100,720-top,theme.Opacity))
            Panel(74,top,1132,685-top,fill with { Alpha=fill.Alpha*theme.Opacity },theme.Radius??7,border);

        if (tag)
        {
            float y=top+30;
            Rotate(-7,72,y+24);
            string affiliation=actor?.Affiliation??"";
            if (affiliation.Length!=0)
            {
                if (!Skin("attribute-tag",55,y-31,152,35)) Box(55,y-31,152,35,Ink);
                Skin("attr-deco-left",21,y-54,49,80);
                Label(Elide(affiliation,10),60,y-31,142,34,14,Paper,true,true);
            }
            Skin("deco-left",-25,y-2,103,58);
            if (!Skin("name-tag",68,y,160,53,name.Alpha,tint:name.Rgb)) Panel(68,y,160,53,name);
            else Skin("name-tag",68,y,160,53,.12f*name.Alpha);
            var fg=theme.Color("name-text",Contrast(name.Rgb));
            Label(Elide(speaker,12),76,y,144,53,speaker.Length>7?15:20,actorColor!=null?Contrast(name.Rgb):fg.Rgb,true,true,fg.Alpha);
            Rotate();
        }
        else
        {
            Box(114,top+26,4,22,accent.Rgb,accent.Alpha);
            if (theme.HasColor("name") || theme.HasColor("name-text"))
            {
                float width=Math.Min(890,32+speaker.Length*20);
                Panel(128,top+15,width,41,name,theme.Radius??4);
                var fg=theme.Color("name-text",Contrast(name.Rgb));
                Label(speaker,134,top+15,width-12,41,19,actorColor!=null?Contrast(name.Rgb):fg.Rgb,true,true,fg.Alpha);
            }
            else Label(speaker,130,top+16,870,40,19,name.Rgb,true,false,name.Alpha);
        }
        float yText=top+(skinned?59:57);
        Label(text,tx,yText,tw,th,font,ink.Rgb,opacity:ink.Alpha);
        if (StageView.WaitingInput) Button("next","确认  Enter",1020,642,145,38,true,16);
        else if (!StageView.WaitingDelay && !Skin("end-icon",1112,609,39,69))
            Label("继续   ›",1048,648,125,30,15,next.Rgb,false,true,next.Alpha);
    }

    void Stage()
    {
        long now=Environment.TickCount64;
        float shake=shakeEnd>now ? 6*MathF.Sin((shakeEnd-now)*.06f) : 0;
        if (theme.Framed) DrawSkinScene(shake);
        else
        {
            Box(0,0,1280,720,Ink);
            Backdrop(StageView.Background,shake);
            foreach (var (path,pos) in StageView.Sprites)
            {
                float center=pos.ToLowerInvariant() switch
                {
                    "left" or "1" => 325, "right" or "3" => 955,
                    "farleft" => 186, "farright" => 1094, _ => 640
                };
                float ratio=Ratio(path), h=MathF.Min(677,640/ratio);
                Picture(path,center-ratio*h/2+shake,720-h,h*ratio,h);
            }
            Skin("vignette",0,0,1280,720,1,68,58);
        }
        if (hidden) return;
        Hud();
        if (StageView.Choices.Count>0 && theme.StoryMenu) DrawStoryChoices();
        else if (StageView.Choices.Count>0)
        {
            Box(0,80,1280,570,Ink,.16f);
            int count=StageView.Choices.Count;
            float step=MathF.Min(76,448f/count);
            for (int i=0;i<count;i++)
            {
                float y=378-count*step/2+i*step;
                var text = StageView.ChoiceNumber(i)+"     "+StageView.Choices[i];
                if (StageView.IsChoiceEnabled(i)) Button(i.ToString(),text,330,y,620,step-10,selected==i,21);
                else
                {
                    Panel(330,y,620,step-10,theme.Color("choice-bg",0x131b26,.82f),theme.Radius??5,opacity:.75f);
                    Label(text+"   ·   暂不可选",342,y,596,step-10,19,Grey,false,true);
                }
            }
        }
        else if (!StageView.WaitingDelay || StageView.Dialogue.Length > 0)
        {
            if (theme.Framed) DrawSkinDialogue();
            else Dialogue();
        }
        Countdown();
        if (!StageView.WaitingDelay && !theme.StoryMenu && (!theme.Has("dialogue") || StageView.Choices.Count>0))
        {
            Panel(0,687,1280,33,theme.Color("hud-bg",0x09101d,.80f));
            var text=theme.Color("hud-text",Grey);
            Label(StageView.Choices.Count>0 ? "数字键选择   ·   ↑ ↓ 切换   ·   Enter 确认" : "点击或按 Enter 继续",78,687,590,33,14,text.Rgb,opacity:text.Alpha);
            Label("F5  快速保存       F9  快速读取       Esc  标题",854,687,405,33,14,text.Rgb,opacity:text.Alpha);
        }
        if (fadeEnd>now && fadeMs>0) Box(0,0,1280,720,0,.94f*Math.Clamp((fadeEnd-now)/fadeMs,0,1));
    }
    public void Draw()
    {
        graphics.Begin(theme.Color("background",Ink).Rgb);
        PushClip(0,0,1280,720);
        buttons.Clear();
        if (SlotsOpen)
        {
            Backdrop(AtTitle ? cover : StageView.Background);
            Slots();
        }
        else if (AtTitle || StageView.Ended) TitlePage(!AtTitle);
        else Stage();
        if (OverlayOpen) DrawOverlay();
        if (Environment.TickCount64<noticeEnd)
        {
            float w = MathF.Max(220,notice.Length*18 + 46);
            Box((1280-w)/2,26,w,43,Ink,.95f,5);
            Label(notice,(1280-w)/2,26,w,43,16,Gold,true,true);
        }
        PopClip();
        graphics.End();
        if (Memory?.AwaitingFrame == true) SampleFrame();
    }
    public void Snapshot(string label)
    {
        Draw();
        graphics.Snapshot(Path.Combine(Saves,label+".bmp"));
    }
    public bool HasButton(string id) => buttons.Any(b=>b.Action==id);
    public (int X, int Y) ButtonPosition(string id)
    {
        var b=buttons.First(b=>b.Action==id);
        return ((int)(ox+(b.X+b.W/2)*scale),(int)(oy+(b.Y+b.H/2)*scale));
    }
}
