internal sealed partial class Game
{
    const float Unit = StoryUnit;
    void PushClip(float x,float y,float w,float h) =>
        graphics.PushClip(ox+x*scale,oy+y*scale,w*scale,h*scale);
    void PopClip() => graphics.PopClip();

    // The map plaque and clip rotate about the same parent. The clip is also
    // rotated 90 degrees in that local frame, with its top outside the canvas.
    void LocationPlaque()
    {
        if (string.IsNullOrWhiteSpace(StageView.Location)) return;
        var map=theme.Style("location");
        var plate=map.Place(new(0,32*Unit,608*Unit,176*Unit));
        var (x,y,w,h)=plate;
        float angle=map.Angle??-5, px=x+(map.OriginX??w/2), py=y+(map.OriginY??h*77/176);
        Rotate(angle,px,py);
        try
        {
            if (!Skin("location",x,y,w,h,map.Opacity,contain:map.Stretch!=true))
                Panel(x,y,w,h,theme.Color("hud-bg",Ink,.9f),border:new Tint(Gold),opacity:map.Opacity);
            if (theme.Has("deco"))
            {
                var hanger=theme.Style("hanger");
                var deco=hanger.Place(new(plate.CenterX-124*Unit,y-157*Unit,248*Unit,150*Unit),plate);
                var (s,c)=MathF.SinCos(angle*MathF.PI/180);
                float dx=deco.CenterX-px, dy=deco.CenterY-py;
                float cx=px+dx*c-dy*s, cy=py+dx*s+dy*c;
                Rotate(angle+(hanger.Angle??-90),cx,cy);
                Skin("deco",cx-deco.W/2,cy-deco.H/2,deco.W,deco.H,map.Opacity*hanger.Opacity,contain:hanger.Stretch!=true);
                Rotate(angle,px,py);
            }
            var fg=theme.Color("location-color",0xfbdab3);
            graphics.PlaqueText(StageView.Location,Graphics2D.Plaque.Location,
                ox+(x+w*20/608)*scale,oy+(y+h*43/176)*scale,w*568/608*scale,h*95/176*scale,
                (map.Font??50*Unit)*scale,35*Unit*scale,fg.Rgb,fg.Alpha*map.Opacity,map,scale);
        }
        finally { Rotate(); }
    }

    static readonly (string Id,string Skin,string Label)[] stripItems =
    [
        ("strip","btn-menu","菜单"), ("settings","btn-settings","设置"), ("hide","btn-hide","隐藏"),
        ("log","btn-log","记录"), ("auto","btn-auto","自动"), ("skip","btn-skip","快进")
    ];
    (float X,float Y,float W,float H,float Pitch,float Alpha) StripLayout()
    {
        var menu=theme.Style("menu");
        var badge=theme.Style("badge");
        float w=Math.Clamp(badge.Width??128*Unit,24,160);
        float h=Math.Clamp(badge.Height??menu.Height??128*Unit,24,160);
        var anchor=menu.Place(new(1280-141*Unit-w,54.5f*Unit,w,h));
        float pitch=MathF.Min(w+(menu.Gap??0)+20*Unit,(1280-w)/5);
        return (Math.Clamp(anchor.X,5*pitch,1280-w),Math.Clamp(anchor.CenterY-h/2,0,720-h),w,h,pitch,
            menu.Opacity*badge.Opacity);
    }
    bool stripPinned, stripHover, stripDismissed;
    float stripFrom;
    long stripStart;
    bool StripOpen => stripPinned || stripHover || automatic || skipping ||
        overlay is Overlay.History or Overlay.Settings or Overlay.Skip;
    bool ControlsAnimating => theme.StoryMenu && (automatic || skipping || Environment.TickCount64-stripStart<300);
    float StripAmount
    {
        get
        {
            float t=Test?1:Math.Clamp((Environment.TickCount64-stripStart)/300f,0,1);
            return stripFrom+((StripOpen?1:0)-stripFrom)*t*t*(3-2*t);
        }
    }
    void ResetStrip()
    {
        stripPinned=stripHover=stripDismissed=false;
        stripFrom=0;
        stripStart=0;
    }
    void ToggleStrip()
    {
        float before=StripAmount;
        stripPinned=!stripPinned;
        stripDismissed=!stripPinned;
        stripHover=false;
        stripFrom=before;
        stripStart=Environment.TickCount64;
        Window.Animate();
    }
    bool HoverStrip(float x,float y)
    {
        if (!theme.StoryMenu || !Playing) return false;
        var (bx,by,w,h,pitch,_)=StripLayout();
        bool inside=y>=by-5 && y<by+h+5 && x>=bx-(StripOpen?5*pitch:0)-5 && x<bx+w+5;
        // A manual close lasts until the cursor leaves the button.
        if (!inside) stripDismissed=false;
        if (stripDismissed) return false;
        if (inside==stripHover) return false;
        bool old=StripOpen;
        float amount=StripAmount;
        stripHover=inside;
        if (old==StripOpen) return false;
        stripStart=Environment.TickCount64;
        stripFrom=amount;
        Window.Animate();
        return true;
    }
    void DrawStrip()
    {
        var (bx,by,w,h,pitch,opacity)=StripLayout();
        float amount=StripAmount, span=pitch*5*amount;
        float ux=w/128, uy=h/128;
        Skin("menu-bar",bx+44*ux-span,by+29*uy,162*ux+span,70*uy,opacity,15,15*ux);
        Skin("menu-deco",bx+206*ux,by-3.12f*uy,233.1f*ux,124.3f*uy,opacity);
        for (int i=stripItems.Length-1;i>=0;i--)
        {
            if (i>0 && amount<=0) continue;
            var (id,key,label)=stripItems[i];
            float x=bx-i*pitch*amount;
            bool lit=hovered==id || (id=="strip" && StripOpen) || (id=="auto" && automatic) ||
                (id=="skip" && (skipping || overlay==Overlay.Skip)) ||
                (id=="log" && overlay==Overlay.History) || (id=="settings" && overlay==Overlay.Settings);
            if (lit && theme.Has(key+"-on")) key+="-on";
            float alpha=(i==0?1:amount)*opacity;
            if (!Skin(key,x,by,w,h,alpha,contain:true))
            {
                Box(x,by,w,h,0x251b14,alpha,14);
                Label(label,x,by,w,h,14,Paper,true,true,alpha);
            }
            if (i==0 || amount>=.96f) buttons.Add((x,by,w,h,id));
        }
        buttons.Add((bx-span,by,span+w,h,"strip-space"));
    }

