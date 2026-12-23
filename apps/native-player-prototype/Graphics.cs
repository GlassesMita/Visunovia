using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

// Windows x64, single UI thread. Direct2D draws into a persistent 32-bit DIB.
// The visible window and the offscreen tests use the same render target and pixels.
internal sealed unsafe partial class Graphics2D : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    struct PixelRect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct Box
    {
        public float Left, Top, Right, Bottom;
        public Box(float x, float y, float w, float h) =>
            (Left, Top, Right, Bottom) = (x, y, x + w, y + h);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RoundedBox { public Box Bounds; public float RadiusX, RadiusY; }

    [StructLayout(LayoutKind.Sequential)]
    struct Color
    {
        public float R, G, B, A;
        public Color(uint rgb, float alpha = 1f)
        {
            R = ((rgb >> 16) & 255) / 255f;
            G = ((rgb >> 8) & 255) / 255f;
            B = (rgb & 255) / 255f;
            A = Math.Clamp(alpha, 0f, 1f);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct TargetProperties
    {
        public uint Type, Format, AlphaMode;
        public float DpiX, DpiY;
        public uint Usage, MinLevel;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BitmapHeader
    {
        public uint Size;
        public int Width, Height;
        public ushort Planes, BitCount;
        public uint Compression, Bytes;
        public int PelsX, PelsY;
        public uint ColorsUsed, ColorsImportant;
    }

    [DllImport("ole32")] static extern int CoInitializeEx(nint reserved, uint flags);
    [DllImport("ole32")] static extern void CoUninitialize();
    [DllImport("ole32")] static extern int CoCreateInstance(Guid* clsid, nint outer, uint context, Guid* iid, out nint factory);
    [DllImport("d2d1")] static extern int D2D1CreateFactory(uint type, Guid* iid, nint options, out nint factory);
    [DllImport("dwrite")] static extern int DWriteCreateFactory(uint type, Guid* iid, out nint factory);
    [DllImport("gdi32")] static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32")] static extern int DeleteDC(nint dc);
    [DllImport("gdi32")] static extern nint CreateDIBSection(nint dc, BitmapHeader* header, uint usage, out nint pixels, nint section, uint offset);
    [DllImport("gdi32")] static extern nint SelectObject(nint dc, nint obj);
    [DllImport("gdi32")] static extern int DeleteObject(nint obj);
    [DllImport("gdi32")] static extern int BitBlt(nint dst, int x, int y, int w, int h, nint src, int sx, int sy, uint rop);
    [DllImport("gdi32")] static extern int GdiFlush();
    [DllImport("user32")] static extern nint GetDC(nint hwnd);
    [DllImport("user32")] static extern int ReleaseDC(nint hwnd, nint dc);
    [DllImport("user32")] static extern int InvalidateRect(nint hwnd, nint rect, int erase);

    readonly nint window;
    SdlPresenter? presenter;
    readonly Func<string, byte[]>? readAsset;
    readonly Func<string, Stream>? openAsset;
    readonly Dictionary<(float size, bool bold, int alignment), nint> formats = new();
    readonly record struct SceneImage(nint Handle, uint W, uint H)
    {
        internal long Bytes => checked((long)W * H * 4);
    }
    readonly Dictionary<string, SceneImage> images = new(StringComparer.OrdinalIgnoreCase);
    internal int SceneAssetCount => images.Count;
    internal long SceneBytes { get; private set; }
    internal long ScenePeakBytes { get; private set; }
    internal int SceneDecodes { get; private set; }
    internal int FormatCount => formats.Count;
    // Count premultiplied BGRA pixels. Pin every bitmap used this frame, even
    // when a crowd or an oversized background alone exceeds the idle budget.
    const long SceneBudget = 32L << 20;
    const int SceneSlots = 10;
    readonly List<string> recentImages = new();
    int pinnedImages;
    bool ownsCom;
    nint d2d, write, wic, target, brush, dc, dib, original, pixels;
    int width, height;

    // Use the SDK interfaces' inherited vtable slots directly. No COM RCWs or runtime code generation.
    static nint Slot(nint instance, int index) => (*(nint**)instance)[index];
    static void Release(nint value)
    {
        if (value != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Slot(value, 2))(value);
    }

    static void Check(int hr, string operation)
    {
        if (hr < 0) throw new InvalidOperationException($"{operation} failed (HRESULT 0x{hr:X8})");
    }

    public Graphics2D(nint hwnd, int width, int height, Func<string, byte[]>? readAsset = null,
        Func<string, Stream>? openAsset = null)
    {
        window = hwnd;
        this.readAsset = readAsset;
        this.openAsset = openAsset;
        try
        {
            int hr = CoInitializeEx(0, 2);
            // A caller that already initialized this thread as MTA owns the apartment.
            if (hr != unchecked((int)0x80010106)) Check(hr, "CoInitializeEx");
            ownsCom = hr >= 0;
            var factoryId = new Guid("06152247-6f50-465a-9245-118bfd3b6007");
            var writeId = new Guid("b859ee5a-d838-4b5b-a2e8-1adc7d93db48");
            var wicClass = new Guid("cacaf262-9370-4615-a13b-9f5539da4c0a");
            var wicId = new Guid("ec5ec8a9-c395-4314-9c77-54d7a935ff70");
            Check(D2D1CreateFactory(0, &factoryId, 0, out d2d), "D2D1CreateFactory");
            Check(DWriteCreateFactory(0, &writeId, out write), "DWriteCreateFactory");
            Check(CoCreateInstance(&wicClass, 0, 1, &wicId, out wic), "WIC factory");
            Resize(Math.Max(1, width), Math.Max(1, height));
            presenter = SdlPresenter.TryCreate(hwnd);
        }
        catch { Dispose(); throw; }
    }

    public void Resize(int width, int height)
    {
        if (width < 1 || height < 1 || (target != 0 && width == this.width && height == this.height)) return;
        uint bytes = checked((uint)(width * height * 4));
        ReleaseTarget();
        this.width = width;
        this.height = height;
        var header = new BitmapHeader { Size = 40, Width = width, Height = -height, Planes = 1, BitCount = 32, Bytes = bytes };
        dc = CreateCompatibleDC(0);
        if (dc == 0) throw new InvalidOperationException("CreateCompatibleDC failed");
        dib = CreateDIBSection(dc, &header, 0, out pixels, 0, 0);
        if (dib == 0) throw new InvalidOperationException("CreateDIBSection failed");
        original = SelectObject(dc, dib);
        if (original == 0) throw new InvalidOperationException("SelectObject failed");

        // DXGI_FORMAT_B8G8R8A8_UNORM / D2D1_ALPHA_MODE_IGNORE, one DIP per pixel.
        // D2D1_RENDER_TARGET_TYPE_SOFTWARE. This path always presents CPU DIB
        // pixels (including SDL), so avoid a second pool of driver textures.
        var props = new TargetProperties { Type = 1, Format = 87, AlphaMode = 3, DpiX = 96, DpiY = 96 };
        nint obj = 0;
        Check(((delegate* unmanaged[Stdcall]<nint, TargetProperties*, nint*, int>)Slot(d2d, 16))
            (d2d, &props, &obj), "CreateDCRenderTarget");
        target = obj;
        var area = new PixelRect { Right = width, Bottom = height };
        Check(((delegate* unmanaged[Stdcall]<nint, nint, PixelRect*, int>)Slot(target, 57))
            (target, dc, &area), "BindDC");
        var clear = new Color(0);
        Check(((delegate* unmanaged[Stdcall]<nint, Color*, nint, nint*, int>)Slot(target, 8))
            (target, &clear, 0, &obj), "CreateSolidColorBrush");
        brush = obj;
    }

    public void Begin(uint backgroundRgb)
    {
        pinnedImages = 0;
        var color = new Color(backgroundRgb);
        ((delegate* unmanaged[Stdcall]<nint, void>)Slot(target, 48))(target); // BeginDraw
        ((delegate* unmanaged[Stdcall]<nint, Color*, void>)Slot(target, 47))(target, &color); // Clear
    }

    public void End()
    {
        int hr = ((delegate* unmanaged[Stdcall]<nint, nint, nint, int>)Slot(target, 49))(target, 0, 0);
        if (hr == unchecked((int)0x8899000C)) // D2DERR_RECREATE_TARGET
        {
            ReleaseTarget();
            Resize(width, height);
            if (window != 0) InvalidateRect(window, 0, 0);
            return;
        }
        Check(hr, "EndDraw");
        TrimImages(0, 0);
        if (formats.Count > 96)
        {
            foreach (nint format in formats.Values) Release(format);
            formats.Clear();
        }
        if (window == 0) return;
        if (presenter != null)
        {
            try
            {
                GdiFlush();
                presenter.Present(pixels, width, height);
                return;
            }
            catch (Exception ex)
            {
                DetachPresenter();
                Console.WriteLine("SDL3 fallback: " + ex.Message);
            }
        }
        nint dst = GetDC(window);
        if (dst == 0) return;
        try { BitBlt(dst, 0, 0, width, height, dc, 0, 0, 0x00CC0020); } // SRCCOPY
        finally { ReleaseDC(window, dst); }
    }

    void SetColor(uint rgb, float alpha)
    {
        var color = new Color(rgb, alpha);
        ((delegate* unmanaged[Stdcall]<nint, Color*, void>)Slot(brush, 8))(brush, &color);
    }

    public void Rect(float x, float y, float w, float h, uint rgb, float opacity = 1f, float radius = 0f)
    {
        if (w <= 0 || h <= 0 || opacity <= 0) return;
        SetColor(rgb, opacity);
        var box = new Box(x, y, w, h);
        if (radius > 0)
        {
            var rounded = new RoundedBox { Bounds = box, RadiusX = radius, RadiusY = radius };
            ((delegate* unmanaged[Stdcall]<nint, RoundedBox*, nint, void>)Slot(target, 19))(target, &rounded, brush);
        }
        else ((delegate* unmanaged[Stdcall]<nint, Box*, nint, void>)Slot(target, 17))(target, &box, brush);
    }

    nint GetFormat(float size, bool bold, int alignment)
    {
        var key = (size, bold, alignment);
        if (formats.TryGetValue(key, out nint format)) return format;
        nint created = 0;
        fixed (char* family = fontFamily, locale = "zh-CN")
            Check(((delegate* unmanaged[Stdcall]<nint, char*, nint, uint, uint, uint, float, char*, nint*, int>)Slot(write, 15))
                (write, family, fontCollection, bold ? 700u : 400u, 0, 5, size, locale, &created), "CreateTextFormat");
        try
        {
            if (alignment != 0) Check(((delegate* unmanaged[Stdcall]<nint, int, int>)Slot(created, 3))(created, alignment), "SetTextAlignment");
            Check(((delegate* unmanaged[Stdcall]<nint, int, int>)Slot(created, 4))(created, 2), "SetParagraphAlignment");
            formats.Add(key, created);
            return created;
        }
        catch { Release(created); throw; }
    }

    public void Text(string text, float x, float y, float width, float height, float size, uint rgb, bool bold = false, bool center = false, float opacity = 1f, bool right = false)
    {
        if (string.IsNullOrEmpty(text) || size <= 0 || width <= 0 || height <= 0 || opacity <= 0) return;
        nint format = GetFormat(size, bold, center ? 2 : right ? 1 : 0);
        SetColor(rgb, opacity);
        var box = new Box(x, y, width, height);
        fixed (char* chars = text)
            ((delegate* unmanaged[Stdcall]<nint, char*, uint, nint, Box*, nint, uint, uint, void>)Slot(target, 27))
                (target, chars, (uint)text.Length, format, &box, brush, 2, 0); // Clip at the layout box.
    }

    void TrimImages(long incoming, int slots)
    {
        while (recentImages.Count > pinnedImages &&
               (recentImages.Count + slots > SceneSlots || SceneBytes > SceneBudget - incoming))
        {
            images.Remove(recentImages[0], out var bitmap);
            recentImages.RemoveAt(0);
            SceneBytes -= bitmap.Bytes;
            Release(bitmap.Handle);
        }
    }

    void TouchImage(string filename)
    {
        // Entries in the suffix have already been drawn this frame.
        for (int i = recentImages.Count - 1; i >= 0; i--)
        {
            if (!StringComparer.OrdinalIgnoreCase.Equals(filename, recentImages[i])) continue;
            if (i >= recentImages.Count - pinnedImages)
            {
                if (i == recentImages.Count - 1) return;
                pinnedImages--;
            }
            recentImages.RemoveAt(i);
            break;
        }
        recentImages.Add(filename);
        pinnedImages++;
    }

    public float AspectRatio(string filename, bool skin = false)
    {
        // WIC knows the actual image format, even for mislabeled assets.
        GetBitmap(filename, skin);
        if (skin)
        {
            var size = skinSizes[filename];
            return size.W / size.H;
        }
        var image = images[filename];
        return image.W / (float)image.H;
    }

    nint GetBitmap(string filename, bool skin = false)
    {
        if (skin && skinImages.TryGetValue(filename, out nint existing)) return existing;
        if (!skin && images.TryGetValue(filename, out var cached))
        {
            TouchImage(filename);
            return cached.Handle;
        }
        nint bitmap = ReadBitmap(filename,skin,out var size);
        try
        {
            if (skin) skinImages.Add(filename, bitmap);
            else
            {
                var image = new SceneImage(bitmap, size.Width, size.Height);
                long bytes = image.Bytes;
                TouchImage(filename);
                images.Add(filename, image);
                SceneBytes += bytes;
                ScenePeakBytes = Math.Max(ScenePeakBytes, SceneBytes);
                SceneDecodes++;
            }
            return bitmap;
        }
        catch { Release(bitmap); throw; }
    }

    nint ReadBitmap(string filename, bool skin, out PixelSize size, uint? tint = null)
    {
        nint stream = 0, decoder = 0, frame = 0, converter = 0, bitmap = 0;
        byte[]? buffer = null;
        try
        {
            if (openAsset == null && readAsset == null)
            {
                fixed (char* path = filename)
                    Check(((delegate* unmanaged[Stdcall]<nint, char*, nint, uint, uint, nint*, int>)Slot(wic, 3))
                        (wic, path, 0, 0x80000000, 0, &decoder), "WIC open " + filename);
            }
            else
            {
                // Keep one IStream reference through WIC's deferred pixel reads.
                if (openAsset != null) stream = AssetComStream.Create(openAsset(filename));
                else
                {
                    buffer = readAsset!(filename);
                    if (buffer.Length == 0) throw new InvalidDataException("Empty image: " + filename);
                    stream = AssetComStream.Create(new MemoryStream(buffer, writable: false));
                }
                if (stream == 0) throw new OutOfMemoryException("WIC asset stream");
                Check(((delegate* unmanaged[Stdcall]<nint, nint, nint, uint, nint*, int>)Slot(wic, 4))
                    (wic, stream, 0, 0, &decoder), "WIC stream " + filename);
            }
            Check(((delegate* unmanaged[Stdcall]<nint, uint, nint*, int>)Slot(decoder, 13))
                (decoder, 0, &frame), "GetFrame");
            uint w = 0, h = 0;
            Check(((delegate* unmanaged[Stdcall]<nint,uint*,uint*,int>)Slot(frame,3))(frame,&w,&h), "WIC frame size");
            size = new PixelSize { Width = w, Height = h };
            if (skin || tint.HasValue)
            {
                if (w is 0 or >8192 || h is 0 or >8192 || w*h > 16*1024*1024) throw new InvalidDataException("Skin dimensions");
                if (skin) skinSizes[filename] = (w,h);
            }
            else TrimImages(checked((long)w*h*4), 1);
            Check(((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(wic, 10))
                (wic, &converter), "CreateFormatConverter");
            var pbgra = new Guid("6fddc324-4e03-4bfe-b185-3d77768dc910");
            Check(((delegate* unmanaged[Stdcall]<nint, nint, Guid*, uint, nint, double, uint, int>)Slot(converter, 8))
                (converter, frame, &pbgra, 0, 0, 0, 0), "WIC convert to premultiplied BGRA");
            if (tint is uint rgb) MultiplyBitmap(converter,w,h,rgb,&bitmap);
            else if (!skin) CopySceneBitmap(converter, size, &bitmap);
            else Check(((delegate* unmanaged[Stdcall]<nint, nint, nint, nint*, int>)Slot(target, 5))
                (target, converter, 0, &bitmap), "CreateBitmapFromWicBitmap");
            return bitmap;
        }
        catch { Release(bitmap); throw; }
        finally
        {
            Release(converter);
            Release(frame);
            Release(decoder);
            // The D2D bitmap now owns its pixels. Drop the encoded source even
            // if a codec keeps a cloned cursor after releasing the decoder.
            AssetComStream.Close(stream);
            Release(stream);
            if (buffer != null) CryptographicOperations.ZeroMemory(buffer);
        }
    }

    // Upload rows directly so cached D2D images never keep a WIC decoder or its
    // IStream alive. Bound scratch space independently of the image height.
    byte[]? upload;
    void CopySceneBitmap(nint converter, PixelSize size, nint* bitmap)
    {
        var properties = new BitmapProperties { Format = 87, AlphaMode = 1, DpiX = 96, DpiY = 96 };
        Check(((delegate* unmanaged[Stdcall]<nint,PixelSize,byte*,uint,BitmapProperties*,nint*,int>)Slot(target,4))
            (target,size,null,0,&properties,bitmap),"CreateBitmap");
        uint stride = checked(size.Width*4);
        upload ??= new byte[256 * 1024];
        if (stride == 0 || stride > upload.Length) throw new InvalidDataException("Invalid image stride");
        int rows = upload.Length / (int)stride;
        fixed (byte* pixels = upload)
        {
            try
            {
                for (int y = 0; y < size.Height; y += rows)
                {
                    int count = Math.Min(rows, checked((int)size.Height) - y);
                    var rect = new PixelRect { Top = y, Right = (int)size.Width, Bottom = count };
                    // WICRect is (x,y,width,height). D2D1_RECT_U uses edge coordinates.
                    Check(((delegate* unmanaged[Stdcall]<nint,PixelRect*,uint,uint,byte*,int>)Slot(converter,7))
                        (converter,&rect,stride,stride*(uint)count,pixels),"CopyPixels");
                    rect.Bottom += y;
                    Check(((delegate* unmanaged[Stdcall]<nint,PixelRect*,byte*,uint,int>)Slot(*bitmap,10))
                        (*bitmap,&rect,pixels,stride),"CopyFromMemory");
                }
            }
            finally { CryptographicOperations.ZeroMemory(upload); }
        }
    }

    public void Image(string absolutePngPath, float x, float y, float w, float h, float opacity = 1f, float shade = 0)
    {
        if (w <= 0 || h <= 0 || opacity <= 0) return;
        nint bitmap = GetBitmap(absolutePngPath);
        var box = new Box(x, y, w, h);
        ((delegate* unmanaged[Stdcall]<nint, nint, Box*, float, uint, nint, void>)Slot(target, 26))
            (target, bitmap, &box, Math.Min(1f, opacity), 1, 0);
        // Reuse the scene bitmap's alpha mask without promoting the sprite to a persistent skin.
        if (shade > 0) PaintMask(bitmap, box, 0, shade * opacity);
    }

    public void Snapshot(string path)
    {
        if (pixels == 0) throw new ObjectDisposedException(nameof(Graphics2D));
        GdiFlush();
        int count = checked(width * height * 4);
        using var file = new BinaryWriter(File.Create(path));
        file.Write((ushort)0x4d42); file.Write(count + 54); file.Write(0); file.Write(54);
        file.Write(40); file.Write(width); file.Write(-height); // Top-down, BI_RGB, 32 bpp
        file.Write((ushort)1); file.Write((ushort)32);
        file.Write(0); file.Write(count); file.Write(0); file.Write(0); file.Write(0); file.Write(0);
        file.Write(new ReadOnlySpan<byte>((void*)pixels, count));
    }

    public void ReleaseSceneAssets()
    {
        ReleaseDialogueLayouts();
        foreach (var image in images.Values) Release(image.Handle);
        images.Clear();
        SceneBytes = ScenePeakBytes = 0;
        SceneDecodes = 0;
        recentImages.Clear();
        pinnedImages = 0;
        if (pixels != 0)
        {
            GdiFlush();
            CryptographicOperations.ZeroMemory(new Span<byte>((void*)pixels, checked(width * height * 4)));
        }
    }

    internal void RecreateTestTarget()
    {
        ReleaseTarget();
        Resize(width, height);
    }

    void ReleaseTarget()
    {
        ReleaseSceneAssets();
        foreach (nint skin in skinImages.Values) Release(skin);
        skinImages.Clear();
        skinSizes.Clear();
        Release(brush); brush = 0;
        Release(target); target = 0;
        if (original != 0) SelectObject(dc, original);
        if (dib != 0) DeleteObject(dib);
        if (dc != 0) DeleteDC(dc);
        original = dc = dib = pixels = 0;
    }

    // SDL restores the original WndProc when the external window is detached.
    public void DetachPresenter()
    {
        var current = presenter;
        presenter = null;
        current?.Dispose();
    }

    public void Dispose()
    {
        DetachPresenter();
        ReleaseTarget();
        ReleaseFonts();
        Release(wic); wic = 0;
        Release(write); write = 0;
        Release(d2d); d2d = 0;
        if (ownsCom) { CoUninitialize(); ownsCom = false; }
    }
}
