using System;

namespace Visunovia
{
    /// <summary>标记一个类为 VNScript，id 在项目内唯一。</summary>
    [AttributeUsage(AttributeTargets.Class, Inherited = false)]
    public sealed class ScriptAttribute : Attribute
    {
        public ScriptAttribute(string id) => Id = id;
        public string Id { get; }
    }

    /// <summary>记录脚本需要的能力。此标记不授予权限，也不会放宽编译检查。</summary>
    [AttributeUsage(AttributeTargets.Class, AllowMultiple = true)]
    public sealed class CapabilityAttribute : Attribute
    {
        public CapabilityAttribute(params string[] capabilities) => Capabilities = capabilities;
        public string[] Capabilities { get; }
    }

    /// <summary>让私有字段/属性出现在检查器里（公开成员默认已可见）。</summary>
    [AttributeUsage(AttributeTargets.Field | AttributeTargets.Property)]
    public sealed class SerializeFieldAttribute : Attribute
    {
    }

    /// <summary>检查器分组标题。作用于其后第一个可见成员。</summary>
    [AttributeUsage(AttributeTargets.Field | AttributeTargets.Property)]
    public sealed class HeaderAttribute : Attribute
    {
        public HeaderAttribute(string header) => Header = header;
        public string Header { get; }
    }

    [AttributeUsage(AttributeTargets.Field | AttributeTargets.Property)]
    public sealed class TooltipAttribute : Attribute
    {
        public TooltipAttribute(string tooltip) => Tooltip = tooltip;
        public string Tooltip { get; }
    }

    /// <summary>数值范围；检查器渲染滑杆，宿主在写入时钳制。</summary>
    [AttributeUsage(AttributeTargets.Field | AttributeTargets.Property)]
    public sealed class RangeAttribute : Attribute
    {
        public RangeAttribute(double min, double max)
        {
            Min = min;
            Max = max;
        }

        public double Min { get; }
        public double Max { get; }
    }

    [AttributeUsage(AttributeTargets.Field | AttributeTargets.Property)]
    public sealed class TextAreaAttribute : Attribute
    {
        public TextAreaAttribute(int minLines = 3, int maxLines = 8)
        {
            MinLines = minLines;
            MaxLines = maxLines;
        }

        public int MinLines { get; }
        public int MaxLines { get; }
    }

    /// <summary>资产引用：值仍是项目相对路径字符串，检查器按 kind 过滤选择器。</summary>
    [AttributeUsage(AttributeTargets.Field | AttributeTargets.Property)]
    public sealed class AssetAttribute : Attribute
    {
        public AssetAttribute(string kind) => Kind = kind;
        public string Kind { get; }
    }

    [AttributeUsage(AttributeTargets.Field | AttributeTargets.Property)]
    public sealed class HideInInspectorAttribute : Attribute
    {
    }

    [AttributeUsage(AttributeTargets.Field | AttributeTargets.Property)]
    public sealed class ReadOnlyAttribute : Attribute
    {
    }

    public struct Vector2 : IEquatable<Vector2>
    {
        public Vector2(double x, double y)
        {
            X = x;
            Y = y;
        }

        public double X { get; set; }
        public double Y { get; set; }
        public double x { get => X; set => X = value; }
        public double y { get => Y; set => Y = value; }

        public bool Equals(Vector2 other) => X == other.X && Y == other.Y;
        public override bool Equals(object obj) => obj is Vector2 other && Equals(other);
        public override int GetHashCode() => HashCode.Combine(X, Y);
        public override string ToString() => $"({X}, {Y})";

        public static Vector2 operator +(Vector2 a, Vector2 b) => new Vector2(a.X + b.X, a.Y + b.Y);
        public static Vector2 operator -(Vector2 a, Vector2 b) => new Vector2(a.X - b.X, a.Y - b.Y);
        public static Vector2 operator *(Vector2 a, double k) => new Vector2(a.X * k, a.Y * k);
    }

    public struct Color : IEquatable<Color>
    {
        public Color(double r, double g, double b, double a = 1)
        {
            R = r;
            G = g;
            B = b;
            A = a;
        }

        public double R { get; set; }
        public double G { get; set; }
        public double B { get; set; }
        public double A { get; set; }

        public bool Equals(Color other) => R == other.R && G == other.G && B == other.B && A == other.A;
        public override bool Equals(object obj) => obj is Color other && Equals(other);
        public override int GetHashCode() => HashCode.Combine(R, G, B, A);
        public override string ToString() => $"rgba({R}, {G}, {B}, {A})";
    }

    /// <summary>宿主日志；写 stderr，避免污染 stdout 上的协议流。</summary>
    public static class Debug
    {
        public static void Log(string message) => Console.Error.WriteLine("[script] " + message);
    }
}
