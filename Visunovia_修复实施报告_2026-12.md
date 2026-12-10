# Visunovia P0/P1 修复实施报告（2026-12）

> **P2 后续（2026-12-10）**：分析报告第 4 节的 P2 项已完成大部分（语义、主题安全、性能、UI/可访问性、工程化门禁），见 [Visunovia_P2修复实施报告_2026-12.md](Visunovia_P2修复实施报告_2026-12.md)。全量测试从 430 增至 **470 全绿**。
>
> 对应分析报告：[Visunovia_缺陷分析报告_2026-12.md](Visunovia_缺陷分析报告_2026-12.md)
> 实施时间：2026-12-10
> 范围：分析报告中的全部 P0 代码项与 P1 项（P0-0「仓库未入库」不属代码修复，见文末）
> 约束：未提交 git；未改动与本次修复无关的既有工作树内容

---

## 1. 验证结果（先看这里）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Node 单测 | `node --test --test-concurrency=1 tests/*.test.cjs` | **430 / 430 通过** |
| 编辑器类型检查 | `npx vue-tsc --noEmit`（Visunovia.Editor） | 通过 |
| 播放器类型检查 | `npm run typecheck`（Visunovia.Player） | 通过 |
| 编辑器构建 | `npm run client:build` | 通过（仅既有 chunk 体积告警） |
| 播放器构建 | `npm run player:client:build` | 通过（178.96 kB / gzip 63.88 kB） |
| Electron 编辑器冒烟 | `playwright --project=chromium tests/editor-electron.spec.ts` | 2/2 通过 |
| 编辑器菜单/场景切换 | `tests/editor-menu.spec.ts tests/scene-switch-smoke.spec.ts` | 7/7 通过 |
| Electron 播放器 | `tests/player-electron.spec.ts` | 3/3 通过 |
| 网页导出 | `tests/player-web.spec.ts` | 1/1 通过 |

原先两个红测试均已转绿：

- `tests/theme-packs.test.cjs`（`vn-limbus` 对比度）
- `tests/vnscript-release.test.cjs`（现在默认通过，不再需要 `VISUNOVIA_SCRIPT_HOST`）

> 环境说明：本机 shell 设置了 `ELECTRON_RUN_AS_NODE=1`，直接跑 Playwright 会报 `Process failed to launch`。这是环境变量而不是项目缺陷，跑 GUI 测试前需 `Remove-Item Env:\ELECTRON_RUN_AS_NODE`。

新增回归用例 **35 个**（430 − 395）：`core-semantics-fixes`、`backend-data-safety`、`player-security-fixes`、`vns-decompile-fixes`，并更新了 3 个依赖旧行为的既有测试（`.lor` 破坏性修复、反编译 warning 语义、GET→PUT 手工复制场景）。

---

## 2. 修复清单

### P0

