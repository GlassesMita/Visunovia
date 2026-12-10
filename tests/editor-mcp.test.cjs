const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')
const { startFrontendServer } = require('../apps/editor-desktop/server.cjs')
const TEST_MCP_TOKEN = 'visunovia-test-mcp-authorization-token'
const authorization = { Authorization: `Bearer ${TEST_MCP_TOKEN}` }

const MCP_TOOL_NAMES = [
  'apply_scene_patch', 'check_project', 'compile_vns', 'connect_nodes',
  'create_branch_node', 'create_character_control_node', 'create_choice_node',
  'create_dialogue_node', 'create_event_node', 'create_logic_node', 'create_node',
  'create_project', 'create_scene', 'decompile_scene', 'delete_node', 'delete_scene',
  'disconnect_nodes', 'duplicate_scene', 'get_mcp_status', 'get_project_info',
  'get_scene_content', 'get_scene_graph', 'get_scene_statistics', 'lint_scene',
  'list_assets', 'list_characters', 'list_plugins', 'list_recent_projects',
  'list_scenes', 'list_scripts', 'match_character', 'open_project', 'read_script',
  'rename_project', 'rename_scene', 'save_scene_graph', 'save_script', 'upsert_node',
]

const MCP_PROMPT_NAMES = ['continue_scene', 'plan_branch', 'review_scene', 'write_scene']

const MCP_RESOURCE_TEMPLATES = [
  'visunovia://characters/{characterId}',
  'visunovia://scenes/{sceneId}/graph',
  'visunovia://scenes/{sceneId}/script',
  'visunovia://scenes/{sceneId}/vns',
]

function parseMcpPayload(text, contentType) {
  if (!text) return null
  if (String(contentType || '').includes('text/event-stream')) {
    const dataLine = text.split(/\r?\n/).find(line => line.startsWith('data: '))
    return dataLine ? JSON.parse(dataLine.slice('data: '.length)) : null
  }
  return JSON.parse(text)
}

async function rpc(url, method, params, options = {}) {
  const {
    sessionId,
    id = 1,
    notification = false,
    accept = 'application/json, text/event-stream',
    contentType = 'application/json',
    rawBody,
  } = options
  const headers = { ...authorization, Accept: accept, 'Content-Type': contentType }
  if (sessionId) headers['Mcp-Session-Id'] = sessionId
  const body = rawBody !== undefined
    ? rawBody
    : JSON.stringify(notification
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id, method, params })
  const response = await fetch(`${url}mcp`, { method: 'POST', headers, body })
  const text = await response.text()
  return {
    status: response.status,
    headers: response.headers,
    payload: parseMcpPayload(text, response.headers.get('content-type')),
    text,
  }
}

async function openClient(url) {
  const initialized = await rpc(url, 'initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'visunovia-test', version: '1.0.0' },
  }, { id: 1 })
  assert.equal(initialized.status, 200)
  assert.equal(initialized.payload.error, undefined)
  const sessionId = initialized.headers.get('mcp-session-id')
  assert.ok(sessionId, 'initialize 必须返回 Mcp-Session-Id')

  const acknowledged = await rpc(url, 'notifications/initialized', undefined, {
    sessionId,
    notification: true,
  })
  assert.equal(acknowledged.status, 202)

  let nextId = 10
  const request = (method, params) => rpc(url, method, params, { sessionId, id: nextId++ })
  const tool = async (name, args = {}) => {
    const response = await request('tools/call', { name, arguments: args })
    assert.equal(response.status, 200)
    assert.equal(response.payload?.error, undefined, `${name} 不应返回 JSON-RPC 错误`)
    if (response.payload.result?.isError) {
      throw new Error(`${name} 失败: ${response.payload.result.content?.[0]?.text}`)
    }
    return JSON.parse(response.payload.result.content[0].text)
  }
  return {
    sessionId,
    request,
    tool,
    deleteSession: () => fetch(`${url}mcp`, { method: 'DELETE', headers: { ...authorization, 'Mcp-Session-Id': sessionId } }),
  }
}

