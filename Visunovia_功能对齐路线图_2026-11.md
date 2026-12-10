# Visunovia 功能对齐路线图（2026-11）

对照对象：Ren'Py 8.x、Naninovel（Unity）、TyranoScript/TyranoBuilder、KiriKiri/KAG、Godot Dialogic、LiveMaker。
评估基准：本仓库当前代码（下表每条都标注了可核实的依据）。

---

## 0. 现状基线

| 能力 | 规模 |
|---|---|
| 节点类型 | 14 种：Start / Dialogue / Choice / Branch / Logic(设置变量·条件·延时) / Random / Jump / Label / End / Event / Input / Resource / CharacterControl / CustomEvent |
| 演出命令 | 21 种：BGM(播放·停止) / MOD(播放·停止·暂停·恢复·定位·音量) / 音效 / 语音 / 换背景 / 显示·隐藏角色 / 镜头震动 / 全屏淡入淡出 / 窗口(创建·关闭·显示·隐藏·移动·缩放·置顶) |
| 播放器功能 | 打字机、自动、跳过、历史（上限 500 条）、6 个存档槽、文字/自动/三档音量/全屏设置、标题·舞台·剧终、主题 CSS/JS、`.po` 本地化、装配体 |
| 差异化优势 | VNPKG 加密容器、headless 过图校验、节点图可视化编辑（Ren'Py 均无对应能力） |

---

## 1. 叙事表达

| ID | 缺口 | 市场做法 | 现状依据 | 优先级 |
|---|---|---|---|---|
| **N-1** | **富文本与注音在游戏中不生效** | Ren'Py `{b}{i}{color}{ruby}`；Naninovel `<b><ruby>` | 编辑器有完整渲染器 `dialogueMarkdown.ts`（`**粗**` `*斜*` `==标记==` `++下划线++` `~~删除~~` `[Ann\|主\|音]` `[Inside\|隐\|提示]` `\n`），但播放器对白是纯文本插值 `StageView.vue:30` → 标记原样显示 | **P0** |
| **N-2** | **无 rollback（回退）** | Ren'Py 核心体验：可回退到上一句、回退到选择点重选 | 只有只读历史列表 `HistoryScreen.vue`，看得到回不去 | **P0** |
| **N-3** | **选项无条件/隐藏/限时** | Ren'Py `menu` + `if` 条件项；计时选项 | `ChoiceNode` 只有 `optionCount` + 选项文本 | **P0** |
| **N-4** | **无持久化变量（persistent）** | Ren'Py `persistent.*`，是画廊/成就/跨周目的基础 | 变量全在存档快照 `GameRuntime.snapshot()` 内，跨周目不共享 | **P0** |
| N-5 | 无 call/return 子程序 | Ren'Py `call ... from ...` + `return` | 只有 Jump/Label，无返回栈 | P1 |
| N-6 | 无 NVL 全屏文字模式 | Ren'Py `nvl`；KiriKiri | 只有 ADV 单行框 | P2 |
| N-7 | 历史里不能重播语音 | 全行业标配 | 历史条目只有 speaker + text | P1 |
| N-8 | 变量无类型/无运算 | Ren'Py Python 表达式 | 只有 setVariable / conditional / delay | P2 |

## 2. 演出表现

| ID | 缺口 | 市场做法 | 现状依据 | 优先级 |
|---|---|---|---|---|
| **V-1** | **不能播放视频** | Ren'Py `Movie`；Naninovel Video Actor | 播放器无任何 `<video>`，OP/ED/过场做不了 | **P0** |
| **V-2** | **立绘无补间动画** | 位移/缩放/淡入淡出/弹跳；Live2D、Spine | `showCharacter` 只瞬切位置，无 tween、无口型、无眨眼 | **P0** |
| V-3 | 转场只有 fade | Ren'Py `with dissolve/wipe/pixellate` | `changeBackground` 只认 `'fade'` 且需 `duration > 0` | P1 |
| V-4 | 音频无 crossfade / loop 点 / ducking | Ren'Py `play music fadein`；语音时压低 BGM | 只有 `stopBgm(fadeSeconds)`，BGM 与语音不联动 | P1 |
| V-5 | 无动画背景 / 视差 | webm 循环背景、多层视差 | 静态图 | P2 |
| V-6 | 无粒子/着色器/后处理 | Naninovel 特效、Ren'Py ATL | 无 | P2 |
| V-7 | 摄像机只有 shake | 推拉、缩放、跟随 | `cameraShake` 单一 | P2 |

