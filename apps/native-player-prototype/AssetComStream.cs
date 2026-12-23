using System;
using System.IO;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;

// Read-only IStream for Windows x64. A cursor is a native COM object. Clones
// have independent positions and retain the same seekable, immutable source.
internal static unsafe class AssetComStream
{
    static int cursors;
    internal static int CursorCount => Volatile.Read(ref cursors);
    const int InvalidPointer = unchecked((int)0x80030009); // STG_E_INVALIDPOINTER
    const int AccessDenied = unchecked((int)0x80030005);
    const int InvalidFunction = unchecked((int)0x80030001);
    const int ReadFault = unchecked((int)0x8003001E);
    const int Reverted = unchecked((int)0x80030102);

    sealed class Backing(Stream source, long length)
    {
        public Stream? Source = source;
        public readonly long Length = length;
        public int Cursors;

        public void Close()
        {
            Stream? previous;
            lock (this)
            {
                previous = Source;
                Source = null;
            }
            previous?.Dispose();
        }
    }

    struct Cursor
    {
        public nint* VTable;
        public nint Handle;
        public int References;
        public long Position;
    }

    // STATSTG on Win64. This anonymous stream has no name, dates or locks,
    // and grfMode is STGM_READ (zero).
    [StructLayout(LayoutKind.Explicit, Size = 80)]
    struct StatInfo
    {
        [FieldOffset(8)] public uint Type;
        [FieldOffset(16)] public long Size;
    }

    // The platform ABI on Windows x64 is shared by stdcall and unmanaged.
    static class Methods
    {
        public static readonly nint* Table = Build();

        static nint* Build()
        {
            var table = (nint*)RuntimeHelpers.AllocateTypeAssociatedMemory(typeof(AssetComStream), 14 * sizeof(nint));
            table[0] = (nint)(delegate* unmanaged<Cursor*, Guid*, nint*, int>)&QueryInterface;
            table[1] = (nint)(delegate* unmanaged<Cursor*, uint>)&AddRef;
            table[2] = (nint)(delegate* unmanaged<Cursor*, uint>)&Release;
            table[3] = (nint)(delegate* unmanaged<Cursor*, byte*, uint, uint*, int>)&Read;
            table[4] = (nint)(delegate* unmanaged<Cursor*, byte*, uint, uint*, int>)&Write;
            table[5] = (nint)(delegate* unmanaged<Cursor*, long, uint, long*, int>)&Seek;
            table[6] = (nint)(delegate* unmanaged<Cursor*, ulong, int>)&SetSize;
            table[7] = (nint)(delegate* unmanaged<Cursor*, nint, ulong, ulong*, ulong*, int>)&CopyTo;
            table[8] = (nint)(delegate* unmanaged<Cursor*, uint, int>)&Commit;
            table[9] = (nint)(delegate* unmanaged<Cursor*, int>)&Revert;
            table[10] = table[11] = (nint)(delegate* unmanaged<Cursor*, ulong, ulong, uint, int>)&Region;
            table[12] = (nint)(delegate* unmanaged<Cursor*, StatInfo*, uint, int>)&Stat;
            table[13] = (nint)(delegate* unmanaged<Cursor*, nint*, int>)&Clone;
            return table;
        }
    }

    // Takes ownership even on failure. The caller receives one COM reference.
    public static nint Create(Stream source)
    {
        ArgumentNullException.ThrowIfNull(source);
        try
        {
            if (!source.CanRead || !source.CanSeek)
                throw new ArgumentException("Expected a readable seekable asset.", nameof(source));
            long length = source.Length, position = source.Position;
            if (length < 0 || position < 0) throw new InvalidDataException("Invalid asset length or position.");
            return NewCursor(new Backing(source, length), position);
        }
        catch
        {
            try { source.Dispose(); } catch { }
            throw;
        }
    }

    static nint NewCursor(Backing backing, long position)
    {
        var table = Methods.Table;
        var cursor = (Cursor*)NativeMemory.Alloc((nuint)sizeof(Cursor));
        try
        {
            cursor->VTable = table;
            cursor->References = 1;
            cursor->Position = position;
            cursor->Handle = GCHandle.ToIntPtr(GCHandle.Alloc(backing));
            Interlocked.Increment(ref backing.Cursors);
            Interlocked.Increment(ref cursors);
            return (nint)cursor;
        }
        catch { NativeMemory.Free(cursor); throw; }
    }

    static Backing State(Cursor* cursor) => (Backing)GCHandle.FromIntPtr(cursor->Handle).Target!;

    // Optional early shutdown after the decoder is finished. The caller must
    // still own a reference. Outstanding clones see STG_E_REVERTED.
    public static void Close(nint stream)
    {
        if (stream == 0) return;
        try { State((Cursor*)stream).Close(); }
        catch { } // Cleanup must not interrupt the media thread.
    }

    [UnmanagedCallersOnly]
    static int QueryInterface(Cursor* self, Guid* iid, nint* result)
    {
        const int Pointer = unchecked((int)0x80004003), NoInterface = unchecked((int)0x80004002);
        if (result == null) return Pointer;
        *result = 0;
        if (iid == null) return Pointer;
        if (*iid != new Guid("00000000-0000-0000-c000-000000000046") &&
            *iid != new Guid("0c733a30-2a1c-11ce-ade5-00aa0044773d") &&
            *iid != new Guid("0000000c-0000-0000-c000-000000000046")) return NoInterface;
        Interlocked.Increment(ref self->References);
        *result = (nint)self;
        return 0;
    }

