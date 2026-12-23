using System.Globalization;

internal sealed partial class Game
{
    // The framed theme uses a 3000-unit reference width. Position the scene
    // relative to the stage center, and the dialogue strip relative to its foot.
    const float StoryUnit = 1280f / 3000;
    const int LightTransitionMs = 220;

    sealed class Entrance(SpriteView view, bool active, long entered, long lighting, float from, float to)
    {
        public readonly SpriteView View = view;
        public readonly bool Active = active;
        public readonly long Entered = entered;
        public float Shade(long now)
        {
            float t = Ease((now-lighting)/(float)LightTransitionMs);
            return from + (to-from)*t;
        }
    }

    readonly List<Entrance> stageActors = new();
    long actorAnimationEnd, typingStarted;
    int[] letterStarts = [];
    int letterDelay = 30;

    int SkinTextDelay
    {
        get => letterDelay;
        set
        {
            int shown = LettersShown;
            letterDelay = Math.Clamp(value,0,2000);
            typingStarted = Environment.TickCount64 - (long)shown*letterDelay;
            if (letterDelay == 0) letterStarts = [];
        }
    }

    int LettersShown => Test ? letterStarts.Length/2 : letterDelay == 0 ? letterStarts.Length :
        (int)Math.Clamp((Environment.TickCount64-typingStarted)/letterDelay,0,letterStarts.Length);
    bool TypingSkinText => LettersShown < letterStarts.Length;

    bool SkinAnimating => !Test && theme.Framed && !AtTitle && !SlotsOpen && !StageView.Ended &&
        (Environment.TickCount64 < actorAnimationEnd || TypingSkinText ||
            (StageView.Choices.Count == 0 && !StageView.WaitingInput && !StageView.WaitingDelay &&
                StageView.Dialogue.Length != 0 && theme.Has("end-icon")));

    bool RevealSkinText()
    {
        bool typing = TypingSkinText;
        letterStarts = [];
        return typing;
    }

    void ResetSkinScene()
    {
        stageActors.Clear();
        actorAnimationEnd = typingStarted = 0;
        letterStarts = [];
    }

    static float Ease(float progress)
    {
        float t = Math.Clamp(progress,0,1);
        return t*t*(3-2*t);
    }

    void BeginSkinLine(bool instant = false)
    {
        if (!theme.Framed || StageView.Ended) { ResetSkinScene(); return; }

        long now = typingStarted = Environment.TickCount64;
        instant |= Test;
        letterStarts = instant || letterDelay == 0 || StageView.Choices.Count != 0 || StageView.WaitingInput || StageView.WaitingDelay
            ? [] : StringInfo.ParseCombiningCharacters(StageView.Dialogue);

        // Match entrances by slot and image, so only a changed pose or position
        // starts a new tween. Loading a save always restores the settled frame.
        var previous = stageActors.ToArray();
        stageActors.Clear();
        actorAnimationEnd = 0;
        bool neutral = string.IsNullOrWhiteSpace(StageView.Speaker);
        foreach (var view in StageView.Sprites)
        {
            Entrance? old = instant ? null : Array.Find(previous,a => a.View == view);
            bool active = !neutral && StageView.IsSpeaker(view);
            float shade = neutral ? 0 : 1-(theme.Style(active?"active":"dimmed").Brightness ?? (active?1:.35f));
            float from = old?.Shade(now) ?? shade;
            long entered = instant || view.Transition.Length == 0 ? 0 : old?.Entered ?? now;
            if (entered != 0) actorAnimationEnd = Math.Max(actorAnimationEnd,entered+view.Duration);
            if (from != shade) actorAnimationEnd = Math.Max(actorAnimationEnd,now+LightTransitionMs);
            stageActors.Add(new Entrance(view,active,entered,now,from,shade));
        }
        if (SkinAnimating) Window.Animate();
    }

