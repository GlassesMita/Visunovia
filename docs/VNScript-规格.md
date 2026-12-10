# VNScript 规格：真 C# / CLR 托管（2026-11）

> 状态：**已定**。取代《运行时扩展脚本语言设计》的语言子集部分。
> 关联：[VNScript 与完整 CLR：可行性、代价与选型](VNScript-CLR-运行时决策.md)、[剧本脚本语言](剧本脚本语言.md)

---

## 0. 一句话

**VNScript 就是 C# 14 源文件**，由 Roslyn 编译成程序集，在随包携带的 .NET 10 运行时里执行；「目标平台」用 RID 表达（`win-x64` / `osx-arm64` / `linux-x64`），脚本可以引用同一 RID 下的任意**托管** IL 程序集。

不做语言子集、不做 IR、不做自研 VM、不做能力白名单沙箱。VNScript 是**受信任代码**：有完整 BCL 权限，首次运行必须由用户确认，风险由项目作者与运行者承担。

---

## 1. 与旧路线的关系

| 旧路线（v1.x 设计） | 新路线（本规格） |
| --- | --- |
| C# 14 子集 + binder + IR + 可挂起 VM | 真 C# 14 + Roslyn + CoreCLR |
| 泛型擦除、自研 LINQ、`out` 写回、闭包 Cell | 全部由 CLR 提供 |
| `record` 被禁、`try/catch` 被禁 | **全部可用** |
| 能力清单 = 运行时边界 | 能力清单 = **静态扫描策略 + 文档** |
| 脚本状态随帧序列化 | 状态走 `[Shared]` / `[Persist]`，实例可重建 |
| 9.5 周语言实现 | 7 周运行时工程 |

**保留下来的设计**：生命周期命名（`Awake/Start/Update` + Godot/MonoGame 别名）、宿主 API 门面（`Time/Input/Debug/Scene/Actor/...`）、`[Script]` / `[Capability]` / `[Shared]` / `[Persist]` 特性语义、VNS 的 `脚本` 命令、反 Java 风格 lint（可选，纯风格）。

---

## 2. 目标平台 = RID

「编译目标」在 .NET 里有两层，必须分开说：

| 层 | 含义 | 本规格的用法 |
| --- | --- | --- |
| **TFM**（`net10.0`） | 可用的 BCL API 集合 | 固定 `net10.0` |
| **RID**（`win-x64` / `osx-arm64` / `linux-x64`） | 目标 OS + 架构，决定原生依赖与平台专属 API | 工程清单声明，编译与加载都校验 |

### 2.1 编译期

参考程序集 = 以下四类之和：

1. `Microsoft.NETCore.App.Ref`（目标 TFM 的引用包）；
2. `Visunovia.Scripting.dll`（宿主 API 门面）；
3. `VNScripts/Lib/any/*.dll`（与平台无关的托管库）；
4. `VNScripts/Lib/<rid>/*.dll`（该 RID 专属的托管库）。

脚本里出现 `OperatingSystem.IsWindows()` 这类 API 时，可用性由 TFM 决定、真值由运行期 RID 决定——与普通 .NET 程序一致。

### 2.2 运行期

- 宿主启动时校验：`清单 rid == 宿主 RID`，否则拒绝加载并报 `VNSCRIPT_RID_MISMATCH`（避免在 mac 上加载只带 win-x64 原生依赖的包）。
- **纯 IL 本身是跨 RID 的**：一个不含原生依赖的 `net10.0` 库在任何 RID 上都能加载。RID 之所以要声明，是因为（a）原生依赖（b）平台专属 API（c）打包时要挑对运行时包。文档必须讲清这一点，否则作者会以为「换个 RID 要重新编译 IL」。

### 2.3 原生依赖

脚本**不能** `DllImport` 任意原生库：静态扫描禁止 `DllImportAttribute`。需要原生能力（窗口、手柄、平台 SDK）时走引擎门面，由宿主进程实现。纯托管库（Newtonsoft、protobuf、Steamworks.NET 这类带原生依赖的另说——见 §6.3）不受此限，但它们自己的原生库要按 RID 放进 `Lib/<rid>/`。

---

