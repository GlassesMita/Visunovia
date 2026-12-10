# Visunovia 缺陷与不足分析报告（2026-12）

> **修复状态（2026-12-10 更新）**：本报告中的 P0 代码项与 P1 项已修复，P2 的语义/主题安全/性能/UI/工程化项也已完成大部分；全量 Node 测试 **470/470 通过**，双端类型检查与构建通过，13 个 Electron/网页 GUI 用例通过。修复明细见 [Visunovia_修复实施报告_2026-12.md](Visunovia_修复实施报告_2026-12.md) 与 [Visunovia_P2修复实施报告_2026-12.md](Visunovia_P2修复实施报告_2026-12.md)。仅 P0-0（仓库未入库）仍需项目所有者决定提交粒度；PERF-4 与部分工程化重构未在本轮完成。
>
> 审计时间：2026-12-10
> 审计对象：`D:\Visunovia` 当前工作树（`main` @ 4ff741a + 226 个未提交改动）
> 方法：静态审计 + 单元测试 + 关键路径实测复现；不做修改，不启动 GUI 长流程
> 说明：本报告只列**当前代码中可证明**的问题。标注「已实测」的条目在本次审计中有可复现输入/输出；「静态可证」为代码路径可直接推出；「需复现」表示机制成立但未做端到端验证。

---

## 0. 验证基线（先看这一节）

| 检查项 | 命令 / 方法 | 结果 |
| --- | --- | --- |
| Node 单元测试 | `node --test tests/*.test.cjs` | **395 个测试，393 通过，2 失败** |
| 编辑器类型检查 | `npx vue-tsc --noEmit`（Visunovia.Editor） | 通过（0 错误） |
| 播放器类型检查 | `npm run typecheck`（Visunovia.Player） | 通过（0 错误） |
| 编辑器构建 | 已有 `www_build`（12-10 09:13，含 Monaco worker 约 20 MB） | 可构建产物存在 |
| 播放器构建 | `www_player_build`（12-09 16:31，JS 176,692 B ≈ 61 KiB gzip） | 可构建产物存在 |
| 版本库状态 | `git ls-files` | **仅 157 个文件被跟踪；`Visunovia.Core` 0 个、`Visunovia.Shared` 0 个、`tests` 3/47** |
| 二进制产物 | `dist-desktop/win-unpacked`、`dist-player-desktop/win-unpacked` | 存在，但播放器产物（12-09 00:42）早于播放器源码（12-09 16:19） |

两个失败用例：

1. `tests/theme-packs.test.cjs:271` — `vn-limbus: text/history-bg`。`vn-limbus` 的 `history-bg` 是 `rgba(14, 12, 10, 0.94)`，而 `contrastRatio()` 对 rgba 返回 `null`，断言失败。属于「内置主题包与对比度审计测试不一致」。
2. `tests/vnscript-release.test.cjs:13` — VNScript 发布编译报 `CS0103 Game / Dialog 不存在`。原因已定位：`resolveHostLaunch()` 优先使用 `apps/script-host/VNScriptHost/bin/Release/net10.0/VNScriptHost.dll`（12-09 00:17 的旧构建，其同目录 `Visunovia.Scripting.dll` 为 12-09 00:14 的旧版），而没有使用 `build/vnscript-compiler/win-x64/VNScriptHost.exe`。用 `VISUNOVIA_SCRIPT_HOST` 指向后者后该用例通过。

本次实测复现的问题（有输入/输出）：BOM 场景被清空、`Assets` 根目录被递归删除、变量 `false/0` 变字符串、布尔比较反转、反编译丢条件、主题 `extends` 深/浅色错配、主题 token 允许 `url()`。

---

## 1. 总体结论（Top 10）

| # | 问题 | 级别 | 后果 |
| --- | --- | --- | --- |
| 1 | 打开工程时把 BOM / 合并冲突 / 截断的 `.lor` 改名并替换成空白场景 | **P0** | 场景内容在「只读」动作中丢失（有 `.backup`） |
| 2 | 打开任意场景会无条件重写 `Assets/Characters/Manifest.resona` | **P0** | 角色配置被静默删除/未知字段丢失 |
| 3 | 蓝图→剧本反编译把 `LogicNode(conditional)` 变成 `如果 true`，保存即覆盖图 | **P0** | 条件分支永久丢失，无任何诊断 |
| 4 | 加载时跳过未知节点/端口，却把图标记为「已保存」 | **P0** | 下一次保存永久删除被跳过的节点与连线 |
| 5 | 保存/自动保存完成后无条件清 `isDirty`，且无互斥 | **P0** | 保存期间的编辑被当作已保存，关窗口即丢 |
| 6 | 程序集安全扫描 fail-open（扩展名白名单 + `scriptRef` 解析不一致） | **P0（安全）** | 扫描器判「拒绝」的代码可原样进入播放器执行 |
| 7 | 包内 HTML 资源无 CSP/nosniff，同源导航被放行 | **P0（安全）** | 恶意作品可脱离 CSP 外联并读取存档 API |
| 8 | `set` 变量为 `0`/`false` 时存成字符串，`truthy` 判真 | **P1** | `如果 flag` 走进反分支，剧情错误 |
| 9 | 布尔与数字比较退化为字符串比较 | **P1** | `false > 0` 为真、`not x >= 3` 为真 |
| 10 | 仓库关键目录未入库，新克隆既不能构建也不能跑测试 | **P0（工程）** | CI 实际只跑 1 个测试文件，交付不可复现 |

---

## 2. P0 —— 数据丢失 / 安全边界 / 工程阻断

### P0-0 仓库状态失真：新克隆无法构建，也无法运行现有测试