    void BrassButton(string id,string text,float x,float y,float w,float h,bool active=false,float size=18,bool enabled=true)
    {
        if (enabled) buttons.Add((x,y,w,h,id));
        bool hot=enabled && (hovered==id || (active && hovered==""));
        var ink=hot?theme.Color("choice-hot",0xfddcb4):theme.Color("choice-text",0xebcaa2);
        float a=enabled?1:.48f;
        string key=hot && theme.Has("popup-hover")?"popup-hover":"popup-btn";
        if (!Skin(key,x,y,w,h,a,34,MathF.Min(14,h*.18f)))
            Panel(x,y,w,h,new Tint(hot?0x672b12u:0x1c110bu,a),border:new Tint(Gold,a));
        float font=Math.Min(size,Math.Max(12,(w-28)/MathF.Max(1,text.Length)*1.7f));
        Label(text,x+12,y+1,w-24,h,font,0x040001,true,true,.8f*a);
        Label(text,x+12,y,w-24,h,font,ink.Rgb,true,true,a*ink.Alpha);
    }

    void DrawStoryChoices()
    {
        var bg=theme.Color("choices-fill",0x040001,.56f);
        Box(0,0,1280,720,bg.Rgb,bg.Alpha);
        int count=StageView.Choices.Count;
        var choice=theme.Style("choice");
        float gap=Math.Min(theme.Style("choices").Gap??24*Unit,260f/count);
        float h=MathF.Min(64,(522-(count-1)*gap)/count);
        float y=(720-count*h-(count-1)*gap)/2;
        float font=choice.Font??40*Unit, min=choice.MinWidth??920*Unit;
        float w=Math.Clamp(StageView.Choices.Max(s=>s.Length)*font+72,min,Math.Max(min,choice.MaxWidth??1560*Unit));
        for (int i=0;i<count;i++,y+=h+gap)
        {
            BrassButton(i.ToString(),StageView.Choices[i],(1280-w)/2,y,w,h,selected==i,font,StageView.IsChoiceEnabled(i));
        }
    }