| 编号 | 问题 | 修复 | 主要位置 |
| --- | --- | --- | --- |
| P0-1 | 打开工程把损坏 `.lor` 替换成空白场景 | 校验先剥 BOM；`readProjectScenes` 改为纯读，解析失败只记 `invalid/reason`，绝不 rename/覆盖；删除 `repairLorSceneFile` | [backend.cjs](apps/editor-desktop/backend.cjs#L1332) |
| P0-2 | 打开场景重写 `Manifest.resona` | `refreshFromAssets` 只读，不再 `save()`；保存时按 id 合并原始条目与根对象未知字段；配置里有但目录缺失的角色保留在内存清单；`saveConfigFile` 改原子写 | [useCharacterStore.ts](Visunovia.Editor/src/stores/useCharacterStore.ts#L121)、[projectApi.ts](Visunovia.Editor/src/api/projectApi.ts#L533) |
| P0-3 | 反编译丢弃条件后保存覆盖整图 | `LogicNode(conditional)` 按 `variable/operator/compareValue` 还原条件；无法表达的条件/节点/角色控制改为 `severity:'error'` + `lossy:true`，`ScriptEditorPanel` 因此拒绝重编译覆盖 | [vnsDecompile.mjs](Visunovia.Editor/src/script/vnsDecompile.mjs#L680) |
| P0-4 | 跳过未知节点却把图标记为已保存 | 新增 `loadIncomplete/incompleteReason`；加载不完整时手动/自动保存都拒绝并显示原因；重新完整加载后自动解除 | [useNodeOperations.ts](Visunovia.Editor/src/composables/useNodeOperations.ts#L649)、[useNodeGraphStore.ts](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L187) |
| P0-5 | 保存期间编辑被清脏/并发保存覆盖 | 新增 `graphRevision/saveInFlight/markCleanIfUnchanged`；手动与自动保存互斥；只有代数未变才清脏；后端 `PUT` 增加 revision 乐观锁，冲突 409 并暂停自动保存 | [useNodeGraphStore.ts](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L146)、[useNodeOperations.ts](Visunovia.Editor/src/composables/useNodeOperations.ts#L516)、[backend.cjs](apps/editor-desktop/backend.cjs#L2001) |
| P0-6a | 程序集未知扩展名跳过扫描仍执行 | 入口只允许 `.js/.mjs/.wasm/.dll`，否则 `EUNSAFEASSEMBLY`；打包/加载两端一致 | [vnpkg.cjs](apps/player-desktop/lib/vnpkg.cjs#L83) |
| P0-6b | `scriptRef` 扫描候选与运行时不一致 | 抽出共享 [scriptRefs.cjs](apps/player-desktop/lib/scriptRefs.cjs)，扫描与运行时共用 `\.[^.]+$` 基名规则；扫描所有实际存在的候选 | [vnpkg.cjs](apps/player-desktop/lib/vnpkg.cjs#L40)、[source.cjs](apps/player-desktop/lib/source.cjs#L100) |
| P0-6c | 包内 HTML 无 CSP + 同源导航 | 资源响应统一 `nosniff`，HTML 资源加 `sandbox; default-src 'none'`；顶层导航只允许 `/`、`/index.html` 与 `mode/fast` 查询 | [contentServer.cjs](apps/player-desktop/lib/contentServer.cjs#L74)、[player main.cjs](apps/player-desktop/main.cjs#L220) |

### P1

| 编号 | 问题 | 修复 | 主要位置 |
| --- | --- | --- | --- |
| P1-1 | `set 0/false` 变字符串、条件反转 | `normalizeSetValue`：布尔/数字/`null`/空串/数字字符串正确归一，其余保留字符串；`set` 不再 `numeric(...) || rawValue` | [runtime.mjs](Visunovia.Core/src/runtime.mjs#L24) |
| P1-2 | 布尔比较退化为字符串、`not` 优先级 | 布尔走 0/1 或布尔语义；解析链改为 `or → and → not → compare`，`not x >= 3` 正确分组 | [expression.mjs](Visunovia.Core/src/expression.mjs#L55) |
| P1-3 | 蓝图 Y 坐标随画布高度漂移 | 原点写入 `sceneConfig.blueprintOriginY`，加载/保存/撤销都用持久化值；仅历史场景首次回退到当前画布高度 | [useNodeOperations.ts](Visunovia.Editor/src/composables/useNodeOperations.ts#L174) |
| P1-4 | 撤销不覆盖属性/拖动且有重复空步 | 属性/子类型/拖动去抖提交「变更后」快照（700ms），撤销前强制 flush；删除/粘贴去掉手动预压，消除空步；网格对齐/自动布局改为变更后压栈 | [InspectorPanel.vue](Visunovia.Editor/src/components/panels/InspectorPanel.vue#L1210)、[useNodeGraphStore.ts](Visunovia.Editor/src/stores/useNodeGraphStore.ts#L119)、[useShortcuts.ts](Visunovia.Editor/src/composables/useShortcuts.ts#L196) |
| P1-5 | 项目检查「打开场景」丢未保存改动 | 跳转前先 `saveSceneGraph`，失败则取消跳转并显示错误；同场景直接关闭 | [ProjectCheckModal.vue](Visunovia.Editor/src/components/ProjectCheckModal.vue#L189) |
| P1-6 | `DELETE /project/assets` 可删 Assets 根 | `targetPath === assetsRoot` 直接 400，与 rename 一致 | [backend.cjs](apps/editor-desktop/backend.cjs#L2117) |
| P1-7 | 场景 PUT 无版本校验 | GET 返回 `revision`；PUT 可带 `revision`（字符串才校验），冲突 409 且不写盘；成功后返回新 revision；前端保存回传并更新 | [backend.cjs](apps/editor-desktop/backend.cjs#L1850)、[useNodeOperations.ts](Visunovia.Editor/src/composables/useNodeOperations.ts#L516) |
| P1-8 | 角色清单刷新阻塞场景加载 | 刷新内部捕获异常、保留内存状态；加载场景不再因 500 失败 | [useCharacterStore.ts](Visunovia.Editor/src/stores/useCharacterStore.ts#L195) |
| P1-9 | 编辑器端口占用静默启动失败 | 后端 `EADDRINUSE` 退到临时端口；启动 `whenReady` 增加 catch + 原生错误框；dev 模式回退时强制用打包前端避免 Vite 代理连错端口 | [editor main.cjs](apps/editor-desktop/main.cjs#L431) |
| P1-10 | 播放器二实例只改标题 | 不再改标题；同包仅聚焦；不同包弹「已有一个游戏在运行」，防重复弹窗 | [player main.cjs](apps/player-desktop/main.cjs#L372) |
| P1-11 | 网页存档 localStorage 损坏后永久不可存 | 安全解析 + 形状校验；损坏值先备份再重建；单槽损坏只丢该槽；写入失败抛 `ESAVEWRITE`；读档版本过高抛 `ESAVEVERSION` | [webApi.ts](Visunovia.Player/src/core/webApi.ts#L70) |
| P1-12 | VNScript host 优先旧构建 | 解析顺序改为 env → resources → 仓库 `build/vnscript-compiler/<rid>` → `bin`/`publish` | [host.cjs](apps/editor-desktop/lib/vnscript/host.cjs#L45) |
| P1-13 | 内置主题对比度测试红 | `vn-limbus` 的半透明 `history-bg/choice-bg/choice-hover/hud-bg` 改为同色不透明值 | [themePacks.mjs](Visunovia.Core/src/themePacks.mjs#L497) |

### 顺带修复（分析报告 P2/工程化）

- 自动保存间隔修改后立即生效（不再需要重启）：`setAutoSave` 在间隔变化时重建定时器。
- 场景加载失败不再只写控制台：写入 `editorStore.error`，状态栏同时显示自动保存错误/冲突/加载不完整原因。
- 冲突后自动保存暂停，避免每 30 秒反复 409。
- MCP `duplicate_scene` 在复制到新场景时剥离源 revision，避免首次 PUT 被乐观锁拒绝。

---

## 3. 本次改动文件

**生产代码**

- Core：[runtime.mjs](Visunovia.Core/src/runtime.mjs)、[expression.mjs](Visunovia.Core/src/expression.mjs)、[themePacks.mjs](Visunovia.Core/src/themePacks.mjs)
- 编辑器后端：[backend.cjs](apps/editor-desktop/backend.cjs)、[main.cjs](apps/editor-desktop/main.cjs)、[mcp-tools.cjs](apps/editor-desktop/mcp-tools.cjs)、[host.cjs](apps/editor-desktop/lib/vnscript/host.cjs)
- 播放器后端：[vnpkg.cjs](apps/player-desktop/lib/vnpkg.cjs)、[source.cjs](apps/player-desktop/lib/source.cjs)、[contentServer.cjs](apps/player-desktop/lib/contentServer.cjs)、[main.cjs](apps/player-desktop/main.cjs)、新增 [scriptRefs.cjs](apps/player-desktop/lib/scriptRefs.cjs)
- 编辑器前端：[projectApi.ts](Visunovia.Editor/src/api/projectApi.ts)、[useCharacterStore.ts](Visunovia.Editor/src/stores/useCharacterStore.ts)、[useNodeGraphStore.ts](Visunovia.Editor/src/stores/useNodeGraphStore.ts)、[useEditorStore.ts](Visunovia.Editor/src/stores/useEditorStore.ts)、[useNodeOperations.ts](Visunovia.Editor/src/composables/useNodeOperations.ts)、[useShortcuts.ts](Visunovia.Editor/src/composables/useShortcuts.ts)、[InspectorPanel.vue](Visunovia.Editor/src/components/panels/InspectorPanel.vue)、[BaklavaEditor.vue](Visunovia.Editor/src/components/BaklavaEditor.vue)、[ProjectCheckModal.vue](Visunovia.Editor/src/components/ProjectCheckModal.vue)、[StatusBar.vue](Visunovia.Editor/src/components/layout/StatusBar.vue)、[types/index.ts](Visunovia.Editor/src/types/index.ts)
- 播放器前端：[webApi.ts](Visunovia.Player/src/core/webApi.ts)
- VNS：[vnsDecompile.mjs](Visunovia.Editor/src/script/vnsDecompile.mjs)

**测试**

- 新增：[core-semantics-fixes.test.cjs](tests/core-semantics-fixes.test.cjs)、[backend-data-safety.test.cjs](tests/backend-data-safety.test.cjs)、[player-security-fixes.test.cjs](tests/player-security-fixes.test.cjs)、[vns-decompile-fixes.test.cjs](tests/vns-decompile-fixes.test.cjs)
- 更新：[editor-backend.test.cjs](tests/editor-backend.test.cjs)（旧断言依赖「损坏即清空」，改为断言不写盘）、[editor-vns-decompile.test.cjs](tests/editor-vns-decompile.test.cjs)（未知节点从 warning 改为 error）、[editor-script-api.test.cjs](tests/editor-script-api.test.cjs)（手工模拟复制时去掉源 revision）

---

## 4. 尚未处理

| 项 | 原因 | 建议 |
| --- | --- | --- |
| **P0-0 仓库状态失真** | 属版本库操作，不是代码修复。当前工作树有 200+ 未提交条目，`Visunovia.Core`、`Visunovia.Shared`、`tests` 大部分未跟踪；直接 `git add -A` 会把用户既有 WIP 一起暂存，风险较大 | 由项目所有者决定提交粒度。建议分 4 个提交：Core/Shared、tests/scripts/docs、Editor 新增文件、本次 P0/P1 修复。提交后 CI 才可能真正跑 430 个测试 |
| P2 项（性能/UI 可访问性/跨平台/i18n/死代码等） | 本轮范围为 P0+P1 | 见分析报告第 4 节，可按 PERF/UI/SEC/ENG 分批处理 |

---

## 5. 回归关注点

1. **旧 `.lor` 带 BOM**：现在能正常打开；若曾被旧版本清空，`.lor.backup` 仍在工程里，可手工恢复。
2. **首次打开历史场景**：若旧文件没有 `sceneConfig.blueprintOriginY`，首次加载仍按当前画布高度换算一次；此后保存会写入固定原点，不再漂移。
3. **保存冲突**：多窗口/MCP 同时改同一场景时，后保存者会收到 409，状态栏提示「场景已在其他窗口被修改」，自动保存暂停，重新打开场景后恢复。
4. **未知节点**：含当前编辑器不认识的节点的场景可以打开查看，但保存被禁用并显示原因；这是有意的数据保护，不是回归。
5. **VNS 投影**：含「表情」角色控制、未知节点或无法表达条件的场景，剧本页会变为只读（`canProject=false`），避免保存时重编译覆盖整图。