function openSse(url, sessionId) {
  return new Promise((resolve, reject) => {
    const request = http.request(`${url}mcp`, {
      method: 'GET',
      headers: { ...authorization, Accept: 'text/event-stream', 'Mcp-Session-Id': sessionId },
    }, (response) => {
      const state = {
        status: response.statusCode,
        headers: response.headers,
        events: [],
        waiters: [],
      }
      let buffer = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => {
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const raw = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          const dataLine = raw.split(/\r?\n/).find(line => line.startsWith('data: '))
          if (!dataLine) continue
          try {
            const message = JSON.parse(dataLine.slice('data: '.length))
            state.events.push(message)
            for (const waiter of [...state.waiters]) waiter(message)
          } catch { /* priming event */ }
        }
      })
      const waitFor = (predicate, timeoutMs = 4000) => new Promise((res, rej) => {
        const found = state.events.find(predicate)
        if (found) {
          res(found)
          return
        }
        const handler = (message) => {
          if (!predicate(message)) return
          cleanup()
          res(message)
        }
        const timer = setTimeout(() => {
          cleanup()
          rej(new Error('等待 SSE 通知超时'))
        }, timeoutMs)
        const cleanup = () => {
          clearTimeout(timer)
          state.waiters = state.waiters.filter(waiter => waiter !== handler)
        }
        state.waiters.push(handler)
      })
      resolve({ ...state, waitFor, close: () => request.destroy() })
    })
    request.on('error', reject)
    request.end()
  })
}

async function startServer(t, prefix = 'visunovia-mcp-', enabled = true) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
    quit: () => {},
  }
  const state = createBackendState()
  if (enabled !== null) {
    await fs.mkdir(app.getPath(), { recursive: true })
    await fs.writeFile(path.join(app.getPath(), 'editor-settings.json'), JSON.stringify({ McpEnabled: enabled }))
  }
  const server = await startFrontendServer({
    port: 0,
    staticRoot: path.resolve(__dirname, '..', 'www_build'),
    app,
    state,
    mcpToken: TEST_MCP_TOKEN,
  })
  t.after(async () => {
    await server.close()
    await fs.rm(root, { recursive: true, force: true })
  })
  return { root, app, state, server }
}

async function writeAliceCharacter(projectPath) {
  await fs.mkdir(path.join(projectPath, 'Assets', 'Characters', 'alice'), { recursive: true })
  await fs.writeFile(path.join(projectPath, 'Assets', 'Characters', 'Manifest.resona'), JSON.stringify({
    characters: [{ id: 'alice', displayId: 'Alice', note: 'protagonist' }],
  }), 'utf8')
}

// ---------------------------------------------------------------------------
// 完整链路
// ---------------------------------------------------------------------------

test('serves the full MCP chain: sessions, tools, resources, prompts, SSE and DELETE', async (t) => {
  const { server, state } = await startServer(t, 'visunovia-mcp-chain-')
  const client = await openClient(server.url)

  const ping = await client.request('ping', {})
  assert.equal(ping.status, 200)
  assert.deepEqual(ping.payload.result, {})

  const tools = await client.request('tools/list', {})
  assert.deepEqual(tools.payload.result.tools.map(tool => tool.name).sort(), MCP_TOOL_NAMES)

  const resources = await client.request('resources/list', {})
  const resourceUris = resources.payload.result.resources.map(resource => resource.uri)
  for (const uri of [
    'visunovia://project',
    'visunovia://project/characters',
    'visunovia://project/scenes',
    'visunovia://project/assets',
    'visunovia://project/theme',
    'visunovia://project/scripts',
  ]) {
    assert.ok(resourceUris.includes(uri), `缺少资源 ${uri}`)
  }

  const templates = await client.request('resources/templates/list', {})
  assert.deepEqual(
    templates.payload.result.resourceTemplates.map(template => template.uriTemplate).sort(),
    MCP_RESOURCE_TEMPLATES,
  )

  const prompts = await client.request('prompts/list', {})
  assert.deepEqual(prompts.payload.result.prompts.map(prompt => prompt.name).sort(), MCP_PROMPT_NAMES)

  const prompt = await client.request('prompts/get', {
    name: 'write_scene',
    arguments: { premise: '雨夜重逢', tone: '悬疑' },
  })
  assert.equal(prompt.payload.result.messages[0].role, 'user')
  assert.match(prompt.payload.result.messages[0].content.text, /任务：写一个完整场景/)
  assert.match(prompt.payload.result.messages[0].content.text, /雨夜重逢/)

  const stream = await openSse(server.url, client.sessionId)
  assert.equal(stream.status, 200)
  assert.match(String(stream.headers['content-type']), /text\/event-stream/)
  stream.close()

  const deleted = await client.deleteSession()
  assert.equal(deleted.status, 200)

  const afterDelete = await rpc(server.url, 'ping', {}, { sessionId: client.sessionId, id: 99 })
  assert.equal(afterDelete.status, 404)
  assert.equal(afterDelete.payload.error.code, -32001)

  assert.equal(state.mcpRuntime.sessions, 0)
  assert.equal(state.mcpRuntime.counts.tools, MCP_TOOL_NAMES.length)
  assert.equal(state.mcpRuntime.counts.prompts, MCP_PROMPT_NAMES.length)
})

