# Visunovia MCP 集成

Visunovia 编辑器内置一个**仅监听本机回环地址**的 [Model Context Protocol](https://modelcontextprotocol.io) 服务。MCP 客户端（Claude Desktop、Cline、Cursor、自写脚本等）连上它之后，可以直接读写当前打开工程的项目、场景、节点图、角色、资源和 `.vns` 剧本，所有修改会实时同步到编辑器 UI。

- 端点：`http://127.0.0.1:32523/mcp`
- 传输：Streamable HTTP（POST + SSE + DELETE）
- SDK：`@modelcontextprotocol/sdk` 1.32.x
- 服务名：`visunovia-editor` 2.0.0

服务绑定 `127.0.0.1`，默认端口为 32523。「偏好设置 → MCP」会显示实际地址。

---

## 1. 快速连接

在「偏好设置 → MCP」启用服务，然后点击「复制访问令牌」。每个请求都要携带 `Authorization: Bearer <令牌>`，包括打开通知流和结束会话。默认令牌在编辑器重启时更新。自动化可在启动编辑器前通过 `VISUNOVIA_MCP_TOKEN` 提供独立的高熵令牌。

### 客户端 JSON

```json
{
  "mcpServers": {
    "visunovia": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:32523/mcp",
      "headers": { "Authorization": "Bearer YOUR_VISUNOVIA_MCP_TOKEN" }
    }
  }
}
```

### 手动完整握手（PowerShell 7）

在终端的 `VISUNOVIA_MCP_TOKEN` 环境变量中提供已复制的令牌。

```powershell
$init = curl.exe -sS -D - -o NUL -X POST http://127.0.0.1:32523/mcp `
  -H 'Content-Type: application/json' `
  -H 'Accept: application/json, text/event-stream' `
  -H "Authorization: Bearer $env:VISUNOVIA_MCP_TOKEN" `
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"cli","version":"1.0"}}}'
$session = ($init | Select-String -Pattern 'Mcp-Session-Id:\s*(.+)').Matches.Groups[1].Value.Trim()

# 必须发送 initialized 通知，之后服务端才会推送日志/资源通知
curl.exe -sS -X POST http://127.0.0.1:32523/mcp `
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' `
  -H "Mcp-Session-Id: $session" -H "Authorization: Bearer $env:VISUNOVIA_MCP_TOKEN" `
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'

curl.exe -sS -X POST http://127.0.0.1:32523/mcp `
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' `
  -H "Mcp-Session-Id: $session" -H "Authorization: Bearer $env:VISUNOVIA_MCP_TOKEN" `
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

### Node.js 最小客户端

```js
const endpoint = 'http://127.0.0.1:32523/mcp'
const headers = {
  Authorization: `Bearer ${process.env.VISUNOVIA_MCP_TOKEN}`,
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
}

const init = await fetch(endpoint, {
  method: 'POST',
  headers,
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'node-cli', version: '1.0.0' },
    },
  }),
})
const sessionId = init.headers.get('mcp-session-id')

await fetch(endpoint, {
  method: 'POST',
  headers: { ...headers, 'Mcp-Session-Id': sessionId },
  body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
})

