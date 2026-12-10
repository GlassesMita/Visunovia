# 脚本代码「直接和 C# 一致」可行性报告（2026-11）

> 范围：`CustomEventNode` 的自定义事件脚本（`.actelia` / `.csx`），**不含** VNS 剧本（`Assets/Scripts/*.vns`）。
> 方法：先测绘现状，再对三条候选路线做原型/实测，最后给判定与建议。所有数字均为本机实测（Windows、Node 24.22、.NET SDK 11.0.100-rc.3）。
> 后续：[运行时扩展脚本语言设计](docs/脚本语言设计.md)。产品已确定脚本必须是 C# 风味、语法基线对齐 C# 14 / .NET 10，并在原型基础上引入了最小对象模型（类 + 属性）、lambda 与 LINQ，工期相应增加。

---

## 0. 结论

| 问题 | 判定 |
| --- | --- |
| 脚本**写法**能不能是 C#？ | **可行**。原型解释器 1786 行，10/10 用例通过；同一份源码交给 Roslyn 编译运行，输出逐行一致。 |
| 脚本**语义**能不能永远和 C# 一致？ | **不能在子集外保证**。类/泛型/异常/LINQ/重载/装箱等每补一项都是独立工程量，且永远追不上 C# 版本演进。 |
| 脚本**运行时**能不能就是 CLR？ | 进程内**不可行**；进程外（CoreCLR）或 WASM（Mono）**可行，但要改产品约束**：包体、启动、跨平台、安全模型。 |
| 现在能不能直接改成 C#？ | **不能，而且现在更紧急的是一个 bug**：编辑器保存的 C# 风格脚本，播放器根本跑不起来（两套语义）。见 §2.3。 |

**建议**：不要追求「完整 C#」，而是把目标定成 **「C# 真子集 + 单一实现 + 显式诊断」**——编辑器预览和播放器共用同一份 parser/evaluator（放进 `Visunovia.Core`），并把子集边界写成契约。若产品确实需要 Unity 式的完整 C#（第三方库、反射、async），那是架构选型问题，走 WASM CLR 而不是继续加解释器特性。

---

## 1. 先把「一致」拆成三层

| 层 | 含义 | 判定 |
| --- | --- | --- |
| L1 语法一致 | 作者按 C# 习惯写，编辑器高亮/补全，语法是 C# 真子集 | ✅ 可行（已原型验证） |
| L2 语义一致 | 同一段代码在解释器与本机 .NET 上行为相同 | ⚠️ 子集内可证；子集外不可控 |
| L3 运行时一致 | 代码真的由 CLR 执行（可用反射、第三方库、async） | ❌ 进程内不可行；进程外/WASM 可行但改约束 |

现在项目里的「C#」连 L1 都没做到：它只是 **C# 语法高亮 + 正则匹配的调用清单**。

---

## 2. 现状测绘

### 2.1 今天的链路

```
CustomEventNode.data.code（C# 形状的调用清单）
   │  编辑器正则解析（16 个 Event + 2 个 System，参数只能是字面量）
   ▼
Assets/CustomScripts/<node-id>.actelia（原文落盘，场景里只留 scriptRef）
   │
   ├─ 编辑器预览：PreviewPopup 用同一正则逐条执行
   └─ 播放器：new Function('visunovia', code) 当 JavaScript 执行；.csx 直接拒绝
```

关键位置：

