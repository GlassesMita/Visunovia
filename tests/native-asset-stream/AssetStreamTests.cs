using System.Runtime.InteropServices;

internal static unsafe class AssetStreamTests
{
    [DllImport("ole32")]
    static extern int CreateStreamOnHGlobal(nint storage, int release, out nint stream);

    static nint Slot(nint p, int index) => (*(nint**)p)[index];
    static uint AddRef(nint p) => ((delegate* unmanaged[Stdcall]<nint, uint>)Slot(p, 1))(p);
    static uint Release(nint p) => ((delegate* unmanaged[Stdcall]<nint, uint>)Slot(p, 2))(p);
    static int Read(nint p, byte* buffer, uint count, uint* read) =>
        ((delegate* unmanaged[Stdcall]<nint, byte*, uint, uint*, int>)Slot(p, 3))(p, buffer, count, read);
    static int Seek(nint p, long offset, uint origin, long* position = null) =>
        ((delegate* unmanaged[Stdcall]<nint, long, uint, long*, int>)Slot(p, 5))(p, offset, origin, position);
    static nint Clone(nint p)
    {
        nint clone;
        Check(((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(p, 13))(p, &clone) == 0 && clone != p && clone != 0);
        return clone;
    }

    static void Check(bool success, [System.Runtime.CompilerServices.CallerArgumentExpression(nameof(success))] string? test = null)
    {
        if (!success) throw new Exception("Failed: " + test);
    }

    static void Main(string[] args)
    {
        if (args is ["--mp3", var path])
        {
            RepeatMp3(Path.GetFullPath(path));
            return;
        }
        Check(args.Length == 0);
        var data = new byte[350021];
        new Random(42).NextBytes(data);
        var source = new FragmentedStream(data) { Position = 2 };
        nint p = AssetComStream.Create(source);
        Check(AssetComStream.CursorCount == 1);
        var query = (delegate* unmanaged[Stdcall]<nint, Guid*, nint*, int>)Slot(p, 0);
        foreach (var id in new[] { "00000000-0000-0000-c000-000000000046", "0c733a30-2a1c-11ce-ade5-00aa0044773d",
            "0000000c-0000-0000-c000-000000000046" })
        {
            var iid = new Guid(id);
            nint result;
            Check(query(p, &iid, &result) == 0 && result == p && Release(result) == 1);
        }
        Guid other = Guid.Empty;
        nint unknown = p;
        Check(query(p, &other, &unknown) < 0 && unknown == 0);
        Check(AddRef(p) == 2 && Release(p) == 1);
        byte* info = stackalloc byte[88];
        new Span<byte>(info, 88).Fill(0xff);
        var stat = (delegate* unmanaged[Stdcall]<nint, byte*, uint, int>)Slot(p, 12);
        Check(stat(p, info, 1) == 0 && *(nint*)info == 0 && *(uint*)(info + 8) == 2 &&
            *(long*)(info + 16) == data.Length && *(uint*)(info + 48) == 0 && info[79] == 0 && info[80] == 0xff);
        Check(stat(p, null, 1) < 0 && stat(p, info, 4) < 0);
        long position;
        Check(Seek(p, 0, 1, &position) == 0 && position == 2);
        Check(Seek(p, -3, 1) < 0 && Seek(p, long.MaxValue, 1) < 0 && Seek(p, 0, 3) < 0);
        Check(Seek(p, 0, 1, &position) == 0 && position == 2);
        Check(Seek(p, 1L << 38, 2, &position) == 0 && position == data.Length + (1L << 38));
        byte* bytes = stackalloc byte[64];
        uint n = 99;
        Check(Read(p, bytes, 1, &n) == 1 && n == 0);
        Check(Read(p, null, 0, null) == 0 && Read(p, null, 1, null) < 0);
        Check(Seek(p, -5, 2) == 0 && Read(p, bytes, 64, &n) == 1 && n == 5 &&
            new Span<byte>(bytes, 5).SequenceEqual(data.AsSpan(data.Length - 5)));
        Check(Seek(p, 0, 0) == 0 && Read(p, bytes, 64, null) == 0 && new Span<byte>(bytes, 64).SequenceEqual(data.AsSpan(0, 64)));
        n = 99;
        Check(((delegate* unmanaged[Stdcall]<nint, byte*, uint, uint*, int>)Slot(p, 4))(p, bytes, 64, &n) < 0 && n == 0);
        Console.WriteLine("PASS: COM identity, refcount, STATSTG, read-only, partial reads and 64-bit seek");

        nint independent = Clone(p);
        Check(Seek(independent, 0, 1, &position) == 0 && position == 64);
        Check(Seek(p, 0, 0) == 0);
        Parallel.For(0, 8, i =>
        {
            AddRef(p);
            nint clone = Clone(p);
            Release(p);
            try { RandomReads(clone, data, i); }
            finally { Release(clone); }
        });
        Check(Seek(independent, 0, 1, &position) == 0 && position == 64);
        Check(Seek(p, 0, 1, &position) == 0 && position == 0);
        Check(Release(p) == 0 && source.Disposals == 0);
        Check(AssetComStream.CursorCount == 1);
        Console.WriteLine("PASS: eight concurrent cursors, 1600 random reads, original released before clone");

        Check(CreateStreamOnHGlobal(0, 1, out nint destination) == 0);
        try
        {
            var copy = (delegate* unmanaged[Stdcall]<nint, nint, ulong, ulong*, ulong*, int>)Slot(independent, 7);
            ulong received, sent;
            Check(copy(independent, destination, ulong.MaxValue, &received, &sent) == 0 &&
                received == (ulong)data.Length - 64 && sent == received);
            Check(Seek(destination, 0, 0) == 0);
            var block = new byte[sent];
            fixed (byte* b = block) Check(Read(destination, b, (uint)sent, &n) == 0 && n == sent);
            Check(block.AsSpan().SequenceEqual(data.AsSpan(64)));
        }
        finally { Release(destination); }
        Check(Release(independent) == 0 && source.Disposals == 1);
        Check(AssetComStream.CursorCount == 0);
        Console.WriteLine("PASS: CopyTo native OLE memory stream and final disposal");

        var failure = new FragmentedStream(data) { Fail = true };
        nint f = AssetComStream.Create(failure);
        nint g = Clone(f);
        Check(Read(f, bytes, 1, &n) < 0 && n == 0);
        AssetComStream.Close(f);
        AssetComStream.Close(g);
        Check(AssetComStream.CursorCount == 2);
        Check(failure.Disposals == 1 && Read(g, bytes, 1, &n) < 0 && Seek(g, 0, 0) < 0);
        Check(Release(f) == 0 && Release(g) == 0 && failure.Disposals == 1);
        var broken = new FragmentedStream(data) { Fail = true };
        Check(Release(AssetComStream.Create(broken)) == 0 && broken.Disposals == 1);
        var invalid = new FragmentedStream(data) { Seekable = false };
        try { AssetComStream.Create(invalid); throw new Exception("Expected rejected source"); }
        catch (ArgumentException) { Check(invalid.Disposals == 1); }
        Check(AssetComStream.CursorCount == 0);
        Console.WriteLine("PASS: closed clones, idempotent early close, creation failures and managed I/O exceptions");
    }

    [DllImport("kernel32", ExactSpelling = true)]
    static extern int GetProcessHandleCount(nint process, out uint count);

    // Exercise the same anonymous IStream used by packaged assets. Opening the
    // MP3 by URL would supply an extension to MF and hide the regression.
    static void RepeatMp3(string path)
    {
        Check(File.Exists(path) && path.EndsWith(".mp3", StringComparison.OrdinalIgnoreCase));
        using var sound = new Sound(testing: true, openAsset: File.OpenRead);
        const int batch = 8;
        var counts = new uint[6];
        for (int i = 0; i < counts.Length; i++)
        {
            for (int j = 0; j < batch; j++)
            {
                sound.Play(path, isMusic: true, loop: false, volume: 0.5);
                sound.StopBgm();
                Check(sound.LiveVoices == 0);
                Check(sound.ValidatedClips == i * batch + j + 1);
            }
            Thread.Sleep(250);
            Check(AssetComStream.CursorCount == 0);
            Check(GetProcessHandleCount(-1, out counts[i]) != 0);
        }
        Console.WriteLine("Process handles after each batch of 8: " + string.Join(", ", counts));
        // Ignore initial MF worker creation and allow jitter. The original
        // two-event leak adds 64 handles between these two samples.
        Check((long)counts[^1] - counts[1] < 16);
        Console.WriteLine("PASS: repeated anonymous MP3 playback and shutdown");
    }

    static void RandomReads(nint p, byte[] data, int seed)
    {
        var random = new Random(seed);
        byte* buffer = stackalloc byte[4096];
        for (int i = 0; i < 200; i++)
        {
            int offset = random.Next(data.Length);
            int count = random.Next(1, 4096);
            int expected = Math.Min(data.Length - offset, count);
            uint actual;
            Check(Seek(p, offset, 0) == 0);
            Check(Read(p, buffer, (uint)count, &actual) == (count == expected ? 0 : 1));
            Check(actual == expected && new ReadOnlySpan<byte>(buffer, expected).SequenceEqual(data.AsSpan(offset, expected)));
        }
    }

    sealed class FragmentedStream(byte[] bytes) : MemoryStream(bytes, writable: false)
    {
        public int Disposals;
        public bool Seekable = true, Fail;
        public override bool CanSeek => Seekable && base.CanSeek;
        public override int Read(Span<byte> buffer) => Fail ? throw new IOException() : base.Read(buffer[..Math.Min(137, buffer.Length)]);
        protected override void Dispose(bool disposing)
        {
            Disposals++;
            base.Dispose(disposing);
            if (Fail) throw new IOException();
        }
    }
}