## 3. 架构：旁挂宿主进程

```
┌─────────────────────────── Electron ───────────────────────────┐
│  main（Node）                                                   │
│    ├─ 编辑器：Monaco + 诊断                                      │
│    ├─ 播放器：场景/音频/存读档                                    │
│    └─ VNScriptBridge ── stdio JSON-RPC ──┐                      │
└──────────────────────────────────────────┼──────────────────────┘
                                           ▼
                              ┌──────────────────────────┐
                              │  VNScriptHost.exe        │
                              │  CoreCLR 10 / 单线程同步上下文 │
                              │  ├─ ALC「bundle」         │
                              │  │   └─ VNScript.*.dll    │
                              │  └─ Lib（default ALC）    │
                              └──────────────────────────┘
```

**为什么旁挂而不是进程内**：脚本里的 `StackOverflowException`、`Environment.Exit`、`AccessViolation` 在进程内会直接带走整个 Electron；旁挂能捕获退出、重启、降级为「脚本停用」。代价是每次调用 0.1–1 ms，VN 场景完全够用。

（进程内 `hostfxr` 作为**可选加速模式**保留：体积相同、调用零开销、崩溃不隔离。默认不开。）

### 3.1 协议

单进程、双向 JSON-RPC（每行一条 JSON），协议版本 `1`：

| 方向 | 方法 | 说明 |
| --- | --- | --- |
| → | `hello { protocol, rid }` | 握手 |
| ← | `hello { runtime, rid, protocol }` | 运行时版本 |
| → | `load { bundlePath }` | 加载一整套脚本程序集 |
| ← | `loaded { scripts: [{ id, entryClass, hooks }] }` | 反射发现的脚本与钩子 |
| → | `invoke { script, method, args }` | 调用导出方法 |
| ← | `hostcall { id, api, args }` | 脚本内 `await Dialog.Say(...)` 回调宿主 |
| → | `hostcallResult { id, ok, value }` | 宿主完成回调 |
| ← | `result { ok, value }` / `error { code, message, stack }` | 调用结果 |
| → | `event { script, name, args }` | 生命周期/事件派发 |
| → | `schema { script }` | 取检查器成员表（含当前值），见 §7.4 |
| → | `setValues { script, values }` | 检查器写入；宿主校验、钳制、调 `OnValidate` |
| → | `reload { bundlePath }` | 热重载 |
| → | `compile { projectPath, rid, outputDir? }` | Roslyn 编译 `VNScripts/*.vnscript`，返回诊断（编辑器宿主专有） |
| ← | `compiled { compiled, bundle, files, references, errors, warnings, elapsedMs, diagnostics[] }` | 编译结果；失败时 `bundle` 为 `null` |
| → | `dispose` | 卸载并退出 |

- 调用超时默认 5 s，可配置；宿主每 1 s 心跳，连续 3 次无响应 → kill 并重启。
- `args` 只允许 JSON 可表达的类型（`null/bool/number/string/array/object`）；复杂对象用 `Dictionary<string, object>` 传。
- 骨架已落地：[`apps/script-host/`](../apps/script-host/README.md)（宿主 + `Visunovia.Scripting` API 程序集 + `samples/drive.mjs`），实现 `hello / load / schema / setValues / invoke / compile / dispose`；编辑器侧经 `apps/editor-desktop/lib/vnscript/{host,service}.cjs` 接入，暴露 `GET /vnscript/scripts|schema|status|content`、`PUT /vnscript/values|content`、`POST /vnscript/reload|compile|scripts`。`hostcall / event / reload（脚本级）` 按 M2 补。
- 脚本有两个名字：**文件 id**（`Weather.vnscript` → `Weather`）用来定位源码，**脚本 id**（源码里的 `[Script("weather")]`）才是宿主注册、检查器与 `values.json` 用的键。列表接口两个都返回，其余接口两个都接受——传文件 id 时服务端会读源码解析出脚本 id。

### 3.2 线程模型

宿主只有一个同步上下文（单线程调度器）。脚本里 `await` 的续体回到该线程；`Update` 是同步方法，必须快速返回。扫描禁止 `Thread`、`Task.Run`、`Parallel`、`ThreadPool`——需要并发就 `await` 宿主 API。

