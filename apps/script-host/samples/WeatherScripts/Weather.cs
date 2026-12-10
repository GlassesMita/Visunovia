using System;
using Visunovia;

namespace Scripts
{
    public enum WeatherMode
    {
        Auto,
        Manual,
        Disabled
    }

    [Script("weather")]
    [Capability("scene", "audio", "random")]
    public class Weather
    {
        [Header("天气")]
        [Tooltip("当前天气 id，对应 Resources/Weather 下的条目")]
        [SerializeField]
        private string current = "clear";

        [Tooltip("每帧切换天气的概率")]
        [Range(0, 1)]
        public double Chance { get; set; } = 0.35;

        [Range(0.1, 5)]
        public double FadeSeconds { get; set; } = 1.5;

        [Header("资源")]
        [Tooltip("循环播放的环境音")]
        [Asset("audio")]
        public string Ambience { get; set; } = "Assets/Audio/rain.ogg";

        [Header("显示")]
        public WeatherMode Mode { get; set; } = WeatherMode.Auto;

        public Vector2 Anchor { get; set; } = new Vector2(0.5, 0.5);

        public Color Tint { get; set; } = new Color(0.8, 0.9, 1.0);

        [TextArea(2, 4)]
        public string Note { get; set; } = "";

        [HideInInspector]
        public int RuntimeSeed;

        [ReadOnly]
        public string Diagnostics { get; set; } = "ok";

        /// <summary>检查器写入后调用，Unity 同名语义。</summary>
        public void OnValidate()
        {
            if (string.IsNullOrWhiteSpace(current))
            {
                current = "clear";
            }
        }

        public string Describe() => $"{current} chance={Chance:0.00} fade={FadeSeconds:0.0} ambience={Ambience} mode={Mode} anchor={Anchor} tint={Tint}";
    }
}
