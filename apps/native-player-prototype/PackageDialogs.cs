using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

internal static unsafe class PackageDialogs
{
    [StructLayout(LayoutKind.Sequential)]
    struct OpenFileName
    {
        public uint Size;
        public nint Owner, Instance;
        public char* Filter;
        public nint CustomFilter;
        public uint CustomFilterSize, FilterIndex;
        public char* File;
        public uint FileSize;
        public nint FileTitle;
        public uint FileTitleSize;
        public nint InitialDir;
        public char* Title;
        public uint Flags;
        public ushort FileOffset, ExtensionOffset;
        public char* DefaultExtension;
        public nint CustomData, Hook, TemplateName, Reserved;
        public uint ReservedSize, FlagsEx;
    }

    [DllImport("comdlg32")] static extern int GetOpenFileNameW(ref OpenFileName dialog);
    [DllImport("comdlg32")] static extern uint CommDlgExtendedError();
    [DllImport("user32", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int MessageBoxW(nint owner, string message, string title, uint flags);
    [DllImport("kernel32")] static extern nint GetModuleHandleW(nint name);
    [DllImport("user32", SetLastError = true)]
    static extern nint DialogBoxIndirectParamW(nint instance, ushort* template, nint owner,
        delegate* unmanaged[Stdcall]<nint, uint, nint, nint, nint> procedure, nint parameter);
    [DllImport("user32")] static extern nint SetWindowLongPtrW(nint hwnd, int index, nint value);
    [DllImport("user32")] static extern nint GetWindowLongPtrW(nint hwnd, int index);
    [DllImport("user32")] static extern uint GetDlgItemTextW(nint hwnd, int id, char* text, int capacity);
    [DllImport("user32")] static extern nint SendDlgItemMessageW(nint hwnd, int id, uint message, nint w, nint l);
    [DllImport("user32")] static extern int EndDialog(nint hwnd, nint result);

    public static string? PickPackage()
    {
        const string title = "打开 Visunovia 游戏包";
        const uint Explorer = 0x80000, FileMustExist = 0x1000, PathMustExist = 0x800,
            HideReadOnly = 4, NoChangeDir = 8, DontAddToRecent = 0x2000000;
        var path = new char[32768];
        fixed (char* file = path, filter = "Visunovia 游戏包 (*.vnpkg)\0*.vnpkg\0\0",
               caption = title, extension = "vnpkg")
        {
            var dialog = new OpenFileName {
                Size = (uint)sizeof(OpenFileName), Filter = filter, FilterIndex = 1, Title = caption,
                File = file, FileSize = (uint)path.Length, DefaultExtension = extension,
                Flags = Explorer | FileMustExist | PathMustExist | HideReadOnly | NoChangeDir | DontAddToRecent
            };
            while (GetOpenFileNameW(ref dialog) != 0)
            {
                string selected = new(file);
                if (selected.EndsWith(".vnpkg", StringComparison.OrdinalIgnoreCase) && File.Exists(selected))
                    return selected;
                MessageBoxW(0, "请选择已有的 .vnpkg 游戏包。", title, 0x30);
                file[0] = '\0';
            }
            uint error = CommDlgExtendedError();
            if (error != 0) throw new InvalidOperationException($"无法打开文件选择器（0x{error:X}）。");
            return null;
        }
    }

    const int Input = 100, Capacity = 32768;
    const ushort Ok = 1, Cancel = 2;

    public static string? AskPassphrase(bool retry)
    {
        // The native dialog loop supplies Tab, Enter and Esc without a second app message pump.
        var buffer = new char[Capacity];
        try
        {
            fixed (char* text = buffer)
            fixed (ushort* template = PasswordTemplate(retry))
            {
                nint result = DialogBoxIndirectParamW(GetModuleHandleW(0), template, 0, &PasswordProc, (nint)text);
                if (result < 0)
                    throw new InvalidOperationException($"无法打开口令输入框（{Marshal.GetLastWin32Error()}）。");
                // EndDialog returns zero on cancel and one plus the exact UTF-16 length on OK.
                return result == 0 ? null : new string(text, 0, (int)result - 1);
            }
        }
        finally { Array.Clear(buffer); }
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvStdcall)])]
    static nint PasswordProc(nint hwnd, uint message, nint w, nint l)
    {
        const int UserData = -21;
        const uint InitDialog = 0x110, Command = 0x111, Close = 0x10, LimitText = 0xc5;
        if (message == InitDialog)
        {
            SetWindowLongPtrW(hwnd, UserData, l);
            SendDlgItemMessageW(hwnd, Input, LimitText, Capacity - 1, 0);
            return 1; // Give focus to the first tab stop, the password edit.
        }
        if (message == Command && (ushort)w == Ok)
        {
            var buffer = (char*)GetWindowLongPtrW(hwnd, UserData);
            uint length = GetDlgItemTextW(hwnd, Input, buffer, Capacity);
            EndDialog(hwnd, 1 + (int)length);
            return 1;
        }
        if (message == Close || (message == Command && (ushort)w == Cancel))
        {
            EndDialog(hwnd, 0);
            return 1;
        }
        return 0;
    }

    // Standard DLGTEMPLATE is packed in 16-bit words. Each DLGITEMTEMPLATE starts
    // on a DWORD boundary. Coordinates are dialog units relative to the chosen font.
    static ushort[] PasswordTemplate(bool retry)
    {
        const uint Popup = 0x80000000, Caption = 0x00c00000, SystemMenu = 0x80000,
            Center = 0x800, ModalFrame = 0x80, SetFont = 0x40, ChildVisible = 0x50000000,
            TabStop = 0x10000, Password = 0x20, AutoHScroll = 0x80, ClientEdge = 0x200;
        const ushort Button = 0x80, Edit = 0x81, Label = 0x82;
        var words = new List<ushort>(160);
        void Dword(uint value)
        {
            words.Add((ushort)value);
            words.Add((ushort)(value >> 16));
        }
        void Text(string value)
        {
            foreach (char c in value) words.Add(c);
            words.Add(0);
        }
        void Item(ushort type, ushort id, string title, ushort x, ushort y, ushort width, ushort height,
            uint style = 0, uint extended = 0)
        {
            if ((words.Count & 1) != 0) words.Add(0);
            Dword(ChildVisible | style);
            Dword(extended);
            words.AddRange([x, y, width, height, id, 0xffff, type]);
            Text(title);
            words.Add(0);
        }

        Dword(Popup | Caption | SystemMenu | Center | ModalFrame | SetFont);
        Dword(0);
        words.AddRange([4, 0, 0, 224, 84, 0, 0]); // item count, bounds, default menu and class
        Text("Visunovia · 游戏包口令");
        words.Add(10);
        Text("Microsoft YaHei UI");
        Item(Label, 0xffff, retry ? "口令不正确，请重新输入。" : "请输入游戏包口令。", 12, 10, 200, 13);
        Item(Edit, Input, "", 12, 26, 200, 17, TabStop | Password | AutoHScroll, ClientEdge);
        Item(Button, Ok, "确定", 106, 55, 50, 18, TabStop | 1); // BS_DEFPUSHBUTTON
        Item(Button, Cancel, "取消", 162, 55, 50, 18, TabStop);
        return words.ToArray();
    }
}