---

## 4. 文件与清单

```
VNScripts/
  weather.vnscript           # C# 14 源文件（内容就是 .cs）
  weather.values.json        # 检查器里改的值（见 §7.4）
  chapter1_opening.vnscript
  vnscripts.json             # 工程清单
  Lib/
    any/Newtonsoft.Json.dll
    win-x64/native/steam_api64.dll
```

```jsonc
// vnscripts.json
{
  "version": 1,
  "target": "win-x64",              // RID；打包时可被 CI 覆盖
  "trusted": true,                  // 作者显式声明：本工程含可执行脚本
  "scripts": [
    {
      "id": "weather",
      "file": "weather.vnscript",
      "entry": "Weather",           // 类名；必须标 [Script("weather")]
      "capabilities": ["scene", "audio", "random"]
    }
  ],
  "libs": ["any/Newtonsoft.Json.dll", "win-x64/native/steam_api64.dll"]
}
```

- **一个脚本 = 一个 `.vnscript` = 一个类**，没有顶层语句、没有命名空间（可省略）。
- 工程级编译产物：`VNScripts/build/<rid>/VNScript.<project>.dll`（每脚本一个 assembly，共享 `Lib`）。
- 加载：一个可回收 `AssemblyLoadContext`（名为 `bundle`）装全部脚本 assembly；`Lib/any` 与 `Lib/<rid>` 由 `AssemblyDependencyResolver` 解析。

---

## 5. 编译管线

| 时点 | 谁编译 | 产物 | 失败表现 |
| --- | --- | --- | --- |
| 编辑器保存 | 编译器宿主（含 Roslyn） | 内存 assembly + 诊断 | 波浪线 + 问题列表 |
| 打包 | CI / 打包器（`dotnet build` 或 Roslyn） | `VNScript.<project>.dll` + pdb | 打包失败 |
| 播放期 | — | 不编译 | 只加载 |

编译选项（当前实现）：

```
LangVersion=Latest(14)   Nullable=disable   Optimization=Debug
Deterministic=true       DebugType=portable（写同名 .pdb）
```

- **产物布局**：一次编译产出**一个**程序集 `VNScript.<project>.dll`（`VNScripts/` 顶层全部 `.vnscript` 一起编，允许共享 helper 与 partial）。每次编译写新版本目录 `VNScripts/build/<rid>/v<时间戳>/`，保留最近 3 个。
- **为什么版本目录**：宿主用可回收 ALC 加载旧版本，`LoadFromAssemblyPath` 在 Windows 上会锁住文件；原地覆盖必然 `EPERM`。新目录 + 切换加载即可热重载，旧目录在 ALC 卸载后才删得掉。
- **引用集**：优先 `.NET` 目标框架的 ref 程序集（`packs/Microsoft.NETCore.App.Ref/<ver>/ref/net10.0/*.dll`，实测 168 个），拿不到时退回运行时程序集并排除 `System.Private.CoreLib.dll`（否则与 `System.Runtime` 重复，`CS0433`）。再叠加 `Visunovia.Scripting.dll`、`VNScripts/Lib/any`、`VNScripts/Lib/<rid>`。
- **播放器不带 Roslyn**：`dotnet build -p:VNScriptPlayer=true` 编出来的宿主没有 `compile` 方法，包体回到 ~36 MB；编辑器版 +5.2 MB（实测 41.06 MB）。
- **编译延迟**：冷启首次约 1.4–2.3 s（加载 ref 元数据 + JIT），宿主启动时用后台线程预热编译服务；之后的编译 **60–150 ms**（实测 88 / 60 / 106 ms）。
- **诊断**：`{ severity, id, message, file, line, column }`，`file` 是相对工程的 `VNScripts/xxx.vnscript`，可直接映射到 Monaco marker。
- 源码映射：打包版内嵌 pdb（`DebugType=embedded` 可选），异常栈能指到 `.vnscript` 行号。
- 缓存：按源码哈希 + 参考程序集哈希缓存 assembly，避免每次保存全量重编。

---

## 6. 信任模型

### 6.1 三档

