using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

// The exporter normalizes a fixed subset of the web theme. Only known package
// paths are used here, even when a loose game has a hand-edited project.json.
internal readonly record struct Tint(uint Rgb, float Alpha = 1)
{
    public static Tint? Parse(string? value)
    {
        if (value == null || value.Length is not (7 or 9) || value[0] != '#' ||
            !uint.TryParse(value.AsSpan(1), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out uint hex))
            return null;
        return value.Length == 7 ? new(hex) : new(hex >> 8, (hex & 255) / 255f);
    }
}

internal sealed class NativeTheme
{
    readonly Dictionary<string,Tint> colors = new();
    Dictionary<string,Tint>? scriptColors;
    readonly Dictionary<string,Tint> palette = new();
    readonly Dictionary<string,string> skins = new();
    readonly Dictionary<string,StageStyle> styles = new();
    public StageStyle Style(string part) => styles.GetValueOrDefault(part, StageStyle.Empty);
    readonly Story story;
    readonly string folder;
    readonly JsonObject? layout;
    public bool HasLayout => layout != null;
    public float? Radius { get; }
    public float Opacity { get; } = 1;
    public float? FontSize { get; }
    public bool Framed => Has("dialogue") && Has("vignette");
    public bool StoryMenu { get; }
    public string Version { get; } = "";

    static string Value(JsonNode? node, string fallback = "") =>
        node is JsonValue v && v.TryGetValue<string>(out var s) && s.Length != 0 ? s : fallback;
    static float? Number(JsonNode? node, float min, float max) =>
        node is JsonValue v && v.TryGetValue<float>(out float n) && float.IsFinite(n) ? Math.Clamp(n,min,max) : null;
    static void ReadColors(JsonNode? node, Dictionary<string,Tint> target)
    {
        if (node is JsonObject data)
            foreach (var (key, color) in data)
                if (Tint.Parse(Value(color)) is Tint tint) target[key] = tint;
    }

    public NativeTheme(Story story, string folder)
    {
        this.story = story;
        this.folder = folder;
        if (story.Theme is not JsonObject theme) return;
        ReadColors(theme["colors"], colors);
        if (theme["styles"] is JsonObject rules)
            foreach (var (key,rule) in rules.Take(48))
                if (rule is JsonObject data) styles[key] = new StageStyle(data);
        layout = theme["layout"] as JsonObject;
        ReadColors(layout?["palette"], palette);
        Radius = Number(theme["radius"],0,64);
        Opacity = Number(theme["opacity"],0,1) ?? 1;
        FontSize = Number(theme["fontSize"],10,48);
        if (theme["skins"] is JsonObject files)
        {
            foreach (var (key, value) in files)
            {
                if (key.Length is 0 or > 32 || !key.All(c => char.IsAsciiLetterLower(c) || c == '-')) continue;
                string relative = "Theme/" + key + ".png";
                string file = Path.Combine(folder, "Theme", key + ".png");
                if (Value(value) == relative && story.Exists(file)) skins[key] = file;
            }
        }
        StoryMenu = Framed && Has("btn-log");
        Version = Value(theme["version"]);
        Console.WriteLine($"Theme colors={colors.Count} skins={skins.Count} layout={HasLayout} storyMenu={StoryMenu} styles={styles.Count}");
    }

    public void ConfigureFont(Graphics2D graphics)
    {
        if (story.Theme is not JsonObject theme) return;
        string[] families = theme["families"] is JsonArray names
            ? names.Take(12).Select(n => Value(n)).Where(n => n.Length is > 0 and <= 128).ToArray() : [];
        byte[]? data = null;
        string relative = Value(theme["fontFile"]);
        if (relative is "Theme/font.ttf" or "Theme/font.otf")
        {
            string file = Path.Combine(folder, "Theme", Path.GetFileName(relative));
            if (story.Exists(file))
                data = story.ReadAsset != null ? story.ReadAsset(file) : File.ReadAllBytes(file);
        }
        // DirectWrite owns its copy once ConfigureFont returns. Keep the private
        // collection alive across scenes, but discard the source bytes now.
        try
        {
            if (families.Length != 0 || data != null) graphics.ConfigureFont(families, data);
        }
        finally
        {
            if (data != null) CryptographicOperations.ZeroMemory(data);
        }
    }

    // Refresh on story changes, never via host calls or JSON parsing per frame.
    public void RefreshScriptColors()
    {
        if (!story.ThemeScriptEnabled) return;
        scriptColors?.Clear();
        foreach (var (token, value) in story.ThemeColors())
            if (Tint.Parse(value) is Tint tint) (scriptColors ??= new())[token] = tint;
    }

    public Tint Color(string token, uint rgb, float alpha = 1) =>
        scriptColors != null && scriptColors.TryGetValue(token, out var tint)
            ? tint : colors.GetValueOrDefault(token, new Tint(rgb, alpha));
    public bool HasColor(string token) => scriptColors?.ContainsKey(token) == true || colors.ContainsKey(token);
    public uint Palette(string key, uint rgb) => palette.TryGetValue(key, out var tint) ? tint.Rgb : rgb;
    public string Text(string part, string key, string fallback = "") => Value((layout?[part] as JsonObject)?[key],fallback);
    JsonObject? Button(string id) => (layout?["buttons"] as JsonObject)?[id] as JsonObject;
    public string ButtonLabel(string id, string fallback) => Value(Button(id)?["label"],fallback);
    public bool Visible(string id) => HasLayout
        ? Button(id)?["visible"]?.GetValueKind() != System.Text.Json.JsonValueKind.False : id != "quit";
    public bool EndingQuit => HasLayout && (layout?["ending"] as JsonObject)?["showQuit"]?.GetValueKind() != System.Text.Json.JsonValueKind.False;
    public bool Has(string key) => skins.ContainsKey(key);
    public string? Skin(string key) => skins.GetValueOrDefault(key);
    public void Disable(string key, Exception error)
    {
        skins.Remove(key);
        Console.WriteLine($"Theme skin {key} skipped: {error.Message}");
    }
}