const response = await fetch(endpoint, {
  method: 'POST',
  headers: { ...headers, 'Mcp-Session-Id': sessionId },
  body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
    name: 'list_scenes',
    arguments: {},
  } }),
})
console.log(await response.text())
```

编辑器的「偏好设置 → MCP → 测试握手」会执行同一条链路（initialize → initialized → tools/list → resources/list → prompts/list → ping → DELETE），并把每一步输出到日志面板。

---

## 2. 协议链路

| 请求 | 行为 |
| --- | --- |
| `POST /mcp` + `initialize` | 协商协议版本，返回 `Mcp-Session-Id` 响应头；支持 2025-11-25 / 2025-06-18 / 2025-03-26 / 2024-11-05 / 2024-10-07。 |
| `POST /mcp` + `notifications/initialized` | 标记会话可用，返回 `202 Accepted`。之后才会收到日志与资源通知。 |
| `POST /mcp` + 其他 JSON-RPC | 需要携带 `Mcp-Session-Id`。返回 `application/json` 或 `text/event-stream`。 |
| `GET /mcp` | 建立 SSE 通知流，需要 `Mcp-Session-Id` 与 `Accept: text/event-stream`。 |
| `DELETE /mcp` | 终止会话，返回 `200`；再次使用旧会话 ID 会得到 `404`。 |
| `OPTIONS /mcp` | CORS 预检，允许 `Authorization`、`Mcp-Session-Id`、`MCP-Protocol-Version` 和 `Last-Event-ID` 等头。 |

### 兼容旧客户端

没有 `Mcp-Session-Id` 的 `tools/call` / `tools/list` 仍然可用：服务端会为**单个请求**创建一次性无状态传输并在响应后关闭。这条路径不支持资源订阅（没有可持续的 SSE 会话），建议新客户端使用完整握手。

### 错误码

| HTTP | JSON-RPC | 场景 |
| --- | --- | --- |
| 400 | `-32700` | 请求体不是合法 JSON |
| 400 | `-32000` | 需要 `Mcp-Session-Id` 但没有提供 |
| 401 | `-32004` | 缺少有效的访问令牌 |
| 403 | `-32003` | 在偏好设置中关闭了 MCP 服务 |
| 404 | `-32001` | 会话不存在、已过期或已被 DELETE |
| 405 | `-32000` | 不支持的 HTTP 方法（响应带 `Allow`） |
| 406 | — | `Accept` 未同时包含 `application/json` 与 `text/event-stream` |
| 413 | — | 请求体超出 1 MiB |
| 415 | — | `Content-Type` 不是 `application/json` |
| 503 | — | 请求数或会话数达到上限 |

工具执行失败不会返回 JSON-RPC 错误，而是返回带 `isError: true` 的 `content` 文本，便于模型读取错误信息并自行修正。

### 会话与日志

- 上限为 32 个会话（含正在建立的会话）、16 个普通并发 HTTP 请求、8 个活动通知流，以及每批 16 条 JSON-RPC 消息。空闲会话和持续 30 分钟的通知流会被回收。
- 日志环形缓冲保留最近 300 条，`warn` 统一归一化为 `warning`。
- `GET /mcp/status` 返回 `runtime`：协议版本、能力、工具/资源/提示数量、活动会话、请求计数、最近请求时间。
- 编辑器 UI 主动保存场景图、创建/重命名/删除场景、切换工程、保存脚本或主题时，会向已订阅的 MCP 会话广播 `notifications/resources/updated` 与 `notifications/resources/list_changed`。

---

## 3. 工具（38 个）

所有工具都返回 JSON 文本（`content[0].text`）。`sceneId` 省略时通常默认 `start`。

### 状态与工程

| 工具 | 说明 |
| --- | --- |
| `get_mcp_status` | 端点、启用状态、日志、协议版本、会话与工具统计。 |
| `get_project_info` | 当前工程名称、路径、版本、场景/角色/资源统计与节点类型。 |
| `list_recent_projects` | 最近打开的工程列表。 |
| `create_project` | 在指定目录创建工程（`name`、可选 `path`）。 |
| `open_project` | 按路径打开工程。 |
| `rename_project` | 重命名工程目录并更新最近列表。 |
| `list_plugins` | 已安装插件及启用状态。 |

### 场景

| 工具 | 说明 |
| --- | --- |
| `list_scenes` | 场景 ID、`.lor` 路径、节点/连线数量。 |
| `create_scene` | 创建空白场景。 |
| `rename_scene` | 重命名 `.lor`、场景图，并同步 `.lor` 内部 `id`。 |
| `duplicate_scene` | 复制场景并重写全部节点/连线 ID，避免 UUID 冲突。 |
| `delete_scene` | 删除 `.lor` 与场景图（不可撤销）。 |
| `get_scene_graph` | 完整节点图（节点、连线、viewport、sceneConfig）。 |
| `get_scene_content` | `.lor` 原文；`format=json` 时附解析对象。 |
| `get_scene_statistics` | 节点/连线数量、各类型计数、台词字数与结构检查。 |
| `save_scene_graph` | 整图覆盖保存；危险操作，先读后写。 |

### 节点

| 工具 | 说明 |
| --- | --- |
| `upsert_node` | 按 ID 创建或更新任意节点，可自动接线。 |
| `create_node` | 创建任意类型节点（`type` + `data`）。 |
| `create_event_node` | 事件节点：`playBgm`、`playSfx`、`showCharacter`、`hideCharacter`、`fadeOut` 等。 |
| `create_dialogue_node` | 台词节点，自动解析角色（含未管理角色槽位）。 |
| `create_choice_node` | 选择节点，`options[]` 逐项生成 `execOut_N` 并可直接连目标。 |
| `create_branch_node` | 条件分支，`condition` 文本 + `connectTrue` / `connectFalse`。 |
| `create_logic_node` | 逻辑子类型：`setVariable`、`setPersistent`、`conditional`、`delay`。 |
| `create_character_control_node` | 角色立绘/表情控制，写入 `characterControls` 与 JSON。 |
| `connect_nodes` | 连接输出端口到目标 `execIn`；`replace` 可替换已有连线。 |
| `disconnect_nodes` | 按源/目标/端口断开连线。 |
| `delete_node` | 删除节点及其所有连线。 |
| `apply_scene_patch` | 一次提交多个 `add_node` / `update_node` / `delete_node` / `connect` / `disconnect`，失败不落盘。 |

自动接线采用「插入到之后」语义：如果 `connectFrom` 的输出端口已被占用（例如空白场景自带的 `start → end`），新节点会接管旧目标并重新连成 `start → 新节点 → end`，避免新节点不可达。

### 剧本、资源与校验

| 工具 | 说明 |
| --- | --- |
| `compile_vns` | 把整段 `.vns` 编译为节点图并保存为场景；可同时写回 `Assets/Scripts`，编译错误会阻止保存。 |
| `decompile_scene` | 把场景节点图导出为 `.vns` 源码，附诊断信息。 |
| `lint_scene` | 单场景结构检查：悬空连线、不可达节点、缺分支、断头、变量/资源引用。 |
| `check_project` | 全工程场景 + 角色 + 资源 + 变量一致性检查。 |
| `list_assets` | 按类别列出 `sprites` / `backgrounds` / `bgm` / `voice` / `sfx`。 |
| `list_scripts` | 列出 `Assets/Scripts/*.vns`。 |
| `read_script` | 读取脚本内容。 |
| `save_script` | 写入脚本（不自动编译）。 |
| `list_characters` | 角色库：ID、显示名、备注、立绘/头像配置。 |
| `match_character` | 按 ID/显示名模糊匹配角色，返回规范化 ID。 |

### 常用参数约定

- `position` 会按 40px 网格对齐；省略时放在现有节点最右侧 + 360px。
- `connectFrom` / `connectTo` 接受节点 ID；输出端口可用别名（`out`、`true`、`false`、`1`、`option1`）。
- 节点 `data` 的键与编辑器节点输入键一致（如台词 `text`、`speakerSlot`，选择 `optionCount`、`choiceText_1`，逻辑 `varName`、`operator`）。
- 场景 ID 禁止 `.`、`..`、`/`、`\`、`:` 等文件名非法字符。

---

## 4. 资源

### 静态资源

| URI | 内容 |
| --- | --- |
| `visunovia://project` | 工程概览：名称、路径、版本、场景/角色/资源统计。 |
| `visunovia://project/characters` | 角色清单。 |
| `visunovia://project/scenes` | 场景清单。 |
| `visunovia://project/assets` | 资源清单（按类别）。 |
| `visunovia://project/theme` | 工程主题 CSS/JS。 |
| `visunovia://project/scripts` | `.vns` 脚本清单。 |

### 资源模板

| 模板 | 内容 |
| --- | --- |
| `visunovia://scenes/{sceneId}/graph` | 场景节点图 JSON。 |
| `visunovia://scenes/{sceneId}/script` | 场景 `.lor` 原文。 |
| `visunovia://scenes/{sceneId}/vns` | 由节点图反编译出的 `.vns` 源码。 |
| `visunovia://characters/{characterId}` | 单个角色详情。 |

模板同时提供 `list` 与 `complete` 回调：客户端可以枚举场景/角色，并在输入 URI 时获得补全。

### 订阅

```json
{"jsonrpc":"2.0","id":3,"method":"resources/subscribe","params":{"uri":"visunovia://scenes/start/graph"}}
```

订阅后用 `GET /mcp` 打开 SSE 流。编辑器或 MCP 工具修改该场景时，会收到：

```json
{"jsonrpc":"2.0","method":"notifications/resources/updated","params":{"uri":"visunovia://scenes/start/graph"}}
```

使用 `resources/unsubscribe` 取消订阅。无状态（无会话头）请求无法订阅。

---

## 5. 提示模板

| 名称 | 参数 | 用途 |
| --- | --- | --- |
| `write_scene` | `premise`（必填）、`sceneId`、`tone` | 从一句梗概写出完整可运行场景。 |
| `continue_scene` | `sceneId`（必填）、`direction` | 在现有场景末尾续写。 |
| `review_scene` | `sceneId`（必填） | 审查结构、节奏、分支与变量问题。 |
| `plan_branch` | `sceneId`（必填）、`goal` | 规划分支/变量/结局。 |

提示返回单条 `user` 消息，内含工程摘要、场景节点概览、角色列表与操作约束。

---

## 6. 推荐工作流

1. `get_project_info` / `list_scenes` 了解工程。
2. 写整段剧情优先 `compile_vns`（一次生成多个节点），小改用 `create_dialogue_node` / `create_choice_node` / `connect_nodes`。
3. 修改后运行 `lint_scene`，跨场景问题运行 `check_project`。
4. 需要确认 UI 效果时让用户查看编辑器；所有写入已经同步。
5. 删除/覆盖前先 `get_scene_graph` 或 `get_scene_content` 备份。

### 示例：一次生成场景

```json
{
  "name": "compile_vns",
  "arguments": {
    "sceneId": "chapter1",
    "source": "# 第一章\nNarrator: 雨夜，站台空无一人。\nalice: 你终于来了。\nend\n"
  }
}
```

### 示例：批量补丁

```json
{
  "name": "apply_scene_patch",
  "arguments": {
    "sceneId": "start",
    "operations": [
      { "op": "add_node", "id": "line-1", "type": "DialogueNode", "data": { "text": "雨夜。" }, "connectFrom": "start" },
      { "op": "add_node", "id": "choice-1", "type": "ChoiceNode", "data": { "optionCount": 2, "choiceText_1": "走", "choiceText_2": "留" }, "connectFrom": "line-1" },
      { "op": "connect", "fromNodeId": "choice-1", "fromPort": "execOut_1", "toNodeId": "end" },
      { "op": "connect", "fromNodeId": "choice-1", "fromPort": "execOut_2", "toNodeId": "end" }
    ]
  }
}
```

---

## 7. 排错

| 现象 | 处理 |
| --- | --- |
| `403` | 偏好设置里勾选「启用 MCP 服务」。 |
| `400 缺少 Mcp-Session-Id` | 先 `initialize`，后续请求都带上响应头里的会话 ID。 |
| `404 会话不存在` | 会话被 DELETE、超时（30 分钟）或编辑器重启；重新 `initialize`。 |
| `406` | 请求头 `Accept` 必须同时包含 `application/json` 和 `text/event-stream`。 |
| `415` | `Content-Type` 必须是 `application/json`。 |
| 收不到资源通知 | 确认已发送 `notifications/initialized`、已 `resources/subscribe`，并用同一会话打开 `GET /mcp`。 |
| 端口不是 32523 | 端口被占用时编辑器会顺延，以「偏好设置 → MCP」显示的地址为准。 |
| 工具返回 `isError` | 文本里是具体原因（无项目、场景不存在、端口冲突等），修正参数后重试。 |

日志面板和 `get_mcp_status` 会记录最近的请求、错误与会话数，是排查问题的第一入口。