- 证据：`git ls-files` 统计：`Visunovia.Core` **0** 个文件、`Visunovia.Shared` **0** 个、`tests` **3/47**、`Visunovia.Editor` **114/182**、`apps` **9/402**、`docs` **0/11**、`scripts` **0/11**。工作树有 226 个未提交条目，其中大量是新增文件（`??`）。
- 影响：
  - `Visunovia.Editor`、`Visunovia.Player`、后端都 `import '@core'` / `require('../../Visunovia.Core/...')`，新克隆直接模块解析失败；
  - CI 的 `node --test "tests/*.test.cjs"` 在干净 checkout 上只会看到 `tests/editor-backend.test.cjs` 一个文件（`tests` 目录被跟踪的 3 个文件里，另外两个是 `.spec.ts`），393 个通过的用例根本不会执行；
  - 打包配置 `build.files` 依赖 `Visunovia.Core/**/*`，干净 checkout 打不出包。
- 建议：先把当前工作树按模块拆成可审查的提交（Core、Shared、tests、scripts、Editor 新增文件），再让 CI 从干净 clone 跑通「构建 + 单测 + 打包」。

### P0-1 打开工程会把「损坏」的 `.lor` 替换成空白场景（已实测）

- 位置：[backend.cjs:1332](apps/editor-desktop/backend.cjs#L1332)（校验）、[backend.cjs:1363](apps/editor-desktop/backend.cjs#L1363)（修复）、[backend.cjs:1372](apps/editor-desktop/backend.cjs#L1372)（调用）、[backend.cjs:1256](apps/editor-desktop/backend.cjs#L1256)（打开工程）、[backend.cjs:2037](apps/editor-desktop/backend.cjs#L2037)（保存任一场景）
- 证据：
  ```js
  // validateLorSceneContent：没有剥 BOM
  document = JSON.parse(content)
  // repairLorSceneFile：原文件改名，位置写入一个「空场景」
  await fs.rename(lorFilePath, backupPath)
  await writeFileAtomic(lorFilePath, createBlankLorJson(sceneId, { canonical: false }))
  ```
  对照同文件 [backend.cjs:943](apps/editor-desktop/backend.cjs#L943) 的 `parseLorDocument` 才做了 `JSON.parse(content.replace(/^\uFEFF/, ''))`。
- 实测：用 `/project/import` 打开一个 `start.lor` 带 UTF-8 BOM 的工程，返回 200；`start.lor` 被改写为 `{"id":"start","background":"","bgm":{...},"dialogues":[]}`，同时生成 `start.lor.backup`。原 2 节点图在编辑器里显示为空场景。
- 触发面：带 BOM 的 `.lor`（记事本/VS Code/PowerShell UTF8）、git 合并冲突标记、崩溃留下的截断文件；`loadProject` 和每次 `writeSceneGraph` 都会调用 `readProjectScenes`，所以「打开工程」和「保存别的场景」都会触发。
- 建议：校验前剥 BOM；解析失败时**只报告、不写盘**，把「修复」改成用户显式确认的操作；`repairLorSceneFile` 的 rename 失败不应让工程打不开。

### P0-2 打开任意场景会重写角色清单（读操作写盘）

- 位置：[useCharacterStore.ts:171](Visunovia.Editor/src/stores/useCharacterStore.ts#L171)（`refreshFromAssets`）、[useCharacterStore.ts:225](Visunovia.Editor/src/stores/useCharacterStore.ts#L225)（无条件 `await save()`）、[useCharacterStore.ts:121](Visunovia.Editor/src/stores/useCharacterStore.ts#L121)（只回写 10 个字段）、[useNodeOperations.ts:561](Visunovia.Editor/src/composables/useNodeOperations.ts#L561)（每次加载场景都调用）
- 后端：[backend.cjs:2579](apps/editor-desktop/backend.cjs#L2579) `saveConfigFile` 用非原子 `fs.writeFile` 覆盖 `Manifest.resona`。
- 逻辑：`refreshFromAssets` 只遍历 `Assets/Characters/` 下**实际存在的目录**，用这些目录重建 `characters`，然后 `save()` 整文件覆盖。配置里存在但目录缺失/改名/暂时不可读的角色会被删除；`save()` 未映射的字段（未来版本/插件写入）也一并丢失。
- 影响：用户「只是打开一个场景」，磁盘上的角色配置就被改写；没有确认、没有备份、没有提示。
- 建议：刷新只读盘；只有用户显式编辑角色时才保存；`save()` 应保留未知字段并原子写入。

### P0-3 蓝图→剧本反编译丢弃条件，保存后永久改写（已实测）

- 位置：[vnsDecompile.mjs:518](Visunovia.Editor/src/script/vnsDecompile.mjs#L518)（`LogicNode` 分支）、[vnsDecompile.mjs:595](Visunovia.Editor/src/script/vnsDecompile.mjs#L595)（取条件）
- 证据：
  ```js
  const condition = escapeLine(entry.data?.condition ?? entry.data?.expression ?? 'true')
  ```
  而 `LogicNode(conditional)` 的真实字段是 `variable / operator / compareValue`（见 [types/index.ts:576](Visunovia.Editor/src/types/index.ts#L576)），没有 `condition`/`expression`，于是永远落到 `'true'`。
- 实测：`{subType:'conditional', variable:'好感', operator:'>=', compareValue:3}` 反编译输出 `if true`，`diagnostics: []`；`ScriptEditorPanel` 的 `projectSceneSource` 只把 `severity:'error'` 视为不可编辑（[ScriptEditorPanel.vue:499](Visunovia.Editor/src/components/panels/ScriptEditorPanel.vue#L499)），因此这份投影可编辑；保存时 `prepareSceneSave` 会 `compileVns(content)` 并写回整张图（[ScriptEditorPanel.vue:822](Visunovia.Editor/src/components/panels/ScriptEditorPanel.vue#L822)）。一次「打开剧本 → 改一句台词 → 保存」，条件就永久变成常量真。
- 同类问题：
  - `CharacterControlNode` 的 `expression` 模式被反编译成「立绘 显示」（[vnsDecompile.mjs:374](Visunovia.Editor/src/script/vnsDecompile.mjs#L374)），语义从「只换表情」变成「重新登场」；
  - 未注册节点只报 `warning` 并写成注释，但保存仍会用重编译结果覆盖整图。
- 建议：反编译按真实字段生成条件；凡是 `diagnostics` 非空的场景一律禁止「重编译覆盖」，改为「只读投影 + 显式另存」。

### P0-4 加载跳过未知节点/端口，却把图标记为已保存

- 位置：[useNodeOperations.ts:363](Visunovia.Editor/src/composables/useNodeOperations.ts#L363)（`continue` 跳过）、[useNodeOperations.ts:591](Visunovia.Editor/src/composables/useNodeOperations.ts#L591)（只告警）、[useNodeOperations.ts:619](Visunovia.Editor/src/composables/useNodeOperations.ts#L619)（`markClean()`）
- 影响：打开一个含新版本节点/改过端口名的场景时，画布少节点，只有控制台一条 warning；用户改一句话 → 自动保存 → `serializeEditorGraph` 只序列化内存中剩余节点 → 磁盘上被跳过的节点及其连线被永久删除。
- 建议：`skippedNodes`/`skippedConnections` 非空时把场景置于「只读/保存拦截」状态，并给出显式确认。

### P0-5 保存/自动保存清脏与并发：编辑被标记为「已保存」

- 位置：[useNodeGraphStore.ts:130](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L130)（`performAutoSave`）、[useNodeGraphStore.ts:162](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L162)（无条件 `isDirty=false`）、[useNodeOperations.ts:516](Visunovia.Editor/src/composables/useNodeOperations.ts#L516)（手动保存）、[useNodeOperations.ts:531](Visunovia.Editor/src/composables/useNodeOperations.ts#L531)（`markClean()`）
- 证据：两条保存路径都是「先序列化 → `await PUT` → 清脏」，期间没有版本号/代数检查；手动保存也没有 in-flight 锁（自动保存有 `pendingSave`，手动保存没有）。
- 影响：
  1. 保存请求在途时继续输入，返回后 `isDirty=false`，自动保存不再接管，这段编辑在关窗口时丢失；
  2. 自动保存与手动保存可同时进行，旧快照可能后落盘；
  3. 与 P1-7（后端无版本校验）叠加时，MCP/外部写入也会被自动保存覆盖。
- 建议：序列化时记录 `revision`，落盘后只在 revision 未变时清脏；保存路径加互斥（复用 `sceneDocumentWriteId`）；后端对 `PUT /scenegraphs/:id` 做 revision/if-match 校验。

### P0-6 程序集/脚本安全扫描 fail-open（安全）

这是三处独立但可组合的问题，共同削弱播放器对「包内可执行内容」的安全门（与编辑器插件系统声称的「四时点扫描」是两套机制，但目标一致：不让未经审查的代码进入运行期）。

**6a. 非白名单扩展名的程序集入口直接跳过扫描，但仍被执行**

- 位置：[vnpkg.cjs:65](apps/player-desktop/lib/vnpkg.cjs#L65) `runtimeForAssemblyEntry`、[vnpkg.cjs:74](apps/player-desktop/lib/vnpkg.cjs#L74) `assertAssemblySafety`、[vnpkg.cjs:291](apps/player-desktop/lib/vnpkg.cjs#L291)（清单写 `runtime: ... || 'js'`）、[assemblies.ts:68](Visunovia.Player/src/services/assemblies.ts#L68)（`new Function` 执行）
- 证据：
  ```js
  if (extension === '.js' || extension === '.mjs') return 'js'
  ...
  return null
  ...
  const runtime = runtimeForAssemblyEntry(entry)
  if (!runtime) return null   // 放行
  ```
  播放器拿到 `/api/player/assembly/<id>` 的 code 后不校验扩展名/runtime，直接 `new Function`。
- 影响：`assembly.json` 的 `entry` 写成 `.txt` 即可绕过打包/加载两次扫描，而代码仍会被执行。

**6b. `scriptRef` 的扫描候选与运行时解析不一致**

- 位置：[vnpkg.cjs:111](apps/player-desktop/lib/vnpkg.cjs#L111)（扫描基名 `\.[^./\\]+$`）、[source.cjs:100](apps/player-desktop/lib/source.cjs#L100)（运行时 `\.[^.]+$`）
- 证据：`scriptRef = "Assets/v1.2/evil"` 时，扫描候选是 `Assets/v1.2/evil.*`（不存在），运行时却截成 `Assets/v1` + `.js`，读到 `Assets/v1.js`。扫描端「读到第一个存在候选就 break」与运行端「精确路径 → 依次换扩展名」也不等价。
- 影响：扫描器漏扫真实执行的脚本，恶意脚本可借路径形态进入播放器。

**6c. 包内 HTML 资源无 CSP，且同源导航被放行**

- 位置：[contentServer.cjs:222](apps/player-desktop/lib/contentServer.cjs#L222)（`serveAsset` 的 `baseHeaders` 只有 Content-Type/Accept-Ranges/Cache-Control）、[contentServer.cjs:58](apps/player-desktop/lib/contentServer.cjs#L58)（CSP 只对 `text/html` 加）、[player main.cjs:216](apps/player-desktop/main.cjs#L216)（`will-navigate` 只比较 origin）
- 影响：包内放 `Assets/leak.html`，任何已执行的脚本 `location.assign('/api/player/asset/Assets/leak.html')` 后得到**无 CSP** 的同源文档，可外联、可读 `/api/player/saves` / `persistent`，再配合 6a/6b 形成完整链路。
- 建议：`serveAsset` 对所有响应补 `nosniff`/`X-Frame-Options`，对 HTML 补 CSP（或直接禁止包内 HTML 作为可导航文档）；导航守卫比较 pathname 白名单，而非仅 origin。

---

## 3. P1 —— 明确的功能错误

### P1-1 `set` 把 `0`/`false` 存成字符串，条件分支被反转（已实测）

- 位置：[runtime.mjs:24](Visunovia.Core/src/runtime.mjs#L24)
- 证据：
  ```js
  return numeric(String(rawValue)) || rawValue
  ```
  `numeric('0')===0`、`numeric('false')===NaN→0`，都是 falsy，`||` 回退成原始字符串。`truthy('0')`/`truthy('false')` 都为真（[expression.mjs:39](Visunovia.Core/src/expression.mjs#L39)）。
- 实测：`applyVariableOperation(undefined,'set','false') → "false"`；`'0' → "0"`；二者 `truthy` 均为 `true`。而编辑器 LogicNode 的 `value` 是 `type:'string'` 输入（[types/index.ts:546](Visunovia.Editor/src/types/index.ts#L546)），VNS 的 `变量 x = ...` 也走字符串（[vnsCompile.mjs:254](Visunovia.Editor/src/script/vnsCompile.mjs#L254)），因此「`变量 已解锁 = false` + `如果 已解锁`」必然走真分支。
- 建议：按文本类型解析——`"0"`→`0`、`"false"`→`false`、`"true"`→`true`、`"null"`→`null`，其余保留字符串；或存为带类型的值而不是字符串。

### P1-2 布尔参与比较时退化为字符串比较（已实测）

- 位置：[expression.mjs:55](Visunovia.Core/src/expression.mjs#L55)（`compareValues`）、[expression.mjs:121](Visunovia.Core/src/expression.mjs#L121)（`parseUnary`）
- 实测：
  ```
  compareValues(false, '>', 0) === true        // "false" > "0"
  evaluateCondition('not 信任 >= 3', {信任:5}) === true
  evaluateCondition('!信任 >= 3', {信任:5}) === true
  ```
  `not` 被解析成 `(!x) >= 3`，`false` 再走字符串比较 `"false" >= "3"` → true。
- 影响：作者写 `not 信任 >= 3` 或 `flag > 0` 时条件可能反转，剧情走错分支。
- 建议：布尔值与数字比较时先转 0/1；`not` 的优先级与比较对齐（或明确文档/报错）；比较前做类型归一。

### P1-3 蓝图 Y 坐标依赖当前画布高度，窗口/停靠变化后整图漂移

- 位置：[useNodeOperations.ts:174](Visunovia.Editor/src/composables/useNodeOperations.ts#L174)（`getBlueprintOriginY`）、[useNodeOperations.ts:181](Visunovia.Editor/src/composables/useNodeOperations.ts#L181)（保存减 `h/2`）、[useNodeOperations.ts:189](Visunovia.Editor/src/composables/useNodeOperations.ts#L189)（加载加 `h/2`）
- 证据：`h` 取自 `.baklava-editor-wrapper`（或 `.center-body`）的 `clientHeight`，没有持久化；保存时 `y = editorY - h_save/2`，加载时 `editorY = savedY + h_load/2`。
- 影响：打开场景 → 拖动底栏分隔条/改窗口大小 → 保存 → 重开：整图纵向平移 `(h_load - h_save)/2`，反复操作会累积漂移。自动保存与手动保存共用同一换算，漂移会写进磁盘。
- 建议：以固定逻辑原点（如画布左上角/固定常数）存坐标，或把 `originY` 一并持久化。

### P1-4 撤销不覆盖属性编辑与节点拖动，Ctrl+Z 会吞掉刚输入的内容

- 位置：[useNodeGraphStore.ts:60](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L60)（只订阅 add/remove/connection）、[InspectorPanel.vue:1210](Visunovia.Editor/src/components/panels/InspectorPanel.vue#L1210)（`updateProperty` 只 `isDirty=true`，不压历史）、[useShortcuts.ts:196](Visunovia.Editor/src/composables/useShortcuts.ts#L196)（撤销整图反序列化）
- 证据：全仓库没有任何「属性变化 / 节点拖动」入历史栈的订阅；唯一的 `Update Property` 快照在 [useNodeGraphStore.ts:316](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L316) 的 `updateNodeProperty` 里，而该函数是空实现（既不写属性也不记录 before）。
- 影响：新建节点 → 输入台词 → Ctrl+Z：台词不会被撤销，而是撤销「新建节点」，节点连同文本消失；拖动不可撤销，Ctrl+Z 撤掉的是更早的结构操作。
- 附带：手动 `pushState` 与事件快照叠加（`deleteSelectedNodes` 先压当前、remove 事件又压一次；`pasteNodes` 同理），导致一次删除/粘贴需要按 2~4 次 Undo，中间出现空步。
- 建议：在 `node.events.update` / 拖动结束（防抖）时记录「变更前」快照；统一「before-change」快照语义；`updateNodeProperty` 要么实现要么删除。

### P1-5 项目检查面板「打开场景」不保存当前场景

- 位置：[ProjectCheckModal.vue:189](Visunovia.Editor/src/components/ProjectCheckModal.vue#L189)
- 证据：
  ```js
  function jumpToScene(sceneId) {
    uiStore.closeProjectCheck()
    void loadSceneGraph(sceneId)   // 无 saveCurrentSceneIfNeeded、无 confirm
  }
  ```
  其他入口（场景管理器/工具栏/资源面板）都会先保存。
- 影响：蓝图有未保存改动时（30 秒自动保存窗口内），从项目检查点「打开场景」会直接丢弃改动，无提示。
- 建议：复用统一的 `switchScene` 事务：保存 → 确认 → 加载。

### P1-6 `DELETE /project/assets` 允许删除 `Assets` 根目录（已实测）

- 位置：[backend.cjs:2085](apps/editor-desktop/backend.cjs#L2085)
- 证据：
  ```js
  if (targetPath !== assetsRoot && !isPathInsideDirectory(targetPath, assetsRoot)) return apiError(...)
  await fs.rm(targetPath, { recursive: true, force: true })
  ```
  对照同文件 [backend.cjs:2101](apps/editor-desktop/backend.cjs#L2101) 的 rename 明确拒绝 `targetPath === assetsRoot`。
- 实测：临时工程上 `DELETE /project/assets?path=<proj>/Assets` 返回 200，`Assets` 目录（含 Backgrounds/keep.png）被递归删除。
- 影响：任何持 token 的本地调用（HTTP API/MCP）可一次删光角色/背景/音乐/语音；前端 `ProjectPanel` 的 `canDeleteAsset` 只是前端巧合拦截。
- 建议：与 rename 对齐，拒绝根目录；删除走回收站/备份，二次确认。

### P1-7 场景 `PUT` 无版本校验，自动保存与 MCP/外部写入互相覆盖

- 位置：[backend.cjs:2803](apps/editor-desktop/backend.cjs#L2803)（路由）、[backend.cjs:1983](apps/editor-desktop/backend.cjs#L1983)（`writeSceneGraph` 全量覆盖）
- 证据：`/vns` 保存有 `VNS_SCENE_CONFLICT` 检查，而 `/scenegraphs/:id` 没有 revision/ETag/if-match；MCP 是典型「读图 → 改 → 整图写回」，编辑器 30 秒自动保存也是整图覆盖。
- 影响：MCP 写入后，编辑器旧图自动保存会覆盖它；反之亦然，30 秒窗口内的编辑无提示丢失，`.prev` 只有一槽会被下一次保存滚掉。
- 建议：图写接口增加 revision（或 mtime+hash）校验，冲突返回 409 并让前端提示合并。

### P1-8 角色清单刷新在场景加载关键路径上，失败则任何场景都打不开且无提示

- 位置：[useNodeOperations.ts:561](Visunovia.Editor/src/composables/useNodeOperations.ts#L561)、[useNodeOperations.ts:622](Visunovia.Editor/src/composables/useNodeOperations.ts#L622)
- 证据：`await characterStore.refreshFromAssets()` 在 `sceneGraphApi.get` 之前；`refreshFromAssets` 只有 `try/finally`，异常向上抛；`loadSceneGraph` 的 `catch` 只 `console.error` 并 `return false`，不写 `editorStore.error`。
- 影响：`Assets/Characters` 读取失败或 `Manifest.resona` 损坏时，点任何场景都没反应，画布保留旧内容，用户看不到原因。
- 建议：角色清单改为并行/懒加载，失败降级为空清单；加载失败必须给 UI 提示。

### P1-9 编辑器后端端口被占用时静默启动失败

- 位置：[main.cjs:443](apps/editor-desktop/main.cjs#L443)（`startFrontendServer({ port: backendPort })`）、[main.cjs:1168](apps/editor-desktop/main.cjs#L1168)（`app.whenReady().then(...)` 无 `.catch`）
- 证据：端口固定 `32523`（或 `VISUNOVIA_BACKEND_PORT`），`server.listen` 的 `EADDRINUSE` 会让 `resolveClientEntry` reject；`whenReady` 回调没有 catch，只留下一条 `unhandledRejection` 日志——没有窗口、没有错误框。
- 对比：播放器已经修过同类问题（[player main.cjs:236](apps/player-desktop/main.cjs#L236) 固定端口失败后退到临时端口）。
- 影响：上一次残留进程/端口冲突时，双击编辑器「没反应」。
- 建议：与播放器一致，`EADDRINUSE` 退到 `port: 0`；启动失败弹错误框。

### P1-10 播放器单实例：第二次打开不同 `.vnpkg` 只改标题

- 位置：[player main.cjs:331](apps/player-desktop/main.cjs#L331)
- 证据：`second-instance` 只 `mainWindow.setTitle(path.basename(packagePath))`，不重新 `openSource`。
- 影响：先开 A，再双击 B：窗口标题变 B，画面/存档仍是 A；玩家以为 B 已启动。
- 建议：二次实例传参重新加载包，或明确提示「已有游戏在运行」并拒绝。

### P1-11 网页导出的存档：localStorage 损坏后永久无法保存

- 位置：[webApi.ts:45](Visunovia.Player/src/core/webApi.ts#L45)
- 证据：
  ```ts
  const data = (raw ? JSON.parse(raw) : { slots: {}, persistent: {} }) as WebSaves
  ```
  无 try/catch、无形状校验；`persistent` 为 `undefined` 时 `boot()` 的 `Object.entries(persistent)` 会抛错。
- 影响：把 `visunovia:game:<id>` 改成非法 JSON 后，`saves/read|write`、`persistent/write` 全部抛 `SyntaxError`，包括写入本身；玩家只能手动清 localStorage。
- 建议：解析失败时备份并重建；校验 `slots`/`persistent` 形状；写入失败给 UI 提示。

### P1-12 VNScript 发布编译在本地失败（host 解析优先旧构建）

- 位置：[host.cjs:29](apps/editor-desktop/lib/vnscript/host.cjs#L29)（`resolveHostLaunch`）、[host.cjs:49](apps/editor-desktop/lib/vnscript/host.cjs#L49)（优先 `bin/{Release,Debug}/net10.0`）
- 证据/实测：默认 `node --test tests/vnscript-release.test.cjs` 报 `CS0103 Game/Dialog`；设置 `VISUNOVIA_SCRIPT_HOST=D:\Visunovia\build\vnscript-compiler\win-x64\VNScriptHost.exe` 后通过。原因是本地 `bin/Release/net10.0` 是旧构建，同目录的 `Visunovia.Scripting.dll` 不含 `Game`/`Dialog`。
- 影响：`npm run player:export` / `npm test` 的结果取决于本机是否残留旧构建；CI 上 `dotnet build` 产物是新的所以能过，但「优先 bin 而不是随包编译器」的策略仍然脆弱。
- 建议：优先使用 `build/vnscript-compiler`（或校验宿主 `hello` 的协议/能力），并在 `resolveHostLaunch` 里校验 `Scripting.dll` 的版本/时间。

### P1-13 内置主题包对比度测试红

- 位置：[tests/theme-packs.test.cjs:271](tests/theme-packs.test.cjs#L271)、`vn-limbus` 的 `history-bg`（[themePacks.mjs](Visunovia.Core/src/themePacks.mjs)）
- 证据：`history-bg` 为 `rgba(14, 12, 10, 0.94)`，`contrastRatio` 对 rgba 返回 `null`，`null >= 4.5` 为 false。
- 影响：仓库常红；主题 QA 的「对比度标准」实际上无法覆盖半透明背景。
- 建议：要么把 `history-bg` 改为实色，要么让 `contrastRatio` 先与白色/主题底色合成 alpha 再计算。

---

## 4. P2 —— 边界、体验、性能、工程化

### 4.1 语义与运行时

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| S-1 | `ChoiceNode` 允许 >6 个选项，运行时只认 6 个 | [ChoiceNode.ts:56](Visunovia.Editor/src/components/baklava-nodes/ChoiceNode.ts#L56)、[schema.mjs:46](Visunovia.Core/src/schema.mjs#L46) | 编辑器生成 `execOut_1..8` 并可连线，播放器只显示/执行前 6 个，第 7/8 条边永远不会走 |
| S-2 | 未定义变量与空串/数字比较得到意外真值 | [expression.mjs:143](Visunovia.Core/src/expression.mjs#L143) | `missing == ""`、`missing < 1` 均为 true；拼错变量名不会报错 |
| S-3 | VNS 字符串没有 `\"` 转义，含引号的值不可往返 | [vnsLanguage.mjs:190](Visunovia.Editor/src/script/vnsLanguage.mjs#L190) | `tokenizeArgs` 不处理 `\`，`"他说\"你好\""` 会被提前闭合 |
| S-4 | 反编译分支合并不跟踪跳转，后续剧情可能被吸进 `else`、节点重复 | [vnsDecompile.mjs:154](Visunovia.Editor/src/script/vnsDecompile.mjs#L154) | `reachDistances` 只沿端口出边，`JumpNode` 按标签跳转不在可达集合里，`nearestCommon` 可能为 null。需按具体图复现后再定级 |
| S-5 | `选择` 块内嵌套 `如果` 时内容可能被静默孤立 | [vnsCompile.mjs:333](Visunovia.Editor/src/script/vnsCompile.mjs#L333) | `openEnds=[]` 且 `if` 没有 orphan 诊断；需用文档中的嵌套写法实测确认 |
| S-6 | 跨场景沿用槽位被反编译成 `角色N`，再编译后说话人身份改变 | [vnsDecompile.mjs:236](Visunovia.Editor/src/script/vnsDecompile.mjs#L236) | 槽位名只由本场景 `showCharacter` 填充 |

### 4.2 安全与信任边界

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| SEC-1 | 主题 token 允许 `url(...)`，第三方主题包可外联 | [theme.mjs:154](Visunovia.Core/src/theme.mjs#L154) | 实测 `bg:'url(https://evil.example/x)'` 校验通过并写入 `:root`；不能注入声明，但可发起外部请求 |
| SEC-2 | 旧版 `UI/Theme/theme.css` 不过滤直接注入 `<head>` | [theme.ts:14](Visunovia.Player/src/services/theme.ts#L14) | 新版接口 CSS 走 `filterCss`（拒 `@import`/`url`/`@font-face`），旧主题 CSS 没有；与「作者可信」的遗留约定有关，需产品确认 |
| SEC-3 | 口令通过命令行传递 | [player main.cjs:53](apps/player-desktop/main.cjs#L53)、[pack-project.cjs:18](scripts/pack-project.cjs#L18) | GUI 弹窗输入不受影响；`--passphrase`/headless 子进程参数对同用户进程可见 |
| SEC-4 | 解密后的媒体明文留在 `%TEMP%`，异常退出不清理 | [mediaRangeCache.cjs:22](apps/player-desktop/lib/mediaRangeCache.cjs#L22) | 正常 `close()` 才 `rm`；崩溃/被杀/断电后残留整份 BGM/语音/视频 |
| SEC-5 | 主题 `extends` 不继承父包 `mode` | [theme.mjs:276](Visunovia.Core/src/theme.mjs#L276) | 实测 light 父包派生子包得到 `mode:'dark'`，原生控件/滚动条配色错配 |
| SEC-6 | `assertSafePath` 二次 `decodeURIComponent` + 子串 `..` 判定 | [backend.cjs:613](apps/editor-desktop/backend.cjs#L613) | HTTP 侧参数已解码一次；路径含 `%` 会 `URIError` 500；`my..project` 被误杀 |

### 4.3 性能

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| PERF-1 | 每次保存都全量重读所有 `.lor` 并重写 UuidRegistry | [backend.cjs:2037](apps/editor-desktop/backend.cjs#L2037)、[backend.cjs:2044](apps/editor-desktop/backend.cjs#L2044) | 200 场景工程每次自动保存读 10 MB 级文本并解析；注册表只增不删 |
| PERF-2 | VNScript 每次 `schema`/`setValues` 都重新 SHA-256 整个 bundle | [service.cjs:294](apps/editor-desktop/lib/vnscript/service.cjs#L294)、[service.cjs:399](apps/editor-desktop/lib/vnscript/service.cjs#L399) | 拖一个滑块的每个请求都重读几十 MB 程序集；`#findBundle` 还是同步 `lstatSync/readdirSync`，阻塞主进程 |
| PERF-3 | 面板同步 deep watch + 整图 JSON 克隆广播 | [usePanelWindowSync.ts:167](Visunovia.Editor/src/composables/usePanelWindowSync.ts#L167) | 无浮动面板时也广播；500 节点图每次结构变更都深遍历 + 字符串化数百 KB |
| PERF-4 | 预览打字机每字符重跑 markdown-it + DOMPurify | [PreviewPopup.vue:725](Visunovia.Editor/src/components/PreviewPopup.vue#L725)、[PreviewPopup.vue:353](Visunovia.Editor/src/components/PreviewPopup.vue#L353) | 1000 字台词 ≈ 1000 次全量解析（不断增长的前缀，O(n²)） |
| PERF-5 | 文件浏览器每次列举驱动器都起 PowerShell | [backend.cjs:2302](apps/editor-desktop/backend.cjs#L2302) | 首次/每次调用约数百毫秒；应缓存 |

### 4.4 UI / 可访问性 / 跨平台 / i18n

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| UI-1 | 预览弹窗 `aria-modal` 却无法 Esc 关闭、不聚焦 | [PreviewPopup.vue:4](Visunovia.Editor/src/components/PreviewPopup.vue#L4) | 键盘用户只能点 X/遮罩；焦点仍留在工具栏，Tab 可走到遮罩后 |
| UI-2 | 检查器 Tab 焦点死锁 | [InspectorPanel.vue:11](Visunovia.Editor/src/components/panels/InspectorPanel.vue#L11) | `@keydown.tab.prevent` 首尾循环，无法 Tab 出检查器 |
| UI-3 | 弹窗未纳入快捷键守卫，Delete 会删后台节点 | [useShortcuts.ts:512](Visunovia.Editor/src/composables/useShortcuts.ts#L512)、[ResourcePickerModal.vue:3](Visunovia.Editor/src/components/modals/ResourcePickerModal.vue#L3) | 守卫只认固定 class + `role=dialog][aria-modal=true]`；资源选择器/LOR 导入/项目首选项都没有这些标记 |
| UI-4 | 资源选择器文件项不可聚焦，键盘完全无法选择 | [ResourcePickerModal.vue:18](Visunovia.Editor/src/components/modals/ResourcePickerModal.vue#L18) | `<div @click>` 无 tabindex/role/keydown；确认按钮永远禁用 |
| UI-5 | 菜单栏不可键盘操作，且标注的 Ctrl+O/Ctrl+Shift+S/F11 未绑定 | [MenuBar.vue:151](Visunovia.Editor/src/components/layout/MenuBar.vue#L151)、[useShortcuts.ts:34](Visunovia.Editor/src/composables/useShortcuts.ts#L34) | 菜单是 `<div @click>`；快捷键表里没有 o / Shift+S / F11 |
| UI-6 | 非 Windows 平台资源选择器整条链路失效 | [InspectorPanel.vue:1396](Visunovia.Editor/src/components/panels/InspectorPanel.vue#L1396)、[fileBrowser.ts:65](Visunovia.Editor/src/api/fileBrowser.ts#L65) | 硬编码 `${root}\\Assets\\...`；POSIX 上反斜杠是普通字符，`fs.stat` ENOENT；后端 `getEntries` 不归一化 |
| UI-7 | 检查器属性编辑不触发自动保存调度（直接写 `isDirty`） | [InspectorPanel.vue:1239](Visunovia.Editor/src/components/panels/InspectorPanel.vue#L1239) | 30 秒定时器仍会兜底，但绕过 `markDirty()`，语义上不一致 |
| UI-8 | 菜单项把中文字面量当 i18n key | [MenuBar.vue:157](Visunovia.Editor/src/components/layout/MenuBar.vue#L157) | `labelKey:'场景管理'`、`'蓝图'`、`'资源浏览器'` 等；en-US/ja-JP 下固定中文且不可翻译 |
| UI-9 | `window.confirm` 英文硬编码 | [useShortcuts.ts:463](Visunovia.Editor/src/composables/useShortcuts.ts#L463) | `Create new project? Unsaved changes will be lost.` 不随语言变化，且阻塞式原生弹窗 |

### 4.5 工程化 / 测试 / 文档

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| ENG-1 | 无类型检查/代码检查门禁 | [Visunovia.Editor/package.json:8](Visunovia.Editor/package.json#L8) | `build` 只跑 Vite；`lint` 引用的 eslint 未安装（`node_modules/.bin/eslint` 不存在）；`vue-tsc` 已装但无脚本/CI 调用 |
| ENG-2 | Playwright 配置声明 3 个浏览器、CI 只跑 chromium，`webServer` 全注释 | [playwright.config.ts:36](playwright.config.ts#L36)、[playwright.yml:69](.github/workflows/playwright.yml#L69) | 本地 `npx playwright test` 会在 firefox/webkit 重跑 Electron 测试并执行外网 demo |
| ENG-3 | `tests/example.spec.ts` 是脚手架 demo | [tests/example.spec.ts:4](tests/example.spec.ts#L4) | 访问 playwright.dev，永不被 CI 选中，但污染「47 个测试文件」的计数 |
| ENG-4 | 关键 UI 状态机零行为测试，部分测试是正则断言源码 | [tests/editor-functional-fixes.test.cjs:373](tests/editor-functional-fixes.test.cjs#L373) | `assert.match(graphStore, /installUnloadGuard/)` 之类；撤销/弹窗/预览/多窗口同步没有行为覆盖 |
| ENG-5 | `npm run player:test` 漏了一个实际存在的测试文件 | [package.json:32](package.json#L32) | 清单里没有 `tests/player-expressions.test.cjs`，仍显示全绿 |
| ENG-6 | README 三处可验证的事实错误 | [README.md:7](README.md#L7)、[README.md:10](README.md#L10)、[README.md:11](README.md#L11) | Electron 43（实际 45.6.1）；ACE（实际 Monaco）；播放器产物约 40 KiB（实测 61 KiB gzip） |
| ENG-7 | 死代码与巨型文件 | [FileExplorer.vue](Visunovia.Editor/src/components/FileExplorer.vue) | `FileExplorer.vue`（1384 行）已无任何引用；`backend.cjs` 2707 行、`PreviewPopup.vue` 2431 行、`InspectorPanel.vue` 2105 行、`mcp-tools.cjs` 1465 行 |
| ENG-8 | 双包管理器/构建产物混杂 | 根目录 | 根 `package-lock.json` + Editor 同时存在未跟踪的 `pnpm-lock.yaml`/`pnpm-workspace.yaml`；`www_build` 的 `index.html` 被跟踪，`dist-*` 未忽略 |
| ENG-9 | 解决方案文件与实际目录不一致 | [Visunovia.slnx](Visunovia.slnx) | 只列了 Core 的 7 个文件（缺 `theme.mjs`/`themePacks.mjs`），且完全没列 `Visunovia.Shared` |
| ENG-10 | 自动保存间隔设置要重启才生效 | [useNodeGraphStore.ts:103](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L103)、[useNodeGraphStore.ts:523](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L523) | `startAutoSaveTimer` 在 timer 已存在时直接 return；改间隔只改 ref，不重建 timer。默认 30s 与设置页默认 60s 也不一致 |
| ENG-11 | `beforeunload` 里的保存/flush 是异步 fire-and-forget | [useNodeGraphStore.ts:566](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L566)、[App.vue:258](Visunovia.Player/src/App.vue#L258) | `void flush()` 后浏览器随即卸载，请求常被取消；Electron 的 `will-prevent-unload` 对话框也无法等待它完成 |
| ENG-12 | 本地 API 的 `assertSafePath` 误杀/二次解码 | [backend.cjs:613](apps/editor-desktop/backend.cjs#L613) | 路径含 `%` 会 500；`my..project` 被拒 |

---

## 5. 建议修复顺序

**第一批（当周，止损）**

1. P0-1 `.lor` 修复：剥离 BOM、读取路径绝不写盘、修复改为显式操作。
2. P0-2 `refreshFromAssets` 去掉无条件 `save()`；`saveConfigFile` 原子写 + 保留未知字段。
3. P0-5 保存/自动保存加 revision 与互斥；脏标记只在 revision 未变时清。
4. P0-0 把 Core/Shared/tests/scripts 与新文件提交，恢复可构建状态；CI 从干净 clone 跑通。
5. P1-6 `deleteProjectAsset` 拒绝 `Assets` 根。
6. 两条红测试：`vn-limbus` 颜色或 `contrastRatio` 的 alpha 合成；`resolveHostLaunch` 优先随包编译器。

**第二批（两周，正确性）**

7. P0-3/P0-4 反编译与「跳过节点」：诊断为 error/warning 时禁止重编译覆盖，改为只读或显式另存。
8. P1-1/P1-2 变量类型归一与比较语义。
9. P1-3 坐标原点持久化。
10. P1-4 属性/拖动入撤销栈，统一 before-change 快照。
11. P1-5 所有场景切换统一走「保存 → 确认 → 加载」。
12. P1-7 场景写接口 revision 校验。
13. P0-6 扫描 fail-open：入口扩展名白名单 + 与 `source.cjs` 共用同一解析函数。
14. P0-6c 包内 HTML 响应补 CSP/nosniff，导航白名单按 pathname。

**第三批（一个月，体验/工程化）**

15. P1-9 编辑器端口回退；P1-10 播放器二次实例处理；P1-11 web 存档容错；P1-8 角色清单降级。
16. UI-1~UI-9、SEC-1~SEC-6、PERF-1~PERF-5。
17. 类型检查/lint 门禁、Playwright 配置清理、README 修正、死代码删除、巨型文件拆分。

---

## 6. 已核查、判定无需修复或不能复现的部分

以下不是「漏看」，而是本次核对后认为行为正确/风险可接受：

- **图执行**：多出口端口缺失明确报错（不静默走第一条边）；`connections`/`edges` 双写去重；`call/return` 64 层上限；随机种子可复现；自环在 100000 步上限内终止；`snapshot/restore` 往返正确（`tests/player-engine.test.cjs` 47 项全绿）。
- **Electron 安全基线**：所有 `BrowserWindow` 均 `contextIsolation:true / nodeIntegration:false / sandbox:true`；`will-navigate` + `setWindowOpenHandler` 拦截非自有 origin；`handleIpc` 校验主 frame + 自有 origin + 非 webview；本地 HTTP API 需 token、校验 Host/Origin、请求体有上限；`resolveProjectMedia` 用 `realpath` 限制在工程内且只放行 image/audio/video；`buildFolderTree` 用 `lstat` 跳过符号链接/junction 并有深度/节点上限。
- **播放器存档**：槽位白名单、v2 版本校验/迁移、原子写、`persistent.json` 串行合并；`SaveStore.list` 跳过损坏文件。
- **富文本**：播放器 `richText.mjs` 对 HTML 做了转义（未发现 XSS）；`legacyThemeMarkup` 有标签/属性白名单；`playerInterfaceRuntime` 的 CSS 过滤拒绝 `url(`/`@import`/`@font-face`/非 `vn-ui-*` 变量。
- **未复现**：`--selftest/--headless-run` 的 stdout 截断、2 GB 条目内存放大、解密临时目录残留，机制成立但未在当前环境端到端验证，故放在 P2/需复现。

---

## 附录 A：本次使用的复现命令（可重跑）

```powershell
# 全量单测（预期 2 红）
node --test tests/*.test.cjs

# 只跑释放编译用例（默认会失败；指定随包编译器后通过）
node --test tests/vnscript-release.test.cjs
$env:VISUNOVIA_SCRIPT_HOST='D:\Visunovia\build\vnscript-compiler\win-x64\VNScriptHost.exe'
node --test tests/vnscript-release.test.cjs

# 变量语义
node --input-type=module -e "import * as c from './Visunovia.Core/src/index.mjs'; console.log(c.applyVariableOperation(undefined,'set','false'), c.truthy('false'), c.compareValues(false,'>',0))"

# 反编译丢条件
node --input-type=module -e "import {decompileSceneGraph} from './Visunovia.Editor/src/script/vnsDecompile.mjs'; console.log(decompileSceneGraph({nodes:[{id:'s',type:'StartNode'},{id:'c',type:'LogicNode',data:{subType:'conditional',variable:'x',operator:'>=',compareValue:1}},{id:'e',type:'EndNode'}],connections:[]}).source)"
```

## 附录 B：实测证据摘要

| 实测项 | 输入 | 输出 |
| --- | --- | --- |
| BOM 场景修复 | `start.lor` 前置 `\uFEFF`，`POST /project/import` | 200；`start.lor` 变成 `dialogues: []` 空场景；新增 `start.lor.backup` |
| Assets 根删除 | 临时工程 + `DELETE /project/assets?path=<proj>/Assets` | 200；`Assets` 目录不存在 |
| 变量 0/false | `applyVariableOperation(undefined,'set','0'/'false')` | `"0"` / `"false"`，`truthy` 均为 true |
| 比较语义 | `compareValues(false,'>',0)`；`evaluateCondition('not 信任 >= 3',{信任:5})` | `true`；`true` |
| 反编译条件 | `LogicNode(conditional)` → `decompileSceneGraph` | 源码 `if true`，`diagnostics: []` |
| 主题 extends | `{extends:'visunovia-light', editor:{tokens:{accent:'#123456'}}}` | `mode:'dark'`，`bg:'#f3f3f3'` |
| 主题 url | `validateThemePack({...,tokens:{bg:'url(https://evil.example/x)'}})` | `ok:true` |
| 对比度测试 | `vn-limbus` | `text/history-bg = null`，`null >= 4.5` false |
