using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Visunovia.ScriptEngine;
using Visunovia;
#if VNSCRIPT_COMPILER
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
#endif

internal static class Program
{
    private const int Protocol = 1;

    private static int Main()
    {
        // JSON-RPC 管道始终使用 UTF-8，避免继承 Windows 控制台代码页而损坏源码。
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        // A normal Console.WriteLine from a script must not become an RPC
        // response. Keep stdout reserved for the protocol itself.
        TextWriter protocolOutput = Console.Out;
#if !VNSCRIPT_COMPILER
        Console.SetOut(Console.Error);
#endif
#if VNSCRIPT_COMPILER
        // 后台预热 Roslyn：首编 2 s 出头主要是加载 ref 程序集 + JIT，
        // 提前做掉，作者第一次按编译就只剩 100 ms 量级。
        new System.Threading.Thread(Warmup) { IsBackground = true }.Start();
#endif

        using var scripts = new ScriptContext();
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
                response = Handle(request, scripts);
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

            protocolOutput.WriteLine(response.ToJsonString());
            protocolOutput.Flush();
        }

        return 0;
    }

    private static JsonObject Handle(JsonObject request, ScriptContext scripts)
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
#if VNSCRIPT_COMPILER
                result["policies"] = new JsonArray(CompilerPolicy.Standard, CompilerPolicy.Restricted);
#endif
                break;

            case "load":
                result = scripts.Load(@params["bundle"]?.GetValue<string>());
                break;

#if !VNSCRIPT_COMPILER
            case "loadMemory":
                result = scripts.LoadMemory(@params["assemblies"] as JsonObject);
                break;
#endif

            case "schema":
                result = scripts.Schema(@params["script"]?.GetValue<string>());
                break;

            case "setValues":
                result = scripts.SetValues(
                    @params["script"]?.GetValue<string>(),
                    @params["values"] as JsonObject ?? new JsonObject());
                break;

            case "invoke":
                result = scripts.Invoke(
                    @params["script"]?.GetValue<string>(),
                    @params["method"]?.GetValue<string>(),
                    @params["eventData"]);
                break;

            case "dispose":
                scripts.Unload();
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
                    @params["outputDir"]?.GetValue<string>(),
                    CompilerPolicy.Read(@params));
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

#if VNSCRIPT_COMPILER
    private static readonly CSharpParseOptions ParseOptions =
        new(LanguageVersion.Latest, DocumentationMode.None, SourceCodeKind.Regular);

    private static JsonObject FormatSource(string source)
    {
        if (source is null) throw new ArgumentException("content 必须是字符串");

        SyntaxTree tree = CSharpSyntaxTree.ParseText(source, ParseOptions);
        if (tree.GetDiagnostics().Any(diagnostic => diagnostic.Severity == DiagnosticSeverity.Error))
            return new JsonObject { ["error"] = "源码存在语法错误，修正后再格式化" };

        SyntaxNode original = tree.GetRoot();
        string lineEnding = source.Contains("\r\n", StringComparison.Ordinal) ? "\r\n" : "\n";
        string formatted = original.NormalizeWhitespace("    ", lineEnding).ToFullString();
        if (formatted == source) return new JsonObject { ["content"] = source };

        SyntaxNode updated = CSharpSyntaxTree.ParseText(formatted, ParseOptions).GetRoot();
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
            var tree = CSharpSyntaxTree.ParseText(
                "public class Warmup { public int X; public void Run() { X = 1; } }",
                ParseOptions,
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
    private static JsonObject Compile(string projectPath, string rid, string outputDir, string policy)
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

        var trees = new List<SyntaxTree>();
        foreach (string file in files)
        {
            trees.Add(CSharpSyntaxTree.ParseText(File.ReadAllText(file), ParseOptions, path: file, encoding: System.Text.Encoding.UTF8));
        }

        List<string> references = ResolveReferences(scriptsRoot, targetRid, policy == CompilerPolicy.Standard);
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
        var rejected = policy == CompilerPolicy.Restricted ? CompilerPolicy.Check(compilation) : [];
        EmitResult emit = rejected.Count == 0 ? compilation.Emit(assemblyStream, pdbStream) : null;
        bool success = emit?.Success == true;

        foreach (Diagnostic diagnostic in rejected.Concat(emit?.Diagnostics ?? compilation.GetDiagnostics()))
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
        if (success)
        {
            if (versioned) EnsureUnlinkedPath(scriptsRoot, bundle);
            Directory.CreateDirectory(bundle);
            FileMode mode = versioned ? FileMode.CreateNew : FileMode.Create;
            using (var output = File.Open(assemblyPath, mode, FileAccess.Write)) assemblyStream.WriteTo(output);
            using (var output = File.Open(Path.ChangeExtension(assemblyPath, ".pdb"), mode, FileAccess.Write)) pdbStream.WriteTo(output);
            if (versioned) PruneBundles(Path.GetDirectoryName(bundle), keep: 3);
        }

        var result = new JsonObject
        {
            ["compiled"] = success,
            ["policy"] = policy,
            ["assembly"] = success ? assemblyPath : null,
            ["bundle"] = success ? bundle : null,
            ["rid"] = targetRid,
            ["files"] = files.Length,
            ["references"] = metadata.Count,
            ["errors"] = errors,
            ["warnings"] = warnings,
            ["elapsedMs"] = (int)(DateTime.UtcNow - started).TotalMilliseconds,
            ["diagnostics"] = diagnostics
        };
        if (success && policy == CompilerPolicy.Restricted)
        {
            var bytes = assemblyStream.GetBuffer().AsSpan(0, checked((int)assemblyStream.Length));
            result["assemblySha256"] = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes));
        }
        return result;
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
    private static List<string> ResolveReferences(string scriptsRoot, string rid, bool includeProjectLibraries = false)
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
                // Fallback runtime references must not expose compiler and host internals as the script SDK.
                string name = Path.GetFileNameWithoutExtension(path);
                if (name is "VNScriptHost" or "Visunovia.ScriptEngine" ||
                    name.StartsWith("Microsoft.CodeAnalysis", StringComparison.OrdinalIgnoreCase)) continue;
                paths.Add(path);
            }
        }

        paths.Add(typeof(ScriptAttribute).Assembly.Location);
        // Restricted builds use framework references and the host SDK only.
        // A project-supplied library cannot be inspected by the source checker.
        if (!includeProjectLibraries) return paths;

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