| 环节 | 文件 | 行为 |
| --- | --- | --- |
| 解析 | [customEventScript.ts](Visunovia.Editor/src/runtime/customEventScript.ts#L37) | 一条正则 `(Event|Extension|System).X(...)`，参数解析只认字面量 |
| 白名单 | [customEventScript.ts](Visunovia.Editor/src/runtime/customEventScript.ts#L9) | 16 个 Event 名 + `Toast`/`PowerShell` |
| 保存 | [backend.cjs](apps/editor-desktop/backend.cjs#L914) | code 原样写 `.actelia`，场景只存 `scriptRef` |
| 预览 | [PreviewPopup.vue](Visunovia.Editor/src/components/PreviewPopup.vue#L1031) | 逐条命令映射到引擎事件 |
| 播放器 | [assemblies.ts](Visunovia.Player/src/services/assemblies.ts#L86) | `new Function('visunovia', code)`，JS 语义 |
| `.csx` | [assemblies.ts](Visunovia.Player/src/services/assemblies.ts#L89) | 明确拒绝并提示改用 `.actelia/.js` |
| 无头验证 | [headlessWorker.cjs](apps/player-desktop/lib/headlessWorker.cjs#L61) | 同样 `new Function`；`.csx` 记 error |
| 打包扫描 | [vnpkg.cjs](apps/player-desktop/lib/vnpkg.cjs#L103) | 把 `.actelia` 当 JS 源码做安全扫描 |

### 2.2 它现在能做什么、不能做什么

- ✅ `Event.PlayBgm("x.mp3", 0.8, true);` 这种「一行一条、参数是字面量」的调用。
- ❌ 变量、分支、循环、表达式、字符串拼接、函数——正则里根本没有这些概念。
- ❌ 参数是变量或表达式（`Event.PlayBgm(path, volume, true)` 不行）。
- ❌ 一行多个调用、注释、`using`、任何 C# 类型。

所以它不是语言，是**调用清单**；「和 C# 一致」实际是「给它一个真正的语言」。

### 2.3 实测：编辑器能跑的脚本，播放器跑不了

把编辑器提示里的示例原样喂给播放器的执行方式（`new Function('visunovia', code)`）：

| 脚本 | 结果 |
| --- | --- |
| `using System;` + `Event.PlayBgm(...)` | `SyntaxError: Missing initializer in using declaration`（V8 把 `using System;` 当 using 声明） |
| 去掉 `using` 的 `Event.PlayBgm(...)` | `ReferenceError: Event is not defined` |
| `visunovia.say("hi")`（播放器测试里的写法） | 运行成功 |

结论：**编辑器预览走 C# 形状的正则，播放器走 JS**。同一份 `.actelia`，两个运行时语义不同——这是必须先修的缺陷，和「要不要上 C#」无关。

---

## 3. 路线 A：Roslyn 编译 → 现有 IL 解释器（实测，不可行）

项目已有一套纯 JS 的 ECMA-335 元数据解析 + 受限 IL 解释器（[apps/editor-desktop/lib/plugins/il/](apps/editor-desktop/lib/plugins/il/)）。思路是：作者态用 Roslyn 编译成 DLL，播放器复用这套 VM 执行。

实测方法：三档样例用 `dotnet build`（net8.0）编译成 DLL，分别过 `analyzeAssembly()` 与 `IlInterpreter`。

| 档位 | 内容 | 结果 |
| --- | --- | --- |
| T1 | 纯调用（现有用法） | 拒绝：`IL_OBFUSCATED_NAMES 4/8`；修正列序后解释器**可执行**（扫描器仍因误报拒绝） |
| T2 | 变量 + if/else + while + `Console.WriteLine` | 拒绝：`IL_UNTRUSTED_ASSEMBLY_REF: System.Console`、`IL_UNSUPPORTED_OPCODE 0x12`；运行时报 `不支持指令 stloc.0` |
| T3 | 数组 + foreach + switch + 插值 + try/catch | 拒绝 6 项：`newarr` 0x8d、`IL_EXCEPTION_HANDLING`、`IL_GENERIC_CALLS`、`IL_FIELD_RVA`、`System.Console`，外加符号名误报 |

四个硬伤（都是实测，不是推测）：

1. **元数据列序读反**：`TypeDef` 行按 `[Flags, TypeName, TypeNamespace, ...]` 存放，[metadata.cjs](apps/editor-desktop/lib/plugins/il/metadata.cjs#L56) 却把 `values[1]` 当 namespace、`values[2]` 当 name。真实 Roslyn 程序集因此全部误读（类型名跑到 namespace 字段），混淆检查误报、入口方法找不到。测试用的 [il-assembly-builder.cjs](tests/il-assembly-builder.cjs) 恰好按同样反序写入，所以一直没暴露。
2. **程序集白名单只覆盖 mscorlib 系**（[scanner.cjs](apps/editor-desktop/lib/plugins/il/scanner.cjs#L27)）：真实 C# 工程会引用 `System.Console`、`System.Linq` 等，直接拒绝。
3. **指令集缺口**：无数组（`newarr`/`ldelem`/`stelem`）、无 `switch`、无 `ldloca`、无 `leave`/异常处理；更糟的是 [opcodes.cjs](apps/editor-desktop/lib/plugins/il/opcodes.cjs) 里登记了 `stloc.0–3`，[interpreter.cjs](apps/editor-desktop/lib/plugins/il/interpreter.cjs#L254) 却没有对应分支——表与实现已经漂移。
4. **泛型 / 异常表 / FieldRVA 一律拒绝**：这是设计使然（白名单 VM），不是 bug。

**判定**：这套 VM 是为「受控小插件」设计的白名单子集，不是 C# 运行时。要让它跑日常 C#，需要补异常、泛型、数组、装箱、重载解析、BCL 门面……工作量约等于重写一个 CLR，而且永远追不上 Roslyn 的输出变化。**不可行**，不建议投入。

代价之外的代价：作者机必须装 .NET SDK（编译期），与 README 里「项目不依赖 .NET SDK」的定位冲突。

---

## 4. 路线 B：C# 子集解释器（原型已跑通，推荐）

思路：自己写词法/语法/树遍历执行，宿主能力（Event/Extension/System/Console/Math/string）走白名单注入。不生成 IL，不 eval，不依赖 .NET。

### 4.1 原型规模与结果

| 模块 | 行数 | 内容 |
| --- | --- | --- |
| `lexer.mjs` | 255 | 标识符（含中文）、数字/十六进制/long/double、普通/逐字/插值字符串、字符、注释 |
| `parser.mjs` | 543 | 递归下降 + 优先级爬升；顶层语句、局部函数、if/while/do/for/foreach/switch |
| `runtime.mjs` | 674 | tagged value（int/long/double/string/char/bool/null/array）、C# 数值提升与回绕、作用域、控制流 |
| `host.mjs` | 256 | Event/Extension/System/Console/Math/Convert/string/int/double/bool/char |
| `index.mjs` | 58 | 编译入口 + 诊断 |
| **核心合计** | **1786** | |
| `test.mjs` | 166 | 10 个用例 |

实测结果：

- `10/10` 用例通过（现有用法、变量/分支/循环/插值、数组/foreach/switch/局部函数、整除/回绕/long、var/递归/三元、下标赋值）。
- **差分测试**：同一份源码（`XCompile/Program.cs`）分别由原型解释器和 `dotnet run` 执行，输出逐行一致：

  ```
  解释器: ["distant","i=0","i=1","i=2","hero1","six","12","3,-3,-2147483648,3000000000","odd 120 neg","avg=20"]
  .NET  : ["distant","i=0","i=1","i=2","hero1","six","12","3,-3,-2147483648,3000000000","odd 120 neg","avg=20"]
  ```

  这条同时证明：**子集是 C# 的真子集**（源码被 Roslyn 原样编译通过），不是自造方言。
- 性能：100k 次循环 900k 步 / 122ms ≈ **7.4k 步/ms**。VN 脚本一步只有几十条语句，性能不是瓶颈。
- 未支持语法在解析期就报 `unsupported-syntax`（带行号列号），不会「能解析但语义悄悄不对」。

### 4.2 覆盖边界（必须写进契约）

| 支持 | 不支持（明确报错） |
| --- | --- |
| 顶层语句、`using X;` | `class` / `namespace` / `struct` / `record` |
| `var`、内置类型、数组 `T[]` | 自定义类型、泛型、`List<T>`、LINQ |
| 局部函数（可递归、捕获外层变量） | 接口、委托、lambda、`async/await` |
| if/else、while、do、for、foreach(数组)、switch | try/catch/finally、throw |
| 算术/比较/逻辑/三元/复合赋值/自增自减 | `decimal`、`checked` 上下文、运算符重载、`is`/`as` |
| 字符串插值、`+` 拼接、常用 string/Math 方法 | 反射、`dynamic`、属性/索引器、事件 |

### 4.3 成本与风险

- 产品化（类型检查、重载解析、诊断码表、把实现搬进 `Visunovia.Core`、编辑器与播放器共用、测试）：估计 **3000–6000 行**，是原型的 2–3 倍。
- 长尾是真正的风险：`decimal`、异常、泛型、装箱、`checked`、culture、重载——每加一个都要写语义和测试，且要持续跟 Roslyn 对齐。
- 但换来的是：零依赖、沙箱是**能力白名单**（不再是 `new Function` 的「全渲染进程 JS」）、编辑器与播放器**同一份实现**、诊断可控。

---

## 5. 路线 C：真 CLR（可行，但改变产品约束）

| 方案 | 一致性 | 体积/成本 | 风险 |
| --- | --- | --- | --- |
| C1 进程外 CoreCLR（自包含发布 + IPC） | 100% | 实测裁剪后单文件 **11.4 MB**（hello world；加 Roslyn 运行时编译另算），三平台各一份 | 破坏「零 .NET 依赖」；沙箱从能力白名单退化为 OS 进程边界；IPC 桥接引擎 API；调试/热重载另做 |
| C2 .NET WASM（Mono/Blazor） | ≈100%（无 `Reflection.Emit`、启动慢） | 约 5–15 MB；需 JS↔C# interop 桥 | 不能运行时编译（要打包期编译）；启动 300ms–1s；构建链复杂 |
| A Roslyn→现有 IL VM | 低 | 中 | 实测不可行 |

参考体积：当前播放器 `dist-player-desktop/win-unpacked` 为 **347.6 MB**（Electron），再加 11–70 MB 的 CLR 在比例上不算夸张，但「项目不依赖 .NET SDK」这一定位要改写。

**判定**：如果产品要的是 Unity 式「真 C#」（第三方库、反射、async），C2 是唯一与现有安全模型兼容的路径；但它是架构选型，不是给脚本加特性。

---

## 6. 两个必须先解决的「伪 C#」问题（实测）

### 6.1 `System` 这个名字不是合法 C#

现有 API 是 `System.Toast(...)` / `System.PowerShell(...)`。在真实 C# 里定义 `class System` 会与 `System` 命名空间冲突：

```
error CS0138: "using namespace" 指令只能应用于命名空间；"System" 是一个类型
error CS0426: 类型"System"中不存在类型名"Runtime"
```

连编译器自动生成的 `AssemblyInfo.cs` 都会挂。**任何叫 `System` 的根对象都不可能是合法 C#**。建议改成 `Engine.*` 或 `Host.*`（`Event` / `Extension` 不与命名空间冲突，可保留）。

### 6.2 常量溢出在 C# 里是编译错误，不是回绕

```csharp
int c = int.MaxValue + 1;   // error CS0220: 在 checked 模式下，运算在编译时溢出
int m = int.MaxValue;
int c = m + 1;              // 运行时 unchecked 回绕 → -2147483648
```

解释器若对前者也静默回绕，就和 C# 不一致。子集必须定义「常量折叠用 checked、运行期用 unchecked」这两套规则，或者干脆把常量溢出做成编译诊断。

### 6.3 旧 `.actelia` 是 JS，迁移会打断现有工程

`visunovia.say("hi")` 在 C# 子集下必然失败（`未定义的变量 visunovia`）。切换语义前需要：

1. 扫描 `Assets/CustomScripts/*`，识别 `visunovia.` 前缀 / JS 语法；
2. 提供迁移提示或一键改写；
3. 在播放器里对旧文件给出明确错误码，而不是「脚本执行失败」。

---

## 7. 决策矩阵

| 路线 | 一致性上限 | 包体 | .NET 依赖 | 安全模型 | 工作量 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| 现状（正则 + JS） | 无 | — | 无 | 弱（渲染进程 eval） | — | 先修分裂 |
| B 子集解释器 | 子集内 100%，子集外 0 | +0 | 无 | 强（无 eval，能力白名单） | 中（3–6k 行） | **推荐** |
| A Roslyn→IL VM | 低 | +0 | 作者机需 SDK | 强 | 高（≈重写 CLR） | 不可行 |
| C1 进程外 CLR | 100% | +11–70 MB | 运行时自带 | OS 进程边界 | 高 | 备选 |
| C2 WASM CLR | ≈100% | +5–15 MB | 运行时自带 | WASM 沙箱 | 高 | 要真 C# 时选它 |

---

## 8. 建议路线

**P0（1–2 天，先止血）**
1. 统一语义：删掉编辑器正则与播放器 `new Function` 的二选一状态，明确 `.actelia` 到底是 JS 还是 C# 子集。
2. `System.*` 改名 `Engine.*`/`Host.*`，否则永远不是合法 C#。
3. 旧脚本迁移检测（`visunovia.` 前缀）+ 明确错误码。

**P1（1–2 周，推荐方向）**
4. 把原型的 lexer/parser/evaluator 搬进 `Visunovia.Core`（与 VNS 编译器并列），编辑器预览与播放器共用。
5. 定义并文档化「C# 子集」契约（`docs/脚本语言契约.md`），诊断码沿用现有风格（`unsupported-syntax` / `runtime-error`）。
6. 差分测试纳入 CI（需要 .NET SDK 的 job；离线时可只跑解释器用例）。

**P2（可选，产品决策）**
7. 若确需完整 C#：评估 C2（Mono WASM）而不是 C1；验收标准是「同一份 .csx 在编辑器预览、播放器、`dotnet run` 三处输出一致」。

---

## 9. 复现方式

实验产物在 `build/spike-csharp/`（`build/` 已在 `.gitignore` 中，不会进仓库）：

```bash
# 路线 A：Roslyn 编译 → 现有 IL 扫描器/解释器
cd build/spike-csharp
dotnet build T1/T1.csproj -c Release
node check.cjs T1/bin/Release/net8.0/T1.dll Script::Run
node check.cjs T1/bin/Release/net8.0/T1.dll Script::Run --fix-names

# 路线 B：原型解释器
node interp/test.mjs          # 10/10
node diff-test.mjs            # 与 .NET 输出逐行比对
node bench.mjs                # 吞吐

# 现状 bug：编辑器示例在播放器执行路径下的行为
node check-player-runtime.cjs
```

---

## 10. 一句话回答

**「让脚本代码直接和 C# 一致」在语法层可行、在语义层只能做到子集、在运行时层必须换架构。** 当前最值得做的不是追完整 C#，而是把「C# 真子集 + 单一实现 + 显式诊断」落地——原型已经证明这条路能走通，且与现有零依赖、沙箱化的架构相容。