## 3. 系统与流程

| ID | 缺口 | 市场做法 | 现状依据 | 优先级 |
|---|---|---|---|---|
| **S-1** | **无自动存档** | Ren'Py 自动存档 + F5 快存 | 播放器全库无 `autosave`/`quickSave` | **P0** |
| **S-2** | **存档无版本号/无迁移** | Ren'Py 存档带版本可迁移 | `saveToSlot` 不写 schema 版本 → 更新游戏后旧档可能崩 | **P0** |
| **S-3** | **无成就/画廊/音乐鉴赏/结局收集** | 商业 VN 标配 | 全缺（依赖 N-4） | **P0** |
| S-4 | 存档无缩略图、只有 6 槽 | Ren'Py 无限页 + 截图 | `SaveLoadScreen.vue:35` 固定 6 槽，摘要只有标题+时间 | P1 |
| S-5 | 跳过不分已读/全部 | Ren'Py skip read / skip all | 单一 toggle | P1 |
| S-6 | 无手柄/触屏/键位重映射 | 移植主机/移动的前提 | 全缺 | P1 |
| S-7 | 无无障碍选项 | Steam 可访问性标签要求 | 无字号缩放、高对比、朗读 | P2 |
| S-8 | 无运行时语言切换 | Ren'Py `config.language` | 有 `.po`，无切换 UI、无字体回退 | P1 |
| S-9 | 玩家态无调试工具 | 跳场景、改变量、状态图 | 无 | P2 |

## 4. 作者工具

| ID | 缺口 | 说明 | 优先级 |
|---|---|---|---|
| **A-1** | **无脚本化写作模式** | Ren'Py `.rpy`/Naninovel script 可连续敲对白；当前纯节点图，几千句对白编辑效率极低 | **P0** |
| **A-2** | **无变量/旗标管理器** | 看不到“变量在哪定义、哪些节点读写”，分支一多必失控 | **P0** |
| **A-3** | **无结构总览/死路检测** | `validateSceneGraph` 只查“缺 EndNode”，无分支树、无不可达节点、无死路告警 | **P0** |
| A-4 | 无翻译工作台 | 只能手改 `.po`，无上下文/长度告警/回填 | P1 |
| A-5 | 无配音台本导出 | 配音外包必需：对白+角色+情绪+时间码 → CSV | P1 |
| A-6 | 编辑器内无资源引用实时校验 | 打包端会扫，写作时看不到“这张图不存在” | P1 |
| A-7 | 节点图无 diff/合并视图 | JSON 适合 git，但无图形 diff | P2 |

## 5. 发行与运营

| ID | 缺口 | 现状依据 | 优先级 |
|---|---|---|---|
| **R-1** | **只出 Windows，且没有安装包** | `apps/player-desktop/electron-builder.json` 的 `win.target` 只有 `"dir"`；无 mac/linux/Android/iOS/Web | **P0** |
| **R-2** | **无签名/公证/自动更新** | 无；用户每次手动换文件夹 | **P0** |
| R-3 | 无 Steamworks 集成 | 成就/云存档/overlay/创意工坊全无 | P1 |
| R-4 | 无补丁包/热更新 | 内容更新只能整包重发 | P2 |
| R-5 | 无商店素材导出 | 截图、胶囊图、多语言文案 | P2 |

## 6. 属于定位取舍、不算缺陷

- **节点图 vs 脚本语言**：Ren'Py/Naninovel 代码优先，Visunovia 图形优先——这是产品选择。但**应补一个“对白流”文本视图**（A-1，不是全功能脚本语言），否则长篇写作会非常吃力。
- **`'unsafe-eval'` / 装配体**：这是“允许游戏逻辑编程”的代价，不是功能缺失。
- **加密容器 + headless 校验**：Ren'Py 无对应能力，应作为差异化卖点强调。

