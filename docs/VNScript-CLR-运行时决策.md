# VNScript 与完整 CLR：可行性、代价与选型（2026-11）

> 前置：[脚本代码 C# 一致性可行性报告](Visunovia_脚本CSharp一致性_可行性报告_2026-11.md)、[运行时扩展脚本语言设计](脚本语言设计.md)
> 触发：产品希望 VNScript（对标 Unity 的 `MonoScript`）**直接调用目标平台的 IL 程序集**。这会把「自己实现 C# 子集的解释器」换成「真 CLR 跑真程序集」，本文评估这件事的真实代价。

---

## 0. 结论先行

1. **可行，而且比预期便宜。** 实测：一个能加载外部程序集、执行泛型 + LINQ + 委托的 CoreCLR 宿主，自包含单文件 **35.83 MB**，冷启动 **约 300 ms**；编辑器侧再叠一个 Roslyn 编译宿主，只多 **5.2 MB**（41.06 MB）。
2. **「目标平台」= 编译目标 RID**（`win-x64` / `osx-arm64` / `linux-x64`），指脚本引用外部 IL 时对齐的运行时目标，**不是** Unity/Godot 的引擎 API。因此产品形态不变：仍然是 Electron 应用 + 随包运行时，不涉及「Visunovia 作为引擎插件」。
3. **采用旁挂进程**。Electron 主进程不变，VNScript 在独立 .NET 进程里跑，崩溃不带走播放器，换程序集不用重启。
4. **VNScript 定位为受信任代码**：完整 BCL 权限，风险由项目作者与运行者承担；用「首次确认 + 角标 + 静态扫描」把门槛抬高，但不假装它是安全边界。
5. **体积不是问题**：相对 347 MB 的 Electron 播放器，+36 MB（+10.3%）可接受；编辑器 +5.2 MB 更可忽略。**「零 .NET 依赖」的表述随之改为「默认零依赖；含 VNScript 的工程随包携带 .NET 运行时」。**

具体规格见 [VNScript 规格：真 C# / CLR 托管](VNScript-规格.md)。

---

## 1. 实测数据

`build/spike-clr/` 里做了最小复现：`Platform.dll`（模拟平台库）+ `Script.dll`（模拟 VNScript，引用 `Platform.dll`，内部用 `List<T>`、LINQ、lambda）+ `ScriptHost.exe`（用可回收 `AssemblyLoadContext` 加载并反射调用 `Weather.Run()`）。

| 方案 | 体积 | 结果 |
| --- | --- | --- |
| 自包含 + 单文件 + **裁剪**（`PublishTrimmed=true`） | 12.33 MB | ❌ 运行期 `FileNotFoundException: System.Collections, Version=10.0.0.0` —— `System.Collections` / `System.Linq` 被裁掉，**动态加载的程序集直接崩** |
| 自包含 + 单文件 + **不裁剪**（`EnableCompressionInSingleFile=true`） | **35.83 MB** | ✅ 输出 `add=42 api=platform-1.0 picked=clear`，泛型、LINQ、委托、跨程序集引用全部正常 |
| 冷启动（5 次） | — | 357 / 340 / 267 / 323 / 296 ms，中位 **~300 ms** |

**结论：裁剪与动态程序集加载不兼容。** 想保留 12 MB 的体积，就得为每一个可能被脚本引用的 BCL 成员加 root，维护成本远高于省下的 23 MB。**按 36 MB 做预算。**

换算到现有安装包：

| 产物 | 现状 | +CLR 后 | 增幅 |
| --- | --- | --- | --- |
| 播放器 `win-unpacked` | 347.6 MB | ~383 MB | +10.3% |
| 编辑器 | 373.8 MB | ~410 MB | +9.6% |

三个平台各带一份（win-x64 / osx-arm64 / linux-x64），但**每个安装包只带自己那份**；如果做 framework-dependent（要求用户装 .NET 10 桌面运行时），体积归零但把安装门槛转嫁给玩家——不建议。

---

## 2. 「调用目标平台的 IL 程序集」的三种含义

| 含义 | 能否在 Electron + 自建 CLR 里做到 | 说明 |
| --- | --- | --- |
| **A. 按 RID 编译的托管程序集**（Steamworks.NET、Newtonsoft.Json、公司内部逻辑 DLL、protobuf） | ✅ 可以 | 只要是 netstandard2.0 / net8+ 的可移植程序集，`AssemblyLoadContext` 直接加载；RID 决定原生依赖与平台专属 API 的可用性 |
| **B. 引擎 API**（`UnityEngine.*`、`Godot.*`、`Microsoft.Xna.Framework.*`） | ❌ 不行，**已排除** | 这些程序集内部 P/Invoke 到引擎原生库；没有引擎进程就 `DllNotFoundException`。本产品不做引擎插件形态 |
| **C. 把 Visunovia 作为引擎插件**（VN 运行时跑在 Unity/Godot 里） | 不在本决策范围 | 产品形态会变：播放器不再是 Electron 应用 |

**结论：A 是本规格的目标；B/C 明确排除。** 「目标平台」在本文一律指 **RID**（`win-x64` / `osx-arm64` / `linux-x64`），不是游戏引擎。

---

## 3. 三种运行形态

### 3.1 Electron 进程内嵌 CLR（hostfxr + N-API）

Node 通过原生插件调 `hostfxr_initialize_for_runtime_config` + `load_assembly_and_get_function_pointer`，在 Electron 主进程里起 CoreCLR。Edge.js 走的就是这条路，技术上成熟。

| 维度 | 评价 |
| --- | --- |
| 体积 | +36 MB（同一份运行时，所有脚本共享） |
| 启动 | CLR 初始化约 50–100 ms，之后加载脚本 <20 ms |
| 调用开销 | 接近零（同进程） |
| 崩溃 | **脚本 `StackOverflow` / `Environment.Exit` / `AccessViolation` 直接带走整个应用** |
| 内存 | 主进程 +40–60 MB 常驻，GC 与 V8 抢 CPU |
| 调试 | 需要自己实现调试适配器 |

### 3.2 旁挂 .NET 进程（推荐）

Electron `spawn` 一个 `VNScriptHost.exe`，stdin/stdout 或命名管道走 JSON-RPC（可选 MessagePack）。

| 维度 | 评价 |
| --- | --- |
| 体积 | +36 MB（同上） |
| 启动 | ~300 ms，**只在首次用到脚本时启动**，可预热 |
| 调用开销 | JSON 约 0.1–1 ms/次；VN 场景（每秒几百次）完全够用 |
| 崩溃 | 脚本崩 → 宿主进程退出 → 播放器捕获、重启、降级为「脚本停用」，**主进程不受影响** |
| 内存 | 独立进程，可设上限 |
| 调试 | 可挂 `vsdbg`，可实现 DAP；也可导出 dump |
| 热重载 | 换 `AssemblyLoadContext` 即可，无需重启进程 |
| 风险 | 多一层 IPC 协议要维护；跨平台要分别发布三个 RID |

### 3.3 宿主引擎的 CLR（Visunovia 作为 Unity/Godot 插件）

| 维度 | 评价 |
| --- | --- |
| 体积 | 0（引擎自带 CLR） |
| 能力 | **唯一能调引擎 API 的形态** |
| 代价 | 播放器不再是 Electron；编辑器与运行时都要重做宿主适配；现有 347 MB 的技术栈作废 |

这条不是「加个功能」，是换产品。除非明确要做「Unity 视觉小说插件」，否则不选。

---

## 4. 会失去什么（以及怎么补）

| 失去 | 影响 | 缓解 |
| --- | --- | --- |
| **零 .NET 依赖** | README 的核心卖点之一 | 改成「默认零依赖；VNScript 需要随包携带 .NET 运行时」；安装包 +36 MB |
| **运行时能力沙箱** | 脚本可 `File.Delete`、`Process.Start`、`DllImport` | ①编译期只引用白名单程序集；②打包期用现有 `lib/plugins/il` 扫描器扫编译产物（禁 `DllImport`、`Process`、`File`、`Socket`、`Assembly.Load`）；③签名/白名单；④可选：旁挂进程放进 OS 沙箱（Windows Job Object/AppContainer、macOS sandbox、Linux seccomp）。**接受「这不是安全边界，只是提高门槛」** |
| **存档可序列化** | 脚本状态变成任意对象，不能像 IR 那样整帧序列化 | 约束：脚本不持有跨帧的可变状态，状态一律走 `[Shared]` / `[Persist]`（映射到引擎变量），引擎按需重建实例 |
| **确定性** | 真 `DateTime.Now` / 线程 / 随机数 | 注入 `Time`/`Random` 门面；静态扫描禁止 `DateTime.Now`、`Thread`、`Task.Run` |
| **细粒度预算** | 无法按指令计数熔断 | 用 watchdog：旁挂进程超时 → kill → 重启；单脚本 `CancellationToken` 协作取消 |
| **调试体验** | 失去 IR 单步 | 接 `vsdbg` / DAP；成本约 1–2 周 |
| **启动/内存** | +300 ms、+40–60 MB | 预热、延迟启动、空闲卸载 |

---

## 5. 会省掉什么

- **整个 C# 子集实现**：lexer、parser、binder、IR、VM、泛型擦除、LINQ、闭包、`out` 写回——按 v1.4 设计约 **9.5 周**，全部删除。
- **差分测试工程**：不再需要「VM 输出 vs Roslyn 输出」对拍，因为跑的就是 Roslyn 产物。
- **子集语义的长期维护**：不再有「C# 出了新语法，我们的子集要不要跟」的问题。
- **泛型/LINQ/闭包的实现风险**：这些是 VM 路线里最容易出错的部分，CLR 直接给。

保留的只有**风味 lint**（反 Java 命名、`Debug.Log` 约定等），它本来就只是风格检查。

---

## 6. 成本对比

| 项 | VM 路线（v1.4） | CLR 路线 |
| --- | --- | --- |
| 语言实现 | 9.5 周 | 0 |
| 编译管线（Roslyn，打包期 + 编辑器内） | — | 2 周 |
| 宿主进程 + IPC + 生命周期映射 | — | 2 周 |
| API 库（`Visunovia.Scripting.dll` + 引用程序集） | 含在 9.5 周内 | 2 周 |
| 检查器（schema/setValues + 面板 + values 烘包） | 含在 9.5 周内 | 1 周 |
| 调试（DAP/vsdbg） | 1 周（IR 调试） | 1.5 周 |
| 打包/三平台/签名 | 1 周 | 1.5 周 |
| **合计** | **~9.5 周** | **~8 周** |
| 语言能力 | C# 子集（无 record/异常/接口） | **完整 C# 14 + BCL + NuGet** |
| 外部程序集 | 不可用 | 可移植 .NET 程序集可用 |
| 沙箱 | 强（能力白名单） | 弱（静态扫描 + 进程隔离） |

**CLR 路线更快、能力更强，代价是体积、启动与安全承诺。**

---

## 7. 安全模型重写

| 档位 | 谁能写 | 运行方式 | 边界 |
| --- | --- | --- | --- |
| **VNS 剧本** | 编剧 | 解释执行，声明式 | 强：只有白名单命令 |
| **VNScript** | 程序/技术策划 | 编译为程序集，旁挂 CLR | 中：签名 + 静态扫描 + 独立进程；**按受信任代码对待** |
| **外部 `.dll` 插件** | 第三方 | 现有的受限 IL 解释器（保持不变） | 强：不交给真 CLR |

关键变化：**「能力清单」从运行时强制降级为文档 + 静态 lint**。`[Capability("audio")]` 仍然有价值（编辑器提示、打包检查、审计），但它挡不住 `File.Delete`——挡住它的是打包期扫描与签名。

现有 `lib/plugins/il/scanner.cjs` 的引用白名单、`DllImport` 检测、混淆检测可以**直接复用到 VNScript 编译产物**上，这是现成资产。

---

## 8. 与现有产品的关系

- **`.actelia` / `.csx`**：统一为 `.vnscript`（就是 `.cs`）。编辑器继续用 Monaco `csharp`，Roslyn 编译给它真诊断。
- **`CustomEventNode`**：仍按脚本 id 绑定，调用清单生成方式不变，只是执行端从 `new Function` 换成宿主进程的 `Invoke`。
- **`plugins/assemblies`（JS/IL/WASM）**：不动。VNScript 与它们不是一回事——前者是「项目源码」，后者是「第三方二进制」。
- **VNS 的 `脚本` 命令**：语义不变（等待执行完）。

---

## 9. 决策（2026-11，已定）

| 问题 | 结论 |
| --- | --- |
| 「目标平台的 IL 程序集」指哪一类？ | **按 RID 编译的托管程序集**（`win-x64` / `osx-arm64` / `linux-x64`）。引擎 API 调用明确排除 |
| 是否接受「受信任代码」定位？ | **接受**。VNScript 不沙箱化，风险由运行者承担；用三次风险提示 + 静态扫描抬高门槛 |
| 是否接受体积？ | **接受**。+36 MB 相对 347 MB 的 Electron 包可忽略；编辑器侧仅 +5.2 MB |
| 运行形态 | **旁挂进程**（进程内 hostfxr 作为可选加速，默认关） |
| 检查器 | **采用 Unity 式检查器**：反射出公开成员，`[Header]/[Range]/[TextArea]/[Asset]/[ReadOnly]` 驱动控件，值存 `<id>.values.json`，打包时烘入清单 |
| 推进方式 | 按 [规格文档](VNScript-规格.md) 的 8 周计划，先做 M0：旁挂宿主 + 一个脚本打印 `Debug.Log` + 检查器读写一个字段 |

---

## 10. 一句话

**上真 CLR 不是「加个依赖」，是把「我们实现一个 C# 子集」换成「我们托管真 C#」：少写 9.5 周的语言实现，多背 36 MB 与一套「受信任代码」的信任模型；脚本按 RID 引用托管程序集，跨平台的差异由 RID 与清单校验兜住。**