test('keeps legacy header-less clients working through stateless transport', async (t) => {
  const { server } = await startServer(t, 'visunovia-mcp-legacy-')
  const initialized = await rpc(server.url, 'initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'legacy-client', version: '0.1.0' },
  }, { id: 1 })
  assert.equal(initialized.status, 200)
  assert.equal(initialized.payload.result.serverInfo.name, 'visunovia-editor')

  // 旧客户端不保存 Mcp-Session-Id，后续请求必须仍然可用
  const tools = await rpc(server.url, 'tools/list', {}, { id: 2 })
  assert.equal(tools.status, 200)
  assert.deepEqual(tools.payload.result.tools.map(tool => tool.name).sort(), MCP_TOOL_NAMES)

  const status = await rpc(server.url, 'tools/call', {
    name: 'get_mcp_status',
    arguments: {},
  }, { id: 3 })
  assert.equal(status.status, 200)
  assert.equal(status.payload.result.isError, undefined)
  assert.equal(JSON.parse(status.payload.result.content[0].text).enabled, true)
})

// ---------------------------------------------------------------------------
// 工程 / 场景 / 节点
// ---------------------------------------------------------------------------

test('matches characters and inserts event nodes between start and end', async (t) => {
  const { root, server } = await startServer(t, 'visunovia-mcp-events-')
  const client = await openClient(server.url)

  const project = await client.tool('create_project', { name: 'Event Test', path: root })
  await writeAliceCharacter(project.projectPath)

  const match = await client.tool('match_character', { query: 'Alice' })
  assert.equal(match.match.id, 'alice')

  const event = await client.tool('create_event_node', {
    sceneId: 'start',
    id: 'bgm-1',
    subType: 'playBgm',
    position: { x: 103, y: 119 },
    connectFrom: 'start',
    connectTo: 'end',
  })
  assert.deepEqual(event.node.position, { x: 120, y: 120 })
  assert.equal(event.node.data.bgmPath, '')
  assert.equal(event.node.data.subType, 'playBgm')
  assert.equal(event.warnings, undefined)

  const characterEvent = await client.tool('create_event_node', {
    sceneId: 'start',
    id: 'show-alice',
    subType: 'showCharacter',
    characterName: 'Alice',
  })
  assert.equal(characterEvent.node.data.characterId, 'alice')

  const graph = await client.tool('get_scene_graph', { sceneId: 'start' })
  const pairs = graph.connections.map(connection => `${connection.from.nodeId}->${connection.to.nodeId}`)
  assert.ok(pairs.includes('start->bgm-1'), 'start 应连接到新节点')
  assert.ok(pairs.includes('bgm-1->end'), '新节点应接管原来的 end')
  assert.ok(!pairs.includes('start->end'), '原来的 start->end 应被改接，而不是并存')

  const lint = await client.tool('lint_scene', { sceneId: 'start' })
  assert.equal(lint.errorCount, 0)
  assert.ok(!lint.issues.some(issue => issue.nodeId === 'bgm-1' && issue.code === 'unreachable'))

  const statistics = await client.tool('get_scene_statistics', { sceneId: 'start' })
  assert.equal(statistics.byType.EventNode, 2)
  assert.ok(statistics.words >= 0)
})

