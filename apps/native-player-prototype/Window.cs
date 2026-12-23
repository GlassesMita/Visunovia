using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

// The same Win32 window procedure drives interactive playback and hidden ZIP tests.
internal static unsafe class Window
{
    const uint Overlapped = 0x00cf0000;
    const string DefaultClass = "VisunoviaWndClass";
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct MouseTracking { public int Size, Flags; public nint Window; public uint HoverTime; }
    [StructLayout(LayoutKind.Sequential)]
    struct MonitorInfo { public int Size; public Rect Monitor, Work; public int Flags; }
    [StructLayout(LayoutKind.Sequential)]
    struct WndClass
    {
        public uint Style;
        public delegate* unmanaged[Stdcall]<nint,uint,nint,nint,nint> Callback;
        public int ClassExtra, WindowExtra;
        public nint Instance, Icon, Cursor, Background, MenuName;
        public char* ClassName;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Message
    {
        public nint Hwnd;
        public uint Id;
        public nint W, L;
        public uint Time;
        public int X, Y;
        public uint Private;
    }
    [DllImport("kernel32")] static extern nint GetModuleHandleW(nint name);
    [DllImport("user32")] static extern int SetProcessDpiAwarenessContext(nint context);
    [DllImport("user32")] static extern ushort RegisterClassW(ref WndClass wc);
    [DllImport("user32")] static extern int GetClassNameW(nint hwnd, char* name, int count);
    [DllImport("user32")] static extern nint LoadCursorW(nint instance, nint id);
    [DllImport("user32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern nint CreateWindowExW(uint exStyle,string cls,string title,uint style,int x,int y,
        int width,int height,nint parent,nint menu,nint instance,nint data);
    [DllImport("user32")] static extern int DestroyWindow(nint hwnd);
    [DllImport("user32")] static extern int ShowWindow(nint hwnd,int show);
    [DllImport("user32")] static extern int GetMessageW(out Message msg,nint hwnd,uint first,uint last);
    [DllImport("user32")] static extern int TranslateMessage(ref Message msg);
    [DllImport("user32")] static extern nint DispatchMessageW(ref Message msg);
    [DllImport("user32")] static extern nint DefWindowProcW(nint hwnd,uint msg,nint w,nint l);
    [DllImport("user32")] static extern void PostQuitMessage(int result);
    [DllImport("user32")] static extern nint SendMessageW(nint hwnd,uint msg,nint w,nint l);
    [DllImport("user32")] static extern nint BeginPaint(nint hwnd,void* ps);
    [DllImport("user32")] static extern int EndPaint(nint hwnd,void* ps);
    [DllImport("user32")] static extern int InvalidateRect(nint hwnd,nint rect,int erase);
    [DllImport("user32")] static extern int GetClientRect(nint hwnd,out Rect rect);
    [DllImport("user32")] static extern int GetWindowRect(nint hwnd,out Rect rect);
    [DllImport("user32")] static extern int AdjustWindowRect(ref Rect rect,uint style,int menu);
    [DllImport("user32")] static extern nint MonitorFromWindow(nint hwnd,uint flags);
    [DllImport("user32")] static extern int GetMonitorInfoW(nint monitor,ref MonitorInfo info);
    [DllImport("user32")] static extern nint SetWindowLongPtrW(nint hwnd,int index,nint value);
    [DllImport("user32")] static extern int SetWindowPos(nint hwnd,nint after,int x,int y,int w,int h,uint flags);
    [DllImport("user32")] static extern nuint SetTimer(nint hwnd,nuint id,uint ms,nint proc);
    [DllImport("user32")] static extern int KillTimer(nint hwnd,nuint id);
    [DllImport("user32")] static extern int TrackMouseEvent(ref MouseTracking tracking);
    [DllImport("user32",CharSet=CharSet.Unicode)]
    public static extern int MessageBoxW(nint hwnd,string text,string caption,uint style);

    static nint handle;
    static Game? game;
    static Rect normal;
    static bool fullscreen, trackingLeave;
    static Exception? failure;
    public static bool ConfirmScripts() => MessageBoxW(handle,
        "本游戏包含 C# 脚本，将以当前用户权限在独立进程运行。请仅运行来自可信来源的游戏。\n\n允许本次运行吗？",
        "Visunovia · VNScript", 0x134) == 6;

    public static void Quit() => PostQuitMessage(0);
    public static void ScriptError(string message) => MessageBoxW(handle, message, "Visunovia · VNScript", 0x10);
    public static void Run(Game player, string? scenario, bool restore)
    {
        SetProcessDpiAwarenessContext(-4);
        string cls = player.Story.WindowClass;
        if (cls.Length == 0) cls = DefaultClass;
        if (cls.Length > 255 || cls[0] == '#' || cls.Trim() != cls ||
            cls.Any(c => char.IsControl(c) || c is '\u2028' or '\u2029'))
            throw new InvalidDataException("无效的窗口类名");
        var wc = new WndClass { Callback = &Procedure, Instance = GetModuleHandleW(0), Cursor = LoadCursorW(0,32512) };
        fixed (char* name = cls)
        {
            wc.ClassName = name;
            if (RegisterClassW(ref wc) == 0) throw new Exception("RegisterClassW");
        }
        var size = new Rect { Right = 1280, Bottom = 720 };
        AdjustWindowRect(ref size, Overlapped, 0);
        handle = CreateWindowExW(0, cls, player.Story.Title + "  ·  Visunovia", Overlapped,
            int.MinValue,0,size.Right-size.Left,size.Bottom-size.Top,0,0,wc.Instance,0);
        if (handle == 0) throw new Exception("CreateWindowExW " + Marshal.GetLastWin32Error());
        try
        {
            if (scenario == null) FitInitialWindow();
            GetClientRect(handle, out var client);
            player.Attach(handle, client.Right, client.Bottom);
            game = player;
            if (scenario != null)
            {
                char* name = stackalloc char[256];
                string registered = new(name, 0, GetClassNameW(handle, name, 256));
                if (registered != cls) throw new InvalidOperationException("Window class mismatch");
                Console.WriteLine("Window class=" + registered);
                if (restore)
                {
                    SetWindowPos(handle,0,0,0,1024,650,0x16);
                    if (failure != null) throw failure;
                    Check.Restore(player, scenario);
                }
                else Check.Run(player, scenario);
                return;
            }
            ShowWindow(handle,5);
            int next;
            while ((next = GetMessageW(out var msg,0,0,0)) > 0)
            {
                TranslateMessage(ref msg);
                DispatchMessageW(ref msg);
            }
            if (next < 0) throw new Exception("GetMessageW");
            if (failure != null) throw failure;
        }
        finally
        {
            game = null;
            player.DetachPresenter();
            if (handle != 0) DestroyWindow(handle);
        }
    }

    static void FitInitialWindow()
    {
        // Measure the hidden window's actual frame on the monitor Windows chose.
        var mi = new MonitorInfo { Size = sizeof(MonitorInfo) };
        if (GetMonitorInfoW(MonitorFromWindow(handle,2),ref mi) == 0 ||
            GetWindowRect(handle,out var outer) == 0 || GetClientRect(handle,out var client) == 0) return;
        int frameW = outer.Right - outer.Left - client.Right;
        int frameH = outer.Bottom - outer.Top - client.Bottom;
        int workW = mi.Work.Right - mi.Work.Left;
        int workH = mi.Work.Bottom - mi.Work.Top;
        const int margin = 16;
        // Whole multiples preserve a 16:9 client, capped at 1280 x 720.
        int unit = Math.Min(80, Math.Min((workW - frameW - 2 * margin) / 16,
                                         (workH - frameH - 2 * margin) / 9));
        if (unit <= 0) return;
        int width = frameW + unit * 16, height = frameH + unit * 9;
        SetWindowPos(handle,0,mi.Work.Left + (workW - width) / 2,mi.Work.Top + (workH - height) / 2,
            width,height,0x14); // SWP_NOZORDER | SWP_NOACTIVATE
    }

    public static void Key(int vk)
    {
        SendMessageW(handle,0x100,vk,0);
        if (failure != null) throw failure;
    }
    public static void Click(int x,int y)
    {
        SendMessageW(handle,0x201,1,(y << 16) | (x & 65535));
        if (failure != null) throw failure;
    }
    public static void MoveMouse(int x,int y)
    {
        SendMessageW(handle,0x200,0,(y << 16) | (x & 65535));
        if (failure != null) throw failure;
    }
    public static void LeaveMouse()
    {
        SendMessageW(handle,0x2a3,0,0);
        if (failure != null) throw failure;
    }
    public static void Animate()
    {
        if (game != null && !game.Test) SetTimer(handle,1,16,0);
    }
    static void ToggleFullscreen()
    {
        Rect bounds;
        if (fullscreen) bounds = normal;
        else
        {
            GetWindowRect(handle,out normal);
            var mi = new MonitorInfo { Size = sizeof(MonitorInfo) };
            if (GetMonitorInfoW(MonitorFromWindow(handle,2),ref mi) == 0) return;
            bounds = mi.Monitor;
        }
        fullscreen = !fullscreen;
        SetWindowLongPtrW(handle,-16,fullscreen ? unchecked((int)0x90000000) : (int)(Overlapped|0x10000000));
        SetWindowPos(handle,0,bounds.Left,bounds.Top,bounds.Right-bounds.Left,bounds.Bottom-bounds.Top,0x24);
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvStdcall)])]
    static nint Procedure(nint hwnd,uint message,nint w,nint l)
    {
        try
        {
            var g = game;
            if (message == 2) { handle=0; PostQuitMessage(0); return 0; }
            if (message == 0x24 && l != 0) // MINMAXINFO.ptMinTrackSize
            {
                ((int*)l)[6]=640; ((int*)l)[7]=390; return 0;
            }
            if (g == null) return DefWindowProcW(hwnd,message,w,l);
            switch (message)
            {
                case 0x0f:
                    byte* paint = stackalloc byte[96];
                    BeginPaint(hwnd,paint);
                    try { g.Draw(); } finally { EndPaint(hwnd,paint); }
                    return 0;
                case 0x10: Quit(); return 0;
                case 0x14: return 1;
                case 0x1c: // Pause response deadlines while another application is active.
                    g.Focus(w!=0);
                    break;
                case 0x05:
                    if (w != 1 && GetClientRect(hwnd,out var size)!=0 && size.Right>0 && size.Bottom>0)
                        g.Resize(size.Right,size.Bottom);
                    break;
                case 0x02e0:
                    var r = *(Rect*)l;
                    SetWindowPos(hwnd,0,r.Left,r.Top,r.Right-r.Left,r.Bottom-r.Top,0x14);
                    return 0;
                case 0x100:
                    if ((l & (1 << 30))!=0 && w!=8) return 0;
                    if (w==0x7a && !g.Test) ToggleFullscreen();
                    else if (w==27 && fullscreen && !g.SlotsOpen && !g.OverlayOpen) ToggleFullscreen();
                    else if (!g.Key((int)w)) { Quit(); return 0; }
                    break;
                case 0x200:
                    if (!trackingLeave && !g.Test)
                    {
                        var tracking = new MouseTracking { Size=sizeof(MouseTracking), Flags=2, Window=hwnd };
                        trackingLeave = TrackMouseEvent(ref tracking)!=0;
                    }
                    if (!g.Hover((short)(int)l,(short)((int)l>>16))) return 0;
                    break;
                case 0x2a3: // WM_MOUSELEAVE also fires when crossing straight into the title bar.
                    trackingLeave=false;
                    if (!g.Hover(-1,-1)) return 0;
                    break;
                case 0x201: g.Click((short)(int)l,(short)((int)l>>16)); break;
                case 0x204: g.ContextMenu(); break;
                case 0x20a: g.Wheel((short)((int)w>>16)); break;
                case 0x113:
                    if (w!=1 || g.Test) return 0;
                    g.PollClock();
                    if (!g.Animating) KillTimer(hwnd,1);
                    break;
                default: return DefWindowProcW(hwnd,message,w,l);
            }
            InvalidateRect(hwnd,0,0);
            return 0;
        }
        catch(ScriptFailureException ex) when (game is { Test: false })
        {
            // Never continue from a half-completed custom event or retry it.
            try
            {
                game.ScriptFailed(ex);
                InvalidateRect(hwnd,0,0);
            }
            catch (Exception fatal) { failure=fatal; PostQuitMessage(1); }
            return 0;
        }
        catch(Exception ex)
        {
            failure = ex;
            PostQuitMessage(1);
            return 0;
        }
    }
}
