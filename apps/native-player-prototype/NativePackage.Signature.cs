using System.Buffers.Binary;
using System.Security.Cryptography;

internal sealed partial class NativePackage
{
    internal const int BindingSize = 128;
    const int SignatureSize = 64, EnvelopeSize = 256, DigestSize = 32;

    static void VerifyIndex(ReadOnlySpan<byte> binding, ReadOnlySpan<byte> header, ReadOnlySpan<byte> envelope,
                            ReadOnlySpan<byte> sealedIndex, ReadOnlySpan<byte> trailer, ReadOnlySpan<byte> signature)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(header);
        hash.AppendData(envelope);
        hash.AppendData(sealedIndex);
        hash.AppendData(trailer);
        try
        {
            using var verifier = ECDsa.Create(new ECParameters {
                Curve = ECCurve.NamedCurves.nistP256,
                Q = new ECPoint { X = binding[..32].ToArray(), Y = binding[32..64].ToArray() }
            });
            if (verifier.VerifyHash(hash.GetHashAndReset(), signature, DSASignatureFormat.IeeeP1363FixedFieldConcatenation))
                return;
        }
        catch (CryptographicException e) { throw new InvalidDataException("发行签名公钥无效。", e); }
        throw new InvalidDataException("游戏包签名无效，或与本次发行的播放器不匹配。");
    }

    // Match bindPlayer(). Allow post-export Authenticode signing but include the
    // complete unsigned image (including the per-release resource) in the KDF.
    static byte[] PlayerDigest()
    {
        using var image = File.OpenRead(Environment.ProcessPath!);
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        Span<byte> block = stackalloc byte[16384];
        try
        {
            image.ReadExactly(block);
            int pe = BinaryPrimitives.ReadInt32LittleEndian(block[60..]);
            if (pe < 64 || pe > block.Length - 176 || !block.Slice(pe, 4).SequenceEqual("PE\0\0"u8) ||
                BinaryPrimitives.ReadUInt16LittleEndian(block[(pe + 24)..]) != 0x20b)
                throw new InvalidDataException("播放器映像无效。");
            long length = image.Length;
            var directory = block.Slice(pe + 168, 8);
            long cert = BinaryPrimitives.ReadUInt32LittleEndian(directory);
            long size = BinaryPrimitives.ReadUInt32LittleEndian(directory[4..]);
            if (cert != 0 || size != 0)
            {
                if (cert < block.Length || size < 8 || cert % 8 != 0 || cert + size != length)
                    throw new InvalidDataException("播放器证书表无效。");
                length = cert;
            }
            directory.Clear();
            block.Slice(pe + 88, 4).Clear();
            hash.AppendData(block);
            while (image.Position < length)
            {
                var part = block[..(int)Math.Min(block.Length, length - image.Position)];
                image.ReadExactly(part);
                hash.AppendData(part);
            }
            block[..8].Clear();
            hash.AppendData(block[..(int)((8 - length % 8) % 8)]);
            return hash.GetHashAndReset();
        }
        finally { CryptographicOperations.ZeroMemory(block); }
    }

    readonly byte[] rootKey = new byte[32];
    readonly byte[] context = new byte[36];
    uint currentAsset;

    AesGcm AssetCipher(uint ordinal)
    {
        // The caller serializes access to the single active asset cipher.
        if (cipher != null && ordinal == currentAsset) return cipher;
        cipher?.Dispose();
        cipher = null;
        BinaryPrimitives.WriteUInt32BigEndian(context.AsSpan(32), ordinal);
        Span<byte> key = stackalloc byte[32];
        try
        {
            HKDF.Expand(HashAlgorithmName.SHA256, rootKey, key, context);
            currentAsset = ordinal;
            return cipher = new AesGcm(key, TagSize);
        }
        finally { CryptographicOperations.ZeroMemory(key); }
    }

    // Authenticate the release before requesting credentials or accessing
    // the user's optional key store. Ordinary portable packages use neither.
    bool ReadIndex(bool testing, ReadOnlySpan<byte> binding, ReadOnlySpan<byte> trailer,
                   long start, Span<byte> index, Span<byte> envelope)
    {
        file.Position = HeaderSize;
        file.ReadExactly(envelope);
        var raw = GC.AllocateUninitializedArray<byte>(index.Length + TagSize);
        file.Position = start;
        file.ReadExactly(raw);
        Span<byte> signature = stackalloc byte[SignatureSize];
        file.ReadExactly(signature);
        VerifyIndex(binding, header, envelope, raw, trailer, signature);
        byte mode = header[24];
        if (mode > 2 || (mode == 2) == binding[64..96].ContainsAnyExcept((byte)0))
            throw new InvalidDataException("发行方式与播放器不匹配。");
        PlayerDigest().CopyTo(context, 0);
        Span<byte> nonce = stackalloc byte[12];
        header.AsSpan(24, 8).CopyTo(nonce);
        nonce[8..].Clear();
        Span<byte> seed = stackalloc byte[32];
        bool retry = false;
        string? supplied = testing ? Environment.GetEnvironmentVariable("VISUNOVIA_GAME_PASSPHRASE") : null;
        Environment.SetEnvironmentVariable("VISUNOVIA_GAME_PASSPHRASE", null);
        while (true)
        {
            try
            {
                if (mode == 1)
                {
                    string? password = testing ? supplied : PackageDialogs.AskPassphrase(retry);
                    if (!testing && password == null) return false;
                    if (string.IsNullOrEmpty(password))
                    {
                        if (testing) throw new InvalidDataException("需要启动口令。");
                        retry = true;
                        continue;
                    }
                    Rfc2898DeriveBytes.Pbkdf2(password.AsSpan(), header.AsSpan(8, 16), seed, 600000, HashAlgorithmName.SHA256);
                }
                else if (mode == 2) DeviceRecipient.Unwrap(envelope, seed);
                else binding[64..96].CopyTo(seed);

                HKDF.Extract(HashAlgorithmName.SHA256, seed, header.AsSpan(8, 16), rootKey);
                AssetCipher(0).Decrypt(nonce, raw.AsSpan(0, index.Length), raw.AsSpan(index.Length), index, header);
                return true;
            }
            catch (AuthenticationTagMismatchException)
            {
                CryptographicOperations.ZeroMemory(rootKey);
                if (mode != 1) throw new InvalidDataException("游戏包与播放器不匹配，或索引已损坏。");
                if (testing) throw new InvalidDataException("启动口令不正确或包索引损坏。");
                retry = true;
            }
            finally
            {
                cipher?.Dispose();
                cipher = null;
                CryptographicOperations.ZeroMemory(seed);
            }
        }
    }
}
