// DirectWrite isolates the private font in a per-game collection. Its internal
// family name can differ from both the CSS @font-face alias and the filename.
internal sealed unsafe partial class Graphics2D
{
    const string DefaultFont = "Microsoft YaHei UI";
    string fontFamily = DefaultFont;
    nint fontLoader, fontCollection;

    public void ConfigureFont(string[] families, byte[]? embedded)
    {
        ObjectDisposedException.ThrowIf(write == 0, this);
        ReleaseFonts();
        if (embedded != null)
        {
            try
            {
                LoadMemoryFont(embedded);
                Console.WriteLine($"Font embedded: {fontFamily} ({embedded.Length} bytes)");
                return;
            }
            catch (Exception e) when (e is InvalidOperationException or InvalidDataException)
            {
                ReleaseFonts();
                Console.WriteLine("Font fallback: " + e.Message);
            }
        }
        nint system = 0;
        try
        {
            if (families.Length > 0 && ((delegate* unmanaged[Stdcall]<nint, nint*, int, int>)Slot(write, 3))
                (write, &system, 0) >= 0) // IDWriteFactory::GetSystemFontCollection
            {
                foreach (string candidate in families)
                {
                    string name = candidate.Trim().Trim('"', '\'');
                    if (name.Length is 0 or > 255 || name.Contains('\0')) continue;
                    uint index;
                    int found;
                    fixed (char* text = name)
                        if (((delegate* unmanaged[Stdcall]<nint, char*, uint*, int*, int>)Slot(system, 5))
                            (system, text, &index, &found) >= 0 && found != 0) // FindFamilyName
                        {
                            fontFamily = name;
                            break;
                        }
                }
            }
        }
        finally { Release(system); }
        Console.WriteLine("Font system: " + fontFamily);
    }

    void LoadMemoryFont(byte[] data)
    {
        if (data.Length is < 12 or > 64 * 1024 * 1024)
            throw new InvalidDataException("Invalid font file size");
        // dwrite_3.h IDWriteFactory5, available from Windows 10 build 15063.
        var iid = new Guid("958db99a-be2a-4f09-af7d-65189803d1d3");
        nint factory = 0, loader = 0, file = 0, builder = 0, set = 0, collection = 0;
        try
        {
            Check(((delegate* unmanaged[Stdcall]<nint, Guid*, nint*, int>)Slot(write, 0))
                (write, &iid, &factory), "QueryInterface(IDWriteFactory5)");
            Check(((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(factory, 44))
                (factory, &loader), "CreateInMemoryFontFileLoader");
            Check(((delegate* unmanaged[Stdcall]<nint, nint, int>)Slot(write, 13))
                (write, loader), "RegisterFontFileLoader");
            fontLoader = loader;
            loader = 0; // Registered until all formats and the collection have been released.

            // A null owner asks DirectWrite to copy the bytes before the pin ends.
            fixed (byte* bytes = data)
                Check(((delegate* unmanaged[Stdcall]<nint, nint, byte*, uint, nint, nint*, int>)Slot(fontLoader, 4))
                    (fontLoader, write, bytes, (uint)data.Length, 0, &file), "CreateInMemoryFontFileReference");
            Check(((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(factory, 43))
                (factory, &builder), "CreateFontSetBuilder");
            Check(((delegate* unmanaged[Stdcall]<nint, nint, int>)Slot(builder, 7))
                (builder, file), "AddFontFile");
            Check(((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(builder, 6))
                (builder, &set), "CreateFontSet");
            Check(((delegate* unmanaged[Stdcall]<nint, nint, nint*, int>)Slot(factory, 37))
                (factory, set, &collection), "CreateFontCollectionFromFontSet");
            fontFamily = FirstFamily(collection);
            fontCollection = collection;
            collection = 0;
        }
        finally
        {
            Release(collection);
            Release(set);
            Release(builder);
            Release(file);
            Release(loader);
            Release(factory);
        }
    }

    static string FirstFamily(nint collection)
    {
        nint family = 0, names = 0;
        try
        {
            Check(((delegate* unmanaged[Stdcall]<nint, uint, nint*, int>)Slot(collection, 4))
                (collection, 0, &family), "GetFontFamily");
            Check(((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(family, 6))
                (family, &names), "GetFamilyNames");
            char* text = stackalloc char[256];
            Check(((delegate* unmanaged[Stdcall]<nint, uint, char*, uint, int>)Slot(names, 8))
                (names, 0, text, 256), "GetString(font family)");
            if (*text == 0) throw new InvalidDataException("Empty font family");
            return new string(text);
        }
        finally { Release(names); Release(family); }
    }

    void ReleaseFonts()
    {
        foreach (nint format in formats.Values) Release(format);
        formats.Clear();
        Release(fontCollection);
        fontCollection = 0;
        fontFamily = DefaultFont;
        if (fontLoader != 0)
        {
            ((delegate* unmanaged[Stdcall]<nint, nint, int>)Slot(write, 14))(write, fontLoader); // UnregisterFontFileLoader
            Release(fontLoader);
            fontLoader = 0;
        }
    }
}
