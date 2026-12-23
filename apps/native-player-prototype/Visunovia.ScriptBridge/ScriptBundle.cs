using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Visunovia.ScriptBridge;

// Executable code is linked into the host. Only the script references and
// inspector presets are read through the game's authenticated package reader.
public sealed class ScriptBundle
{
    internal JsonObject References { get; }
    internal JsonObject Values { get; }

    ScriptBundle(JsonObject references, JsonObject values)
        => (References, Values) = (references, values);

    const int MaxManifest = 1 << 20;

    public static ScriptBundle Read(string projectDir, Func<string, int, byte[]>? readEntry)
    {
        if (readEntry == null) throw new InvalidDataException("VNScript requires a packaged game.");
        string file = Path.Combine(Path.GetFullPath(projectDir), "Runtime", "VNScript", "bundle.json");
        var manifest = readEntry(file, MaxManifest);
        JsonObject? index;
        try
        {
            if (manifest.Length is 0 or > MaxManifest)
                throw new InvalidDataException("Invalid VNScript manifest length.");
            var options = new JsonDocumentOptions { AllowDuplicateProperties = false };
            index = JsonNode.Parse(manifest, documentOptions: options) as JsonObject;
        }
        finally { CryptographicOperations.ZeroMemory(manifest); }

        if (index?["version"]?.GetValue<int>() != 1 || index["rid"]?.GetValue<string>() != "win-x64" ||
            index["backend"]?.GetValue<string>() != "aot" || index["dlls"] is not JsonArray { Count: 0 } ||
            index["refs"] is not JsonObject refs || refs.Count == 0 ||
            (index.ContainsKey("values") && index["values"] is not JsonObject))
            throw new InvalidDataException("Invalid NativeAOT VNScript manifest or unsupported platform");

        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (name, script) in refs)
        {
            if (string.IsNullOrWhiteSpace(name) || script is not JsonValue v ||
                !v.TryGetValue<string>(out var id) || string.IsNullOrWhiteSpace(id))
                throw new InvalidDataException("Invalid VNScript reference");
            ids.Add(id);
        }
        var values = index["values"] as JsonObject ?? new JsonObject();
        foreach (var (id, preset) in values)
            if (!ids.Contains(id) || preset is not JsonObject)
                throw new InvalidDataException("Invalid VNScript inspector values");
        return new ScriptBundle(refs, values);
    }
}
