using System.Buffers.Binary;
using System.Text.Json.Nodes;

internal sealed partial class NativePackage
{
    const int PartHeaderSize = 24;
    sealed record Volume(long Start, long End, FileStream Source);
    readonly List<Volume> volumes = new();

    static bool ValidDirectory(string name)
    {
        if (name.Length is < 3 or > 96) return false;
        var components = name.Split('.');
        if (components.Length < 2) return false;
        foreach (var part in components)
            if (part.Length == 0 || !char.IsAsciiLetterUpper(part[0]) || !part.All(char.IsAsciiLetterOrDigit))
                return false;
        string first = components[0].ToUpperInvariant();
        return first is not ("CON" or "NUL" or "PRN" or "AUX") &&
            !(first.Length == 4 && first[3] is >= '1' and <= '9' && first[..3] is "COM" or "LPT");
    }

    static IEnumerable<string> Discover(string root, int depth = 0)
    {
        if (depth > 16 || !Directory.Exists(root) || File.GetAttributes(root).HasFlag(FileAttributes.ReparsePoint))
            throw new InvalidDataException("分卷目录缺失、嵌套过深或包含重解析点。");
        foreach (string path in Directory.EnumerateFileSystemEntries(root))
        {
            var attrs = File.GetAttributes(path);
            if ((attrs & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException("分卷目录不支持链接。");
            if ((attrs & FileAttributes.Directory) != 0)
            {
                foreach (string nested in Discover(path, depth + 1)) yield return nested;
            }
            else if (path.EndsWith(".vnpkg", StringComparison.OrdinalIgnoreCase)) yield return path;
        }
    }

    // The signed directory fixes identity, order and lengths. Never use a
    // filename, sort order or modification time to decide which data wins.
    long MountVolumes(JsonObject index, long masterEnd)
    {
        if (index["volumes"] is not JsonArray { Count: >= 1 and <= 1024 } table ||
            index["dataDir"]?.GetValue<string>() is not string dir || !ValidDirectory(dir))
            throw new InvalidDataException("分卷目录或清单无效。");
        string root = Path.Combine(Path.GetDirectoryName(file.Name)!, dir);
        var directory = new Dictionary<string, (int Id, long Size)>(StringComparer.OrdinalIgnoreCase);
        var lengths = new HashSet<long> { file.Length };
        for (int i = 0; i < table.Count; i++)
        {
            if (table[i] is not JsonArray { Count: 2 } row || row[0]?.GetValue<string>() is not { Length: 32 } id ||
                !id.All(char.IsAsciiHexDigit) || row[1]?.GetValue<long>() is not long size || size < 1 ||
                size > 1L << 30 || !lengths.Add(size + PartHeaderSize) || !directory.TryAdd(id, (i, size)))
                throw new InvalidDataException("分卷标识、长度或数量无效。");
        }
        var sources = new FileStream?[table.Count];
        try
        {
            Span<byte> part = stackalloc byte[PartHeaderSize];
            foreach (string path in Discover(root))
            {
                var source = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1, FileOptions.RandomAccess);
                try
                {
                    if (source.Length <= PartHeaderSize) throw new InvalidDataException("分卷过短。");
                    source.ReadExactly(part);
                    if (!part[..4].SequenceEqual("VNPS"u8) || BinaryPrimitives.ReadUInt32LittleEndian(part[4..]) != 2 ||
                        !directory.Remove(Convert.ToHexString(part[8..]), out var item) ||
                        source.Length - PartHeaderSize != item.Size)
                        throw new InvalidDataException("分卷重复、损坏或与本次发行不匹配。");
                    sources[item.Id] = source;
                }
                catch { source.Dispose(); throw; }
            }
            if (directory.Count != 0) throw new InvalidDataException("游戏分卷不完整。");
            long end = masterEnd;
            foreach (var source in sources)
            {
                long start = end;
                end = checked(start + (source!.Length - PartHeaderSize));
                volumes.Add(new Volume(start, end, source));
            }
            return end;
        }
        catch
        {
            foreach (var source in sources) source?.Dispose();
            volumes.Clear();
            throw;
        }
    }

    // Read directly into the caller's one-block ciphertext buffer, even when
    // a record crosses a volume boundary. Authentication precedes decoding.
    void ReadPayload(long offset, Span<byte> raw)
    {
        if (volumes.Count == 0 || offset < volumes[0].Start)
        {
            int take = volumes.Count == 0 ? raw.Length : (int)Math.Min(raw.Length, volumes[0].Start - offset);
            file.Position = offset;
            file.ReadExactly(raw[..take]);
            raw = raw[take..];
            if (raw.IsEmpty) return;
            offset += take;
        }
        int lo = 0, hi = volumes.Count;
        while (lo < hi)
        {
            int mid = (lo + hi) / 2;
            if (offset < volumes[mid].End) hi = mid;
            else lo = mid + 1;
        }
        while (!raw.IsEmpty)
        {
            var volume = volumes[lo++];
            int count = (int)Math.Min(raw.Length, volume.End - offset);
            volume.Source.Position = PartHeaderSize + offset - volume.Start;
            volume.Source.ReadExactly(raw[..count]);
            raw = raw[count..];
            offset += count;
        }
    }
}