    void StoryTitle(bool end)
    {
        var titleStyle=theme.Style("title");
        var metaStyle=theme.Style("meta");
        uint paper=theme.Palette("text",theme.Color("title-text",0xfddcb4).Rgb);
        uint bg=theme.Palette("background",theme.Color("cover-fill",0x040001).Rgb);
        string heading=end?theme.Text("ending","heading","故事完结"):theme.Text("title","heading",StageView.Title);
        string subtitle=end?StageView.Title:theme.Text("title","subtitle");
        string align=theme.Text("title","align","left");
        bool centered=align=="center", right=align=="right";
        float dy=theme.Text("title","position") switch { "top"=>-105,"bottom"=>100,_=>0 };
        Backdrop(end?StageView.Background:cover);
        Box(0,0,1280,720,bg,.43f);
        Skin("vignette",0,0,1280,720,1,68,116);
        Skin("logo",right?68:893,150,310,357,.18f);
        float x=centered?100:right?386:102, width=centered?1080:792;
        float headingY=centered?98+dy*.65f:264+dy;
        float font=titleStyle.Font??(heading.Length>11?MathF.Max(34,width/heading.Length):72);
        Label(Elide(heading,42),x+2,headingY+4,width,126,font,0x040001,titleStyle.Bold??true,centered,.88f,right);
        Label(Elide(heading,42),x,headingY,width,126,font,paper,titleStyle.Bold??true,centered,1,right);
        string meta=subtitle;
        if (!end && theme.Version.Length>0) meta+=(meta.Length==0?"":"     ·     ")+"v"+theme.Version;
        Label(Elide(meta,75),x,headingY+126,width,52,metaStyle.Font??18,
            theme.Palette("accent",theme.Color("title-meta",Grey).Rgb),metaStyle.Bold??false,centered,1,right);
        var actions=new List<(string Key,string Text)>();
        if (end)
        {
            actions.Add(("menu",theme.Text("ending","returnLabel","返回标题")));
            actions.Add(("start","重新开始"));
            if (!theme.HasLayout || theme.EndingQuit) actions.Add(("quit",theme.Text("ending","quitLabel","退出游戏")));
        }
        else
        {
            actions.Add(("start",theme.ButtonLabel("start","开始游戏")));
            foreach (var (id,label) in new[]{("load","读取存档"),("settings","设置"),("about","关于"),("quit","退出游戏")})
                if (!theme.HasLayout || theme.Visible(id)) actions.Add((id,theme.ButtonLabel(id,label)));
        }
        float bx=centered?530:right?102:958;
        float by=centered?Math.Min(720-30-actions.Count*64,headingY+198):360-(actions.Count*64-10)/2+dy;
        for (int i=0;i<actions.Count;i++)
            BrassButton(actions[i].Key,actions[i].Text,bx,by+i*64,220,54,i==0,19);
    }

    // The hanging panels share the same upper anchor and title. Only the
    // width and the depth of their paper inserts differ.
    void HangingPanel(string title,float width,float height)
    {
        const float y=158.19f;
        float x=(1280-width)/2;
        bool log=overlay==Overlay.History;
        var bg=log?theme.Color("history-fill",0x040001,.55f):new Tint(0x040001,.78f);
        Box(0,0,1280,720,bg.Rgb,bg.Alpha);
        for (int i=-1;i<=1;i++)
        {
            if (i==0 && theme.Has("deco")) continue;
            Skin("log-chain",628+204.8f*i,-14,24,201.44f);
        }
        if (!Skin("log-frame",x,y,width,height,1,20,24))
            Panel(x,y,width,height,new Tint(0x381316),border:new Tint(0x7c5e35));
        if (!Skin("log-title",487.25f,93.33f,305.5f,57.17f))
            Panel(487.25f,93.33f,305.5f,57.17f,new Tint(0x0b0907),border:new Tint(0x7c5e35));
        if (theme.Has("deco"))
        {
            PushClip(600,54,80,56);
            Rotate(-90,640,50);
            Skin("deco",587,18,106,64,contain:true);
            Rotate();
            PopClip();
            PushClip(625,0,30,55);
            Skin("log-chain",628,-49,24,201.44f);
            PopClip();
        }
        var heading=log?theme.Style("historyTitle"):StageStyle.Empty;
        var ink=log?theme.Color("history-title",0xebcaa2):new Tint(0xebcaa2);
        Label(title,488,95,304,57,heading.Font??23,0x040001,heading.Bold??true,true);
        Label(title,488,93,304,57,heading.Font??23,ink.Rgb,heading.Bold??true,true,ink.Alpha);
        if (log)
        {
            Panel(263,189,754,382,new Tint(0x090505),14,border:new Tint(0xa47748));
            Panel(268,194,744,373,new Tint(0x9a724b),9);
            Panel(270,197,740,369,new Tint(0x0c0804),8);
            Box(273,200,734,361,0xcbb6a0);
            Skin("log-paper",273,200,734,361);
            Box(273,200,734,361,0xc8af98,.31f);
            Skin("logo",490,241,300,235,.26f,contain:true);
            return;
        }
        float pw=width-76, ph=height-132;
        Panel(x+35,y+24,pw+6,ph+6,new Tint(0x16110c),border:new Tint(0x7c5e35));
        Box(x+38,y+27,pw,ph,0xbfa990);
        Skin("log-paper",x+38,y+27,pw,ph);
        Skin("logo",640-pw/2,y+34,pw,ph-14,.36f,contain:true);
        Box(x+38,y+27,pw,ph,0xbfa990,.66f);
    }
    void PaperButton(string id,string label,float x,float y,float w,float h)
    {
        buttons.Add((x,y,w,h,id));
        if (!Skin("log-btn",x,y,w,h,1,30,10))
            Panel(x,y,w,h,new Tint(0xebcaa2),border:new Tint(0x040001));
        if (hovered==id) Box(x+4,y+4,w-8,h-8,0xffba43,.33f);
        Label(label,x,y,w,h,18,0x20150e,true,true);
    }
    void DrawSettings()
    {
        HangingPanel("设 置",1500*Unit,1020*Unit);
        void Row(int index,string id,string label,int value,int max,int step,string unit)
        {
            float top=191+index*40;
            Label(label,385,top,154,38,17,0x20150e,true);
            BrassButton(id+"-","−",534,top,48,38,false,20);
            Box(598,top+16,178,5,0x725039);
            Box(598,top+16,178f*value/max,5,0x542121);
            Box(594+178f*value/max,top+9,8,19,0x32160a);
            for (int i=0;i<=max;i+=step)
            {
                float mid=598+178f*i/max;
                float half=89f*step/max;
                buttons.Add((mid-half,top,2*half,38,id+"="+i));
            }
            Label(unit,784,top,80,38,16,0x20150e,true,true);
            BrassButton(id+"+","+",869,top,48,38,false,20);
        }
        Row(0,"master","主音量",masterLevel,100,10,masterLevel+"%");
        Row(1,"music","背景音乐",musicLevel,100,10,musicLevel+"%");
        Row(2,"effects","音效",effectsLevel,100,10,effectsLevel+"%");
        Row(3,"voice","角色语音",voiceLevel,100,10,voiceLevel+"%");
        Row(4,"text","每字间隔",SkinTextDelay,80,10,SkinTextDelay==0?"即时":SkinTextDelay+" ms");
        Row(5,"delay","自动播放间隔",autoDelay,5000,500,$"{autoDelay/1000f:0.0} 秒");
        Box(385,436,532,1,0x704831);
        Label("H   历史     A   自动     K   快进     Tab   隐藏     M   游戏菜单",362,439,555,37,14,0x3e2919,true,true);
        PaperButton("overlay-close","取消",385.28f,494.3f,572*Unit,92*Unit);
        PaperButton("apply","确认",650.67f,494.3f,572*Unit,92*Unit);
    }

