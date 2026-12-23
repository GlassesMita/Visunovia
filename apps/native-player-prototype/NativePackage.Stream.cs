using System.Security.Cryptography;

internal sealed partial class NativePackage
{
    // A decoder owns its cursor. Only one partial block may remain live, even
    // when Media Foundation seeks from the file header to its tail and back.
    sealed class AssetStream(NativePackage package, Entry entry) : Stream
    {
        byte[]? cache;
        int cached = -1;
        long position;
        bool closed;

        public override bool CanRead => !closed;
        public override bool CanSeek => !closed;
        public override bool CanWrite => false;
        public override long Length => entry.Size;
        public override long Position
        {
            get => position;
            set => Seek(value, SeekOrigin.Begin);
        }

        int BlockAt(long offset) => entry.Blocks.Length == 1 ? 0 : (int)(offset / BlockSize);

        void ClearBlock()
        {
            if (cache != null && cached >= 0)
                CryptographicOperations.ZeroMemory(cache.AsSpan(0, entry.Blocks[cached].Size));
            cached = -1;
        }

        public override long Seek(long offset, SeekOrigin origin)
        {
            ObjectDisposedException.ThrowIf(closed, this);
            long start = origin switch {
                SeekOrigin.Begin => 0, SeekOrigin.Current => position, SeekOrigin.End => Length,
                _ => throw new ArgumentOutOfRangeException(nameof(origin))
            };
            long next = checked(start + offset);
            if (next < 0) throw new IOException("Cannot seek before asset start.");
            if (next >= Length || cached != BlockAt(next)) ClearBlock();
            return position = next;
        }

        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));
        public override int Read(Span<byte> destination)
        {
            ObjectDisposedException.ThrowIf(closed, this);
            int done = 0;
            while (position < Length && done < destination.Length)
            {
                int index = BlockAt(position);
                var block = entry.Blocks[index];
                int offset = (int)position - index * BlockSize;
                int take = Math.Min(destination.Length - done, block.Size - offset);
                if (cached != index && take == block.Size)
                {
                    ClearBlock();
                    package.Decode(block, destination.Slice(done, take));
                }
                else
                {
                    if (cached != index)
                    {
                        ClearBlock();
                        cache ??= package.buffers.Rent(entry.Blocks[0].Size);
                        cached = index;
                        try { package.Decode(block, cache.AsSpan(0, block.Size)); }
                        catch { ClearBlock(); throw; }
                    }
                    cache.AsSpan(offset, take).CopyTo(destination[done..]);
                    if (offset + take == block.Size) ClearBlock();
                }
                done += take;
                position += take;
            }
            return done;
        }

        protected override void Dispose(bool disposing)
        {
            closed = true;
            ClearBlock();
            if (cache != null)
                package.buffers.Return(cache);
            cache = null;
            base.Dispose(disposing);
        }
        public override void Flush() { }
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
