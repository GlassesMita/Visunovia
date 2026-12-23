using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.Loader;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;

namespace Visunovia.ScriptEngine;

/// <summary>
/// One serial stream of script calls. Each context owns its collectible assemblies
/// and script instances. The host is responsible for permission and process lifetime.
/// </summary>
public sealed partial class ScriptContext : IDisposable
{
    private readonly Dictionary<string, object> instances = new(StringComparer.Ordinal);
    private AssemblyLoadContext bundle;
    private bool disposed;

    public void Dispose()
    {
        disposed = true;
        Unload();
    }

    // The wire-level dispose also permits loading another bundle on the same pipe.
    public void Unload()
    {
        instances.Clear();
        var previous = bundle;
        bundle = null;
        previous?.Unload();
    }

    private void BeginLoad()
    {
        ObjectDisposedException.ThrowIf(disposed, this);
        Unload();
        bundle = new AssemblyLoadContext("Visunovia.Scripts", isCollectible: true);
    }

    // The SDK must have one type identity even if the bundle includes its own copy.
    private static Assembly SharedAssembly(string name)
    {
        var sdk = typeof(ScriptAttribute).Assembly;
        return string.Equals(name, sdk.GetName().Name, StringComparison.OrdinalIgnoreCase)
            ? sdk
            : AssemblyLoadContext.Default.Assemblies.FirstOrDefault(a => a.GetName().Name == name);
    }

    public JsonObject Load(string folder)
    {
        BeginLoad();
        try
        {
            if (string.IsNullOrEmpty(folder)) throw new ArgumentException("bundle 不能为空");
            string root = Path.GetFullPath(folder);
            bundle.Resolving += (context, name) =>
            {
                Assembly shared = SharedAssembly(name.Name);
                if (shared is not null) return shared;
                if (string.IsNullOrEmpty(name.Name) || name.Name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0
                    || name.Name.Contains('/') || name.Name.Contains('\\')) return null;
                string path = Path.Combine(root, name.Name + ".dll");
                return File.Exists(path) ? context.LoadFromAssemblyPath(path) : null;
            };

            var scripts = new JsonArray();
            foreach (string dll in Directory.GetFiles(root, "*.dll"))
            {
                if (SharedAssembly(Path.GetFileNameWithoutExtension(dll)) is not null) continue;
                Assembly assembly;
                try { assembly = bundle.LoadFromAssemblyPath(dll); }
                catch (BadImageFormatException) { continue; }
                catch (FileLoadException) { continue; }
                RegisterScripts(assembly, scripts);
            }
            return new JsonObject { ["bundle"] = root, ["scripts"] = scripts };
        }
        catch
        {
            Unload();
            throw;
        }
    }

    private void RegisterScripts(Assembly assembly, JsonArray scripts)
    {
        foreach (Type type in assembly.GetExportedTypes())
        {
            ScriptAttribute attribute = type.GetCustomAttribute<ScriptAttribute>();
            if (attribute is null) continue;

            instances[attribute.Id] = Activator.CreateInstance(type);

            scripts.Add(new JsonObject
            {
                ["id"] = attribute.Id,
                ["type"] = type.FullName,
                ["hooks"] = new JsonArray(HookNames(type).Select(h => (JsonNode)h).ToArray())
            });
        }
    }

    private static IEnumerable<string> HookNames(Type type)
    {
        string[] names = { "Awake", "Start", "Update", "LateUpdate", "OnEvent", "OnDestroy", "OnValidate" };
        foreach (string name in names)
        {
            if (type.GetMethod(name, BindingFlags.Public | BindingFlags.Instance) is not null)
            {
                yield return name;
            }
        }
    }

    public JsonObject Invoke(string scriptId, string method, JsonNode eventData)
    {
        using var actions = new ScriptActions(eventData as JsonObject);
        object instance = RequireInstance(scriptId);
        Type type = instance.GetType();
        MethodInfo info = type.GetMethod(method, BindingFlags.Public | BindingFlags.Instance)
            ?? throw new MissingMethodException(type.Name, method);

        ParameterInfo[] parameters = info.GetParameters();
        object[] arguments = null;
        if (parameters.Length != 0)
        {
            if (method != "OnEvent" || parameters.Length != 1)
                throw new InvalidOperationException($"{method} must be parameterless (OnEvent may receive one JSON argument).");
            arguments = new[] { (eventData ?? new JsonObject()).Deserialize(parameters[0].ParameterType) };
        }
        object value = info.Invoke(instance, arguments);
        if (value is Task task)
        {
            task.GetAwaiter().GetResult();
            value = info.ReturnType.IsGenericType ? info.ReturnType.GetProperty("Result")?.GetValue(task) : null;
        }
        var result = new JsonObject { ["value"] = value?.ToString() };
        if (actions.Commands.Count != 0) result["commands"] = actions.Commands;
        return result;
    }

    private object RequireInstance(string scriptId)
    {
        ObjectDisposedException.ThrowIf(disposed, this);
        if (scriptId is null || !instances.TryGetValue(scriptId, out var instance))
            throw new InvalidOperationException("未找到脚本：" + scriptId);
        return instance;
    }
}
