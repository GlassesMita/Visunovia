using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text.Json.Nodes;

namespace Visunovia.ScriptEngine;

public sealed partial class ScriptContext
{
    // Only compiled into the player. Assembly names never form disk paths.
    public JsonObject LoadMemory(JsonObject assemblies)
    {
        BeginLoad();
        try
        {
            const int MaxAssemblies = 64, MaxAssemblyBytes = 16 << 20, MaxBundleBytes = 32 << 20;
            if (assemblies is null || assemblies.Count is 0 or > MaxAssemblies)
                throw new InvalidDataException($"Expected 1–{MaxAssemblies} VNScript assemblies");
            var loaded = new List<Assembly>();
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            int total = 0;
            foreach (var (name, data) in assemblies)
            {
                if (name.Length is <= 4 or > 255 || !name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)
                    || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || !names.Add(name))
                    throw new InvalidDataException("Invalid or duplicate VNScript assembly filename");
                if (data is not JsonValue value || !value.TryGetValue<string>(out var encoded)
                    || encoded.Length is 0 or > ((MaxAssemblyBytes + 2) / 3 * 4))
                    throw new InvalidDataException($"Invalid VNScript assembly payload: {name}");
                byte[] bytes;
                try { bytes = Convert.FromBase64String(encoded); }
                catch (FormatException) { throw new InvalidDataException($"Invalid VNScript assembly encoding: {name}"); }
                if (bytes.Length is 0 or > MaxAssemblyBytes || (total += bytes.Length) > MaxBundleBytes)
                    throw new InvalidDataException($"Invalid VNScript assembly size: {name}");

                // Share the host API just as the directory loader does. The memory
                // context has no directory resolver. Preload all dependencies before
                // reflecting over script types, regardless of their manifest order.
                if (SharedAssembly(name[..^4]) is not null)
                    continue;
                using var stream = new MemoryStream(bytes, writable: false);
                try { loaded.Add(bundle.LoadFromStream(stream)); }
                catch (Exception ex) when (ex is BadImageFormatException or FileLoadException)
                {
                    throw new InvalidDataException($"Cannot load VNScript assembly {name} ({ex.GetType().Name})");
                }
            }
            var scripts = new JsonArray();
            foreach (var assembly in loaded) RegisterScripts(assembly, scripts);
            return new JsonObject { ["scripts"] = scripts };
        }
        catch
        {
            Unload();
            throw;
        }
    }
}