    [UnmanagedCallersOnly]
    static uint AddRef(Cursor* self) => (uint)Interlocked.Increment(ref self->References);

    [UnmanagedCallersOnly]
    static uint Release(Cursor* self)
    {
        int references = Interlocked.Decrement(ref self->References);
        if (references != 0) return (uint)references;
        try
        {
            var handle = GCHandle.FromIntPtr(self->Handle);
            var backing = (Backing)handle.Target!;
            handle.Free();
            if (Interlocked.Decrement(ref backing.Cursors) == 0) backing.Close();
        }
        catch { } // Dispose errors must not escape a COM callback.
        finally { Interlocked.Decrement(ref cursors); NativeMemory.Free(self); }
        return 0;
    }

    [UnmanagedCallersOnly]
    static int Read(Cursor* self, byte* data, uint count, uint* read) => ReadCore(self, data, count, read);

    static int ReadCore(Cursor* self, byte* data, uint count, uint* read)
    {
        if (read != null) *read = 0;
        if (data == null && count != 0) return InvalidPointer;
        try
        {
            var backing = State(self);
            lock (backing)
            {
                if (backing.Source is not Stream source) return Reverted;
                uint total = 0;
                if (count == 0) return 0;
                if (self->Position >= backing.Length) return 1; // S_FALSE
                if (source.Position != self->Position) source.Position = self->Position;
                while (total < count && self->Position < backing.Length)
                {
                    int chunk = (int)Math.Min(Math.Min(count - total, 65536u), backing.Length - self->Position);
                    int n = source.Read(new Span<byte>(data + total, chunk));
                    if (n <= 0 || n > chunk) return ReadFault;
                    self->Position += n;
                    total += (uint)n;
                    if (read != null) *read = total;
                }
                return count == total ? 0 : 1;
            }
        }
        catch { return ReadFault; }
    }

    [UnmanagedCallersOnly]
    static int Seek(Cursor* self, long offset, uint origin, long* position)
    {
        try
        {
            var backing = State(self);
            lock (backing)
            {
                if (backing.Source == null) return Reverted;
                if (origin > 2) return InvalidFunction;
                long start = origin == 0 ? 0 : origin == 1 ? self->Position : backing.Length;
                long next = checked(start + offset);
                if (next < 0) return InvalidFunction;
                // COM permits seeking beyond EOF, even if the underlying stream does not.
                self->Position = next;
                if (position != null) *position = next;
                return 0;
            }
        }
        catch { return InvalidFunction; }
    }

    [UnmanagedCallersOnly]
    static int Stat(Cursor* self, StatInfo* info, uint flags)
    {
        if (info == null) return InvalidPointer;
        *info = default;
        if ((flags & ~3u) != 0) return unchecked((int)0x800300FF); // STG_E_INVALIDFLAG
        try
        {
            var backing = State(self);
            lock (backing)
            {
                if (backing.Source == null) return Reverted;
                info->Type = 2; // STGTY_STREAM
                info->Size = backing.Length;
                return 0;
            }
        }
        catch { return ReadFault; }
    }

    [UnmanagedCallersOnly]
    static int Clone(Cursor* self, nint* result)
    {
        if (result == null) return InvalidPointer;
        *result = 0;
        try
        {
            var backing = State(self);
            lock (backing)
            {
                if (backing.Source == null) return Reverted;
                *result = NewCursor(backing, self->Position);
                return 0;
            }
        }
        catch { return unchecked((int)0x80030008); } // STG_E_INSUFFICIENTMEMORY
    }

    [UnmanagedCallersOnly]
    static int CopyTo(Cursor* self, nint destination, ulong count, ulong* read, ulong* written)
    {
        if (read != null) *read = 0;
        if (written != null) *written = 0;
        if (destination == 0) return InvalidPointer;
        const uint chunk = 8192;
        byte* buffer = stackalloc byte[(int)chunk];
        try
        {
            var write = (delegate* unmanaged<nint, byte*, uint, uint*, int>)(*(nint**)destination)[4];
            ulong consumed = 0;
            while (consumed < count)
            {
                uint received = 0, sent = 0;
                int hr = ReadCore(self, buffer, (uint)Math.Min(chunk, count - consumed), &received);
                if (read != null) *read = consumed + received;
                if (hr < 0) return hr;
                if (received == 0) break;
                // Never enter a foreign IStream while holding the source lock.
                int output = write(destination, buffer, received, &sent);
                if (written != null) *written = consumed + sent;
                if (output < 0) return output;
                if (sent != received) return unchecked((int)0x80030070); // STG_E_MEDIUMFULL
                consumed += received;
                if (hr == 1) break;
            }
            return 0;
        }
        catch { return ReadFault; }
        finally { CryptographicOperations.ZeroMemory(new Span<byte>(buffer, (int)chunk)); }
    }

    [UnmanagedCallersOnly]
    static int Write(Cursor* self, byte* data, uint count, uint* written)
    {
        if (written != null) *written = 0;
        return AccessDenied;
    }

    [UnmanagedCallersOnly] static int SetSize(Cursor* self, ulong size) => AccessDenied;
    [UnmanagedCallersOnly] static int Commit(Cursor* self, uint flags) => 0;
    [UnmanagedCallersOnly] static int Revert(Cursor* self) => InvalidFunction;
    [UnmanagedCallersOnly] static int Region(Cursor* self, ulong start, ulong count, uint type) => InvalidFunction;
}