| 档位 | 运行方式 | 边界 |
| --- | --- | --- |
| **VNS 剧本** | 解释执行，声明式 | 强：只有白名单命令 |
| **VNScript** | 真 CLR，完整 BCL | 弱：**受信任代码**，靠确认 + 静态扫描 |
| **外部 .dll 插件** | 现有受限 IL 解释器 | 强：不交给真 CLR |

### 6.2 风险提示（必须出现三次）

1. **首次打开含脚本的工程**：对话框，明确「脚本可读写本机文件、访问网络、执行任意代码」。
2. **播放器启动含脚本的游戏**：标题栏/开始页角标「含可执行脚本」。
3. **README 与安装包说明**：一句话免责声明。

文案（草稿）：

> ⚠ 此项目包含 VNScript（可执行 C# 代码）。
> 脚本与播放器拥有相同权限，可读取或修改本机文件、访问网络。请仅运行你信任来源的项目。继续？

确认结果按「项目内容哈希」记录；项目变更后重新确认。

### 6.3 静态扫描（复用现有资产）

打包期把编译产物交给现有 `apps/editor-desktop/lib/plugins/il/scanner.cjs` 解析（它本来就是 ECMA-335 元数据解析器），按清单里的 `capabilities` 决定禁止项：

| 能力声明 | 放开 | 未声明时禁止 |
| --- | --- | --- |
| 无 | — | `System.IO` 写、`System.Net`、`Process`、`DllImport`、`Assembly.Load*`、`Reflection.Emit` |
| `files` | `System.IO` 读写（限定工程目录外需再声明 `files:any`） | 同上其余项 |
| `network` | `System.Net.Http`、`Socket` | 同上其余项 |
| `exec` | `Process.Start` | —— |

**必须写清楚：这是「提高门槛」，不是安全边界。** 反射、动态加载、编码后的字符串都能绕过静态扫描；真正的隔离只有 OS 沙箱（Windows Job Object/AppContainer、macOS sandbox、Linux seccomp），本规格不做。

### 6.4 签名（可选，v2）

作者可对 `VNScript.<project>.dll` 与清单签名；播放器可配置「只运行已签名脚本」。不作为默认。

---

## 7. 生命周期与宿主 API

### 7.1 生命周期

无基类，按方法名反射发现（与旧设计一致，Unity 习惯）：

| 钩子 | 签名 | 说明 |
| --- | --- | --- |
| `Awake` | `void Awake()` | 实例创建后 |
| `Start` | `void Start()` | 首次更新前 |
| `Update` | `void Update(double delta)` 或 `void Update()` | 每帧 |
| `LateUpdate` | 同上 | 帧末 |
| `OnEvent` | `void OnEvent(string name, Dictionary<string, object> args)` | 事件 |
| `OnDestroy` | `void OnDestroy()` | 卸载/热重载前 |

别名（反射名表，命中即视为同名钩子）：`_Ready`→`Start`、`_Process`→`Update`、`_EnterTree`→`Awake`、`_ExitTree`→`OnDestroy`、`Initialize`→`Awake`、`LoadContent`→`Start`。

### 7.2 宿主 API

`Visunovia.Scripting.dll`，命名空间 `Visunovia`：

```csharp
public static class Dialog
{
    public static Task Say(string speaker, string text);   // 回调宿主，等玩家点击
    public static Task<int> Choose(string[] options);
}

public static class Time
{
    public static double DeltaTime { get; }   // 由宿主每帧推入
    public static double Elapsed { get; }
}
```

- 所有「等玩家/等时间」的 API 返回 `Task`，脚本 `await`；宿主用 `hostcall` 回调 Electron，完成后恢复。
- 门面内部统一走 `VNScriptBridge.CallAsync(api, args)`，没有第二套通道。
- `Debug.Log` 转发到编辑器控制台与日志文件。

### 7.3 异常

真 `try/catch` 可用。未捕获异常 → 记日志 + **停用该脚本**（不杀宿主）；连续 3 次未捕获异常 → 停用并提示作者。

### 7.4 检查器（Inspector）

目标：像 Unity 一样，在编辑器里直接调脚本的字段与资产引用，不用改代码。