test('creates dialogue, choice, branch, logic and character-control nodes', async (t) => {
  const { root, server } = await startServer(t, 'visunovia-mcp-nodes-')
  const client = await openClient(server.url)
  const project = await client.tool('create_project', { name: 'Node Test', path: root })
  await writeAliceCharacter(project.projectPath)

  const dialogue = await client.tool('create_dialogue_node', {
    sceneId: 'start',
    id: 'line-1',
    text: '雨夜，站台空无一人。',
    character: 'Alice',
    connectFrom: 'start',
  })
  assert.equal(dialogue.node.data.text, '雨夜，站台空无一人。')
  assert.equal(dialogue.node.data.speakerSlot, '6')
  assert.equal(dialogue.node.data.unmanagedCharacter, 'Alice')
  assert.equal(dialogue.node.data.characterId, 'alice')
  assert.equal(dialogue.node.data.voiceCount, 1)

  const choice = await client.tool('create_choice_node', {
    sceneId: 'start',
    id: 'choice-1',
    connectFrom: 'line-1',
    options: [
      { text: '跟她走', connectTo: 'end' },
      { text: '留在原地', connectTo: 'end' },
    ],
  })
  assert.equal(choice.node.data.optionCount, 2)
  assert.equal(choice.node.data.choiceText_1, '跟她走')
  assert.deepEqual(choice.optionPorts, ['execOut_1', 'execOut_2'])

  const branch = await client.tool('create_branch_node', {
    sceneId: 'start',
    id: 'branch-1',
    condition: '好感 >= 3',
    connectFrom: 'choice-1',
    connectTrue: 'end',
    connectFalse: 'end',
  })
  assert.equal(branch.node.data.condition, '好感 >= 3')

  const logic = await client.tool('create_logic_node', {
    sceneId: 'start',
    id: 'logic-1',
    subType: 'conditional',
    variable: '好感',
    operator: '>=',
    compareValue: '3',
    connectFrom: 'branch-1',
    connectTrue: 'end',
    connectFalse: 'end',
  })
  assert.equal(logic.node.data.operator, '>=')

  const control = await client.tool('create_character_control_node', {
    sceneId: 'start',
    id: 'alice-show',
    connectFrom: 'logic-1',
    controls: [{ slot: '1', action: 'show', character: 'Alice', position: 'center' }],
  })
  assert.ok(control.node.data.characterControlsJson.includes('"action":"show"'))
  assert.equal(control.node.data.characterControls[0].character, 'alice')

  const graph = await client.tool('get_scene_graph', { sceneId: 'start' })
  assert.ok(graph.connections.some(connection => connection.from.nodeId === 'choice-1' && connection.from.port === 'execOut_1'))
  assert.ok(graph.connections.some(connection => connection.from.nodeId === 'branch-1' && connection.from.port === 'execTrue'))

  const lint = await client.tool('lint_scene', { sceneId: 'start' })
  assert.equal(lint.errorCount, 0)
})

