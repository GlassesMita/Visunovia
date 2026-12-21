# Visunovia Player 架构

> 适用版本：`Visunovia.Player@1.0.0` + `apps/player-desktop`（Electron 43）
> 结构守卫：`tests/player-structure.test.cjs`（随 `npm run player:test` 执行）

## 1. 技术栈结论

播放器**完全运行在 Electron 上**：主进程负责窗口、内容服务器与游戏包解密，渲染进程是
Vue 3 + TypeScript 的分层前端。仓库内不存在 Tauri、Rust 或 Cargo 产物，也不需要
WebView2 / WRY 之类的中间层——因此"迁移到 Electron"不是待办，而是既有事实；本文要固化的是
**前端内部的结构**。

```
Electron 宿主（Node 能力，可信）              渲染进程（沙箱，不可信）
┌──────────────────────────────┐             ┌──────────────────────────────┐
│ main.cjs                     │             │ Visunovia.Player/src         │
│  ├ lib/source.cjs  项目/包源  │  HTTP/IPC  │  ├ core/     宿主与 HTTP 适配  │
│  ├ lib/vnpkg.cjs   加密容器   │ ─────────▶ │  ├ state/    响应式状态        │
│  ├ lib/contentServer.cjs     │  127.0.0.1 │  ├ services/ 能力服务          │
│  │   静态资源 + /api/player/* │             │  ├ runtime/  剧情编排（门面）  │
│  └ lib/headlessWorker.cjs    │             │  └ components/ 视图            │
│  （无头模式直接加载 @core）    │             │        │                       │
└──────────────────────────────┘             └────────┼───────────────────────┘
                                                     ▼
                                      Visunovia.Core/src（共享核心，零依赖）
```

## 2. 前端分层

| 目录 | 职责 | 允许依赖 | 典型内容 |
| --- | --- | --- | --- |
| `@core`（仓库根 `Visunovia.Core`） | 纯场景图解释器：节点执行、条件求值、快照/恢复；编辑器与播放器共用 | 无（纯 ESM） | `schema.mjs`、`expression.mjs`、`graph.mjs`、`runtime.mjs` |
| `core/` | 平台适配：HTTP 契约、资源 URL、Electron 桥、localStorage | `core/` | `api.ts`、`assets.ts`、`host.ts`、`storage.ts` |
| `state/` | 响应式状态，只有数据没有副作用 | `state/`、`core/` | `gameState.ts`（`game` 单例 + 类型） |
| `services/` | 有副作用的能力，不认识剧情 | `services/`、`state/`、`core/` | 音频、存读档、持久化、主题、程序集、提示条 |
| `runtime/` | 剧情编排：把引擎驱动起来，落地事件、对话、选项、回退 | 以上全部 + `@core` | `gameSession.ts`、`dialogueBox.ts`、`eventFx.ts`… |
| `components/` | 视图：只读 `game`、只调 `gameClient` | `components/`、`runtime/`、`state/`、`core/` | 舞台、标题、存读档、设置… |
| `utils/` | 无状态纯函数 | `utils/` | 富文本标记解析 |

依赖方向是**单向**的：`components → runtime → services → state → core`，共享核心 `@core`
独立在最底层。`@core` 只允许 `runtime/` 直接引用，视图层不得绕过门面；
反向引用（例如 service 调 runtime、component 直接调 service）会被结构测试直接拒绝。

## 3. 剧情执行时序

```
App.onMounted → gameSession.boot()
    ├ playerApi.manifest()                      清单
    ├ new GameRuntime({ manifest })             引擎运行时
    ├ playerApi.persistent()                    N-4 跨档持久值
    ├ AssemblyHost.loadAll() / onBoot()         自定义程序集
    └ PlayerInterface.json 或旧版 UI/Theme      作者界面
  → game.screen = 'title'

点击开始 → startGame() → runScene(entryScene)
    ├ loadGraph(sceneId)                        场景图（缓存）
    ├ createSceneRunner({ graph, runtime, driver })
    ├ autosave()                                S-1 场景切换自动存档（后台）
    ├ assemblies.onSceneStart(sceneId)
    └ runner.run({ startNodeId })

runScene 的 driver（唯一把引擎事件接到 UI 的地方）
    showDialogue        → 压回退点 → 播语音 → DialogueBox.show()（打字机 + 等待推进）
    showChoices         → ChoiceGate.request()（限时倒计时）
    waitInput           → 复用推进槽位，超时或点击继续
    applyEvent          → EventFx.apply()（音频/背景/立绘/淡入淡出/视频/窗口）
    runCustomScript     → AssemblyHost.runSceneScript()
    delay / preload / log

terminal → jumpScene / returnToMenu / endScene / end_game
```

## 4. 关键不变量