#### 7.4.1 哪些成员会出现

| 成员 | 是否出现 |
| --- | --- |
| `public` 属性（可读） | ✅ 默认出现 |
| `public` 字段 | ✅ 默认出现 |
| `private` / `internal` 字段或属性 | 仅当标了 `[SerializeField]` |
| `static` / `const` / `readonly` / 索引器 | ❌ |
| 标了 `[HideInInspector]` | ❌ |
| 类型不在下表 | ❌（跳过，不渲染半残控件） |

> 与 Unity 的差异：Unity 不序列化属性，这里**属性也出现**——脚本是 POCO，用属性比裸字段更常见；`[SerializeField]` 仍然用于放开私有成员。

#### 7.4.2 特性 → 控件

| 特性 | 作用 | 控件 |
| --- | --- | --- |
| `[Header("天气")]` | 开启新分组，作用于其后第一个可见成员 | 分组标题 |
| `[Tooltip("...")]` | 悬停提示 | 任意 |
| `[Range(0, 1)]` | 数值范围；宿主写入时钳制 | 滑杆 |
| `[TextArea(2, 6)]` | 多行文本 | 文本域 |
| `[Asset("audio")]` | 资产引用，按种类过滤选择器 | 资产选择器 |
| `[SerializeField]` | 让私有成员可见 | — |
| `[ReadOnly]` | 展示但不可改 | 只读控件 |
| `[HideInInspector]` | 不展示 | — |

值类型 → 控件：

| C# 类型 | kind | 控件 |
| --- | --- | --- |
| `bool` | `bool` | 开关 |
| `int` / `long` | `int` | 整数框 |
| `float` / `double` | `number` | 数字框（有 `[Range]` 时是滑杆） |
| `string` | `string` | 单行框（有 `[TextArea]` 时多行） |
| `enum` | `enum` | 下拉（选项由反射给出） |
| `Visunovia.Vector2` | `vector2` | X/Y 双输入 |
| `Visunovia.Color` | `color` | 色板 + RGBA |
| 标了 `[Asset]` 的 `string` | `asset` | 资产选择器 |

#### 7.4.3 资产引用

- 值始终是**项目相对路径字符串**（如 `Assets/Audio/rain.ogg`），不是对象引用——这样能序列化、能跨 RID、能在 CLR 之外校验。
- `[Asset("audio")]` 的 `kind` 决定选择器过滤与校验：`image` / `audio` / `video` / `font` / `script` / `file`。
- 编辑器实时校验扩展名（`vnscriptInspector.mjs` 的 `matchAssetKind`）；**打包期**再做一次存在性校验：路径必须存在、类型必须匹配，否则打包失败。
- 允许空字符串（表示「不设置」）。

#### 7.4.4 值的存放

```
VNScripts/weather.values.json
{
  "version": 1,
  "script": "weather",
  "values": { "current": "rain", "Chance": 0.6, "Ambience": "Assets/Audio/wind.ogg" }
}
```

- 只写**改动过**的字段（`diffInspectorValues`），diff 噪音小；缺失字段回落到代码里的初始值。
- 加载顺序：`new` 出实例 → 应用 `.values.json` → `Awake`。属性初始化器先跑，所以文件里的值总是覆盖代码默认值。
- 字段被删除 → 文件里多余项进 `unknown`，编辑器提示「该字段已不存在」，不静默丢弃；类型改了 → 进 `invalid`，保留旧值并提示。
- 打包时把每个脚本的 values 内联进包清单，播放器不再读散落的 `.values.json`。

#### 7.4.5 编辑流程

1. 选中脚本 → 编辑器发 `schema` → 宿主反射 + 读当前值 → 面板渲染分组与控件。
2. 改一个字段 → 客户端即时校验（类型/范围/枚举/资产种类）→ 通过则发 `setValues`。
3. 宿主应用 → 调 `OnValidate()` → 返回规范化后的值；面板用返回值刷新（钳制结果以宿主为准）。
4. 编辑器把**改动过的字段**写回 `.values.json`（防抖 300 ms）。
5. 撤销/重做由编辑器命令栈负责（每个字段一次命令），不进宿主。

`schema` 返回（节选）：

