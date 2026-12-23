#if VNSCRIPT_COMPILER
using System;
using System.Collections.Generic;
using System.Text.Json.Nodes;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

// Source diagnostics only. This does not inspect code inside referenced DLLs,
// restrict runtime permissions or replace the user's execution approval.
internal static class CompilerPolicy
{
    internal const string Standard = "standard", Restricted = "restricted";

    internal static string Read(JsonObject parameters)
    {
        if (!parameters.TryGetPropertyValue("policy", out var option)) return Standard;
        if (option is JsonValue value && value.TryGetValue<string>(out var policy)
            && policy is Standard or Restricted) return policy;
        throw new ArgumentException("policy 必须为 standard 或 restricted");
    }

    internal static List<Diagnostic> Check(CSharpCompilation compilation)
    {
        var errors = new List<Diagnostic>();
        foreach (var tree in compilation.SyntaxTrees)
        {
            var model = compilation.GetSemanticModel(tree);
            var seen = new HashSet<(int Line, string Type)>();
            // Report at the use, including aliases and static imports. Do not
            // diagnose a using directive, a comment or text in a string.
            foreach (var node in tree.GetRoot().DescendantNodes(n => n is not UsingDirectiveSyntax))
            {
                if (node is not (SimpleNameSyntax or BaseObjectCreationExpressionSyntax or AttributeSyntax)) continue;
                ISymbol symbol = model.GetSymbolInfo(node).Symbol;
                if (symbol is IAliasSymbol alias) symbol = alias.Target;
                if (symbol is IDynamicTypeSymbol)
                {
                    errors.Add(Diagnostic.Create("VNCS002", "VNScript",
                        "受限模式无法检查 dynamic 绑定，请使用明确的类型。",
                        DiagnosticSeverity.Error, DiagnosticSeverity.Error, isEnabledByDefault: true,
                        warningLevel: 0, location: node.GetLocation()));
                    continue;
                }
                // Locals and parameters do not themselves represent API calls.
                if (symbol is not (INamedTypeSymbol or IMethodSymbol or IPropertySymbol or IFieldSymbol or IEventSymbol))
                    continue;
                var type = symbol as INamedTypeSymbol ?? symbol.ContainingType;
                if (type == null || type.TypeKind == TypeKind.Error) continue;
                string ns = type.ContainingNamespace?.ToDisplayString();
                if (!Blocked(ns, type.Name, symbol)) continue;
                string api = ns + "." + type.Name;
                var location = node.GetLocation();
                // A single File.ReadAllText expression binds both File and its method.
                if (seen.Add((location.GetLineSpan().StartLinePosition.Line, api)))
                    errors.Add(Diagnostic.Create("VNCS001", "VNScript",
                        $"受限模式不允许直接使用 {api}。" + Alternative(ns, type.Name),
                        DiagnosticSeverity.Error, DiagnosticSeverity.Error, isEnabledByDefault: true,
                        warningLevel: 0, location: location));
            }
        }
        return errors;
    }

    private static bool InNamespace(string ns, string root) =>
        ns == root || ns.StartsWith(root + ".", StringComparison.Ordinal);

    private static string Alternative(string ns, string type) => (ns, type) switch
    {
        ("System.IO", _) or ("Microsoft.Win32", _) => "保存进度请使用 Game.SetPersistent，播放音效请使用 Audio.PlaySfx。",
        ("System", "Console") => "输出调试信息请使用 Visunovia.Debug.Log。",
        _ => ""
    };

    private static bool Blocked(string ns, string type, ISymbol symbol)
    {
        if (string.IsNullOrEmpty(ns)) return false;
        if (InNamespace(ns, "System.Net") || InNamespace(ns, "System.Reflection") ||
            InNamespace(ns, "System.Runtime.Loader") || InNamespace(ns, "System.IO.Enumeration") ||
            InNamespace(ns, "System.IO.MemoryMappedFiles") || InNamespace(ns, "System.IO.Pipes")) return true;

        return ns switch
        {
            "System" => type is "Environment" or "AppDomain" or "Activator" or "Type" or "Console" ||
                (type == "Object" && symbol.Name == "GetType") ||
                (type == "Delegate" && symbol.Name is "CreateDelegate" or "DynamicInvoke"),
            "System.IO" => type is "File" or "FileInfo" or "FileStream" or "FileSystemInfo"
                or "FileSystemWatcher" or "Directory" or "DirectoryInfo" or "DriveInfo" or "RandomAccess" ||
                (type == "Path" && symbol.Name is "GetTempFileName" or "GetTempPath") ||
                // Keep in-memory streams available, but block path-based constructors.
                (type is "StreamReader" or "StreamWriter" && symbol is IMethodSymbol
                    { MethodKind: MethodKind.Constructor, Parameters: [{ Type.SpecialType: SpecialType.System_String }, ..] }),
            "System.IO.Compression" => type is "ZipFile" or "ZipFileExtensions",
            "System.Diagnostics" => type is "Process" or "ProcessStartInfo" or "ProcessThread" or "ProcessModule",
            "System.Runtime.CompilerServices" => type == "Unsafe",
            "System.Runtime.InteropServices" => type is "DllImportAttribute" or "LibraryImportAttribute"
                or "NativeLibrary" or "Marshal" or "ComImportAttribute" or "UnmanagedCallersOnlyAttribute",
            "Microsoft.Win32" => type is "Registry" or "RegistryKey",
            _ => false
        };
    }
}
#endif
