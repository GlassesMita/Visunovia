using System.Text.Json.Nodes;

internal readonly record struct StageRect(float X, float Y, float W, float H)
{
    public float CenterX => X+W/2;
    public float CenterY => Y+H/2;
    public static readonly StageRect Viewport = new(0,0,1280,720);
}

// Parse once, including bounds checks for hand-authored loose games.
// Coordinates use the logical viewport, so the same layout drives both render
// paths, hover, click and keyboard controls even after a resize.
internal sealed class StageStyle
{
    public static readonly StageStyle Empty = new(null);
    readonly float? left, top, right, bottom;
    readonly float dx, dy;
    public readonly float? Width, Height, OriginX, OriginY, Angle, Gap, Brightness;
    public readonly float? Font, Tracking, Spacing, Leading, MinWidth, MaxWidth, Margin, Inset, Border;
    public readonly bool? Bold, Stretch;
    public readonly float Opacity;

    public StageStyle(JsonObject? rule)
    {
        float? N(string name,float min=-4096,float max=4096) =>
            rule?[name] is JsonValue v && v.TryGetValue<float>(out float n) && float.IsFinite(n) &&
                n>=min && n<=max ? n : null;
        bool? B(string name) => rule?[name] is JsonValue v && v.TryGetValue<bool>(out bool b) ? b : null;
        left=N("left"); top=N("top"); right=N("right"); bottom=N("bottom");
        dx=N("dx",-3,3)??0; dy=N("dy",-3,3)??0;
        Width=N("width",1); Height=N("height",1);
        OriginX=N("originX"); OriginY=N("originY"); Angle=N("angle",-360,360);
        Brightness=N("brightness",0,1); Opacity=N("opacity",0,1)??1;
        Font=N("font",6,120); Tracking=N("tracking",-.3f,1); Spacing=N("spacing",-20,40);
        Leading=N("leading",.8f,4); Gap=N("gap",0,128); Margin=N("margin",-128,128);
        MinWidth=N("min",48,1240); MaxWidth=N("max",48,1240);
        Inset=N("inset",-128,128); Border=N("border",0,256);
        Bold=B("bold"); Stretch=B("stretch");
    }

    public StageRect Place(StageRect fallback, StageRect parent)
    {
        float w=Width??fallback.W, h=Height??fallback.H;
        float x=left is float l ? parent.X+l : right is float r ? parent.X+parent.W-r-w : fallback.X;
        float y=top is float t ? parent.Y+t : bottom is float b ? parent.Y+parent.H-b-h : fallback.Y;
        return new(x+dx*w,y+dy*h,w,h);
    }
    public StageRect Place(StageRect fallback) => Place(fallback,StageRect.Viewport);

    public float LetterSpacing(float size,float fallback) =>
        Math.Clamp(Spacing is float px ? px/size : Tracking??fallback,-.3f,1);
}
