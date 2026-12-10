# Visunovia P2 修复实施报告（2026-12）

> 前置：[Visunovia_修复实施报告_2026-12.md](Visunovia_修复实施报告_2026-12.md)（P0/P1）
> 对应分析：[Visunovia_缺陷分析报告_2026-12.md](Visunovia_缺陷分析报告_2026-12.md) 第 4 节
> 范围：语义、主题/播放器安全、性能、UI/可访问性/跨平台/i18n、工程化
> 约束：未提交 git；未触碰与本次无关的既有工作树内容

---

## 1. 验证结果

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Node 单测 | `node --test --test-concurrency=1 tests/*.test.cjs` | **470 / 470 通过**（P0/P1 收尾时 430，P2 新增 40） |
| 双端类型检查 | `npm run typecheck` | 通过（Editor + Player `vue-tsc --noEmit`） |
| 编辑器构建 | `npm run client:build` | 通过 |
| 播放器构建 | `npm run player:client:build` | 通过 |
| 编辑器 GUI | `editor-electron` + `editor-menu` + `scene-switch-smoke` | 9/9 通过 |
| 播放器 GUI | `player-electron` + `player-web` | 4/4 通过 |
| `npm run player:test` | 含新增 `player-expressions` | 91/91 通过 |
| Playwright 收集 | `npx playwright test --list --project=chromium` | 19 tests / 10 files，不再混入 `node:test` |

新增 P2 回归：`p2-semantics-fixes`（22）、`p2-theme-security`（10）、`p2-backend-fixes`（3）、`editor-ui-a11y-paths`（5）。

---

## 2. 语义 / VNS

