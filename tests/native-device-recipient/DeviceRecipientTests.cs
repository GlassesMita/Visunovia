using System.Security.Cryptography;

// Only use a new, random test name, never open the player's real recipient.
static class DeviceRecipientTests
{
    static void Check(bool ok, string what)
    {
        if (!ok) throw new Exception("Failed: " + what);
    }

    static void Expect<T>(Action run) where T : Exception
    {
        try { run(); }
        catch (T) { return; }
        throw new Exception("Expected " + typeof(T).Name);
    }

    static void Reject(byte[] envelope, int size = 32)
    {
        var dest = Enumerable.Repeat((byte)0xff, size).ToArray();
        Expect<InvalidDataException>(() => DeviceRecipient.Unwrap(envelope, dest));
        Check(dest.All(b => b == 0), "failure clears output");
    }

    static void Main()
    {
        string name = "Visunovia.RecipientTest." + Guid.NewGuid().ToString("N");
        DeviceRecipient.KeyName = name;
        var provider = CngProvider.MicrosoftSoftwareKeyStorageProvider;
        Check(!CngKey.Exists(name, provider), "new key name");
        string dir = Directory.CreateTempSubdirectory("Visunovia-Recipient-").FullName;
        string first = Path.Combine(dir, "first.pem"), second = Path.Combine(dir, "second.pem");
        try
        {
            Reject(new byte[256]);
            File.WriteAllText(first, "reserved");
            Expect<IOException>(() => DeviceRecipient.ExportRequest(first));
            Check(File.ReadAllText(first) == "reserved", "existing request preserved");
            Check(!CngKey.Exists(name, provider), "no key created on failure or playback");
            Console.WriteLine("PASS: no implicit key creation or file replacement");

            using (var unrelated = CngKey.Create(CngAlgorithm.Rsa, name, new CngKeyCreationParameters {
                Provider = provider, KeyUsage = CngKeyUsages.Signing, ExportPolicy = CngExportPolicies.None
            }))
            {
                Expect<InvalidDataException>(() => DeviceRecipient.ExportRequest(second));
                Check(!File.Exists(second), "no incomplete request on incompatible key");
                using var reopened = CngKey.Open(name, provider);
                Check(reopened.KeyUsage == CngKeyUsages.Signing &&
                    reopened.Export(CngKeyBlobFormat.GenericPublicBlob).SequenceEqual(
                        unrelated.Export(CngKeyBlobFormat.GenericPublicBlob)), "unrelated key preserved");
                unrelated.Delete();
            }
            Console.WriteLine("PASS: existing incompatible user key preserved");

            DeviceRecipient.ExportRequest(second);
            File.Delete(first);
            DeviceRecipient.ExportRequest(first);
            Check(File.ReadAllBytes(first).SequenceEqual(File.ReadAllBytes(second)), "same recipient");
            using (var key = CngKey.Open(name, provider))
            {
                Check(key.KeySize == 2048 && key.Algorithm == CngAlgorithm.Rsa, "RSA-2048");
                Check(key.ExportPolicy == CngExportPolicies.None && key.KeyUsage == CngKeyUsages.Decryption &&
                    !key.IsMachineKey, "non-exportable, decrypt only, per-user");
            }
            Console.WriteLine("PASS: repeatable public request and Windows KSP policy");

            using var rsa = RSA.Create();
            string pem = File.ReadAllText(first);
            Check(pem.StartsWith("-----BEGIN PUBLIC KEY-----", StringComparison.Ordinal), "SPKI PEM");
            rsa.ImportFromPem(pem);
            Check(rsa.ExportSubjectPublicKeyInfoPem() == pem, "only public SPKI");
            var plain = RandomNumberGenerator.GetBytes(32);
            var dest = new byte[32];
            try
            {
                var padding = RSAEncryptionPadding.OaepSHA256;
                var envelope = rsa.Encrypt(plain, padding);
                DeviceRecipient.Unwrap(envelope, dest);
                Check(CryptographicOperations.FixedTimeEquals(dest, plain), "round-trip");
                Reject(envelope, 31);
                Reject(envelope[..255]);
                Reject(rsa.Encrypt(new byte[31], padding));
                Reject(rsa.Encrypt(plain, RSAEncryptionPadding.OaepSHA384));
                using var other = RSA.Create(2048);
                Reject(other.Encrypt(plain, padding));
            }
            finally
            {
                CryptographicOperations.ZeroMemory(plain);
                CryptographicOperations.ZeroMemory(dest);
            }
            Console.WriteLine("PASS: SPKI interoperability, OAEP-SHA256, wrong recipient and length validation");
        }
        finally
        {
            if (CngKey.Exists(name, provider))
            {
                using var key = CngKey.Open(name, provider);
                key.Delete();
            }
            File.Delete(first);
            File.Delete(second);
            Directory.Delete(dir);
        }
        Check(!CngKey.Exists(name, provider), "test key deleted");
        Console.WriteLine("PASS: temporary test key removed");
    }
}
