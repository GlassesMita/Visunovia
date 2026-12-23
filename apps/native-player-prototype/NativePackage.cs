using System.Buffers;
using System.Buffers.Binary;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

// VNPN/4 binds each release to one player and an optional static script host.
internal sealed partial class NativePackage : IDisposable
{
    const int HeaderSize = 32, TagSize = 16, MaxIndex = 16 << 20, MaxEntry = 256 << 20;
    readonly record struct Record(uint Number, uint Asset, long Offset, int Size, int Packed, byte[] Tag);
    internal const int BlockSize = 256 * 1024;
    sealed record Entry(int Size, Record[] Blocks);
    readonly Dictionary<string,Entry> records = new(StringComparer.OrdinalIgnoreCase);
    readonly FileStream file;
    readonly string virtualRoot;
    readonly byte[] header = new byte[HeaderSize];
    readonly object gate = new();
    // Share a bounded pool across the audio workers and WIC, without tying
    // large buffers to individual threads.
    readonly ArrayPool<byte> buffers = ArrayPool<byte>.Create(BlockSize, maxArraysPerBucket: 4);
    AesGcm? cipher;
    long blocksRead, decodedBytes;
    internal long BlocksRead => Interlocked.Read(ref blocksRead);
    internal long DecodedBytes => Interlocked.Read(ref decodedBytes);

    public uint Version => BinaryPrimitives.ReadUInt32LittleEndian(header.AsSpan(4));
    internal IEnumerable<string> EntryNames => records.Keys;
    public string SaveId { get; private set; } = "";
    public string? HostDigest { get; private set; }
    public bool Scripted { get; private set; }