    void DrawOverlay()
    {
        buttons.Clear();
        if (overlay==Overlay.History) { DrawHistory(); return; }
        if (overlay==Overlay.Settings) { DrawSettings(); return; }
        if (overlay==Overlay.Skip)
        {
            HangingPanel("快 进",1380*Unit,968.529f*Unit);
            Label("快进至下一个选择或确认？",435,261,410,60,23,0x21130b,true,true);
            Label("快进时仍会执行剧情事件和脚本。\n再次点击可停止。",435,325,410,74,17,0x412d20,false,true);
            PaperButton("overlay-close","取消",416,479,500*Unit,100*Unit);
            PaperButton("skip-confirm","确认",650.67f,479,500*Unit,100*Unit);
            return;
        }
        bool pause=overlay==Overlay.Menu;
        float w=616,h=pause?394:330;
        float x=(1280-w)/2, y=(720-h)/2;
        Panel(0,0,1280,720,theme.Color("screen-fill",0x040001,.80f));
        Skin("log-chain",x+90,0,23,y+19);
        Skin("log-chain",x+w-113,0,23,y+19);
        if (!Skin("popup-panel",x,y,w,h,1,36,24)) Box(x,y,w,h,Ink);
        Skin("logo",514,229,252,290,.11f);
        Skin("log-title",487,y-40,306,57);
        Label(pause?"游 戏 菜 单":"关 于",488,y-40,304,57,23,Paper,true,true);
        if (pause)
        {
            string[] ids={"save","load","log","settings","menu","overlay-close"};
            string[] labels={"保存进度","读取进度","历史记录","设置","返回标题","继续游戏"};
            for (int i=0;i<ids.Length;i++)
                BrassButton(ids[i],labels[i],x+62+i%2*254,y+68+i/2*80,238,60,i==5);
            Label("F5   快速保存        F9   快速读取        F11   全屏",x,y+305,w,50,15,Grey,false,true);
        }
        else
        {
            Label(Elide(StageView.Title,34),x+28,y+55,w-56,90,28,Paper,true,true);
            Label("Visunovia"+(theme.Version.Length==0?"":"    ·    v"+theme.Version),x,y+137,w,52,18,Grey,false,true);
            BrassButton("overlay-close","返回",530,y+220,220,56,true);
        }
    }
}
