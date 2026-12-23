using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

// Static P/Invokes in this player are Windows system APIs. SDL is explicitly
// loaded by absolute path below, not via the current directory or PATH.
[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

internal static class PlayerModules
{
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern nint LoadLibraryExW(string file, nint reserved, uint flags);

    static JsonObject ReadPins()
    {
        using var stream = typeof(PlayerModules).Assembly.GetManifestResourceStream("Visunovia.ModulePins");
        return stream == null ? new JsonObject() : JsonNode.Parse(stream)!.AsObject();
    }

    static readonly JsonObject pins = ReadPins();

    // Keep a read-only sharing handle through process creation / LoadLibrary.
    // This checks the two shipped optional modules, not the publisher or the
    // trustworthiness of a game. The player and build environment must be trusted.
    static FileStream Verify(string path, string? digest)
    {
        if (!Path.IsPathFullyQualified(path) ||
            (File.GetAttributes(path) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0 ||
            (File.GetAttributes(Path.GetDirectoryName(path)!) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("Unexpected native module path");
        var file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            string hash = Convert.ToHexString(SHA256.HashData(file));
            if (digest != hash)
                throw new InvalidDataException("播放器组件与构建版本不匹配 " + Path.GetFileName(path));
            return file;
        }
        catch { file.Dispose(); throw; }
    }

    public static ScriptProcess StartHost(string path, string digest)
    {
        // The signed catalogue and the player's per-build pin must agree.
        using var verified = Verify(path, digest);
        return new ScriptProcess(path);
    }

    public static nint LoadSdl(string path)
    {
        using var verified = Verify(path, pins["sdl3/SDL3.dll"]?.GetValue<string>());
        const uint LoadLibrarySearchSystem32 = 0x800;
        nint module = LoadLibraryExW(path, 0, LoadLibrarySearchSystem32);
        return module != 0 ? module : throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}