| 编号 | 语义 | 实现位置 |
| --- | --- | --- |
| ENG-3 | 场景跳转成环或超过 64 层立即失败，不无限递归 | `gameSession.runScene` |
| ENG-4 | 存档记录「下一句」的续跑点，读档不重放当前台词 | `gameSession.writeSaveToSlot` |
| ENG-5 | 存档节点已消失时从场景开头继续并提示 | `gameSession.resumeFromSnapshot` |
| ENG-6 | 跳过模式先补完打字机再推进 | `dialogueBox.show` / `gameSession.toggleSkip` |
| ENG-7 | 打字机结束时为自动模式重排计时器 | `dialogueBox.finishTypewriter` |
| ENG-9 | 进入新场景先清掉残留遮罩与震动，避免永久黑屏 | `gameSession.runScene` |
| N-1 | 打字机按**可见字符**推进（富文本标记不占位） | `dialogueBox` + `utils/richText` |
| N-2 | 回退 = 快照 + 重跑，变量/立绘/背景一起回滚，栈上限 100 | `rollbackLog` |
| N-3 | 限时选项超时走默认项，默认项不可用退到首个可用项 | `choiceGate` |
| N-4 | 持久值内存即时生效、200ms 去抖落盘、退出前 flush | `persistence` + `gameSession` |
| S-1 | 自动存档独立 `auto` 槽位，永不覆盖手动档 | `services/saves` + `contentServer` |
| S-2 | 存档带 `schemaVersion`，未来版本明确拒绝并提示 | `contentServer.SaveStore` |

## 5. 扩展点

- **新增事件子类型**：在 `runtime/eventFx.ts` 的 `switch` 增加分支，并同步编辑器
  `nodeRegistry`；效果必须可 `await`，保持"播完再继续"的语义。
- **新增服务**：在 `services/` 建类，只依赖 `core/` 与 `state/`；由 `gameSession` 注入，
  不要从组件直接引用。
- **新增存档字段**：只改 `contentServer.SaveStore` 的 `schemaVersion` 与迁移逻辑，
  前端 `SaveService` 不做格式判断。
- **自定义 UI**可在编辑器的「视图 → Player 界面编辑器」中调整。保存后，项目根目录的
  `PlayerInterface.json` 会随桌面或网页游戏发布。首次保存会启用新界面，项目原有的
  `UI/Theme` 文件会保留。没有该文件的项目继续使用旧版主题加载机制。
- **自定义程序集**：`Assemblies/<id>/assembly.json` + JS 入口，经 `AssemblyHost` 沙箱加载。

### Player 界面源码

「可视化」标签可以拖动控件、修改尺寸和外观，也可以复制控件的 CSS 选择器。几何数值以控件的定位容器为基准。
源码中的 CSS 可以使用过渡、关键帧、响应式条件和自定义属性。用 `:scope` 选中 Player 根元素，
自定义属性用 `--vn-ui-` 前缀，关键帧用 `vn-ui-` 前缀。导入、字体文件和可发出资源请求的声明会被过滤。

```css
:scope.vn-design-night [data-vn-element="dialogue"] {
  box-shadow: 0 8px 34px rgb(2 6 23 / 65%);
  transition: background 180ms ease;
}
```

JavaScript 会在界面状态发生变化时重新运行。脚本可以读取 `state.screen`、`state.overlay` 及
`hasChoices`、`inputPending`、`typing`、`uiHidden`、`auto`、`skip` 等布尔值，
并通过两个方法提交界面效果。样式补丁使用和属性检查器相同的字段，`opacity` 的单位为百分比。

```js
if (state.screen === 'stage') {
  visunoviaUI.setClass('night');
  visunoviaUI.setStyles('dialogue', {
    background: '#18243b',
    borderRadius: 18,
    opacity: 96
  });
}
```

脚本运行在独立的 Worker 中，由不透明来源的沙箱页面创建。页面限制外部资源和网络连接，
播放器只接收经校验的界面类名和样式属性。单次运行超时会终止 Worker。

### 旧版主题

未启用 `PlayerInterface.json` 的项目仍读取 `UI/Theme/theme.css`。同目录下的 `dialogue.js` 在启动时通过同一沙箱运行一次。
`visunoviaUI.setThemeClass()` 和 `visunovia.setThemeClass()` 支持以空格分隔的类名，旧 CSS 选择器可以继续使用。
`visunovia.game` 提供只读的启动快照，包括画面、语言、显示状态、作品标题和版本。
`visunovia.startGame()`、`visunovia.returnToTitle()` 及 `visunovia.client` 上的同名方法提交一次启动操作，舞台预览只应用类名。

旧版 `index.html` 可自定义标题页，支持静态布局、常用属性、安全样式和项目内的位图。可用 `data-vn-action` 为按钮声明 Player 操作。
没有声明开始按钮时会显示默认入口。进入剧情后使用内置对话与选项界面，并继续应用旧主题 CSS 和类名。
常见的单次旧版调用可以识别为同样的声明式操作。需要直接访问 DOM、可变游戏对象或其他客户端方法的脚本需要改写。

```html
<button data-vn-action="startGame">开始</button>
<button data-vn-action="load">读档</button>
<button data-vn-action="prefs">设置</button>
```

## 6. 打包契约

播放器产物 `dist-player-desktop/win-unpacked/` 的结构与代码里的路径假设必须一致：