test('applies scene patches atomically and disconnects nodes', async (t) => {
  const { root, server } = await startServer(t, 'visunovia-mcp-patch-')
  const client = await openClient(server.url)
  await client.tool('create_project', { name: 'Patch Test', path: root })

  const patched = await client.tool('apply_scene_patch', {
    sceneId: 'start',
    operations: [
      { op: 'add_node', id: 'd1', type: 'DialogueNode', data: { text: '第一句' }, connectFrom: 'start' },
      { op: 'add_node', id: 'e1', type: 'EventNode', data: { subType: 'playSfx' }, connectFrom: 'd1' },
      { op: 'update_node', nodeId: 'd1', data: { text: '改过的台词' } },
    ],
  })
  assert.equal(patched.applied, 3)
  assert.equal(patched.nodes, 4)
  assert.equal(patched.connections, 3)

  const graph = await client.tool('get_scene_graph', { sceneId: 'start' })
  assert.equal(graph.nodes.find(node => node.id === 'd1').data.text, '改过的台词')
  const pairs = graph.connections.map(connection => `${connection.from.nodeId}->${connection.to.nodeId}`)
  assert.deepEqual(pairs.sort(), ['d1->e1', 'e1->end', 'start->d1'])

  const failed = await client.request('tools/call', {
    name: 'apply_scene_patch',
    arguments: {
      sceneId: 'start',
      operations: [
        { op: 'delete_node', nodeId: 'e1' },
        { op: 'delete_node', nodeId: 'missing' },
      ],
    },
  })
  assert.equal(failed.payload.result.isError, true)
  const afterFailure = await client.tool('get_scene_graph', { sceneId: 'start' })
  assert.equal(afterFailure.nodes.length, 4, '失败的补丁不能落盘')
  assert.equal(afterFailure.connections.length, 3)

  const disconnected = await client.tool('disconnect_nodes', {
    sceneId: 'start',
    fromNodeId: 'e1',
  })
  assert.equal(disconnected.removed, 1)

  const deleted = await client.tool('delete_node', { sceneId: 'start', nodeId: 'd1' })
  assert.equal(deleted.deleted, true)
})

// ---------------------------------------------------------------------------
// 剧本编译 / 资源 / 脚本
// ---------------------------------------------------------------------------

test('compiles VNS into a scene, decompiles it back and manages scripts', async (t) => {
  const { root, server } = await startServer(t, 'visunovia-mcp-vns-')
  const client = await openClient(server.url)
  await client.tool('create_project', { name: 'VNS Test', path: root })

  const source = [
    '# 第一章',
    'Narrator: 雨夜，站台空无一人。',
    'alice: 你终于来了。',
    'end',
  ].join('\n')

  const compiled = await client.tool('compile_vns', { sceneId: 'chapter1', source })
  assert.equal(compiled.saved, true)
  assert.equal(compiled.errorCount, 0)
  assert.ok(compiled.nodes >= 4)
  assert.equal(compiled.scriptPath, 'Assets/Scripts/chapter1.vns')

  const scripts = await client.tool('list_scripts', {})
  assert.ok(scripts.scripts.some(script => script.path === 'Assets/Scripts/chapter1.vns'))

  const script = await client.tool('read_script', { path: 'Assets/Scripts/chapter1.vns' })
  assert.equal(script.content, source)

  const decompiled = await client.tool('decompile_scene', { sceneId: 'chapter1' })
  assert.equal(decompiled.diagnostics.length, 0)
  assert.match(decompiled.source, /雨夜，站台空无一人/)

  const savedScript = await client.tool('save_script', {
    path: 'Assets/Scripts/extra.vns',
    content: '#lang zh-CN\n旁白: 额外脚本。\n结束游戏\n',
  })
  assert.ok(savedScript.path.endsWith('extra.vns'))

  const lint = await client.tool('lint_scene', { sceneId: 'chapter1' })
  assert.equal(lint.errorCount, 0)

  const checked = await client.tool('check_project', {})
  assert.equal(checked.sceneCount, 2)
  assert.equal(checked.errorCount, 0)

  const statistics = await client.tool('get_scene_statistics', { sceneId: 'chapter1' })
  assert.equal(statistics.dialogues, 2)
  assert.ok(statistics.words > 0)
})

// ---------------------------------------------------------------------------
// 资源订阅 / 场景管理
// ---------------------------------------------------------------------------

