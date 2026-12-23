internal sealed unsafe partial class Graphics2D
{
    // Skin bitmaps are a small fixed set, released with the render target. Keep
    // them separate from the rolling list of backgrounds and character sprites.
    readonly Dictionary<string,nint> skinImages = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string,(float W,float H)> skinSizes = new(StringComparer.OrdinalIgnoreCase);

    public void Outline(float x,float y,float w,float h,float radius,float stroke,uint rgb,float alpha)
    {
        if (alpha <= 0 || stroke <= 0) return;
        SetColor(rgb,alpha);
        var rect = new RoundedBox { Bounds = new Box(x,y,w,h), RadiusX = radius, RadiusY = radius };
        ((delegate* unmanaged[Stdcall]<nint,RoundedBox*,nint,float,nint,void>)Slot(target,18))
            (target,&rect,brush,stroke,0);
    }

    public void Rotate(float degrees = 0,float x = 0,float y = 0)
    {
        var (s,c) = MathF.SinCos(degrees*(MathF.PI/180));
        float* matrix = stackalloc float[] { c,s,-s,c, x*(1-c)+y*s, y*(1-c)-x*s };
        ((delegate* unmanaged[Stdcall]<nint,float*,void>)Slot(target,30))(target,matrix);
    }

    void PaintMask(nint bitmap, Box rect, uint color, float opacity)
    {
        // ID2D1RenderTarget::FillOpacityMask requires aliased primitive rendering.
        var setAA = (delegate* unmanaged[Stdcall]<nint,int,void>)Slot(target,32);
        int previous = ((delegate* unmanaged[Stdcall]<nint,int>)Slot(target,33))(target);
        SetColor(color,opacity);
        setAA(target,1);
        ((delegate* unmanaged[Stdcall]<nint,nint,nint,int,Box*,Box*,void>)Slot(target,25))
            (target,bitmap,brush,0,&rect,null);
        setAA(target,previous);
    }

    public void Skin(string file,float x,float y,float w,float h,float opacity,float slice,float border,uint? tint)
    {
        if (opacity <= 0 || w <= 0 || h <= 0) return;
        nint bitmap = GetBitmap(file,true);
        var rect = new Box(x,y,w,h);
        var draw = (delegate* unmanaged[Stdcall]<nint,nint,Box*,float,uint,Box*,void>)Slot(target,26);
        if (tint is uint color)
        {
            PaintMask(bitmap,rect,color,opacity);
            return;
        }
        var (sw,sh) = skinSizes[file];
        if (slice <= 0 || MathF.Min(sw,sh) <= 2*slice)
        {
            draw(target,bitmap,&rect,opacity,1,null);
            return;
        }

        // Nine-slice scaling preserves the corners on panels of different sizes.
        float b = MathF.Min(border,MathF.Min(w,h)/2);
        Span<float> sx = stackalloc float[] { 0,slice,sw-slice,sw };
        Span<float> sy = stackalloc float[] { 0,slice,sh-slice,sh };
        Span<float> dx = stackalloc float[] { x,x+b,x+w-b,x+w };
        Span<float> dy = stackalloc float[] { y,y+b,y+h-b,y+h };
        for (int j=0;j<3;j++)
            for (int i=0;i<3;i++)
            {
                var src = new Box(sx[i],sy[j],sx[i+1]-sx[i],sy[j+1]-sy[j]);
                var dst = new Box(dx[i],dy[j],dx[i+1]-dx[i],dy[j+1]-dy[j]);
                if (dst.Right>dst.Left && dst.Bottom>dst.Top) draw(target,bitmap,&dst,opacity,1,&src);
            }
    }
}
