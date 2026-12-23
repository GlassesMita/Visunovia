using System.Globalization;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

[Generator]
public sealed class RegistryGenerator : IIncrementalGenerator
{
    private static readonly string[] Hooks = ["Awake", "Start", "Update", "LateUpdate", "OnEvent", "OnDestroy", "OnValidate"];

    public void Initialize(IncrementalGeneratorInitializationContext context) =>
        context.RegisterSourceOutput(context.CompilationProvider, Generate);

    // Reading symbols from a normal metadata reference cannot run a script's
    // constructor, attribute constructor or module initializer in the build.
    private static void Generate(SourceProductionContext context, Compilation compilation)
    {
        compilation = compilation.WithOptions(compilation.Options.WithMetadataImportOptions(MetadataImportOptions.All));
        var reference = compilation.References.Single(r => r.Properties.Aliases.Contains("GameScripts"));
        var game = (IAssemblySymbol)compilation.GetAssemblyOrModuleSymbol(reference);
        var code = new StringBuilder("""
            extern alias GameScripts;
            using System.Text.Json.Nodes;
            using System.Runtime.CompilerServices;
            internal static partial class Program {
                private static partial Script[] CreateScripts() {
                    var result = new System.Collections.Generic.List<Script>();
            """);
        var accessors = new StringBuilder();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var type in Types(game.GlobalNamespace))
        {
            if (Attribute(type, "Script") is not { } marker) continue;
            string id = marker.ConstructorArguments.Single().Value as string;
            if (string.IsNullOrWhiteSpace(id) || !ids.Add(id))
                throw new InvalidOperationException($"Missing or duplicate VNScript id: {id}");
            string typeName = type.ToDisplayString(SymbolDisplayFormat.FullyQualifiedFormat);
            code.AppendLine($"{{ var instance = new GameScripts::{typeName[8..]}();");
            code.AppendLine($"var script = new Script({Quote(id)}, {Quote(FullName(type))});");
            var members = Members(type).ToLookup(m => m.Name);
            foreach (string hook in Hooks)
            {
                var method = members[hook].OfType<IMethodSymbol>()
                    .FirstOrDefault(m => m.DeclaredAccessibility == Accessibility.Public);
                if (method == null) continue;
                if (members[hook].OfType<IMethodSymbol>().Count(m => SymbolEqualityComparer.Default.Equals(
                    method.ContainingType, m.ContainingType) && m.DeclaredAccessibility == Accessibility.Public) != 1)
                    throw new InvalidOperationException($"Overloaded hook: {type}.{hook}");
                EmitHook(code, method);
            }
            foreach (var group in members)
                if (group.First() is IFieldSymbol or IPropertySymbol)
                    EmitField(code, accessors, group.First());
            code.AppendLine("result.Add(script); }");
        }
        if (ids.Count == 0) throw new InvalidOperationException("No exported [Script] classes.");
        code.AppendLine("return result.ToArray(); }").Append(accessors).AppendLine("}");
        context.AddSource("StaticScripts.g.cs", code.ToString());
    }

    private static IEnumerable<INamedTypeSymbol> Types(INamespaceOrTypeSymbol parent)
    {
        foreach (var member in parent.GetMembers())
        {
            if (member is INamedTypeSymbol { DeclaredAccessibility: Accessibility.Public } type)
            {
                yield return type;
                foreach (var nested in Types(type)) yield return nested;
            }
            else if (member is INamespaceSymbol ns)
                foreach (var child in Types(ns)) yield return child;
        }
    }

    private static IEnumerable<ISymbol> Members(INamedTypeSymbol type)
    {
        for (var current = type; current is { SpecialType: not SpecialType.System_Object }; current = current.BaseType)
            foreach (var member in current.GetMembers())
                if (!member.IsStatic && (SymbolEqualityComparer.Default.Equals(current, type) || member.DeclaredAccessibility != Accessibility.Private))
                    yield return member;
    }

    private static string FullName(INamedTypeSymbol type) => type.ContainingType == null
        ? type.ToDisplayString() : FullName(type.ContainingType) + "+" + type.Name;

    private static string Quote(string text) => SymbolDisplay.FormatLiteral(text, true);

    private static AttributeData Attribute(ISymbol symbol, string name) => symbol.GetAttributes().FirstOrDefault(a =>
        a.AttributeClass?.ContainingAssembly.Name == "Visunovia.Scripting" &&
        a.AttributeClass.ToDisplayString() == $"Visunovia.{name}Attribute");

    private static void EmitHook(StringBuilder code, IMethodSymbol method)
    {
        string argument = method.Parameters switch {
            [] => "",
            [{ Type: var type, RefKind: RefKind.None }] when method.Name == "OnEvent" => type.ToDisplayString() switch {
                "System.Text.Json.Nodes.JsonObject" => "data?.AsObject() ?? new JsonObject()",
                "System.Text.Json.Nodes.JsonNode" => "data ?? new JsonObject()",
                "System.Text.Json.JsonElement" or "object" => "System.Text.Json.JsonElement.Parse(data?.ToJsonString() ?? \"{}\")",
                _ => throw new InvalidOperationException($"AOT OnEvent needs JsonObject, JsonNode or JsonElement: {method}")
            },
            _ => throw new InvalidOperationException($"Invalid AOT hook parameters: {method}")
        };
        string call = $"instance.{method.Name}({argument})";
        bool returnsVoid = method.ReturnsVoid;
        if (method.ReturnType is INamedTypeSymbol result &&
            result.OriginalDefinition.ToDisplayString() is "System.Threading.Tasks.Task" or "System.Threading.Tasks.Task<TResult>")
        {
            call += ".GetAwaiter().GetResult()";
            returnsVoid = !result.IsGenericType;
        }
        string body = returnsVoid ? $"{{ {call}; return null; }}" : call;
        code.AppendLine($"script.Hooks.Add({Quote(method.Name)}, data => {body});");
    }

    private static void EmitField(StringBuilder code, StringBuilder accessors, ISymbol member)
    {
        if (member is IFieldSymbol { IsReadOnly: true } or IPropertySymbol { IsIndexer: true } or IPropertySymbol { GetMethod: null }) return;
        var property = member as IPropertySymbol;
        var type = property?.Type ?? ((IFieldSymbol)member).Type;
        if ((property?.GetMethod.DeclaredAccessibility ?? member.DeclaredAccessibility) != Accessibility.Public &&
            Attribute(member, "SerializeField") == null) return;
        string name = Quote(member.Name);
        if (Attribute(member, "ReadOnly") != null || property is { SetMethod: null })
        {
            code.AppendLine($"script.Fields.Add({name}, (null, null));");
            return;
        }

        string fieldType = type.ToDisplayString(SymbolDisplayFormat.FullyQualifiedFormat);
        if (type.TypeKind == TypeKind.Enum && SymbolEqualityComparer.Default.Equals(type.ContainingAssembly, member.ContainingAssembly))
            fieldType = fieldType.Replace("global::", "GameScripts::");
        string value = fieldType switch {
            "bool" or "int" or "long" or "double" => $"node.GetValue<{fieldType}>()",
            "float" => "(float)node.GetValue<double>()",
            "string" => "node?.GetValue<string>() ?? \"\"",
            "global::Visunovia.Vector2" => "new Visunovia.Vector2(node[\"X\"]?.GetValue<double>() ?? 0, node[\"Y\"]?.GetValue<double>() ?? 0)",
            "global::Visunovia.Color" => "new Visunovia.Color(node[\"R\"]?.GetValue<double>() ?? 0, node[\"G\"]?.GetValue<double>() ?? 0, node[\"B\"]?.GetValue<double>() ?? 0, node[\"A\"]?.GetValue<double>() ?? 1)",
            _ when type.TypeKind == TypeKind.Enum => $"System.Enum.Parse<{fieldType}>(node.GetValue<string>(), true)",
            _ => null
        };
        if (value == null) return;
        if (Attribute(member, "Range")?.ConstructorArguments is [var min, var max] &&
            fieldType is "int" or "long" or "float" or "double")
        {
            string bounds = FormattableString.Invariant($"{min.Value:R}d, {max.Value:R}d");
            value = $"System.Convert.To{type.Name}(System.Math.Clamp((double)({value}), {bounds}))";
        }

        string get = $"instance.@{member.Name}";
        string set = $"{get} = {value}";
        if (member.DeclaredAccessibility != Accessibility.Public ||
            property != null && (property.GetMethod.DeclaredAccessibility != Accessibility.Public ||
                                 property.SetMethod.DeclaredAccessibility != Accessibility.Public || property.SetMethod.IsInitOnly))
        {
            // Explicitly serialized non-public members are statically linked too.
            string target = member.ContainingType.ToDisplayString(SymbolDisplayFormat.FullyQualifiedFormat).Replace("global::", "GameScripts::");
            string key = "Access" + accessors.Length.ToString(CultureInfo.InvariantCulture);
            if (property == null)
            {
                accessors.AppendLine($"[UnsafeAccessor(UnsafeAccessorKind.Field, Name = {name})] static extern ref {fieldType} {key}({target} self);");
                get = $"{key}(instance)";
                set = $"{get} = {value}";
            }
            else
            {
                accessors.AppendLine($"[UnsafeAccessor(UnsafeAccessorKind.Method, Name = {Quote(property.GetMethod.Name)})] static extern {fieldType} Get{key}({target} self);");
                accessors.AppendLine($"[UnsafeAccessor(UnsafeAccessorKind.Method, Name = {Quote(property.SetMethod.Name)})] static extern void Set{key}({target} self, {fieldType} value);");
                get = $"Get{key}(instance)";
                set = $"Set{key}(instance, {value})";
            }
        }
        string read = fieldType switch {
            "global::Visunovia.Vector2" => $"{{ var v = {get}; return new JsonObject {{ [\"X\"] = v.X, [\"Y\"] = v.Y }}; }}",
            "global::Visunovia.Color" => $"{{ var v = {get}; return new JsonObject {{ [\"R\"] = v.R, [\"G\"] = v.G, [\"B\"] = v.B, [\"A\"] = v.A }}; }}",
            _ when type.TypeKind == TypeKind.Enum => get + ".ToString()",
            _ => get
        };
        string getter = Attribute(member, "HideInInspector") == null ? $"() => {read}" : "null";
        code.AppendLine($"script.Fields.Add({name}, (node => {set}, {getter}));");
    }
}