```jsonc
{
  "script": "weather",
  "type": "Weather",
  "members": [
    {
      "name": "Chance",
      "kind": "number",
      "type": "Double",
      "header": "天气",
      "tooltip": "每帧切换天气的概率",
      "readOnly": false,
      "value": 0.35,
      "range": { "min": 0, "max": 1 }
    },
    {
      "name": "Ambience",
      "kind": "asset",
      "asset": "audio",
      "value": "Assets/Audio/rain.ogg"
    }
  ]
}
```

`setValues` 返回的 `applied` / `clamped` / `errors` 让面板能精确标红某个字段，而不是整表单报错。

#### 7.4.6 编辑器侧实现

纯逻辑已落在 `Visunovia.Editor/src/script/vnscriptInspector.mjs`（配 `.d.mts` 声明）：

| 函数 | 职责 |
| --- | --- |
| `buildInspectorModel(schema)` | schema → 分组 + 字段 + `byName` 索引，含控件映射 |
| `applyInspectorPatch(model, patch)` | 客户端校验/钳制，返回 `values/applied/clamped/errors` |
| `mergeInspectorValues(model, stored)` | `.values.json` 合并，报告 `unknown` / `invalid` |
| `serializeInspectorValues(model)` / `diffInspectorValues(a, b)` | 持久化与最小写入 |
| `matchAssetKind(path, kind)` | 资产扩展名校验 |

`tests/vnscript-inspector.test.cjs` 覆盖分组、控件映射、越界钳制、只读/未知/类型/枚举/资产错误、合并与 diff（10 条用例）。Vue 面板只负责渲染与命令栈，不再重复这些判断。

宿主侧的 `schema` / `setValues` 已在 [`apps/script-host/`](../apps/script-host/README.md) 实现并跑通：属性、`[SerializeField]` 私有字段、`[Header]` 分组、`[Range]` 钳制、`[Asset]` 种类、枚举选项、`Vector2`/`Color`、`[ReadOnly]` 拒绝、`[HideInInspector]` 跳过，以及 `OnValidate()` 回调。

整条链路已接通：`VnScriptPanel.vue`（停靠面板 `vnscript`，在**中央文档区**与节点图并列成标签页）→ `@/api` 的 `vnScriptApi` → 后端 `/vnscript/*` → `service.cjs`（工程/values/bundle）→ `host.cjs`（进程与分帧）→ 宿主进程。宿主不可用时降级为 `SCRIPT_HOST_UNAVAILABLE` / `VNSCRIPT_BUNDLE_MISSING` 结构化错误，面板显示可操作的提示，其它功能不受影响。

#### 7.4.7 播放器里的检查器

播放器不提供编辑，只做「只读查看」：调试面板可展示当前脚本的值（`schema` 在运行期同样可用），方便定位「作者改了但没生效」——通常是因为打包时没重新烘 values。

### 7.5 代码编辑（Monaco）

面板的「代码」页是一份真的 Monaco 编辑器，语言 id 用独立的 `vnscript`，词法直接复用 Monaco 自带的 C# monarch（107 个关键字、19 条词法规则）——不挂到 `csharp` 语言上，避免污染工程里其它 C# 编辑器。

面板停靠在中央文档区（`panelRegistry` 的 `defaultDock: 'center'`）。顶部标签依次为「蓝图」「剧本」「VNScript」，代码页可使用整个文档区。

- 切换标签时保留 Baklava 实例、Monaco 撤销记录和未保存缓冲区。
- 切回蓝图时补发一次 `resize`——节点图被隐藏期间收不到尺寸变化。
- 标签页可拖出成独立窗口（`PANEL_WINDOW_DEFAULTS.vnscript` = 1100×760），右键有「在独立窗口中打开」。
- 「视图」菜单可切换中央标签页。

