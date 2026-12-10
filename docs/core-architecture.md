# 核心层架构（Visunovia.Core）

> 对照：Unity 的 `UnityEngine` / `UnityEditor` / `UnityPlayer`
> 守卫：`tests/core-structure.test.cjs`、`tests/player-structure.test.cjs`

## 1. 三层划分

```
┌──────────────────────────────┐        ┌──────────────────────────────┐
│ Visunovia.Editor             │        │ Visunovia.Player             │
│ （作者态，UnityEditor 定位）  │        │ （玩家态，UnityPlayer 定位）  │
│                              │        │                              │
│ Baklava 节点图 / 项目管理     │        │ Vue 舞台 / 音频 / 存读档      │
│ 预览 / 检查器 / VNS 编译器    │        │ 主题 / 程序集 / 玩家 UI       │
└──────────────┬───────────────┘        └──────────────┬───────────────┘
               │        @core（唯一共享入口）           │
               └──────────────────┬────────────────────┘
                                  ▼
                 ┌──────────────────────────────────┐
                 │ Visunovia.Core                   │
                 │ （纯 ESM，零依赖，UnityEngine 定位）│
                 │                                  │
                 │ schema     节点/端口/上限          │
                 │ expression 条件表达式              │
                 │ graph      规范化/静态校验         │
                 │ runtime    GameRuntime/SceneRunner │
                 └──────────────────────────────────┘
```

**硬约束**

1. Editor 不得 import Player 的源码，Player 不得 import Editor 的源码。
2. 两边只通过 `@core`（Vite/TS 别名）或 `Visunovia.Core/src/index.mjs`（Node/测试）引用核心。
3. Core 不得 import Vue、DOM、Electron、Node API、第三方包。
4. Core 不认识 UI；画面/音频/窗口效果由调用方传 `driver`。
5. 播放器打包只复制 `Visunovia.Core/src` 到 `resources/core`，不复制编辑器。

## 2. 为什么不是「编辑器复制一份、播放器复制一份」

旧结构里 Player 有 `src/engine/engine-core.mjs`，Editor 通过 `@player` 别名反向引用它。
这带来三个问题，和 Unity 早期「编辑器与 Player 行为漂移」是同一类问题：

- **依赖方向倒置**：编辑器为了试跑/检查要依赖播放器；播放器不能独立裁剪。
- **双实现漂移**：编辑器预览、场景检查器、VNS 编译器各自维护一份端口/条件知识。
- **打包边界模糊**：Playwright/无头/打包脚本按 Player 路径取引擎，重构时容易漏。

抽成 Core 后，Editor 和 Player 是平级的消费者，符合 Unity 的「运行时 DLL 被两边共同引用」。

## 3. 各模块职责

| 模块 | 内容 | 典型消费者 |
| --- | --- | --- |
| `schema.mjs` | `NODE_TYPE`、`EXEC_PORT`、选项/随机上限、`expectedOutputPorts`、`readLabelName` | Baklava 节点、sceneLint、VNS 编译器、SceneRunner |
| `expression.mjs` | 手写递归下降求值器（无 `eval`）、`compareValues`、变量名提取 | BranchNode、Choice 条件、sceneLint |
| `graph.mjs` | 兼容 `connections`/`edges`、端点方言、类型拼写；去重、建邻接表、标签表；`validateSceneGraph` | 播放器加载、编辑器预览、selftest |
| `runtime.mjs` | `GameRuntime`（变量/持久值/历史/角色槽位/快照）、`SceneRunner`（执行流 + driver） | 播放器 `gameSession`、编辑器剧本「试跑」、无头过图 |

## 4. 编辑器侧保留什么

以下逻辑**不应该**下沉到 Core，因为它们是作者态或宿主态：

- `Visunovia.Editor/src/baklava-nodes/*`：Baklava 节点类、端口 UI、颜色。
- `Visunovia.Editor/src/stores/*`：Pinia 编辑状态、撤销/重做。
- `Visunovia.Editor/src/graph/sceneLint.mjs`：作者体验检查（不可达、缺分支、资源缺失）；
  它复用 Core 的端口/表达式/标签读取，但检查项本身属于编辑器。
- `Visunovia.Editor/src/script/*`：VNS 语言、编译器、反编译器；它们编译到 Core 的节点词汇。
- 新工程的默认场景和后续新建场景都由 `Scripts/Main/<id>.lor` 保存。节点、连线、位置和场景设置供蓝图及播放器读取，关联剧本的原文在 `vns.source`。旧工程仍可读取已有的 `.scenegraph.json`。
- 编辑器和打包器从 `Scripts/Main` 枚举场景。`Project.tlor` 保存项目元数据和 `entryScene`。
- 项目面板默认隐藏 `.prev` 和带时间戳的恢复副本，可通过「显示恢复副本」查看。新工程预建 `Locales/`，`Locales/Engine/` 可在需要时通过文件浏览器建立。
- `Visunovia.Editor/src/runtime/core.ts`：预览本地化与「Core 图 → 预览 nextNodeUuids」适配。

### 4.1 编辑器外壳的停靠模型

停靠槽由 `src/stores/useUIStore.ts` + `src/config/panelRegistry.ts` 数据驱动，`AppLayout.vue` 只负责渲染：

| 槽位 | 内容 | 说明 |
| --- | --- | --- |
| `left` | 层级 | 可拖宽、可折叠 |
| `center` | 蓝图 / 剧本 / VNScript | **文档区**，标签页切换 |
| `right` | 属性 | 检查器这类窄面板 |
| `bottom` | 项目 / 控制台 | 默认展开「项目」，可调整高度或折叠 |

`center` 与其它槽位的区别：没有折叠概念，`togglePanel()` 只做激活；内容用 `v-show` 常驻，切走再切回不重建实例（Baklava 实例和 Monaco 撤销栈都得保住）。需要整块画布的编辑器（VNScript 代码页）注册到这里，而不是挤进 `right`。

节点库（`.baklava-node-palette`）是画布上的浮层，位置从顶部快捷操作栏下方开始——BaklavaJS 的 `.baklava-toolbar` 是绝对定位、通栏 42px，两者同 z-index，早期的 `top: 8px` 正好把撤销/重做那排按钮压在下面。

播放器侧保留：Vue 组件、音频、存档实现、主题、程序集沙箱、Electron 桥。

## 5. 使用方式

编辑器/播放器（Vite + TS）：

```ts
import { normalizeSceneGraph, GameRuntime, SceneRunner } from '@core'
```

Node 测试 / Electron 主进程：

```js
const core = require('../Visunovia.Core/src/index.mjs')
// 或
const core = await import(pathToFileURL(enginePath).href)
```

打包后的 Player：

```
resources/
├── core/index.mjs …
└── www_player_build/…
```

## 6. 新增节点类型的流程

1. 在 `Visunovia.Core/src/schema.mjs` 的 `NODE_TYPE` 增加规范名；
   若是多出口节点，同时加入 `MULTI_EXIT_TYPES` 并实现 `expectedOutputPorts`。
2. 在 `Visunovia.Core/src/runtime.mjs` 的 `dispatchNode` 增加执行语义
   （需要呈现时通过 `driver` 暴露，不要直接碰 DOM）。
3. 在编辑器 `components/baklava-nodes/` 增加作者 UI，并注册到 `nodeRegistry.ts`。
4. 若涉及新端口/字段，更新 `vnsCompile`/`vnsDecompile` 与文档。
5. 跑 `npm run core:test`、`npm run player:test`、编辑器相关 `node --test tests/editor-*.test.cjs`。
