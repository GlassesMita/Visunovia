# Visunovia.Core

编辑器（`Visunovia.Editor`）与播放器（`Visunovia.Player`）共用的运行时核心。

## 为什么单独抽出来

参照 Unity 的三层划分：

| Unity | Visunovia | 职责 |
| --- | --- | --- |
| `UnityEngine.dll` | `Visunovia.Core` | 场景图词汇、条件表达式、图规范化、解释器、运行时状态 |
| `UnityEditor.dll` | `Visunovia.Editor` | 节点图编辑、资产/项目管理、预览、检查器、VNS 编译器 |
| `UnityPlayer` | `Visunovia.Player` | 窗口、渲染、音频、存读档、玩家 UI |

关键约束：**Editor 不引用 Player，Player 不引用 Editor，两者只引用 Core。**
播放器打包时只带 `Visunovia.Core/src` 与 `www_player_build`，不会带入编辑器代码。

## 目录

```
src/
├── schema.mjs      # 节点类型、执行端口、数量上限（唯一词汇表）
├── expression.mjs  # 条件表达式求值（无 eval）
├── graph.mjs       # 场景图规范化 / 静态校验
├── runtime.mjs     # GameRuntime / SceneRunner / 角色控制
├── index.mjs       # 公共入口
└── index.d.mts     # TypeScript 声明
```

## 使用

编辑器与播放器都通过 Vite/TS 别名 `@core` 引用：

```ts
import { normalizeSceneGraph, GameRuntime, SceneRunner } from '@core'
```

被 Node 测试或 Electron 主进程直接加载时使用文件路径：

```js
const core = require('../Visunovia.Core/src/index.mjs')
```

## 边界

- 不依赖 Vue、DOM、Electron、Node API 或任何第三方包。
- 只认识节点图与纯数据；画面/音频/窗口效果由调用方通过 `driver` 注入。
- 编辑器专属逻辑（Baklava、Pinia、资产管线、预览 DOM）不得下沉到这里；
  播放器专属逻辑（渲染、音频、存档实现）也不得下沉到这里。
