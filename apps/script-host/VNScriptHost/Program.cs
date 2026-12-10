using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Loader;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Visunovia;
#if VNSCRIPT_COMPILER
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
#endif

internal static class Program
{
    private const int Protocol = 1;

    private static readonly Dictionary<string, Type> ScriptTypes = new(StringComparer.Ordinal);
    private static readonly Dictionary<string, object> Instances = new(StringComparer.Ordinal);
    private static AssemblyLoadContext _alc;
    private static string _bundleDir = "";

    private static int Main()
    {
        // JSON-RPC 管道始终使用 UTF-8，避免继承 Windows 控制台代码页而损坏源码。
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
#if VNSCRIPT_COMPILER
        // 后台预热 Roslyn：首编 2 s 出头主要是加载 ref 程序集 + JIT，
        // 提前做掉，作者第一次按编译就只剩 100 ms 量级。
        new System.Threading.Thread(Warmup) { IsBackground = true }.Start();
#endif

        string line;
        while ((line = Console.ReadLine()) is not null)
        {
            if (line.Length == 0) continue;

            JsonObject request = null;
            JsonNode id = null;
            JsonObject response;
            try
            {
                request = JsonNode.Parse(line) as JsonObject;
                if (request is null) continue;
                id = request["id"]?.DeepClone();
                response = Handle(request);
            }
            catch (Exception ex)
            {
                response = new JsonObject
                {
                    ["id"] = id,
                    ["ok"] = false,
                    ["error"] = new JsonObject { ["code"] = "INTERNAL", ["message"] = ex.Message }
                };
            }

            Console.WriteLine(response.ToJsonString());
            Console.Out.Flush();
        }

        return 0;
    }

    private static JsonObject Handle(JsonObject request)
    {
        string method = request["method"]?.GetValue<string>() ?? "";
        JsonNode id = request["id"]?.DeepClone();
        JsonObject @params = request["params"] as JsonObject ?? new JsonObject();

        JsonObject result;
        switch (method)
        {
            case "hello":
                result = new JsonObject
                {
                    ["protocol"] = Protocol,
                    ["runtime"] = Environment.Version.ToString(),
                    ["rid"] = RuntimeInformation.RuntimeIdentifier
                };
                break;

            case "load":
                result = Load(@params["bundle"]?.GetValue<string>());
                break;

            case "schema":
                result = Schema(@params["script"]?.GetValue<string>());
                break;

            case "setValues":
                result = SetValues(
                    @params["script"]?.GetValue<string>(),
                    @params["values"] as JsonObject ?? new JsonObject());
                break;

            case "invoke":
                result = Invoke(
                    @params["script"]?.GetValue<string>(),
                    @params["method"]?.GetValue<string>(),
                    @params["eventData"]);
                break;

            case "dispose":
                _alc?.Unload();
                _alc = null;
                Instances.Clear();
                ScriptTypes.Clear();
                result = new JsonObject { ["ok"] = true };
                break;

#if VNSCRIPT_COMPILER
            case "format":
                result = FormatSource(@params["content"]?.GetValue<string>());
                break;

            case "compile":
                result = Compile(
                    @params["projectPath"]?.GetValue<string>(),
                    @params["rid"]?.GetValue<string>(),
                    @params["outputDir"]?.GetValue<string>());
                break;
#endif

            default:
                return new JsonObject
                {
                    ["id"] = id,
                    ["ok"] = false,
                    ["error"] = new JsonObject { ["code"] = "UNKNOWN_METHOD", ["message"] = method }
                };
        }

        return new JsonObject { ["id"] = id, ["ok"] = true, ["result"] = result };
    }