    void DrawSkinScene(float shake)
    {
        const float u = StoryUnit;
        var scene=theme.Style("stage").Place(new(128,72,1024,576));
        var (left,top,w,h)=scene;
        Box(0,0,1280,720,theme.Color("background",0).Rgb);
        graphics.PushClip(ox+left*scale,oy+top*scale,w*scale,h*scale);
        try
        {
            var backdrop=theme.Style("background");
            var bg=backdrop.Place(scene);
            var fill=theme.Color("background-fill",0x050403);
            Box(left,top,w,h,fill.Rgb,fill.Alpha);
            string background = StageView.Background;
            if (background != "")
            {
                float ratio = Ratio(background), height = MathF.Max(bg.H,bg.W/ratio), width = height*ratio;
                PushClip(bg.X,bg.Y,bg.W,bg.H);
                try { graphics.Image(background,ox+(bg.CenterX-width/2+shake)*scale,oy+(bg.CenterY-height/2)*scale,
                    width*scale,height*scale,backdrop.Opacity); }
                finally { PopClip(); }
            }
            long now = Environment.TickCount64;
            var sprite=theme.Style("actor");
            // The current speaker is always on top of any overlapping poses.
            for (int layer=0;layer<2;layer++)
            {
                foreach (var actor in stageActors)
                {
                    if (actor.Active != (layer==1)) continue;
                    var view = actor.View;
                    float t = actor.Entered == 0 ? 1 : Ease((now-actor.Entered)/(float)view.Duration);
                    if (t <= 0) continue;
                    string pos = view.Position.ToLowerInvariant() switch {
                        "left" or "1" => "left", "right" or "3" => "right",
                        "farleft" => "farleft", "farright" => "farright", _ => "center"
                    };
                    var slot=theme.Style(pos);
                    float height = slot.Height??sprite.Height??h*.92f, width = slot.Width??sprite.Width??height*Ratio(view.Path);
                    float x = pos switch {
                        "left" => left+w*.06f,
                        "right" => left+w*.94f-width,
                        "farleft" => left,
                        "farright" => left+w-width,
                        _ => scene.CenterX-width/2
                    };
                    float y = top+h-height;
                    var bounds=slot.Place(sprite.Place(new(x,y,width,height),scene),scene);
                    x=bounds.X; y=bounds.Y;
                    if (view.Transition == "slide") y += (1-t)*height*.04f;
                    if (view.Transition == "zoom")
                    {
                        float inset = (1-t)*.03f;
                        x += width*inset;
                        y += height*inset;
                        width *= 1-2*inset;
                        height *= 1-2*inset;
                    }
                    float dx = ox+(x+shake)*scale, dy = oy+y*scale;
                    graphics.Image(view.Path,dx,dy,width*scale,height*scale,t*sprite.Opacity*slot.Opacity,actor.Shade(now));
                }
            }
            var frame=theme.Style("vignette");
            float edge=frame.Inset??-10*u;
            Skin("vignette",left+edge,top+edge,w-2*edge,h-2*edge,1,68,frame.Border??137*u);
        }
        finally { graphics.PopClip(); }
    }

    bool TintedSkin(string key,float x,float y,float w,float h,uint rgb,float opacity=1)
    {
        if (theme.Skin(key) is not string file) return false;
        try
        {
            graphics.TintedSkin(file,ox+x*scale,oy+y*scale,w*scale,h*scale,rgb,opacity);
            return true;
        }
        catch (Exception error) when (error is InvalidOperationException or InvalidDataException or IOException)
        {
            theme.Disable(key,error);
            return false;
        }
    }