---

# P0 实施计划

排序原则：**玩家体验刚需** × **现有架构易接** × **可自动化验证**。

| 顺序 | ID | 交付物 | 验收标准 |
|---|---|---|---|
| 1 | N-1 | 播放器富文本渲染器（与编辑器同一套标记语义）+ 打字机按可见字符推进 | 用例覆盖 8 类标记、转义、`visibleLimit` 截断；播放器对白显示为富文本而非裸标记 |
| 2 | N-3 | `ChoiceNode` 增加 `condition` / `hiddenWhenTaken` / `timeout`，播放器支持倒计时与自动选中 | 用例：条件不满足的选项不出现；超时按默认项推进；无超时不回归 |
| 3 | S-2 | 存档写入 `schemaVersion` + 加载时迁移/拒绝 | 用例：旧档（无版本）可读；未来版本档被明确拒绝而不是崩 |
| 4 | S-1 | 进入新场景/关键节点自动存档到独立槽位 | 用例：自动存档写入后 `listSaves` 可见；手动存档不被覆盖 |
| 5 | N-4 | `GameRuntime.persistent`：跨周目、跨存档共享的键值 | 用例：新周目能读到上一周目写入的 persistent 值 |
| 6 | N-2 | rollback：基于 `snapshot()` 的回退栈 | 用例：回退一句恢复文本与变量；回退到选择点可重选 |
| 7 | V-2 | 立绘补间（位移/缩放/透明度） | 用例：`showCharacter` 带 `transition` 时输出过渡样式类 |
| 8 | V-1 | 视频事件 + 播放器视频层 | 用例：`EventType.PlayMovie` 映射到播放器 `playMovie` |
| 9 | A-2/A-3 | 变量管理器 + 场景结构检查（不可达/死路/悬空引用） | 用例：构造含死路/不可达节点的图，检查器报出对应条目 |
| 10 | R-1/R-2 | `electron-builder` 增加 `nsis`/`portable`/`dmg`/`AppImage` 目标 | 配置可被 electron-builder 解析（`--dir` 构建通过） |

## 实施状态（2026-11 已完成）

10 项全部落地，`node --test tests/*.test.cjs` 161 个用例全绿；两个应用 `vue-tsc --noEmit` 与 `npm run build` 均通过。

| ID | 实施位置 | 验证 |
|---|---|---|
| N-1 | `Visunovia.Player/src/utils/richText.mjs`（+`.d.mts`）；`StageView.vue` / `HistoryScreen.vue` 走 `v-html`；`client.ts` 打字机按可见字符计数 | `tests/player-richtext.test.cjs`（9 例） |
| N-3 | `Visunovia.Core/src/runtime.mjs` 的 `ChoiceNode`（逐项条件、`hideUnavailable`、`timeoutSeconds`/`defaultOption`）；`ChoicesOverlay.vue` 倒计时与置灰 | `tests/player-engine.test.cjs`（6 例） |
| S-2 | `apps/player-desktop/lib/contentServer.cjs`：`SAVE_SCHEMA_VERSION=2`、`migrateSaveRecord`、未来版本 409 明确报错 | `tests/player-save-version.test.cjs`（7 例） |
| S-1 | 同上 + `client.ts`：`AUTOSAVE_SLOT='auto'`、`runScene` 进入即写、`SaveLoadScreen.vue` 只读回执 | 同上 |
| N-4 | `Visunovia.Core/src/runtime.mjs`：`persistent` / `setPersistent` / `scope()`（本地变量优先）；`contentServer.cjs` 的 `PersistentStore` 与 `/api/player/persistent`；编辑器 `LogicType.SetPersistent`；程序集 API `getPersistent`/`setPersistent` | `tests/player-persistent.test.cjs`（7 例） |
| N-2 | `client.ts` 的 `rollbackStack` / `rollback()` / `resumeFromSnapshot()`；`StageView` 的「回退」按钮与滚轮上滚、`PageUp` | `tests/player-rollback.test.cjs`（5 例） |
| V-2 | `showCharacter` 增加 `transition`/`duration`；`StageView` 的 `vn-char-anim-*` 与 `--vn-char-duration` 过渡 | `tests/player-engine.test.cjs`（透传用例） |
| V-1 | `EventType.PlayMovie`/`StopMovie`；`client.ts` 的 `playMovie`/`finishMovie`；`StageView` 的 `.vn-movie` 层（可点击跳过、`loop` 不阻塞） | `tests/player-engine.test.cjs`（透传用例） |
| A-2/A-3 | `Visunovia.Editor/src/graph/sceneLint.mjs`（+`.d.mts`）：入口/不可达/断头/悬空连接/EndNode 之后死连线/缺分支/标签缺失重名/跨场景悬空/角色缺失 + 变量清单（读未写、写未读）；UI 入口「场景管理 → 项目检查」 | `tests/editor-scene-lint.test.cjs`（17 例） |
| R-1 | `apps/player-desktop/electron-builder.json`：win `nsis`+`portable`、mac `dmg`、linux `AppImage`+`deb`；`package.json` 增加 `player:desktop:dist(:local)` | `electron-builder --dir` 构建通过（exit 0） |

