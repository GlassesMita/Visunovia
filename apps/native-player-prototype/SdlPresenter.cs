using System.Runtime.InteropServices;

// Optional presentation of the same top-down D2D DIB. Win32 owns the HWND,
// its class, the message loop, and all player input.
internal sealed unsafe class SdlPresenter : IDisposable
{
    const uint Video = 0x20;
    const uint Bgra32 = 0x16362004; // SDL_PIXELFORMAT_ARGB8888 on little-endian Windows
    const int Streaming = 1;

    // Keep the module loaded for the process lifetime. A fallback in WM_PAINT
    // can restore our WndProc while SDL's outer window proc is still on the stack.
    static nint module;
    static nint Api(string name) => NativeLibrary.GetExport(module, name);
    nint window, renderer, texture;
    int width, height;
    bool initialized, presented;
    delegate* unmanaged[Cdecl]<void> quit;
    delegate* unmanaged[Cdecl]<nint, void> destroyWindow, destroyRenderer, destroyTexture;
    delegate* unmanaged[Cdecl]<nint, nint, nint, int, byte> updateTexture;
    delegate* unmanaged[Cdecl]<nint, nint, nint, nint, byte> renderTexture;
    delegate* unmanaged[Cdecl]<nint, byte> present;
    delegate* unmanaged[Cdecl]<uint, uint, void> flushEvents;

    SdlPresenter() { }

    public static SdlPresenter? TryCreate(nint hwnd)
    {
        string? choice = Environment.GetEnvironmentVariable("VISUNOVIA_RENDERER");
        if (hwnd == 0 || string.Equals(choice, "win32", StringComparison.OrdinalIgnoreCase)) return null;
        string path = Path.Combine(AppContext.BaseDirectory, "SDL3.dll");
        if (!File.Exists(path))
        {
            if (string.Equals(choice, "sdl3", StringComparison.OrdinalIgnoreCase))
                Console.WriteLine("SDL3 fallback: missing SDL3.dll beside the player");
            return null;
        }
        var result = new SdlPresenter();
        try
        {
            if (module == 0) module = PlayerModules.LoadSdl(path);
            result.Attach(hwnd);
            return result;
        }
        catch (Exception ex)
        {
            result.Dispose();
            Console.WriteLine("SDL3 fallback: " + ex.Message);
            return null;
        }
    }

    static void Check(bool success, string operation)
    {
        if (success) return;
        nint error = ((delegate* unmanaged[Cdecl]<nint>)Api("SDL_GetError"))();
        throw new InvalidOperationException($"{operation}: {Marshal.PtrToStringUTF8(error)}");
    }

    void Attach(nint hwnd)
    {
        // Resolve cleanup functions before taking ownership of any resource.
        quit = (delegate* unmanaged[Cdecl]<void>)Api("SDL_Quit");
        destroyWindow = (delegate* unmanaged[Cdecl]<nint, void>)Api("SDL_DestroyWindow");
        destroyRenderer = (delegate* unmanaged[Cdecl]<nint, void>)Api("SDL_DestroyRenderer");
        destroyTexture = (delegate* unmanaged[Cdecl]<nint, void>)Api("SDL_DestroyTexture");
        updateTexture = (delegate* unmanaged[Cdecl]<nint, nint, nint, int, byte>)Api("SDL_UpdateTexture");
        renderTexture = (delegate* unmanaged[Cdecl]<nint, nint, nint, nint, byte>)Api("SDL_RenderTexture");
        present = (delegate* unmanaged[Cdecl]<nint, byte>)Api("SDL_RenderPresent");
        flushEvents = (delegate* unmanaged[Cdecl]<uint, uint, void>)Api("SDL_FlushEvents");

        ((delegate* unmanaged[Cdecl]<void>)Api("SDL_SetMainReady"))();
        fixed (byte* hint = "SDL_WINDOWS_ENABLE_MESSAGELOOP"u8, value = "0"u8)
            Check(((delegate* unmanaged[Cdecl]<byte*, byte*, int, byte>)Api("SDL_SetHintWithPriority"))(hint, value, 2) != 0, "SDL_SetHintWithPriority");
        initialized = true; // SDL_Quit also cleans up a partially failed SDL_Init.
        Check(((delegate* unmanaged[Cdecl]<uint, byte>)Api("SDL_Init"))(Video) != 0, "SDL_Init");
        nint driver = ((delegate* unmanaged[Cdecl]<nint>)Api("SDL_GetCurrentVideoDriver"))();
        if (Marshal.PtrToStringUTF8(driver) != "windows")
            throw new InvalidOperationException("SDL video driver cannot wrap a Win32 HWND");

        var destroyProperties = (delegate* unmanaged[Cdecl]<uint, void>)Api("SDL_DestroyProperties");
        uint props = ((delegate* unmanaged[Cdecl]<uint>)Api("SDL_CreateProperties"))();
        Check(props != 0, "SDL_CreateProperties");
        try
        {
            fixed (byte* key = "SDL.window.create.win32.hwnd"u8)
                Check(((delegate* unmanaged[Cdecl]<uint, byte*, nint, byte>)Api("SDL_SetPointerProperty"))(props, key, hwnd) != 0, "SDL_SetPointerProperty");
            window = ((delegate* unmanaged[Cdecl]<uint, nint>)Api("SDL_CreateWindowWithProperties"))(props);
            Check(window != 0, "SDL_CreateWindowWithProperties");
        }
        finally { destroyProperties(props); }
        renderer = ((delegate* unmanaged[Cdecl]<nint, nint, nint>)Api("SDL_CreateRenderer"))(window, 0);
        Check(renderer != 0, "SDL_CreateRenderer");
    }

    public void Present(nint pixels, int w, int h)
    {
        // Discard SDL copies of native input, without pumping a second message loop.
        flushEvents(0, 0xffff);
        if (width != w || height != h)
        {
            if (texture != 0) destroyTexture(texture);
            texture = 0;
            texture = ((delegate* unmanaged[Cdecl]<nint, uint, int, int, int, nint>)Api("SDL_CreateTexture"))
                (renderer, Bgra32, Streaming, w, h);
            Check(texture != 0, "SDL_CreateTexture");
            // Direct2D ignores the alpha byte of this opaque DIB.
            Check(((delegate* unmanaged[Cdecl]<nint, uint, byte>)Api("SDL_SetTextureBlendMode"))(texture, 0) != 0, "SDL_SetTextureBlendMode");
            width = w;
            height = h;
        }
        Check(updateTexture(texture, 0, pixels, checked(w * 4)) != 0, "SDL_UpdateTexture");
        Check(renderTexture(renderer, texture, 0, 0) != 0, "SDL_RenderTexture");
        Check(present(renderer) != 0, "SDL_RenderPresent");
        if (!presented)
        {
            nint name = ((delegate* unmanaged[Cdecl]<nint, nint>)Api("SDL_GetRendererName"))(renderer);
            Console.WriteLine($"SDL3 presented renderer={Marshal.PtrToStringUTF8(name)} size={w}x{h}");
            presented = true;
        }
    }

    public void Dispose()
    {
        if (texture != 0) { destroyTexture(texture); texture = 0; }
        if (renderer != 0) { destroyRenderer(renderer); renderer = 0; }
        if (window != 0) { destroyWindow(window); window = 0; }
        if (initialized) { quit(); initialized = false; }
    }
}