    private static JsonObject Load(string bundle)
    {
        if (string.IsNullOrEmpty(bundle)) throw new ArgumentException("bundle 不能为空");

        // 重新加载前先卸掉旧 ALC：否则旧程序集一直持有文件句柄，
        // Windows 上会挡住下一次编译写同目录。
        _alc?.Unload();
        _alc = null;
        Instances.Clear();
        ScriptTypes.Clear();

        _bundleDir = Path.GetFullPath(bundle);
        _alc = new AssemblyLoadContext("bundle", isCollectible: true);
        _alc.Resolving += (context, name) =>
        {
            Assembly already = AssemblyLoadContext.Default.Assemblies
                .FirstOrDefault(a => a.GetName().Name == name.Name);
            if (already is not null) return already;

            if (string.IsNullOrEmpty(name.Name) || name.Name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0
                || name.Name.Contains('/') || name.Name.Contains('\\')) return null;
            string path = Path.Combine(_bundleDir, name.Name + ".dll");
            return File.Exists(path) ? context.LoadFromAssemblyPath(path) : null;
        };

        var scripts = new JsonArray();
        foreach (string dll in Directory.GetFiles(_bundleDir, "*.dll"))
        {
            // 与宿主共享的程序集（Visunovia.Scripting 等）必须复用默认 ALC 的实例，
            // 否则脚本里的 [Script] 与宿主看到的会是两个不同的类型，特性匹配直接失效。
            string simpleName = Path.GetFileNameWithoutExtension(dll);
            if (AssemblyLoadContext.Default.Assemblies.Any(a => a.GetName().Name == simpleName))
            {
                continue;
            }

            Assembly assembly;
            try
            {
                assembly = _alc.LoadFromAssemblyPath(dll);
            }
            catch (BadImageFormatException)
            {
                continue;
            }
            catch (FileLoadException)
            {
                continue;
            }

            foreach (Type type in assembly.GetExportedTypes())
            {
                ScriptAttribute attribute = type.GetCustomAttribute<ScriptAttribute>();
                if (attribute is null) continue;

                ScriptTypes[attribute.Id] = type;
                Instances[attribute.Id] = Activator.CreateInstance(type);

                scripts.Add(new JsonObject
                {
                    ["id"] = attribute.Id,
                    ["type"] = type.FullName,
                    ["hooks"] = new JsonArray(HookNames(type).Select(h => (JsonNode)h).ToArray())
                });
            }
        }

        return new JsonObject { ["bundle"] = _bundleDir, ["scripts"] = scripts };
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

    private static JsonObject Schema(string scriptId)
    {
        Type type = RequireType(scriptId);
        object instance = Instances[scriptId];

        var members = new JsonArray();
        string header = null;

        foreach (Member member in EnumerateMembers(type))
        {
            if (member.Has<HideInInspectorAttribute>()) continue;

            var headerAttribute = member.Get<HeaderAttribute>();
            if (headerAttribute is not null) header = headerAttribute.Header;

            string kind = KindOf(member.Type, member);
            if (kind is null) continue;

            var node = new JsonObject
            {
                ["name"] = member.Name,
                ["kind"] = kind,
                ["type"] = member.Type.Name,
                ["header"] = header,
                ["tooltip"] = member.Get<TooltipAttribute>()?.Tooltip,
                ["readOnly"] = member.ReadOnly || member.Has<ReadOnlyAttribute>(),
                ["value"] = ToJson(member.GetValue(instance), member.Type)
            };

            RangeAttribute range = member.Get<RangeAttribute>();
            if (range is not null)
            {
                node["range"] = new JsonObject { ["min"] = range.Min, ["max"] = range.Max };
            }

            AssetAttribute asset = member.Get<AssetAttribute>();
            if (asset is not null)
            {
                node["asset"] = asset.Kind;
            }

            TextAreaAttribute textArea = member.Get<TextAreaAttribute>();
            if (textArea is not null)
            {
                node["lines"] = new JsonObject { ["min"] = textArea.MinLines, ["max"] = textArea.MaxLines };
            }

            if (member.Type.IsEnum)
            {
                node["options"] = new JsonArray(Enum.GetNames(member.Type)
                    .Select(n => (JsonNode)n).ToArray());
            }

            members.Add(node);
        }

        return new JsonObject
        {
            ["script"] = scriptId,
            ["type"] = type.Name,
            ["members"] = members
        };
    }

    private static JsonObject SetValues(string scriptId, JsonObject values)
    {
        Type type = RequireType(scriptId);
        object instance = Instances[scriptId];

        var applied = new JsonArray();
        var errors = new JsonArray();

        foreach (KeyValuePair<string, JsonNode> pair in values)
        {
            Member member = EnumerateMembers(type).FirstOrDefault(m => m.Name == pair.Key);
            if (member is null)
            {
                errors.Add(new JsonObject { ["name"] = pair.Key, ["code"] = "UNKNOWN_FIELD", ["message"] = "字段不存在" });
                continue;
            }

            if (member.ReadOnly || member.Has<ReadOnlyAttribute>())
            {
                errors.Add(new JsonObject { ["name"] = pair.Key, ["code"] = "READ_ONLY", ["message"] = "只读字段" });
                continue;
            }

            try
            {
                object value = FromJson(pair.Value, member.Type);

                RangeAttribute range = member.Get<RangeAttribute>();
                if (range is not null && value is IConvertible)
                {
                    double number = Convert.ToDouble(value);
                    number = Math.Clamp(number, range.Min, range.Max);
                    value = Convert.ChangeType(number, member.Type);
                }

                member.SetValue(instance, value);
                applied.Add(pair.Key);
            }
            catch (Exception ex)
            {
                errors.Add(new JsonObject { ["name"] = pair.Key, ["code"] = "TYPE", ["message"] = ex.Message });
            }
        }

        type.GetMethod("OnValidate", BindingFlags.Public | BindingFlags.Instance)?.Invoke(instance, null);

        return new JsonObject
        {
            ["applied"] = applied,
            ["errors"] = errors,
            ["values"] = AppliedValues(scriptId, applied)
        };
    }

    /// <summary>只回传这次真正写入的字段（名称 → 值），方便调用方直接落盘。</summary>
    private static JsonObject AppliedValues(string scriptId, JsonArray names)
    {
        var result = new JsonObject();
        if (Schema(scriptId)["members"] is not JsonArray members) return result;

        foreach (JsonNode node in members)
        {
            string name = node?["name"]?.GetValue<string>();
            if (name is null) continue;
            if (!names.Any(item => item is not null && item.GetValue<string>() == name)) continue;
            result[name] = node["value"]?.DeepClone();
        }
        return result;
    }

    private static JsonObject Invoke(string scriptId, string method, JsonNode eventData)
    {
        using var actions = new ScriptActions(eventData as JsonObject);
        Type type = RequireType(scriptId);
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
        object value = info.Invoke(Instances[scriptId], arguments);
        if (value is Task task)
        {
            task.GetAwaiter().GetResult();
            value = info.ReturnType.IsGenericType ? info.ReturnType.GetProperty("Result")?.GetValue(task) : null;
        }
        var result = new JsonObject { ["value"] = value?.ToString() };
        if (actions.Commands.Count != 0) result["commands"] = actions.Commands;
        return result;
    }

    private static Type RequireType(string scriptId)
    {
        if (scriptId is null || !ScriptTypes.TryGetValue(scriptId, out Type type))
        {
            throw new InvalidOperationException("未找到脚本：" + scriptId);
        }

        return type;
    }

    // ---- 检查器成员模型 ----

    private sealed class Member
    {
        public string Name;
        public Type Type;
        public bool ReadOnly;
        public Func<object, object> Getter;
        public Action<object, object> Setter;
        public ICustomAttributeProvider Provider;

        public object GetValue(object instance) => Getter(instance);
        public void SetValue(object instance, object value) => Setter?.Invoke(instance, value);
        public bool Has<T>() where T : Attribute => Provider.GetCustomAttributes(typeof(T), true).Length > 0;
        public T Get<T>() where T : Attribute =>
            (T)Provider.GetCustomAttributes(typeof(T), true).FirstOrDefault();
    }

    private static IEnumerable<Member> EnumerateMembers(Type type)
    {
        const BindingFlags flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;

        foreach (MemberInfo info in type.GetMembers(flags).OrderBy(m => m.MetadataToken))
        {
            if (info is PropertyInfo property)
            {
                if (property.GetIndexParameters().Length > 0) continue;
                if (property.GetMethod is null || property.GetMethod.IsStatic) continue;
                if (!property.GetMethod.IsPublic && !HasAttribute<SerializeFieldAttribute>(property)) continue;

                yield return new Member
                {
                    Name = property.Name,
                    Type = property.PropertyType,
                    ReadOnly = property.SetMethod is null,
                    Getter = instance => property.GetValue(instance),
                    Setter = property.SetMethod is null
                        ? null
                        : (instance, value) => property.SetValue(instance, value),
                    Provider = property
                };
            }
            else if (info is FieldInfo field)
            {
                if (field.IsStatic || field.IsLiteral || field.IsInitOnly) continue;
                if (!field.IsPublic && !HasAttribute<SerializeFieldAttribute>(field)) continue;

                yield return new Member
                {
                    Name = field.Name,
                    Type = field.FieldType,
                    ReadOnly = false,
                    Getter = instance => field.GetValue(instance),
                    Setter = (instance, value) => field.SetValue(instance, value),
                    Provider = field
                };
            }
        }
    }

    private static bool HasAttribute<T>(MemberInfo info) where T : Attribute =>
        info.GetCustomAttributes(typeof(T), true).Length > 0;

    private static string KindOf(Type type, Member member)
    {
        if (member.Has<AssetAttribute>()) return "asset";
        if (type == typeof(bool)) return "bool";
        if (type == typeof(int)) return "int";
        if (type == typeof(long)) return "long";
        if (type == typeof(float) || type == typeof(double)) return "number";
        if (type == typeof(string)) return "string";
        if (type.IsEnum) return "enum";
        if (type == typeof(Vector2)) return "vector2";
        if (type == typeof(Color)) return "color";
        return null;
    }

    private static JsonNode ToJson(object value, Type type)
    {
        if (value is null) return null;
        if (type == typeof(bool)) return JsonValue.Create((bool)value);
        if (type == typeof(int)) return JsonValue.Create((int)value);
        if (type == typeof(long)) return JsonValue.Create((long)value);
        if (type == typeof(float)) return JsonValue.Create((float)value);
        if (type == typeof(double)) return JsonValue.Create((double)value);
        if (type == typeof(string)) return JsonValue.Create((string)value);
        if (type.IsEnum) return JsonValue.Create(value.ToString());
        if (type == typeof(Vector2))
        {
            var v = (Vector2)value;
            return new JsonObject { ["X"] = v.X, ["Y"] = v.Y };
        }
        if (type == typeof(Color))
        {
            var c = (Color)value;
            return new JsonObject { ["R"] = c.R, ["G"] = c.G, ["B"] = c.B, ["A"] = c.A };
        }
        return JsonValue.Create(value.ToString());
    }

    private static object FromJson(JsonNode node, Type type)
    {
        if (type == typeof(string)) return node?.GetValue<string>() ?? "";
        if (type == typeof(bool)) return node.GetValue<bool>();
        if (type == typeof(int)) return node.GetValue<int>();
        if (type == typeof(long)) return node.GetValue<long>();
        if (type == typeof(double)) return node.GetValue<double>();
        if (type == typeof(float)) return (float)node.GetValue<double>();
        if (type.IsEnum) return Enum.Parse(type, node.GetValue<string>(), ignoreCase: true);
        if (type == typeof(Vector2))
        {
            JsonObject o = node.AsObject();
            return new Vector2(o["X"]?.GetValue<double>() ?? 0, o["Y"]?.GetValue<double>() ?? 0);
        }
        if (type == typeof(Color))
        {
            JsonObject o = node.AsObject();
            return new Color(
                o["R"]?.GetValue<double>() ?? 0,
                o["G"]?.GetValue<double>() ?? 0,
                o["B"]?.GetValue<double>() ?? 0,
                o["A"]?.GetValue<double>() ?? 1);
        }
        throw new NotSupportedException("不支持的类型：" + type.Name);
    }

#if VNSCRIPT_COMPILER
    private static JsonObject FormatSource(string source)
    {
        if (source is null) throw new ArgumentException("content 必须是字符串");

        var options = new CSharpParseOptions(LanguageVersion.Latest, DocumentationMode.None, SourceCodeKind.Regular);
        SyntaxTree tree = CSharpSyntaxTree.ParseText(source, options);
        if (tree.GetDiagnostics().Any(diagnostic => diagnostic.Severity == DiagnosticSeverity.Error))
            return new JsonObject { ["error"] = "源码存在语法错误，修正后再格式化" };

        SyntaxNode original = tree.GetRoot();
        string lineEnding = source.Contains("\r\n", StringComparison.Ordinal) ? "\r\n" : "\n";
        string formatted = original.NormalizeWhitespace("    ", lineEnding).ToFullString();
        if (formatted == source) return new JsonObject { ["content"] = source };

        SyntaxNode updated = CSharpSyntaxTree.ParseText(formatted, options).GetRoot();
        // 空白调整不能改写字面量、预处理指令、注释或禁用代码。
        if (!SyntaxFactory.AreEquivalent(original, updated)
            || !original.DescendantTokens().Select(token => (token.RawKind, token.Text))
                .SequenceEqual(updated.DescendantTokens().Select(token => (token.RawKind, token.Text)))
            || !SignificantTrivia(original).SequenceEqual(SignificantTrivia(updated)))
            return new JsonObject { ["error"] = "无法在保留原有字面量和注释的情况下格式化此脚本" };

        return new JsonObject { ["content"] = formatted };
    }

    private static IEnumerable<(int Kind, string Text)> SignificantTrivia(SyntaxNode root) =>
        root.DescendantTrivia()
            .Where(trivia => !trivia.IsKind(SyntaxKind.WhitespaceTrivia) && !trivia.IsKind(SyntaxKind.EndOfLineTrivia))
            .Select(trivia => (trivia.RawKind, trivia.ToFullString()));

    private static void Warmup()
    {
        try
        {
            var parseOptions = new CSharpParseOptions(LanguageVersion.Latest, DocumentationMode.None, SourceCodeKind.Regular);
            var tree = CSharpSyntaxTree.ParseText(
                "public class Warmup { public int X; public void Run() { X = 1; } }",
                parseOptions,
                path: "warmup.cs",
                encoding: System.Text.Encoding.UTF8);

            List<MetadataReference> metadata = ResolveReferences(
                    Path.Combine(Path.GetTempPath(), "__vnscript_warmup__"),
                    RuntimeInformation.RuntimeIdentifier)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .Select(path => (MetadataReference)MetadataReference.CreateFromFile(path))
                .ToList();

            var compilation = CSharpCompilation.Create(
                "Warmup",
                new[] { tree },
                metadata,
                new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

            using var stream = new MemoryStream();
            compilation.Emit(stream);
        }
        catch
        {
            // 预热失败不影响真正编译（比如 ref 包被裁掉的运行环境）
        }
    }

    /// <summary>
    /// 把 VNScripts/*.vnscript 编译成 VNScripts/build/&lt;rid&gt;/v&lt;时间戳&gt;/VNScript.&lt;project&gt;.dll。
    /// 每次写新目录：旧 ALC 还持着上一版文件句柄，原地覆盖在 Windows 上会失败。
    /// </summary>
    private static JsonObject Compile(string projectPath, string rid, string outputDir)
    {
        if (string.IsNullOrEmpty(projectPath)) throw new ArgumentException("projectPath 不能为空");

        string root = Path.GetFullPath(projectPath);
        string scriptsRoot = Path.Combine(root, "VNScripts");
        if (!Directory.Exists(scriptsRoot)) throw new DirectoryNotFoundException("工程里没有 VNScripts/ 目录");
        EnsureUnlinkedPath(root, scriptsRoot);

        string[] files = Directory.GetFiles(scriptsRoot, "*.vnscript", new EnumerationOptions
        {
            AttributesToSkip = FileAttributes.ReparsePoint
        });
        if (files.Length == 0) throw new InvalidOperationException("VNScripts/ 下没有 .vnscript");

        string projectName = Sanitize(Path.GetFileName(root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)));
        string targetRid = string.IsNullOrEmpty(rid) ? RuntimeInformation.RuntimeIdentifier : rid;
        bool versioned = string.IsNullOrEmpty(outputDir);
        string bundle = versioned
            ? Path.Combine(scriptsRoot, "build", targetRid, "v" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
            : Path.GetFullPath(outputDir);
        if (versioned) EnsureUnlinkedPath(scriptsRoot, bundle);

        var parseOptions = new CSharpParseOptions(LanguageVersion.Latest, DocumentationMode.None, SourceCodeKind.Regular);
        var trees = new List<SyntaxTree>();
        foreach (string file in files)
        {
            trees.Add(CSharpSyntaxTree.ParseText(File.ReadAllText(file), parseOptions, path: file, encoding: System.Text.Encoding.UTF8));
        }

        List<string> references = ResolveReferences(scriptsRoot, targetRid);
        List<MetadataReference> metadata = references
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Select(path => (MetadataReference)MetadataReference.CreateFromFile(path))
            .ToList();

        var options = new CSharpCompilationOptions(
            OutputKind.DynamicallyLinkedLibrary,
            optimizationLevel: OptimizationLevel.Debug,
            deterministic: true,
            allowUnsafe: false,
            nullableContextOptions: NullableContextOptions.Disable);

        CSharpCompilation compilation = CSharpCompilation.Create(
            $"VNScript.{projectName}",
            trees,
            metadata,
            options);

        var diagnostics = new JsonArray();
        int errors = 0;
        int warnings = 0;

        using var assemblyStream = new MemoryStream();
        using var pdbStream = new MemoryStream();
        var started = DateTime.UtcNow;
        EmitResult emit = compilation.Emit(assemblyStream, pdbStream);

        foreach (Diagnostic diagnostic in emit.Diagnostics)
        {
            if (diagnostic.Severity == DiagnosticSeverity.Hidden) continue;
            if (diagnostic.Severity == DiagnosticSeverity.Error) errors++;
            if (diagnostic.Severity == DiagnosticSeverity.Warning) warnings++;

            string file = diagnostic.Location.SourceTree?.FilePath ?? "";
            if (file.StartsWith(root, StringComparison.OrdinalIgnoreCase))
            {
                file = file.Substring(root.Length).TrimStart(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            }

            FileLinePositionSpan span = diagnostic.Location.GetLineSpan();
            diagnostics.Add(new JsonObject
            {
                ["severity"] = diagnostic.Severity switch
                {
                    DiagnosticSeverity.Error => "error",
                    DiagnosticSeverity.Warning => "warning",
                    _ => "info"
                },
                ["id"] = diagnostic.Id,
                ["message"] = diagnostic.GetMessage(),
                ["file"] = file.Replace('\\', '/'),
                ["line"] = span.IsValid ? span.StartLinePosition.Line + 1 : 0,
                ["column"] = span.IsValid ? span.StartLinePosition.Character + 1 : 0
            });
        }

        string assemblyPath = Path.Combine(bundle, $"VNScript.{projectName}.dll");
        if (emit.Success)
        {
            if (versioned) EnsureUnlinkedPath(scriptsRoot, bundle);
            Directory.CreateDirectory(bundle);
            FileMode mode = versioned ? FileMode.CreateNew : FileMode.Create;
            using (var output = File.Open(assemblyPath, mode, FileAccess.Write)) assemblyStream.WriteTo(output);
            using (var output = File.Open(Path.ChangeExtension(assemblyPath, ".pdb"), mode, FileAccess.Write)) pdbStream.WriteTo(output);
            if (versioned) PruneBundles(Path.GetDirectoryName(bundle), keep: 3);
        }

        return new JsonObject
        {
            ["compiled"] = emit.Success,
            ["assembly"] = emit.Success ? assemblyPath : null,
            ["bundle"] = emit.Success ? bundle : null,
            ["rid"] = targetRid,
            ["files"] = files.Length,
            ["references"] = metadata.Count,
            ["errors"] = errors,
            ["warnings"] = warnings,
            ["elapsedMs"] = (int)(DateTime.UtcNow - started).TotalMilliseconds,
            ["diagnostics"] = diagnostics
        };
    }

    private static string Sanitize(string name)
    {
        if (string.IsNullOrEmpty(name)) return "Project";
        var builder = new System.Text.StringBuilder(name.Length);
        foreach (char ch in name)
        {
            builder.Append(char.IsLetterOrDigit(ch) || ch == '_' || ch == '.' ? ch : '_');
        }
        return builder.ToString();
    }

    /// <summary>
    /// 引用来自 .NET 目标框架的 ref 程序集（不是运行时实现程序集）：
    /// 前者没有实现、不会把 CoreLib 拉进来造成类型重复，编译更快也更干净。
    /// </summary>
    private static List<string> ResolveReferences(string scriptsRoot, string rid)
    {
        var paths = new List<string>();
        string tfm = $"net{Environment.Version.Major}.{Environment.Version.Minor}";
        string bundledReferences = Path.Combine(AppContext.BaseDirectory, "ref", tfm);
        if (Directory.Exists(bundledReferences)) paths.AddRange(Directory.GetFiles(bundledReferences, "*.dll"));
        string dotnetRoot = Environment.GetEnvironmentVariable("DOTNET_ROOT");

        if (string.IsNullOrEmpty(dotnetRoot))
        {
            // <root>/shared/Microsoft.NETCore.App/<ver>/System.Private.CoreLib.dll
            string coreLib = typeof(object).Assembly.Location;
            if (!string.IsNullOrEmpty(coreLib))
            {
                dotnetRoot = Path.GetDirectoryName(Path.GetDirectoryName(Path.GetDirectoryName(Path.GetDirectoryName(coreLib))));
            }
        }

        if (paths.Count == 0 && !string.IsNullOrEmpty(dotnetRoot))
        {
            string packRoot = Path.Combine(dotnetRoot, "packs", "Microsoft.NETCore.App.Ref");
            if (Directory.Exists(packRoot))
            {
                string exact = Path.Combine(packRoot, Environment.Version.ToString(), "ref", tfm);
                string referenceDir = Directory.Exists(exact)
                    ? exact
                    : Directory.EnumerateDirectories(packRoot)
                        .Where(dir => Path.GetFileName(dir).StartsWith($"{Environment.Version.Major}.", StringComparison.Ordinal))
                        .OrderByDescending(dir => Path.GetFileName(dir), StringComparer.OrdinalIgnoreCase)
                        .Select(dir => Path.Combine(dir, "ref", tfm))
                        .FirstOrDefault(Directory.Exists);

                if (referenceDir is not null) paths.AddRange(Directory.GetFiles(referenceDir, "*.dll"));
            }
        }

        if (paths.Count == 0)
        {
            // 兜底：用运行时程序集，但排掉 CoreLib（和 System.Runtime 重复会 CS0433）。
            string tpa = AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") as string ?? "";
            foreach (string path in tpa.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
            {
                if (!path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)) continue;
                if (string.Equals(Path.GetFileName(path), "System.Private.CoreLib.dll", StringComparison.OrdinalIgnoreCase)) continue;
                paths.Add(path);
            }
        }

        paths.Add(typeof(ScriptAttribute).Assembly.Location);

        foreach (string dir in new[] { Path.Combine(scriptsRoot, "Lib", "any"), Path.Combine(scriptsRoot, "Lib", rid) })
        {
            EnsureUnlinkedPath(scriptsRoot, dir);
            if (Directory.Exists(dir)) paths.AddRange(Directory.GetFiles(dir, "*.dll", new EnumerationOptions
            {
                AttributesToSkip = FileAttributes.ReparsePoint,
                RecurseSubdirectories = true
            }));
        }

        return paths;
    }

    private static void EnsureUnlinkedPath(string root, string target)
    {
        string relative = Path.GetRelativePath(root, target);
        if (Path.IsPathRooted(relative)) throw new IOException("脚本文件不在工程内");
        string current = root;
        foreach (string component in relative.Split(new[] { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar }))
        {
            if (component == "..") throw new IOException("脚本文件不在工程内");
            current = Path.Combine(current, component);
            try
            {
                if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("脚本目录不能使用链接");
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
    }

    private static void PruneBundles(string buildDir, int keep)
    {
        if (!Directory.Exists(buildDir)) return;
        var versions = Directory.EnumerateDirectories(buildDir, "v*")
            .Where(dir => Path.GetFileName(dir).Length > 1 && Path.GetFileName(dir).Skip(1).All(char.IsAsciiDigit))
            .Where(dir => (File.GetAttributes(dir) & FileAttributes.ReparsePoint) == 0)
            .OrderByDescending(dir => Path.GetFileName(dir), StringComparer.OrdinalIgnoreCase)
            .Skip(keep)
            .ToList();

        foreach (string dir in versions)
        {
            try { Directory.Delete(dir, recursive: true); } catch { /* 旧 ALC 还锁着，下次再说 */ }
        }
    }
#endif
}
