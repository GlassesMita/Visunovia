using System.Runtime.InteropServices;
using System.Security.Cryptography;

internal sealed unsafe partial class Graphics2D
{
    [StructLayout(LayoutKind.Sequential)]
    struct TextMetrics
    {
        public float Left, Top, Width, WidthWithSpaces, Height, LayoutWidth, LayoutHeight;
        public uint MaxBidiDepth, Lines;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct HitMetrics
    {
        public uint Position, Length;
        public float Left, Top, Width, Height;
        public uint BidiLevel;
        public int IsText, Trimmed;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct TextRange { public uint Start, Length; }

    [StructLayout(LayoutKind.Sequential)]
    struct TextOrigin { public float X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    struct PixelSize { public uint Width, Height; }

    [StructLayout(LayoutKind.Sequential)]
    struct BitmapProperties { public uint Format, AlphaMode; public float DpiX, DpiY; }

    // Keep only the current line for each field during the reveal.
    sealed class LineLayout
    {
        public string Content = "";
        public float Width, Size, Minimum;
        public StageStyle? Style;
        public nint Handle;
        public TextMetrics Metrics;
        public float EndX, EndY;
        public int Shown;
        public void Clear()
        {
            Release(Handle);
            Handle = 0;
            Content = "";
        }
    }

    public enum Plaque { Location, Speaker, Role }
    readonly LineLayout dialogueLayout = new(), nameLayout = new(), roleLayout = new(), locationLayout = new();
    nint hiddenBrush;
    // Only the latest color of each skin, regardless of the number of actors.
    readonly Dictionary<string,(uint Color,nint Bitmap)> tintedSkins = new(StringComparer.OrdinalIgnoreCase);

    void ReleaseDialogueLayouts()
    {
        dialogueLayout.Clear();
        nameLayout.Clear();
        roleLayout.Clear();
        locationLayout.Clear();
        Release(hiddenBrush);
        hiddenBrush = 0;
        foreach (var entry in tintedSkins.Values) Release(entry.Bitmap);
        tintedSkins.Clear();
    }

    public void PushClip(float x, float y, float w, float h)
    {
        var clip = new Box(x,y,w,h);
        ((delegate* unmanaged[Stdcall]<nint,Box*,int,void>)Slot(target,45))(target,&clip,1);
    }

    public void PopClip() => ((delegate* unmanaged[Stdcall]<nint,void>)Slot(target,46))(target);

    // Multiply premultiplied color channels once, keeping the original alpha,
    // fine horizontal ridges and feathered edges of the plaque texture.
    void MultiplyBitmap(nint converter, uint w, uint h, uint tint, nint* bitmap)
    {
        uint stride = checked(w*4), bytes = checked(stride*h);
        int length = checked((int)bytes);
        byte* data = (byte*)NativeMemory.AllocZeroed(bytes);
        try
        {
            Check(((delegate* unmanaged[Stdcall]<nint,nint,uint,uint,byte*,int>)Slot(converter,7))
                (converter,0,stride,bytes,data),"CopyPixels");
            uint blue = tint&255, green = (tint>>8)&255, red = (tint>>16)&255;
            for (int i=0;i<length;i+=4)
            {
                data[i] = (byte)((data[i]*blue+127)/255);
                data[i+1] = (byte)((data[i+1]*green+127)/255);
                data[i+2] = (byte)((data[i+2]*red+127)/255);
            }
            var size = new PixelSize { Width = w, Height = h };
            var properties = new BitmapProperties { Format = 87, AlphaMode = 1, DpiX = 96, DpiY = 96 };
            Check(((delegate* unmanaged[Stdcall]<nint,PixelSize,byte*,uint,BitmapProperties*,nint*,int>)Slot(target,4))
                (target,size,data,stride,&properties,bitmap),"CreateBitmap");
        }
        finally
        {
            CryptographicOperations.ZeroMemory(new Span<byte>(data, length));
            NativeMemory.Free(data);
        }
    }

    public void TintedSkin(string file, float x, float y, float width, float height, uint rgb, float alpha)
    {
        if (width <= 0 || height <= 0 || alpha <= 0) return;
        if (!tintedSkins.TryGetValue(file,out var entry) || entry.Color != rgb)
        {
            nint next = ReadBitmap(file,true,out _,rgb);
            try { tintedSkins[file] = (rgb,next); }
            catch { Release(next); throw; }
            Release(entry.Bitmap);
            entry = (rgb,next);
        }
        var bounds = new Box(x,y,width,height);
        ((delegate* unmanaged[Stdcall]<nint,nint,Box*,float,uint,nint,void>)Slot(target,26))
            (target,entry.Bitmap,&bounds,MathF.Min(1,alpha),1,0);
    }

    nint CreateLayout(string text, float width, float size, bool bold, bool center)
    {
        nint format = GetFormat(size,bold,center ? 2 : 0), layout = 0;
        fixed (char* p = text)
            Check(((delegate* unmanaged[Stdcall]<nint,char*,uint,nint,float,float,nint*,int>)Slot(write,18))
                (write,p,(uint)text.Length,format,width,32768,&layout),"CreateTextLayout");
        try
        {
            // Layout origin is the top of the text block. Do not change the
            // cached centered format shared by the rest of the UI.
            Check(((delegate* unmanaged[Stdcall]<nint,int,int>)Slot(layout,4))(layout,0),"SetParagraphAlignment");
            return layout;
        }
        catch { Release(layout); throw; }
    }

    static TextMetrics Measure(nint layout)
    {
        TextMetrics metrics;
        Check(((delegate* unmanaged[Stdcall]<nint,TextMetrics*,int>)Slot(layout,60))(layout,&metrics),"GetMetrics");
        return metrics;
    }

    public float MeasureTextHeight(string text, float width, float size, bool bold = false)
    {
        if (text.Length == 0 || width <= 0 || size <= 0) return 0;
        nint layout = CreateLayout(text,width,size,bold,false);
        try { return Measure(layout).Height; }
        finally { Release(layout); }
    }

    static void Tighten(nint layout, TextRange range, float spacing)
    {
        // IDWriteTextLayout1::SetCharacterSpacing. Older DirectWrite versions
        // still lay out the line correctly with the font's native advances.
        Guid iid = new("9064d822-80a7-465c-a986-df65f78b8feb");
        nint layout1 = 0;
        if (((delegate* unmanaged[Stdcall]<nint,Guid*,nint*,int>)Slot(layout,0))(layout,&iid,&layout1) < 0) return;
        try
        {
            Check(((delegate* unmanaged[Stdcall]<nint,float,float,float,TextRange,int>)Slot(layout1,69))
                (layout1,0,spacing,0,range),"SetCharacterSpacing");
        }
        finally { Release(layout1); }
    }

    void PrepareLine(LineLayout line, string text, float width, float size, StageStyle style, float scale, float minimum = 0)
    {
        if (line.Handle != 0 && line.Content == text && line.Width == width &&
            line.Size == size && line.Minimum == minimum && line.Style == style) return;

        // A positive minimum denotes a single-line name or affiliation.
        bool plaque = minimum > 0;
        var range = new TextRange { Length = (uint)text.Length };
        nint layout = CreateLayout(text,width,size,style.Bold??false,plaque);
        try
        {
            if (plaque)
                Check(((delegate* unmanaged[Stdcall]<nint,int,int>)Slot(layout,5))(layout,1),"SetWordWrapping");
            else
            {
                float leading=style.Leading??1.42f;
                Check(((delegate* unmanaged[Stdcall]<nint,int,float,float,int>)Slot(layout,10))
                    (layout,1,leading*size,MathF.Min(leading,.375f+leading/2)*size),"SetLineSpacing");
            }

            // The embedded Sarasa face already has narrow Latin advances.
            float tracking = style.LetterSpacing(size/scale,line == locationLayout ? 0 : -.04f);
            Tighten(layout,range,size*tracking);
            var metrics = Measure(layout);
            if (plaque && metrics.Width > width)
            {
                float fit = MathF.Max(minimum,size*width/metrics.Width);
                Check(((delegate* unmanaged[Stdcall]<nint,float,TextRange,int>)Slot(layout,35))
                    (layout,fit,range),"SetFontSize");
                Tighten(layout,range,fit*tracking);
                metrics = Measure(layout);
            }
            if (!plaque)
            {
                // Obtain the trailing edge of the last glyph cluster in the
                // actual final line, including wrapping and font fallback.
                HitMetrics hit;
                float x, y;
                Check(((delegate* unmanaged[Stdcall]<nint,uint,int,float*,float*,HitMetrics*,int>)Slot(layout,65))
                    (layout,(uint)text.Length-1,1,&x,&y,&hit),"HitTestTextPosition");
                line.EndX = x;
                line.EndY = y;
            }
            line.Clear();
            line.Handle = layout;
            line.Content = text;
            line.Width = width;
            line.Size = size;
            line.Minimum = minimum;
            line.Style = style;
            line.Shown = text.Length;
            line.Metrics = metrics;
        }
        catch { Release(layout); throw; }
    }

    void Reveal(LineLayout line, int count)
    {
        count = Math.Clamp(count,0,line.Content.Length);
        if (line.Shown == count) return;
        if (hiddenBrush == 0)
        {
            var color = new Color(0,0);
            nint obj = 0;
            Check(((delegate* unmanaged[Stdcall]<nint,Color*,nint,nint*,int>)Slot(target,8))
                (target,&color,0,&obj),"Create hidden text brush");
            hiddenBrush = obj;
        }
        // SetDrawingEffect changes only the paint. Future words retain their
        // layout so CJK punctuation and Latin words never jump between lines.
        var range = new TextRange { Start = (uint)Math.Min(count,line.Shown),
            Length = (uint)Math.Abs(count-line.Shown) };
        Check(((delegate* unmanaged[Stdcall]<nint,nint,TextRange,int>)Slot(line.Handle,38))
            (line.Handle,count < line.Shown ? hiddenBrush : 0,range),"SetDrawingEffect");
        line.Shown = count;
    }

    void PaintLine(LineLayout line, float x, float y, float shadowX, float shadowY, uint rgb, float alpha)
    {
        var draw = (delegate* unmanaged[Stdcall]<nint,TextOrigin,nint,nint,uint,void>)Slot(target,28);
        SetColor(0x040001,alpha*.9f);
        draw(target,new TextOrigin { X=x+shadowX, Y=y+shadowY },line.Handle,brush,0);
        SetColor(rgb,alpha);
        draw(target,new TextOrigin { X=x, Y=y },line.Handle,brush,0);
    }

    public void PlaqueText(string text, Plaque field, float x, float y, float w, float h, float size,
        float minimum, uint rgb, float alpha, StageStyle style, float scale)
    {
        if (text.Length == 0 || alpha <= 0) return;
        var line = field switch { Plaque.Location => locationLayout, Plaque.Role => roleLayout, _ => nameLayout };
        PrepareLine(line,text,w,size,style,scale,Math.Min(size,minimum));
        // Give unusually long names an edge clip after fitting to the minimum.
        PushClip(x,y,w,h);
        try { PaintLine(line,x,y+(h-line.Metrics.Height)/2,size*.048f,size*.042f,rgb,alpha); }
        finally { PopClip(); }
    }

    public (float X, float Y) DialogueText(string text, int visible, float x, float y, float w, float h,
        float size, uint rgb, float alpha, StageStyle style, float scale)
    {
        var line = dialogueLayout;
        PrepareLine(line,text,w,size,style,scale);
        Reveal(line,visible);
        y -= MathF.Max(0,line.Metrics.Height-h);
        if (visible > 0) PaintLine(line,x,y,0,size*.045f,rgb,alpha);
        return (x+line.EndX,y+line.EndY);
    }
}