已知边界（本轮未做，故未声称支持）：

- 立绘补间是**进入动画**（换立绘/换位置时播放），不是「旧图淡出新图」的交叉淡化。
- 视频文件复用 `Backgrounds` 目录（该目录已支持 `.mp4/.webm`），未新增 `Movies` 目录。
- 场景检查现在会读磁盘：把场景里引用的图片/音乐/音效/语音/视频与项目 `Assets/` 下的实际文件比对，报 `missing-asset`（清单为空时不判断，避免没打开项目时刷警告）；仍未覆盖的是选择项文案的翻译缺失。

## 补充实施：剧本脚本层（VNS）

对应 A-1「对白流文本视图」的另一种解法：不把节点图渲染成文本，而是给作者一条**独立的文本创作路径**，再编译成同一套节点词汇。

| 能力 | 实现位置 | 验证 |
|---|---|---|
| 语言与解析（25 条命令、台词/表情、选择块、条件块、标记跳转、诊断码） | `Visunovia.Editor/src/script/vnsLanguage.mjs`（+`.d.mts`） | `tests/editor-vns.test.cjs` |
| 编译成蓝图同构节点图（BranchNode 汇合、选项 1-based 端口、立绘槽位、EndNode 收尾） | `src/script/vnsCompile.mjs`（+`.d.mts`） | 同上 |
| 上下文补全（命令/角色/标记/变量/运算符/资源/位置/转场/表情）+ 片段 | `src/script/vnsComplete.mjs`（+`.d.mts`） | 同上 |
| Monaco 集成（Monarch 高亮、深色主题、补全与悬停、诊断波浪线） | `src/script/vnsMonaco.ts` | `vue-tsc --noEmit` |
| 编辑器面板（文件列表、保存、试跑、导出为场景、问题列表跳转、Ctrl+S / Ctrl+Enter） | `src/components/panels/ScriptEditorPanel.vue` + `panelRegistry`（底部「剧本」页）+ 菜单「视图 → 剧本」 | `npm run build` |
| 场景 → 脚本（反编译：分支汇合、选项目标、立绘槽位还原、无法表达的结构降级成注释） | `src/script/vnsDecompile.mjs`（+`.d.mts`） | `tests/editor-vns-decompile.test.cjs`（11 例） |
| 脚本 → 场景 → 脚本 往返一致性（落盘后再读回，行为不变） | 上述模块 + 场景存储 | `tests/editor-script-api.test.cjs`「往返」用例 |
| 剧本面板成熟化：每个脚本独立内存缓冲（切换不丢未保存改动）、从场景导入、删除二次确认 | `src/components/panels/ScriptEditorPanel.vue` | `vue-tsc --noEmit` / `npm run build` |
| 资源存在性检查：场景引用的图片/音乐/音效/语音/视频与 `Assets/` 实际文件比对，报 `missing-asset` | `src/graph/sceneLint.mjs`（+`.d.mts`）、`ProjectCheckModal.vue` | `tests/editor-scene-lint.test.cjs`（新增 4 例） |
| 场景管理补充「复制场景」：读源场景图 → 新 id 另存（分支章节复用的常规操作） | `SceneManagerModal.vue` | `tests/editor-script-api.test.cjs`（复制用例） |
| 立绘表情差分：台词 角色(表情) → 引擎写槽位 → 播放器按「显式映射 / 文件名约定 / 首张」换立绘；角色表可编辑表情并一键按文件名补全；编译期报 `unknown-expression` | `Visunovia.Core/src/runtime.mjs`（`resolveCharacterSprite` + DialogueNode）、`runtime/characters.ts`、`useCharacterStore.ts`、`CharacterManagerModal.vue`、`vnsCompile.mjs`、Inspector/DialogueNode | `tests/player-expressions.test.cjs`（8 例）+ `tests/editor-vns.test.cjs`（3 例） |
| 剧本本地化：台词/选项 → 文本键 → CSV 工作表 → 合并进 `Locales/<lang>.po`（引擎 `textKey` 链路打通） | `src/localization/sceneText.mjs`（+`.d.mts`）、`LocalizationModal.vue`、`localizationApi.saveTranslations` | `tests/editor-scene-text.test.cjs`（11 例，含写 PO → 播放器解析 → 引擎显示译文的闭环） |
| 脚本文件 API（`/scripts` CRUD，收敛在 `Assets/Scripts/*.vns`，1 MB 上限） | `apps/editor-desktop/backend.cjs` | `tests/editor-script-api.test.cjs` |
| 语言参考文档 | `docs/剧本脚本语言.md` | — |