| 能力 | 实现 |
| --- | --- |
| 语法高亮 | `registerVnScriptLanguage()`：`setMonarchTokensProvider` + C# 的括号/注释/缩进配置 |
| 补全 | `collectVnScriptCompletions()`（纯函数，`src/script/vnscriptCompletions.mjs`）+ 面板里的 provider |
| 诊断 | 编译返回的 `diagnostics[]` 贴成 Monaco marker（`applyVnScriptMarkers`，按行列定位） |
| 保存 | `Ctrl/Cmd+S` → `PUT /vnscript/content` → `POST /vnscript/compile` |
| 格式化 | 「编辑 → 格式化文档」或 `Shift+Alt+F`。Roslyn 整理当前缓冲区，保存时再写入磁盘 |
| 快捷键 | `Ctrl/Cmd+Shift+B` 只编译不保存 |

补全按光标上下文分四类，避免「什么场合都倒一堆选项」：

| 上下文 | 触发 | 给什么 |
| --- | --- | --- |
| `attribute` | `[` 之后 | 9 个检查器特性（`Script`/`SerializeField`/`Header`/`Tooltip`/`Range`/`TextArea`/`Asset`/`ReadOnly`/`HideInInspector`） |
| `asset` | `[Asset("` | `image/audio/video/font/script/file` 六种资产种类 |
| `member` | 成员声明行 | 常用类型 + 10 个生命周期钩子（含 Godot `_Ready/_Process`、MonoGame `Initialize/LoadContent`）+ 本文档已有成员 |
| `default` | 其它位置 | 本文档成员（`extractVnScriptMembers` 正则抠字段/方法）、`Debug.Log*`、`Vector2`/`Color`、类型 |

`[Script]`/`Header`/`Range`/`TextArea`/`Asset` 用 snippet 插入并留占位符，`Asset` 还带种类选择列表，回车即可。

保存链路刻意分成「写文件」和「编译」两步：写文件是原子的（`.tmp` + `rename`），编译才触发 Roslyn → 版本化 bundle → 卸载旧 ALC → 重新 `load`。编译失败时产物目录会被删掉，编辑器保留上一份能跑的 bundle，面板列出 `CS####` 诊断并标在代码行上。

两个坑记在这里，免得下次重新踩：

- Chromium 会把 `Ctrl+S` 当「保存网页」在浏览器层吃掉，Monaco 的 `addCommand` 收不到。面板在 `window` 的捕获阶段兜住这个键（只在脚本编辑器有文本焦点时生效，不抢别的面板），再调 `save()`。
- 后台刷新（工程重试、列表变更）可能排在用户输入之后。`loadContent()` 见到「有未保存修改」就跳过，绝不拿磁盘内容覆盖编辑器——早期版本会在用户敲字 3 秒后把缓冲区换掉，还顺手把「未保存」标记清掉。

面板还处理了「面板先于工程打开」的时序：挂载时若后端回 `PROJECT_NOT_OPEN`，以 1.2 s 退避重试 8 次，不把错误钉在界面上。

纯逻辑（上下文判定、成员提取）在 `tests/vnscript-completions.test.cjs`（7 条），端到端在 `tests/editor-electron-vnscript.spec.ts`：真 Electron + 真 .NET，覆盖 列表 → 编译 → 检查器 → 故意写错再编译出诊断 → 改回再编译通过。

---

## 8. 存档、确定性、热重载

| 主题 | 规则 |
| --- | --- |
| 存档 | 脚本实例状态**不入档**；`[Shared]`/`[Persist]` 映射到引擎变量（与 VNS 同名共享） |
| 高级状态 | 可选钩子 `OnSave()` → `string`、`OnLoad(string)`，作者自负版本兼容 |
| 确定性 | `Time`/`Random` 由宿主注入；`DateTime.Now`、`Guid.NewGuid()` 允许但会在扫描报告里标「非确定性」 |
| 热重载 | 保存 → 编译 → 新 ALC 加载 → 旧实例 `OnDestroy` → 新实例 `Awake/Start`；旧 ALC `Unload()` |
| 卸载不净 | ALC 卸载是「尽力」：静态事件、`ThreadLocal`、`Timer` 会阻止回收；宿主监控，超阈值提示重启 |

---

## 9. 体积与打包

| 产物 | 体积 | 说明 |
| --- | --- | --- |
| 播放器宿主（自包含，不裁剪） | **35.83 MB** | 实测；压缩单文件，冷启动 ~300 ms |
| 编辑器宿主（额外含 Roslyn） | **41.06 MB** | 实测，**+5.2 MB** |
| 播放器安装包 | 347.6 → ~383 MB | +10.3% |
| 编辑器安装包 | 373.8 → ~415 MB | +11% |

