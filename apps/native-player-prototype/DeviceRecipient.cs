using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

// Optional per-user releases. Keep the private key in the Windows software KSP.
// Request creation is explicit. Launching a game can only open an existing key.
internal static unsafe class DeviceRecipient
{
#if VISUNOVIA_RECIPIENT_TEST
    internal static string KeyName { get; set; } = "Visunovia.VNPN3.TestRecipient";
#else
    const string KeyName = "Visunovia.VNPN3.Recipient";
#endif

    const int Silent = 0x40, PadOaep = 4;
    const int KeyMissing = unchecked((int)0x80090016); // NTE_BAD_KEYSET
    const string Provider = "Microsoft Software Key Storage Provider";

    [DllImport("ncrypt", ExactSpelling = true, CharSet = CharSet.Unicode)]
    static extern int NCryptOpenStorageProvider(out nint provider, string name, int flags);
    [DllImport("ncrypt", ExactSpelling = true, CharSet = CharSet.Unicode)]
    static extern int NCryptOpenKey(nint provider, out nint key, string name, int spec, int flags);
    [DllImport("ncrypt", ExactSpelling = true, CharSet = CharSet.Unicode)]
    static extern int NCryptCreatePersistedKey(nint provider, out nint key, string algorithm, string name, int spec, int flags);
    [DllImport("ncrypt", ExactSpelling = true, CharSet = CharSet.Unicode)]
    static extern int NCryptSetProperty(nint key, string name, in int value, int length, int flags);
    [DllImport("ncrypt", ExactSpelling = true, CharSet = CharSet.Unicode)]
    static extern int NCryptGetProperty(nint key, string name, void* data, int size, out int length, int flags);
    [DllImport("ncrypt", ExactSpelling = true)]
    static extern int NCryptFinalizeKey(nint key, int flags);
    [DllImport("ncrypt", ExactSpelling = true)]
    static extern int NCryptDeleteKey(nint key, int flags);
    [DllImport("ncrypt", ExactSpelling = true)]
    static extern int NCryptFreeObject(nint handle);
    [DllImport("ncrypt", ExactSpelling = true)]
    static extern int NCryptDecrypt(nint key, byte* input, int size, OaepInfo* padding, byte* output, int capacity, out int written, int flags);
    [DllImport("crypt32", ExactSpelling = true)]
    static extern int CryptExportPublicKeyInfo(nint key, int spec, int encoding, byte* info, ref int size);
    [DllImport("crypt32", ExactSpelling = true)]
    static extern int CryptEncodeObject(int encoding, nint type, byte* info, byte* der, ref int size);

    [StructLayout(LayoutKind.Sequential)]
    struct OaepInfo
    {
        public char* Algorithm;
        public byte* Label;
        public int LabelSize;
    }

    static void Check(int status)
    {
        if (status != 0)
            throw new InvalidDataException($"无法使用当前 Windows 用户的设备密钥（0x{status:X8}）。");
    }

    static int Property(nint key, string name)
    {
        int value;
        Check(NCryptGetProperty(key, name, &value, sizeof(int), out int length, Silent));
        if (length != sizeof(int)) throw new InvalidDataException("设备密钥属性无效。");
        return value;
    }

    // An explicitly created key is committed only after the public request is
    // flushed. Never use NCRYPT_OVERWRITE_KEY_FLAG or delete a pre-existing key.
    sealed class Recipient : IDisposable
    {
        nint provider;
        bool pending;
        internal nint Key { get; private set; }

        public Recipient(bool allowCreate)
        {
            Check(NCryptOpenStorageProvider(out provider, Provider, 0));
            try
            {
                int status = NCryptOpenKey(provider, out var key, KeyName, 0, Silent);
                if (status == KeyMissing)
                {
                    if (!allowCreate)
                        throw new InvalidDataException("当前 Windows 用户没有设备密钥。请使用原账户，或生成公钥申请重新发行。");
                    Check(NCryptCreatePersistedKey(provider, out key, "RSA", KeyName, 0, 0));
                    Key = key;
                    Check(NCryptSetProperty(key, "Length", 2048, sizeof(int), 0));
                    Check(NCryptSetProperty(key, "Key Usage", 1, sizeof(int), 0)); // NCRYPT_ALLOW_DECRYPT_FLAG
                    Check(NCryptSetProperty(key, "Export Policy", 0, sizeof(int), 0));
                    Check(NCryptFinalizeKey(key, Silent));
                    pending = true;
                }
                else
                {
                    Check(status);
                    Key = key;
                }
                char* algorithm = stackalloc char[4];
                Check(NCryptGetProperty(key, "Algorithm Name", algorithm, 8, out int bytes, Silent));
                if (bytes != 8 || !new ReadOnlySpan<char>(algorithm, 4).SequenceEqual("RSA\0") ||
                    Property(key, "Length") != 2048 || Property(key, "Key Usage") != 1 || Property(key, "Export Policy") != 0)
                    throw new InvalidDataException("已有同名设备密钥的类型或策略不匹配，未覆盖。");
            }
            catch { Dispose(); throw; }
        }

        public void Commit() => pending = false;

        public void Dispose()
        {
            if (Key != 0 && (!pending || NCryptDeleteKey(Key, Silent) != 0))
                NCryptFreeObject(Key);
            Key = 0;
            if (provider != 0) NCryptFreeObject(provider);
            provider = 0;
        }
    }

    internal static void ExportRequest(string destination)
    {
        // Reserve the output before touching the user's key store.
        var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        try
        {
            using var recipient = new Recipient(allowCreate: true);
            using (output)
            {
                const int X509Asn = 1, X509PublicKeyInfo = 8;
                int infoSize = 1024, derSize = 512; // RSA-2048 SPKI is 294 bytes.
                byte* info = stackalloc byte[infoSize];
                byte* der = stackalloc byte[derSize];
                if (CryptExportPublicKeyInfo(recipient.Key, -1, X509Asn, info, ref infoSize) == 0 ||
                    CryptEncodeObject(X509Asn, X509PublicKeyInfo, info, der, ref derSize) == 0)
                    throw new InvalidDataException("无法生成设备公钥。");
                string pem = PemEncoding.WriteString("PUBLIC KEY", new ReadOnlySpan<byte>(der, derSize));
                output.Write(Encoding.ASCII.GetBytes(pem));
                output.Flush(flushToDisk: true);
            }
            recipient.Commit();
        }
        catch
        {
            output.Dispose();
            try { File.Delete(destination); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            throw;
        }
    }

    internal static void Unwrap(ReadOnlySpan<byte> envelope, Span<byte> destination)
    {
        Span<byte> scratch = stackalloc byte[256];
        try
        {
            if (envelope.Length != 256 || destination.Length != 32)
                throw new InvalidDataException("设备发行包密钥长度无效。");
            using var recipient = new Recipient(allowCreate: false);
            fixed (char* hash = "SHA256")
            fixed (byte* input = envelope, output = scratch)
            {
                var padding = new OaepInfo { Algorithm = hash };
                if (NCryptDecrypt(recipient.Key, input, envelope.Length, &padding, output, scratch.Length,
                        out int written, PadOaep | Silent) != 0 || written != 32)
                    throw new InvalidDataException("此游戏包与当前 Windows 用户的设备密钥不匹配。");
            }
            scratch[..32].CopyTo(destination);
        }
        catch { CryptographicOperations.ZeroMemory(destination); throw; }
        finally { CryptographicOperations.ZeroMemory(scratch); }
    }
}