    NativePackage(string path, string root)
    {
        virtualRoot = Path.GetFullPath(root);
        file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 4096, FileOptions.RandomAccess);
    }

    public static bool ReadBinding(Span<byte> slot)
    {
        using var source = typeof(NativePackage).Assembly.GetManifestResourceStream("Visunovia.ReleaseSlot")
            ?? throw new InvalidDataException("原生播放器缺少发行信息。");
        ReadOnlySpan<byte> prefix = "Visunovia.ReleaseSlot.v4:"u8;
        Span<byte> marker = stackalloc byte[prefix.Length];
        source.ReadExactly(marker);
        if (!marker.SequenceEqual(prefix)) throw new InvalidDataException("原生播放器发行标识无效。");
        source.ReadExactly(slot);
        source.ReadExactly(marker[..8]);
        if (!marker[..8].SequenceEqual(":EndSlot"u8)) throw new InvalidDataException("原生播放器发行信息无效。");
        return slot.ContainsAnyExcept((byte)'.');
    }

    public static NativePackage? Open(string path, string root, bool testing, ReadOnlySpan<byte> binding)
    {
        var package = new NativePackage(path, root);
        bool opened = false;
        try
        {
            package.file.ReadExactly(package.header);
            if (!package.header.AsSpan(0,4).SequenceEqual("VNPN"u8) || package.Version != 4)
                throw new InvalidDataException("此版本仅支持 VNPN/4 原生包，请从源工程重新导出。");
            if (binding.Length != BindingSize)
                throw new InvalidDataException("请使用与游戏包一起发行的原生播放器。");
            opened = package.Unlock(testing, binding);
            return opened ? package : null;
        }
        finally { if (!opened) package.Dispose(); }
    }

    bool Unlock(bool testing, ReadOnlySpan<byte> binding)
    {
        Span<byte> trailer = stackalloc byte[4];
        file.Position = file.Length - trailer.Length;
        file.ReadExactly(trailer);
        int size = BinaryPrimitives.ReadInt32LittleEndian(trailer);
        bool boundUser = header[24] == 2;
        Span<byte> envelope = stackalloc byte[boundUser ? EnvelopeSize : 0];
        long indexStart = file.Length - trailer.Length - TagSize - size - SignatureSize;
        long offset = HeaderSize + envelope.Length;
        if (size is < 1 or > MaxIndex || indexStart < offset)
            throw new InvalidDataException("原生包索引长度无效。");
        byte[] bytes = GC.AllocateUninitializedArray<byte>(size);
        try
        {
            if (!ReadIndex(testing, binding, trailer, indexStart, bytes, envelope)) return false;
            var index = JsonNode.Parse(bytes, documentOptions: new() { AllowDuplicateProperties = false })?.AsObject() ?? throw new InvalidDataException("原生包缺少索引。");
            SaveId = index["saveId"]?.GetValue<string>() ?? "";
            if (SaveId.Length != 24 || !SaveId.All(char.IsAsciiHexDigit) || index["rid"]?.ToString() != "win-x64")
                throw new InvalidDataException("原生包的存档标识或目标平台无效。");
            if (index["records"] is not JsonArray list || list.Count is < 1 or > 65536)
                throw new InvalidDataException("原生包的条目数无效。");
            if (index["chunkBytes"]?.GetValue<int>() != BlockSize)
                throw new InvalidDataException("不支持的原生包分片大小。");
            long dataEnd = indexStart;
            if (index.ContainsKey("volumes") || index.ContainsKey("dataDir"))
                dataEnd = MountVolumes(index, indexStart);
            uint number = 0;
            foreach (var row in list)
            {
                if (row is not JsonArray { Count: 3 } a) throw new InvalidDataException("包内条目格式错误。");
                var name = a[0]!.GetValue<string>();
                int length = a[1]!.GetValue<int>();
                if (name.Length is 0 or > 4096 || name.IndexOfAny(['\\',':','\0']) >= 0 ||
                    name.Split('/').Any(part => part is "" or "." or "..") || length is < 0 or > MaxEntry)
                    throw new InvalidDataException("包内路径或长度无效。");

                if (Path.GetExtension(name).ToLowerInvariant() is ".dll" or ".exe" or ".pdb" or ".vnscript" or ".cs")
                    throw new InvalidDataException("包内禁止脚本源码、调试符号或程序集。");
                int count = Math.Max(1, (length + BlockSize - 1) / BlockSize);
                if (a[2] is not JsonArray chunks || chunks.Count != count)
                    throw new InvalidDataException("原生包分片数量无效。");
                var blocks = new Record[count];
                uint asset = (uint)records.Count + 1;
                for (int i = 0; i < count; i++)
                {
                    int sizeIn = Math.Min(BlockSize, length - i * BlockSize);
                    if (chunks[i] is not JsonArray { Count: 2 } chunk)
                        throw new InvalidDataException("原生包分片格式无效。");
                    int packed = chunk[0]!.GetValue<int>();
                    var tag = new byte[TagSize + DigestSize];
                    if (!Convert.TryFromBase64String(chunk[1]?.GetValue<string>() ?? "", tag, out var written) || written != tag.Length)
                        throw new InvalidDataException("原生包分片认证信息无效。");
                    long end = checked(offset + packed);
                    if (packed < 0 || packed > sizeIn || (packed == 0 && sizeIn > 0) || end > dataEnd)
                        throw new InvalidDataException("原生包分片长度或偏移无效。");
                    blocks[i] = new Record(checked(++number), asset, offset, sizeIn, packed, tag);
                    offset = end;
                }
                if (!records.TryAdd(name, new Entry(length, blocks))) throw new InvalidDataException("包内路径重复。");
            }
            Scripted = records.ContainsKey("Runtime/VNScript/bundle.json");
            HostDigest = index["hostDigest"]?.GetValue<string>();
            var pin = binding[96..];
            if (Scripted != pin.ContainsAnyExcept((byte)0) || HostDigest != (Scripted ? Convert.ToHexString(pin) : null))
                throw new InvalidDataException("脚本宿主与本次发行的播放器不匹配。");
            if (offset != dataEnd || !records.ContainsKey("project.json") ||
                index["scripted"]?.GetValue<bool>() != Scripted)
                throw new InvalidDataException("原生包清单不完整。");
            return true;
        }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }

    void Decode(Record record, Span<byte> output)
    {
        if (output.Length != record.Size) throw new ArgumentException("Wrong asset buffer size");
        int rawLength = record.Packed;
        byte[] rented = buffers.Rent(rawLength);
        byte[]? compressed = null;
        try
        {
            var raw = rented.AsSpan(0, rawLength);
            if (record.Size != record.Packed) compressed = buffers.Rent(record.Packed);
            Span<byte> plain = compressed == null ? output : compressed.AsSpan(0, record.Packed);
            Span<byte> nonce = stackalloc byte[12];
            header.AsSpan(24,8).CopyTo(nonce);
            BinaryPrimitives.WriteUInt32BigEndian(nonce[8..], record.Number);
            lock (gate)
            {
                ReadPayload(record.Offset, raw);
                Span<byte> digest = stackalloc byte[DigestSize];
                SHA256.HashData(raw, digest);
                if (!CryptographicOperations.FixedTimeEquals(digest, record.Tag.AsSpan(TagSize)))
                    throw new InvalidDataException("包内资源分片未通过认证。");
                AssetCipher(record.Asset).Decrypt(nonce, raw, record.Tag.AsSpan(0, TagSize), plain, header);
            }
            if (compressed != null)
            {
                using var input = new MemoryStream(compressed, 0, record.Packed, writable: false);
                using var stream = new DeflateStream(input, CompressionMode.Decompress);
                stream.ReadExactly(output);
                if (stream.ReadByte() != -1) throw new InvalidDataException("解压后的条目大小不匹配。");
            }
            Interlocked.Increment(ref blocksRead);
            Interlocked.Add(ref decodedBytes, output.Length);
        }
        catch (AuthenticationTagMismatchException)
        {
            throw new InvalidDataException("包内资源分片未通过认证。");
        }
        finally
        {
            buffers.Return(rented);
            if (compressed != null)
            {
                CryptographicOperations.ZeroMemory(compressed.AsSpan(0, record.Packed));
                buffers.Return(compressed);
            }
        }
    }

    string Relative(string absolute) => Path.GetRelativePath(virtualRoot, absolute).Replace('\\','/');
    public bool Exists(string absolute) => records.ContainsKey(Relative(absolute));
    Entry Lookup(string absolute)
    {
        var path = Relative(absolute);
        return records.TryGetValue(path, out var entry) ? entry : throw new FileNotFoundException("游戏包内缺少 " + path);
    }

    public Stream OpenStream(string absolute) => new AssetStream(this, Lookup(absolute));

    public byte[] Read(string absolute) => Read(absolute, MaxEntry);
    public byte[] Read(string absolute, int maxBytes)
    {
        var entry = Lookup(absolute);
        if (entry.Size > maxBytes) throw new InvalidDataException("包内条目超出读取限制 " + Relative(absolute));
        var result = GC.AllocateUninitializedArray<byte>(entry.Size);
        try
        {
            int offset = 0;
            foreach (var block in entry.Blocks)
            {
                Decode(block, result.AsSpan(offset, block.Size));
                offset += block.Size;
            }
            return result;
        }
        catch
        {
            CryptographicOperations.ZeroMemory(result);
            throw;
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            CryptographicOperations.ZeroMemory(rootKey);
            cipher?.Dispose();
            foreach (var volume in volumes) volume.Source.Dispose();
            file.Dispose();
        }
    }
}
