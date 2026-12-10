# 项目级 Editor 扩展

Visunovia 采用与 Unity 相同的目录约定：项目根目录下的 `Editor/` 只属于编辑器运行时（EditorRuntime）。放在这里的脚本可以扩展菜单和命令，但**不会进入 Player，也不会被 `.vnpkg` 打包**。

## 目录结构

最简形式是一个独立的 `.js` 文件：

```text
MyProject/
├── Project.tlor
└── Editor/
    └── hello.js            # 自动生成命令 local.hello.run
```

需要清单、版本、权限声明时，使用一个带 `extension.json` 的子目录：

```text
MyProject/
└── Editor/
    └── wordcount/
        ├── extension.json
        └── index.js
```

`extension.json`：

```json
{
  "id": "com.example.wordcount",
  "name": "字数统计",
  "version": "1.0.0",
  "description": "统计当前项目的场景数量",
  "entry": "index.js",
  "permissions": ["project:info", "scene:read"],
  "commands": [
    {
      "id": "com.example.wordcount.run",
      "title": "统计场景",
      "menu": "tools",
      "order": 20
    }
  ]
}
```

- `entry` 必须位于该扩展目录内，不能使用 `..` 越界。
- `permissions` 只接受 `project:info`、`scene:read`、`storage`；未声明的宿主能力调用会被拒绝。
- `menu` 可选 `extensions`、`file`、`edit`、`view`、`help`、`tools`。
- 省略 `commands` 时会生成 `<id>.run` 默认命令。
- 可选 `"export": "activate"`：把入口模块的 `activate(api)` 函数作为激活入口；默认直接执行入口脚本顶层代码。

## 编写扩展

单文件脚本在加载时直接注册命令：

```js
// Editor/hello.js
api.registerCommand('local.hello.run', async () => {
  const project = await api.host.projectInfo()
  return `项目：${project?.projectName ?? '未知'}`
})

api.registerMenuItem({
  command: 'local.hello.run',
  label: 'Hello Editor',
  menu: 'extensions',
  order: 10,
})
```

可用的沙箱 API：

| API | 说明 | 需要的权限 |
| --- | --- | --- |
| `api.registerCommand(name, fn)` | 注册命令；`fn` 可返回 Promise | 无 |
| `api.registerMenuItem({ command, label, menu, order })` | 在扩展菜单中增加入口 | 无 |
| `api.host.projectInfo()` | 当前项目名称、路径、版本、场景 id | `project:info` |
| `api.host.sceneList()` | 场景 id 列表 | `scene:read` |
| `api.host.sceneGet(sceneId)` | 读取场景图（JSON） | `scene:read` |
| `api.host.storageGet(key)` | 读取扩展自己的持久存储 | `storage` |
| `api.host.storageSet(key, value)` | 写入扩展自己的持久存储（≤256 KiB） | `storage` |
| `api.log(...)` | 写入扩展日志 | 无 |

脚本运行在 `worker_threads` + `node:vm` 沙箱内：没有 `process`、`require`、`Buffer`、网络与定时器；单次命令默认 5 秒超时，激活超时 10 秒；每次调用最多 2000 次宿主调用。

## 启用与隔离

扩展不会自动执行。打开 **文件 → 插件管理器**，在“项目扩展（Editor/）”一节里点击“启用”。启用状态按项目记录在用户数据目录的 `editor-extensions.json`，下次打开同一项目时自动恢复。

运行时边界：

- `apps/editor-desktop/lib/extensions/editorExtensions.cjs` 只被编辑器后端引用。
- Player 源码不引用该模块，测试会检查这一点。
- `.vnpkg` 打包时整个 `Editor/` 目录被排除。
- 即使显式请求，Player 的 `ProjectSource._resolve` 也会拒绝任何包含 `Editor` 路径段的读取。

## 后端接口

编辑器后端提供（IPC 与 HTTP `/api` 共用）：

- `GET /editor-extensions`
- `POST /editor-extensions/reload`
- `POST /editor-extensions/enable` `{ id }`
- `POST /editor-extensions/disable` `{ id }`
- `POST /editor-extensions/invoke` `{ id, command, args }`

测试：`node --test tests/editor-extensions.test.cjs`