test('reads resources, notifies subscribers and manages scene lifecycle', async (t) => {
  const { root, server } = await startServer(t, 'visunovia-mcp-resources-')
  const client = await openClient(server.url)
  await client.tool('create_project', { name: 'Resource Test', path: root })

  const project = await client.request('resources/read', { uri: 'visunovia://project' })
  const projectPayload = JSON.parse(project.payload.result.contents[0].text)
  assert.equal(projectPayload.name, 'Resource Test')
  assert.ok(projectPayload.scenes.includes('start'))

  const sceneGraph = await client.request('resources/read', { uri: 'visunovia://scenes/start/graph' })
  const graphPayload = JSON.parse(sceneGraph.payload.result.contents[0].text)
  assert.equal(graphPayload.id, 'start')

  const subscribed = await client.request('resources/subscribe', { uri: 'visunovia://scenes/start/graph' })
  assert.deepEqual(subscribed.payload.result, {})

  const stream = await openSse(server.url, client.sessionId)
  await new Promise(resolve => setTimeout(resolve, 100))

  await client.tool('create_dialogue_node', {
    sceneId: 'start',
    id: 'notify-line',
    text: '订阅通知测试。',
    connectFrom: 'start',
  })

  const notification = await stream.waitFor(message =>
    message.method === 'notifications/resources/updated' &&
    message.params?.uri === 'visunovia://scenes/start/graph')
  assert.equal(notification.method, 'notifications/resources/updated')
  stream.close()

  const created = await client.tool('create_scene', { sceneId: 'extra' })
  assert.equal(created.created, true)

  const duplicated = await client.tool('duplicate_scene', { sceneId: 'start', newSceneId: 'copy' })
  assert.equal(duplicated.sceneId, 'copy')
  assert.equal(duplicated.nodes, 3)

  const copyGraph = await client.tool('get_scene_graph', { sceneId: 'copy' })
  assert.ok(copyGraph.nodes.every(node => node.id.startsWith('copy__')))
  assert.ok(copyGraph.connections.every(connection =>
    connection.from.nodeId.startsWith('copy__') && connection.to.nodeId.startsWith('copy__')))

  const renamed = await client.tool('rename_scene', { sceneId: 'copy', newSceneId: 'copy2' })
  assert.equal(renamed.newSceneId, 'copy2')

  const content = await client.tool('get_scene_content', { sceneId: 'copy2', format: 'json' })
  assert.equal(content.json.id, 'copy2')

  const deleted = await client.tool('delete_scene', { sceneId: 'copy2' })
  assert.equal(deleted.deleted, true)

  const scenes = await client.tool('list_scenes', {})
  assert.ok(!scenes.some(scene => scene.id === 'copy2'))
  assert.ok(scenes.some(scene => scene.id === 'extra'))
})

// ---------------------------------------------------------------------------
// 状态 / 错误处理
// ---------------------------------------------------------------------------

test('reports runtime status, runs self-test and rejects requests when disabled', async (t) => {
  const { app, state, server } = await startServer(t, 'visunovia-mcp-status-')

  const status = await handleBackendRequest({ method: 'GET', url: '/mcp/status' }, app, state)
  assert.equal(status.data.success, true)
  assert.equal(status.data.data.config.mcpServers.visunovia.url, `${server.url}mcp`)
  assert.equal(status.data.data.config.mcpServers.visunovia.headers.Authorization, 'Bearer YOUR_VISUNOVIA_MCP_TOKEN')
  assert.equal(JSON.stringify(status.data).includes(TEST_MCP_TOKEN), false)
  assert.equal(status.data.data.runtime.counts.tools, MCP_TOOL_NAMES.length)
  assert.ok(status.data.data.runtime.counts.resources >= 10)
  assert.ok(status.data.data.runtime.protocolVersions.includes('2025-11-25'))

  const selfTest = await handleBackendRequest({ method: 'POST', url: '/mcp/curl-test' }, app, state)
  assert.equal(selfTest.data.success, true)
  assert.equal(selfTest.data.data.failed, undefined)
  assert.match(selfTest.data.data.output, /initialize\s+HTTP 200/)
  assert.match(selfTest.data.data.output, /tools\/list\s+HTTP 200\s+38 个工具/)
  assert.match(selfTest.data.data.output, /DELETE\s+HTTP 200/)
  assert.equal(state.mcpRuntime.sessions, 0)

  await openClient(server.url)
  await handleBackendRequest({ method: 'PUT', url: '/settings', data: { settings: { Theme: 'dark' } } }, app, state)
  assert.equal(state.settings.McpEnabled, true, 'updating unrelated settings must preserve MCP consent')
  await handleBackendRequest({ method: 'PUT', url: '/settings', data: { settings: { McpEnabled: false } } }, app, state)
  assert.equal(state.mcpRuntime.sessions, 0, 'disabling MCP revokes active sessions')
  const response = await fetch(`${server.url}mcp`, {
    method: 'POST',
    headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  })
  assert.equal(response.status, 403)
})