| 项 | 修复 | 位置 |
| --- | --- | --- |
| S-1 选项上限不一致 | 统一为 **1–8**：`CHOICE_OPTION_LIMITS`、编辑器、运行时、VNS 编译/反编译全部使用同一常量；运行时对 >8 返回明确 error，不再静默截断；已存在的 >8 数据在编辑器里保留全部选项/连线并给出 error，不删用户数据 | [schema.mjs](Visunovia.Core/src/schema.mjs#L54)、[runtime.mjs](Visunovia.Core/src/runtime.mjs#L456)、[ChoiceNode.ts](Visunovia.Editor/src/components/baklava-nodes/ChoiceNode.ts#L84)、[vnsCompile.mjs](Visunovia.Editor/src/script/vnsCompile.mjs)、[vnsDecompile.mjs](Visunovia.Editor/src/script/vnsDecompile.mjs#L862) |
| S-2 未定义变量比较 | 缺省变量保留 `undefined`（不再折成 null/空串）；`missing == null` 仍 true，`missing == ""` / `< 1` / `> 0` 为 false；显式空串仍正常 | [expression.mjs](Visunovia.Core/src/expression.mjs#L106)、[runtime.mjs](Visunovia.Core/src/runtime.mjs) |
| S-3 VNS 字符串转义 | `tokenizeArgs` 支持 `\"` `\'` `\\`，其他 `\x` 原样保留（Windows 路径不破坏）；反编译统一用对称的 `quoted()`；`set x = ""` 可往返 | [vnsLanguage.mjs](Visunovia.Editor/src/script/vnsLanguage.mjs#L196)、[vnsDecompile.mjs](Visunovia.Editor/src/script/vnsDecompile.mjs#L70) |
| S-4 分支合并忽略跳转 | `reachDistances` 跟随 `JumpNode` 目标标签，`if` 后续剧情不再被吸进 `else`；不跟随 `LogicNode(call)`（避免把汇合点算进子流程）。剩余限制：共享尾巴可能按标签块重复输出（运行期每条路径只执行一次） | [vnsDecompile.mjs](Visunovia.Editor/src/script/vnsDecompile.mjs#L259) |
| S-5 `选择` 内嵌 `如果` 静默孤立 | 产生 error 级 `orphan-block` 并提示移到「结束选择」之后；error 阻止剧本重编译覆盖 | [vnsCompile.mjs](Visunovia.Editor/src/script/vnsCompile.mjs#L333) |
| S-6 跨场景槽位被写成 `角色N` | 增加 `cross-scene-slot` warning + `lossy:true`（每槽位一次），不阻断编辑；已知损失在测试中记录 | [vnsDecompile.mjs](Visunovia.Editor/src/script/vnsDecompile.mjs#L207) |
| 本地化工作表上限 | `sceneText.mjs` 的 `choiceCount` 改用 `CHOICE_OPTION_LIMITS.max`，选项 7/8 能进入翻译工作表 | [sceneText.mjs](Visunovia.Editor/src/localization/sceneText.mjs#L21) |

---

## 3. 主题 / 播放器安全

| 项 | 修复 | 位置 |
| --- | --- | --- |
| SEC-1 主题 token 允许 `url(...)` | 统一 `hasForbiddenCssValue`：拒绝 `url(`、`image-set(`、`@import`、`expression(`、`javascript:`，覆盖大小写/空白/CSS 转义变体；校验与渲染两层都拦；内置 11 个主题包仍全部通过 | [theme.mjs](Visunovia.Core/src/theme.mjs#L154) |
| SEC-5 `extends` 不继承 mode | 沿继承链从子到父取第一个显式 `mode`；派生包不再被 `normalizeThemePack` 强行补 `dark` | [theme.mjs](Visunovia.Core/src/theme.mjs#L261) |
| SEC-2 旧版 `theme.css` 未过滤 | 注入前移除 `@import`、`expression(`、`-moz-binding`、`javascript:`，`url(data:text/html…)` 整张拒绝；保留本地图片/字体 `url(...)` | [theme.ts](Visunovia.Player/src/services/theme.ts#L21) |
| SEC-4 解密媒体残留 `%TEMP%` | 启动时清理超过 24h 的 `visunovia-media-*`（lstat 不跟随链接，失败忽略） | [mediaRangeCache.cjs](apps/player-desktop/lib/mediaRangeCache.cjs#L96)、[player main.cjs](apps/player-desktop/main.cjs#L421) |
| SEC-3 口令在命令行可见 | 新增 `VISUNOVIA_GAME_PASSPHRASE` 首选；`--passphrase` 保留兼容，仅在回退时警告 | [player main.cjs](apps/player-desktop/main.cjs#L41) |

---

## 4. 性能

| 项 | 修复 | 位置 |
| --- | --- | --- |
| PERF-1 保存全量重读 `.lor` | `writeSceneGraph` 改增量更新内存 `scenes`，不再 `readProjectScenes()` 读/解析工程内所有场景 | [backend.cjs](apps/editor-desktop/backend.cjs#L1746)、[:2065](apps/editor-desktop/backend.cjs#L2065) |
| PERF-2 VNScript 每次请求重哈希 bundle | 摘要按「DLL 文件名+size+mtime」签名缓存，签名不变直接复用；`#findBundle` 加 1s 缓存 | [service.cjs](apps/editor-desktop/lib/vnscript/service.cjs#L249) |
| PERF-3 面板同步 deep watch + 整图克隆 | 改为监听 `graphRevision`，一次编辑只广播一次，不再深遍历所有节点 | [usePanelWindowSync.ts](Visunovia.Editor/src/composables/usePanelWindowSync.ts#L150) |
| PERF-5 每次打开文件浏览器起 PowerShell | 驱动器列表缓存 60s，并发请求共享同一个 promise | [backend.cjs](apps/editor-desktop/backend.cjs#L2367) |
| PERF-4 预览打字机 O(n²) | **未完成**：每字符仍会重跑 markdown-it + DOMPurify。彻底修复需要预渲染/分段可见文本，改动面较大，留待后续 | — |

---

## 5. UI / 可访问性 / 跨平台 / i18n

| 项 | 修复 | 位置 |
| --- | --- | --- |
| UI-1 预览弹窗无 Esc/焦点 | 打开聚焦容器、Tab 焦点圈、Esc 关闭（输入等待/录制二级弹窗按优先级处理）、关闭后焦点还原 | [PreviewPopup.vue](Visunovia.Editor/src/components/PreviewPopup.vue) |
| UI-2 检查器 Tab 死锁 | 删除 `@keydown.tab.prevent`，Tab/Shift+Tab 可自然移出 | [InspectorPanel.vue](Visunovia.Editor/src/components/panels/InspectorPanel.vue) |
| UI-3 弹窗快捷键泄漏 | 弹窗统一 `data-modal-overlay` + `role=dialog/aria-modal`，守卫按属性识别；Delete/Backspace 不再删后台节点 | [useShortcuts.ts](Visunovia.Editor/src/composables/useShortcuts.ts)、各弹窗 |
| UI-4 资源选择器不可键盘操作 | `role=listbox/option`、`tabindex=0`、Enter/Space 选择、方向键/Home/End、Esc 关闭、焦点还原 | [ResourcePickerModal.vue](Visunovia.Editor/src/components/modals/ResourcePickerModal.vue) |
| UI-5 菜单不可键盘 + 假快捷键 | 菜单 `menubar/menuitem` + 方向键/Enter/Space/Esc；真正绑定 `Ctrl+O`、`Ctrl+Shift+S`、`F11` | [MenuBar.vue](Visunovia.Editor/src/components/layout/MenuBar.vue)、[useShortcuts.ts](Visunovia.Editor/src/composables/useShortcuts.ts) |
| UI-6 非 Windows 路径失效 | 新增 `utils/paths.ts`（`/` 统一、UNC/POSIX 根、去重斜杠），清除编辑器内硬编码 `\\Assets` 与自定义 join；`toRelativeCharacterPath` 分隔符无关 | [utils/paths.ts](Visunovia.Editor/src/utils/paths.ts)、[fileBrowser.ts](Visunovia.Editor/src/api/fileBrowser.ts) |
| UI-8 菜单中文 i18n key | 9 个 key 改为 `menu.*`，4 个 PO 文件补齐中/英/日/繁中译文 | [MenuBar.vue](Visunovia.Editor/src/components/layout/MenuBar.vue)、`Localizations/*.po` |
| UI-9 新建项目确认硬编码 | 改 `tSync('shortcuts.newProjectConfirm')`，4 个 PO 均补充 | [useShortcuts.ts](Visunovia.Editor/src/composables/useShortcuts.ts) |
| 死代码 | 删除无任何引用的 `FileExplorer.vue`（1384 行）及 `useUIStore` 中的 `showFileExplorer/openFileExplorer/closeFileExplorer` | — |

---

## 6. 工程化 / 文档

| 项 | 修复 | 位置 |
| --- | --- | --- |
| ENG-1 无类型检查/lint 门禁 | Editor 加 `typecheck`，`lint` 改为 `vue-tsc --noEmit`（原 eslint 未安装）；根加 `typecheck`；CI 增加 typecheck step | [Visunovia.Editor/package.json](Visunovia.Editor/package.json)、[package.json](package.json)、[playwright.yml](.github/workflows/playwright.yml) |
| ENG-2 Playwright 配置失真 | 只保留 chromium，新增 `testMatch: **/*.spec.ts`（不再误收集 `node:test`），删除 `example.spec.ts` | [playwright.config.ts](playwright.config.ts) |
| ENG-3 脚手架 demo | 已删除 `tests/example.spec.ts` | — |
| ENG-5 `player:test` 漏文件 | 补 `tests/player-expressions.test.cjs` | [package.json](package.json) |
| ENG-6 README 事实错误 | Electron 45.6.1、ACE→Monaco、产物约 60–70 KiB gzip；目录树补 Core/Shared/播放器构建 | [README.md](README.md) |
| ENG-9 `.slnx` 不完整 | 补 `theme.mjs`/`themePacks.mjs` 与 `Visunovia.Shared` 4 个文件 | [Visunovia.slnx](Visunovia.slnx) |
| CI 假绿 | 新增关键测试文件存在性门禁：缺 `core-structure`/`player-structure`/`player-expressions`/`player-release`/`editor-backend`/`vnscript-release` 时 CI 直接失败 | [playwright.yml](.github/workflows/playwright.yml) |

---

## 7. 仍未完成

| 项 | 原因 | 建议 |
| --- | --- | --- |
| **P0-0 仓库未入库** | 属 git 提交策略，不是代码问题；当前 260+ 未跟踪文件，`Core`/`Shared`/`tests` 大部分不在版本库。新增 CI 门禁会因此在未提交前直接失败（这是有意的） | 由项目所有者决定提交粒度；建议 Core/Shared → tests/scripts/docs → Editor 新增 → 本次修复，分 4 次提交 |
| PERF-4 预览打字机 O(n²) | 需要预渲染/分段截断的渲染器改造，容易影响富文本标记与打字机行为 | 后续单独做：整句只解析一次，按可见字符建索引映射，打字时截取已渲染片段 |
| ENG-4 部分测试是正则断言源码 | 需为快捷键/卸载守卫补真实行为测试；当前 GUI 测试只覆盖了主要路径 | 后续引入组件级测试或在 Playwright 中直接断言保存时序 |
| ENG-8 双锁文件/构建产物入库 | `www_build/index.html` 仍被跟踪，Editor 同时存在未跟踪的 pnpm lock；需 git 操作 | 与 P0-0 一并处理 |
| 巨型文件拆分 | backend.cjs（3000 行）、PreviewPopup（2400+）、InspectorPanel（2300+）仍为单体 | 属于重构，不在 P2 修复范围 |

---

## 8. 回归关注点

1. **选项上限变为 8**：旧场景 >8 个选项会在运行时明确报错、编辑器保留全部数据但禁止保存；请把选项减到 8 以内。
2. **未定义变量**：`如果 拼错变量 == ""` 现在为 false（以前是 true）。这是修正，但可能让以前“碰巧能跑”的条件改变走向。
3. **主题包**：含 `url(...)`/`@import`/`image-set` 的第三方主题会被拒绝；把图片改成本地资产路径或 CSS 变量。
4. **旧主题 CSS**：`@import`/`expression` 会被剥离；依赖外部 CSS 的旧主题需要改为内置。
5. **菜单快捷键**：新增 Ctrl+O / Ctrl+Shift+S / F11；菜单打开时 Esc 只关菜单。
6. **路径**：编辑器内部统一 `/`，Windows 后端仍接受；如遇自定义脚本拼接 `\\` 请改用 `joinProjectPath`。
7. **CI**：在 `tests/` 与 `Visunovia.Core` 提交前，新增的门禁会让 CI 红——这是为了阻止“缺测试也全绿”。