    void DrawNamePlaque()
    {
        const float u=StoryUnit;
        var style=theme.Style("name");
        var box=style.Place(new(160*u,720-356*u,370*u,125*u));
        var (x,y,w,h)=box;
        var actor=StageView.SpeakerInfo;
        var name=Tint.Parse(actor?.Color)??theme.Color("name",0x4a3a20);
        string role=actor?.Affiliation?.Trim()??"";
        float sx=w/370, sy=h/125;
        Rotate(style.Angle??-7,x+(style.OriginX??90*sx),y+(style.OriginY??18*sy));
        try
        {
            var subtitle=theme.Style("role");
            var plate=subtitle.Place(new(x-36*sx,y-78*sy,330*sx,82*sy),box);
            float opacity=style.Opacity, roleAlpha=opacity*subtitle.Opacity;
            if (role.Length != 0)
            {
                if (!Skin("attribute-tag",plate.X,plate.Y,plate.W,plate.H,roleAlpha))
                    Box(plate.X,plate.Y,plate.W,plate.H,Ink,roleAlpha);
                Skin("attr-deco-left",plate.X-60*sx,plate.Y+sy,90*sx,130*sy,roleAlpha);
            }
            if (!TintedSkin("name-tag",x,y,w,h,name.Rgb,name.Alpha*opacity)) Panel(x,y,w,h,name,opacity:opacity);
            Skin("deco-left",x-210*sx,y,230*sx,h,opacity);

            var label=theme.Color("name-text",0xfddcb4);
            graphics.PlaqueText(StageView.Speaker,Graphics2D.Plaque.Speaker,ox+(x+27*sx)*scale,oy+y*scale,
                316*sx*scale,h*scale,(style.Font??50*u)*scale,35*u*scale,label.Rgb,label.Alpha*opacity,style,scale);
            if (role.Length != 0)
            {
                var ink=theme.Color("role-text",0xa16a3b);
                float padding=plate.W*.085f;
                graphics.PlaqueText(role,Graphics2D.Plaque.Role,ox+(plate.X+padding)*scale,oy+plate.Y*scale,
                    (plate.W-2*padding)*scale,plate.H*scale,(subtitle.Font??35*u)*scale,20*u*scale,
                    ink.Rgb,ink.Alpha*roleAlpha,subtitle,scale);
            }
        }
        finally { Rotate(); }
    }

    void DrawSkinDialogue()
    {
        const float u=StoryUnit;
        var panel=theme.Style("panel");
        var rect=panel.Place(new(640+(37.23f-1250)*u,720-397*u,2500*u,397*u));
        float alpha=theme.Opacity*panel.Opacity;
        if (!Skin("dialogue",rect.X,rect.Y,rect.W,rect.H,alpha,contain:panel.Stretch!=true))
            Panel(rect.X,rect.Y,rect.W,rect.H,theme.Color("dialogue-bg",0x1a1713),opacity:alpha);
        if (!string.IsNullOrWhiteSpace(StageView.Speaker)) DrawNamePlaque();

        string text = StageView.Dialogue;
        if (text.Length != 0)
        {
            int shown=LettersShown;
            int count=shown < letterStarts.Length ? letterStarts[shown] : text.Length;
            var line=theme.Style("line");
            var (tx,ty,tw,th)=line.Place(new(640-1825*u/2,720-264*u,1825*u,149*u));
            var ink=theme.Color("text",0xebcaa2);
            var end=graphics.DialogueText(text,count,ox+tx*scale,oy+ty*scale,tw*scale,th*scale,
                (line.Font??45*u)*scale,ink.Rgb,ink.Alpha*line.Opacity,line,scale);
            if (!OverlayOpen && count == text.Length && !StageView.WaitingInput && !StageView.WaitingDelay && StageView.Choices.Count == 0)
            {
                var icon=theme.Style("advance");
                float rise=Test ? 0 : (1-MathF.Cos(Environment.TickCount64%1500*MathF.Tau/1500))*.5f;
                float x=(end.X-ox)/scale+(icon.Margin??8), y=(end.Y-oy)/scale-6*u*rise;
                var mark=icon.Place(new(x,y,36*u,64*u));
                Skin("end-icon",mark.X,mark.Y,mark.W,mark.H,icon.Opacity*(.92f+.08f*rise));
            }
        }
        if (StageView.WaitingInput) Button("next","确认  Enter",1034,634,143,42,true,16);
    }
}