| 资源 | 来源 | 代码中的使用点 |
| --- | --- | --- |
| `resources/app.asar/{main,preload}.cjs + lib/` | `apps/player-desktop` | 主进程 |
| `resources/www_player_build/` | 前端构建输出 | `contentServer.cjs` 的静态根 |
| `resources/core/` | `Visunovia.Core/src` | `--selftest` / `--headless-run`（`main.cjs` 的 `packedEngine`） |
| `resources/editor-desktop/lib/plugins/` | `apps/editor-desktop/lib/plugins` 中列入打包清单的模块 | `lib/vnpkg.cjs` 在打包和加载时使用的扫描器 |
| `resources/editor-desktop/lib/vnscript/host.cjs` | 编辑器与播放器共享的宿主接口 | VNScript 加载 |
| `resources/LICENSE-PLAYER.txt` | 仓库根 `LICENSE-PLAYER` | Core、Player 及共享运行时的 BSD-3-Clause 声明 |
| `resources/LICENSE-VUE.txt` | `Visunovia.Player/LICENSE-VUE.txt` | Vue 的 MIT 声明 |

同样的两份许可随 Web 前端模板生成，导出后位于 Web 根目录或移动工程的 `www/`。桌面游戏将它们保留在资源目录，独立于游戏包。外部模板已有的不同声明会另存为 `*.template.txt`。

> `editor-desktop/lib/plugins` 这一项容易漏：开发态能直接 require 到仓库里的文件，
> 打包后却落在 asar 之外，症状是 `--selftest` 直接抛 `Cannot find module`。

## 7. 验证清单

### 作品路线、动画和存档迁移

发行版可用 `--headless-run 游戏.vnpkg --routes routes.json` 指定可复现的路线。路线按指定顺序选择选项序号，保持跨场景状态。示例路线文件如下。

```json
{"routes":[{"id":"main","seed":7,"choices":[1],"expect":{"terminal":"endGame"}}]}
```

蓝图的「调用标签」通过普通输出端口连接返回后的步骤。「返回调用点」回到该步骤，调用栈会随存档恢复。发行时如需迁移已删除的节点，可在项目的 `manifest.json` 中配置 `saveAliases`，以场景 ID 分组，将旧节点 ID 映射到当前节点 ID。

「角色动画」支持同一角色的连续步骤和多个角色的并行轨道。可直接填写节点的轨道 JSON，或在 `Settings/Player/animations.json` 以预设名保存轨道，再由多个节点引用。每步可以设置 `durationMs`、`easing`、`x`、`y`、`scale`、`rotation` 或 `opacity`。

```json
{"entrance":[{"characterId":"Mika","steps":[{"x":-60,"durationMs":0},{"x":0,"durationMs":500,"easing":"ease-out"}]}]}
```

```bash
npm --prefix Visunovia.Player run build      # Vite 构建
cd Visunovia.Player && npx vue-tsc --noEmit  # 类型检查（含 .vue）
npm run player:test                          # 容器 / 引擎 / 富文本 / 存档 / 回退 / 结构守卫
npx playwright test tests/player-electron.spec.ts --project=chromium   # GUI 全流程 E2E（开发态）
npm run player:desktop:pack:local            # 打包播放器
npm run player:verify:packed                 # 对构建产物跑 selftest + headless 过图
VISUNOVIA_PACKED_PLAYER=<exe> npx playwright test tests/player-electron.spec.ts --project=chromium
```

> 注意：在某些 shell 里可能残留 `ELECTRON_RUN_AS_NODE=1`，它会让 `electron.exe` 以 Node 模式启动，
> 表现为 Electron 直接退出或 Playwright 报 `bad option: --remote-debugging-port`。
> 跑 E2E / 打包前确认该变量未设置。

## 8. 旧结构 → 新结构对照

| 旧位置 | 新位置 |
| --- | --- |
| `game/client.ts`（1002 行，`GameClient`） | `runtime/gameSession.ts` + `dialogueBox` / `choiceGate` / `rollbackLog` / `eventFx` / `characters` |
| `game/client.ts` 音频段 | `services/audio.ts` |
| `game/client.ts` 存档段 | `services/saves.ts` |
| `game/client.ts` 持久化段 | `services/persistence.ts` |
| `game/client.ts` 主题段 | `services/theme.ts` |
| `game/client.ts` 提示条段 | `services/notice.ts` |
| `game/api.ts` | `core/api.ts`（`assetUrl` 独立到 `core/assets.ts`） |
| `game/assemblies.ts` | `services/assemblies.ts` |
| `game/client.ts` 内的 `game` 响应式对象 | `state/gameState.ts` |
| `window.visunoviaPlayer` 直接调用 | `core/host.ts`（`playerHost`） |

`Visunovia.Core/src/index.mjs` 的路径是**契约**：单元测试、`apps/player-desktop/main.cjs`
的 `--selftest`/`--headless-run`、无头 worker 与打包脚本都按这个路径取引擎。
Core 只由编辑器/播放器共同引用，任何一侧都不得再复制一份解释器；
结构守卫见 `tests/core-structure.test.cjs`。
