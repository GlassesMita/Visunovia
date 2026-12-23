using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.Json.Nodes;

namespace Visunovia.ScriptEngine;

public sealed partial class ScriptContext
{
    public JsonObject Schema(string scriptId)
    {
        object instance = RequireInstance(scriptId);
        Type type = instance.GetType();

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

    public JsonObject SetValues(string scriptId, JsonObject values)
    {
        object instance = RequireInstance(scriptId);
        Type type = instance.GetType();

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
    private JsonObject AppliedValues(string scriptId, JsonArray names)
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
}