- **不裁剪**：实测裁剪版（12.33 MB）在动态加载程序集时崩（`System.Collections` 被裁掉）。
- 每个 RID 只带自己的运行时包；不做 framework-dependent（不要求玩家装 .NET）。
- 启动：播放器启动时预热宿主（与 Electron 并行），首个脚本调用通常在 300 ms 内就绪；内存约 +40–60 MB。

---

## 10. 迁移

| 现状 | 迁移 |
| --- | --- |
| `.actelia`（JS） | 转换器生成 `.vnscript` 骨架（`visunovia.say` → `await Dialog.Say`），人工复核 |
| `.csx` | 直接改扩展名，补 `[Script]` 与 `[Capability]` |
| `CustomEventNode` 调用清单 | 不变（仍按脚本 id 绑定） |
| `plugins/assemblies` 的 JS/IL/WASM | 不变（第三方二进制仍走沙箱解释器） |
| 旧 `Event.*` / `Extension.*` | 别名映射到 `Visunovia.*`，保留两个大版本 |

---

## 11. 里程碑（8 周）

| 阶段 | 内容 | 出口标准 | 估时 |
| --- | --- | --- | --- |
| M0 | 旁挂宿主骨架：`hello/load/invoke/schema/setValues`、崩溃重启、心跳 | Electron 调通「脚本打印 `Debug.Log`」+ 检查器读写一个字段 | 1.5 周 |
| M1 | Roslyn 编译管线：保存即诊断、打包产物、清单与 RID 校验 | 编辑器中改一行，播放器 1 s 内生效 | 2 周 |
| M2 | `Visunovia.Scripting` 门面 + 生命周期反射 + `hostcall` 双向调用 | `await Dialog.Say(...)` 端到端可用 | 1.5 周 |
| M3 | 检查器面板：分组/控件/资产选择器/撤销，`.values.json` 读写与烘包 | 改一个 `[Range]` 字段，播放器按新值运行 | 1 周 |
| M4 | 信任确认 UI + 静态扫描（复用 il scanner）+ 分 RID 打包 | 含 `Process.Start` 的脚本打包失败 | 1 周 |
| M5 | 迁移转换器、模板、热重载、文档 | 旧 `.actelia` 工程可切换 | 1 周 |

当前进度：编辑器已具备 Roslyn 编译、诊断、代码补全和检查器。桌面发布按 RID 重新编译，将程序集与检查器值写入加密包。正式播放器取得授权后，可从场景事件运行 `Awake`、`Start` 和 `OnEvent`，并应用脚本返回的台词、变量和音频指令。脚本级热重载、持续 `Update` 和通过双向 `hostcall` 在脚本内部等待玩家交互仍属于规划。

---

## 12. 风险清单

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 旁挂进程被安全软件误杀 | 脚本整体不可用 | 白名单说明、静默重启、降级提示 |
| ALC 卸载不净 | 热重载多次后内存上涨 | 监控 + 提示重启；限制重载次数 |
| 脚本死循环 | 该脚本卡住 | >5 s 超时 kill 宿主，重放事件可能重复 |
| 检查器改了但播放器没生效 | 作者困惑 | 烘 values 时记录构建指纹；播放器调试面板显示 values 来源与打包时间 |
| RID 混用 | 加载失败 | 清单校验 + 明确错误码 |
| Roslyn 版本与运行时绑定 | 升级 .NET 需同步升级 Roslyn | 版本锁在 SDK 里，CI 固定 |
| 用户无视风险提示 | 恶意脚本 | 签名（v2）+ 静态扫描 + 默认「仅信任来源」提示 |

---

## 13. 一句话

**VNScript 是真 C#：Roslyn 编译、CLR 执行、按 RID 引用外部托管程序集。** 代价是 36 MB、300 ms 和一套「受信任代码」的信任模型；换来的是完整语言、完整 BCL、现成的调试与 NuGet 生态，以及不用再维护一个 C# 子集。