test('MCP stays disabled on the first request when settings are missing or explicitly disabled', async (t) => {
  for (const enabled of [null, false]) {
    const { server, state } = await startServer(t, 'visunovia-mcp-disabled-', enabled)
    assert.equal(state.settings.McpEnabled, false)
    assert.equal((await rpc(server.url, 'ping', {})).status, 403)
  }
})

test('MCP requires the bearer credential for stateless calls and for every session request', async (t) => {
  const { server } = await startServer(t)
  const client = await openClient(server.url)
  const endpoint = `${server.url}mcp`
  const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }
  const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
  const denied = await fetch(endpoint, { method: 'POST', headers, body: ping })
  assert.equal(denied.status, 401)
  assert.match(denied.headers.get('www-authenticate'), /^Bearer/)
  const wrong = await fetch(endpoint, { method: 'POST', headers: { ...headers, Authorization: 'Bearer wrong-token' }, body: ping })
  assert.equal(wrong.status, 401)
  const endSession = await fetch(endpoint, { method: 'DELETE', headers: { 'Mcp-Session-Id': client.sessionId } })
  assert.equal(endSession.status, 401)
  assert.equal((await client.request('ping', {})).status, 200)
  assert.equal((await client.deleteSession()).status, 200)
})

test('returns spec-shaped errors for malformed or unsupported requests', async (t) => {
  const { server } = await startServer(t, 'visunovia-mcp-errors-')
  const client = await openClient(server.url)

  const malformed = await rpc(server.url, 'tools/list', {}, { rawBody: '{not json' })
  assert.equal(malformed.status, 400)
  assert.equal(malformed.payload.error.code, -32700)

  const empty = await rpc(server.url, 'tools/list', {}, { rawBody: '' })
  assert.equal(empty.status, 400)
  assert.equal(empty.payload.error.code, -32600)

  const batch = Array.from({ length: 17 }, (_, id) => ({ jsonrpc: '2.0', id, method: 'ping' }))
  const tooManyMessages = await rpc(server.url, 'ping', {}, { rawBody: JSON.stringify(batch) })
  assert.equal(tooManyMessages.status, 400)
  assert.equal(tooManyMessages.payload.error.code, -32600)
  const largeBody = await rpc(server.url, 'ping', {}, { rawBody: JSON.stringify('x'.repeat(1024 * 1024)) })
  assert.equal(largeBody.status, 413)

  const unknownSession = await rpc(server.url, 'tools/list', {}, { sessionId: '00000000-0000-4000-8000-000000000000' })
  assert.equal(unknownSession.status, 404)
  assert.equal(unknownSession.payload.error.code, -32001)

  const getWithoutSession = await fetch(`${server.url}mcp`, {
    method: 'GET',
    headers: { ...authorization, Accept: 'text/event-stream' },
  })
  assert.equal(getWithoutSession.status, 400)

  const wrongContentType = await fetch(`${server.url}mcp`, {
    method: 'POST',
    headers: { ...authorization, Accept: 'application/json, text/event-stream', 'Content-Type': 'text/plain' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
  })
  assert.equal(wrongContentType.status, 415)

  const wrongAccept = await fetch(`${server.url}mcp`, {
    method: 'POST',
    headers: { ...authorization, Accept: 'text/plain', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
  })
  assert.equal(wrongAccept.status, 406)

  const unsupported = await fetch(`${server.url}mcp`, { method: 'PUT', headers: authorization })
  assert.equal(unsupported.status, 405)
  assert.match(String(unsupported.headers.get('allow')), /GET/)
  assert.equal((await client.deleteSession()).status, 200)
})