**脚本与蓝图互不干扰**的落地方式（代码约束，不是口头承诺）：

- 脚本只存在于 `Assets/Scripts/*.vns`；后端脚本接口只碰这些文件，`resolveScriptPathForProject` 把路径收敛在该目录内并强制 `.vns` 后缀。
- 脚本面板不读写 `state.sceneGraphs`，不加载/不自动保存当前蓝图；编译产物只在内存里，节点 id 带 `vns-` 前缀。
- 「试跑」用编辑器与播放器**同一份** `SceneRunner` 执行（`@core` 别名直接引用 `Visunovia.Core`），不引入第二套解释器。
- 「导出为场景」只能新建：`createScene` 遇到同名场景返回 409，不会覆盖任何已有蓝图；导出的单向性已写进文档。
- 测试里显式断言「保存脚本不会向 `sceneGraphs` 写入任何东西」。

## 不做（本轮明确排除）

- **S-3 成就/画廊/音乐鉴赏**：依赖 N-4 的持久化层与美术资源位，属产品功能设计，需先定 UI 与数据模型。
- **A-1 对白流文本视图**：等于新增一套“文本↔节点图”双向映射，工作量大，需要单独排期。
- **R-2 代码签名/公证**：需要证书与 CI，属运维事项。

---

## 附：变更记录

- 2026-11：初版（基于 `Visunovia_修复报告_2026-11.md` 之后的代码状态）。
- 2026-11：P0 十项全部实施完成，补「实施状态」表与三条已知边界；验证方式为 `node --test tests/*.test.cjs`（161 例）、两个应用的 `vue-tsc --noEmit`、`npm run build`、以及播放器 `electron-builder --dir` 打包。
- 2026-11：新增剧本脚本层（VNS）：语言/编译器/补全/面板/后端脚本接口 + `docs/剧本脚本语言.md`；随后补上反方向「场景 → 脚本」与往返一致性校验，剧本面板支持每个脚本独立缓冲、从场景导入、删除二次确认；补充场景资源存在性检查与剧本本地化工作流（`docs/剧本本地化.md`）；补齐立绘表情差分（`docs/立绘表情差分.md`），引擎迁到 `Visunovia.Core` 后编辑器/播放器共用一份 `resolveCharacterSprite`。测试增至 254 例，编辑器 `vue-tsc --noEmit` 与两个应用 `npm run build` 均通过。
