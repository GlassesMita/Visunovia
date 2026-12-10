const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')
const { startFrontendServer } = require('../apps/editor-desktop/server.cjs')

function createTestApp(userData) {
  return {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => userData,
    quit: () => {},
  }
}

async function request(state, app, method, url, data, params) {
  return handleBackendRequest({ method, url, data, params }, app, state)
}

async function createProjectFixture(root, name) {
  const userData = path.join(root, 'user-data')
  const app = createTestApp(userData)
  const state = createBackendState()
  const response = await request(state, app, 'POST', '/project/new', { name, path: root })
  assert.equal(response.data.success, true, `project fixture failed: ${JSON.stringify(response.data)}`)
  const projectPath = path.join(root, name)
  return { app, state, projectPath }
}

function buildCorruptedGraph() {
  // 模拟历史损坏 + MCP 异常写入：连线全丢、悬挂边、类型拼写随意
  return {
    id: 'corrupt',
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      { id: 'n-start', type: 'Start', position: { x: 0, y: 0 }, data: {} },
      { id: 'n-dia-1', type: 'dialogue', position: { x: 220, y: 0 }, data: { text: '第一句', subType: undefined } },
      { id: 'n-dia-2', type: 'Dialogue_Node', position: { x: 440, y: 0 }, data: { text: '第二句' } },
      { id: 'n-end', type: 'endnode', position: { x: 660, y: 0 }, data: {} },
    ],
    connections: [
      { id: 'c1', from: { nodeId: 'n-start', port: 'execOut' }, to: { nodeId: 'n-ghost', port: 'execIn' } },
      { id: 'c2', from: { nodeId: 'n-ghost', port: 'execOut' }, to: { nodeId: 'n-end', port: 'execIn' } },
    ],
    sceneConfig: {},
  }
}

test('rejects path traversal in scene delete and rename', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-sec-traversal-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'Traversal Project')

  const sentinel = path.join(root, 'sentinel.lor')
  await fs.writeFile(sentinel, '{}', 'utf8')

  const encodedEscape = encodeURIComponent('../../sentinel')
  const deleteResponse = await request(state, app, 'DELETE', `/project/scenes/${encodedEscape}`)
  assert.equal(deleteResponse.status, 400, 'deleteScene must reject traversal scene ids')
  assert.ok(await fs.access(sentinel).then(() => true, () => false), 'sentinel file must survive')

  const renameResponse = await request(state, app, 'PUT', `/project/scenes/start/rename`, { newSceneId: '../../../sentinel' })
  assert.equal(renameResponse.status, 400, 'renameScene must reject traversal new ids')

  const missingResponse = await request(state, app, 'DELETE', '/project/scenes/ghost-scene')
  assert.equal(missingResponse.status, 404, 'deleting a missing scene reports 404')
  assert.ok(projectPath)
})

test('rejects illegal project names in /project/new', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-sec-newproject-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = createTestApp(path.join(root, 'user-data'))

  for (const name of ['../Escape', 'a/b', 'con', 'name.', 'a:b']) {
    const response = await request(createBackendState(), app, 'POST', '/project/new', { name, path: root })
    assert.equal(response.status, 400, `project name "${name}" must be rejected`)
  }
})

test('self-heals corrupted scene graphs on open and persists the repair', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-selfheal-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'Heal Project')

  // 先创建 corrupt 场景，再把磁盘数据替换为损坏形态（连线全丢）
  const createResponse = await request(state, app, 'POST', '/project/scenes', { sceneId: 'corrupt' })
  assert.equal(createResponse.data.success, true)
  const graphPath = path.join(projectPath, 'Scripts', 'Main', 'corrupt.lor')
  const originalLor = JSON.parse(await fs.readFile(graphPath, 'utf8'))
  const corruptGraph = buildCorruptedGraph()
  await fs.writeFile(graphPath, JSON.stringify({ ...originalLor, ...corruptGraph, edges: corruptGraph.connections }), 'utf8')

  // 重新打开项目触发 loadProject 自愈
  const reopenedState = createBackendState()
  const openResponse = await request(reopenedState, app, 'POST', '/project/import', { projectPath })
  assert.equal(openResponse.data.success, true)

  const getResponse = await request(reopenedState, app, 'GET', '/scenegraphs/corrupt')
  assert.equal(getResponse.data.success, true)
  const healed = getResponse.data.data
  assert.equal(healed.nodes.length, 4)
  assert.deepEqual(healed.nodes.map(node => node.type), ['StartNode', 'DialogueNode', 'DialogueNode', 'EndNode'], 'node types must be canonicalized')
  assert.ok(healed.connections.length >= 3, `expected rebuilt chain, got ${JSON.stringify(healed.connections)}`)
  assert.ok(healed.connections.every(conn => ['n-start', 'n-dia-1', 'n-dia-2', 'n-end'].includes(conn.from.nodeId) && ['n-start', 'n-dia-1', 'n-dia-2', 'n-end'].includes(conn.to.nodeId)), 'no dangling connections may survive')
  assert.ok(Array.isArray(healed.selfHeal?.actions) && healed.selfHeal.actions.length > 0, 'self-heal actions must be reported')

  // 自愈结果已落盘（磁盘上的 graph 类型已矫正）
  const onDisk = JSON.parse(await fs.readFile(graphPath, 'utf8'))
  assert.equal(onDisk.nodes[1].type, 'DialogueNode', 'healed graph must be persisted')
  assert.ok(!onDisk.selfHeal, 'self-heal metadata is API-only and must not persist to disk')
})

test('keeps a .prev backup of scene files when saving', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-backup-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'Backup Project')

  const graph = {
    id: 'start',
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      { id: 's', type: 'StartNode', position: { x: 0, y: 0 }, data: {} },
      { id: 'd', type: 'DialogueNode', position: { x: 200, y: 0 }, data: { text: 'hi' } },
      { id: 'e', type: 'EndNode', position: { x: 400, y: 0 }, data: {} },
    ],
    connections: [
      { id: 'c1', from: { nodeId: 's', port: 'execOut' }, to: { nodeId: 'd', port: 'execIn' } },
      { id: 'c2', from: { nodeId: 'd', port: 'execOut' }, to: { nodeId: 'e', port: 'execIn' } },
    ],
  }
  const saveResponse = await request(state, app, 'PUT', '/scenegraphs/start', graph)
  assert.equal(saveResponse.data.success, true)

  // 第二次保存会在 .prev 保留第一次写入的内容
  await request(state, app, 'PUT', '/scenegraphs/start', graph)

  const graphBackup = path.join(projectPath, 'Settings', 'Editor', 'start.scenegraph.json.prev')
  const lorBackup = path.join(projectPath, 'Scripts', 'Main', 'start.lor.prev')
  await assert.rejects(fs.access(graphBackup), { code: 'ENOENT' })
  assert.ok(await fs.access(lorBackup).then(() => true, () => false), 'lor .prev backup must exist after second save')

  // 再次保存会覆盖 .prev（单槽滚动），且不把 selfHeal 元数据写进文件
  await request(state, app, 'PUT', '/scenegraphs/start', graph)
  const onDisk = JSON.parse(await fs.readFile(path.join(projectPath, 'Scripts', 'Main', 'start.lor'), 'utf8'))
  assert.ok(!onDisk.selfHeal)
})

test('local HTTP server rejects cross-origin and non-loopback Host requests', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-server-sec-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const staticRoot = path.join(root, 'static')
  await fs.mkdir(staticRoot)
  await fs.writeFile(path.join(staticRoot, 'index.html'), '<html></html>', 'utf8')
  const httpApiToken = 'visunovia-test-http-authorization-token'

  const server = await startFrontendServer({
    port: 0,
    staticRoot,
    app: createTestApp(path.join(root, 'user-data')),
    state: createBackendState(),
    httpApiToken,
    // R2-25：只能显式放行开发服务器 origin
    allowedOrigins: ['http://127.0.0.1:32423'],
  })
  t.after(() => server.close())
  const port = new URL(server.url).port
  const authorization = { Authorization: `Bearer ${httpApiToken}` }

  function fetchRaw(url, headers = {}) {
    return new Promise((resolve, reject) => {
      const request = http.request(url, { method: 'GET', headers: { ...authorization, ...headers } }, (response) => {
        const chunks = []
        response.on('data', chunk => chunks.push(chunk))
        response.on('end', () => resolve({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }))
      })
      request.on('error', reject)
      request.end()
    })
  }

  const evilOrigin = await fetchRaw(`${server.url}api/system/health`, { Host: `127.0.0.1:${port}`, Origin: 'http://evil.example.com' })
  assert.equal(evilOrigin.status, 403, 'cross-origin browser requests must be rejected')

  const evilHost = await fetchRaw(`${server.url}api/system/health`, { Host: 'intranet.example.com' })
  assert.equal(evilHost.status, 403, 'non-loopback Host headers must be rejected')

  const noOrigin = await fetchRaw(`${server.url}api/system/health`, { Host: `127.0.0.1:${port}` })
  assert.equal(noOrigin.status, 200, 'authenticated non-browser requests can omit Origin')
  const noCredential = await fetchRaw(`${server.url}api/system/health`, { Authorization: '' })
  assert.equal(noCredential.status, 401, 'loopback by itself does not authenticate the request')
  assert.equal((await fetchRaw(`${server.url}api/system/health`, { Authorization: 'Bearer invalid-token' })).status, 401)
  const basic = `Basic ${Buffer.from(`visunovia:${httpApiToken}`).toString('base64')}`
  assert.equal((await fetchRaw(server.url, { Authorization: basic, 'Sec-Fetch-Site': 'none' })).status, 200)
  assert.equal((await fetchRaw(`${server.url}api/system/health`, { Authorization: basic, 'Sec-Fetch-Site': 'same-origin' })).status, 200)
  assert.equal((await fetchRaw(`${server.url}api/system/health`, { Authorization: basic, 'Sec-Fetch-Site': 'same-site' })).status, 401)

  const ownOrigin = await fetchRaw(`${server.url}api/system/health`, { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` })
  assert.equal(ownOrigin.status, 200, 'own origin stays allowed')
  assert.equal(ownOrigin.headers['access-control-allow-origin'], `http://127.0.0.1:${port}`)

  const ownOriginAlias = await fetchRaw(`${server.url}api/system/health`, { Host: `127.0.0.1:${port}`, Origin: `http://localhost:${port}` })
  assert.equal(ownOriginAlias.status, 200, 'localhost alias of own origin stays allowed')

  const devOrigin = await fetchRaw(`${server.url}api/system/health`, { Host: `127.0.0.1:${port}`, Origin: 'http://127.0.0.1:32423' })
  assert.equal(devOrigin.status, 200, 'explicitly configured dev origin stays allowed')

  // R2-25：另一个本机端口的网页不再被视为可信（旧实现会反射它的 Origin）
  const otherLoopback = await fetchRaw(`${server.url}api/system/health`, { Host: `127.0.0.1:${port}`, Origin: 'http://127.0.0.1:45999' })
  assert.equal(otherLoopback.status, 403, 'arbitrary loopback origin must be rejected')
  assert.equal(otherLoopback.headers['access-control-allow-origin'], undefined, 'rejected origins must not receive ACAO')

  const nullOrigin = await fetchRaw(`${server.url}api/system/health`, { Host: `127.0.0.1:${port}`, Origin: 'null' })
  assert.equal(nullOrigin.status, 403, 'opaque ("null") origin must be rejected')

  const customScheme = await fetchRaw(`${server.url}api/system/health`, { Host: `127.0.0.1:${port}`, Origin: 'visunovia://app' })
  assert.equal(customScheme.status, 200, 'packaged page origin stays allowed')
  assert.equal(customScheme.headers['access-control-allow-origin'], 'visunovia://app')
})

test('MCP upsert_node refuses to persist dangling connections', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-mcp-conn-'))
  const staticRoot = path.resolve(__dirname, '..', 'www_build')
  const app = createTestApp(path.join(root, 'user-data'))
  const state = createBackendState()
  const mcpToken = 'visunovia-test-mcp-authorization-token'
  const server = await startFrontendServer({ port: 0, staticRoot, app, state, mcpToken, httpApiToken: null })
  t.after(async () => {
    await server.close()
    await fs.rm(root, { recursive: true, force: true })
  })
  const desktopRead = await handleBackendRequest({ method: 'GET', url: '/system/health' }, app, state)
  assert.equal(desktopRead.status, 200)
  assert.equal((await fetch(`${server.url}api/system/health`)).status, 403)
  await handleBackendRequest({ method: 'PUT', url: '/settings', data: { McpEnabled: true } }, app, state)

  async function mcpRequest(method, params, id) {
    const response = await fetch(`${server.url}mcp`, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mcpToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    })
    assert.equal(response.status, 200)
    const responseText = await response.text()
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      const dataLine = responseText.split(/\r?\n/).find(line => line.startsWith('data: '))
      assert.ok(dataLine, 'MCP SSE response must contain a data event')
      return JSON.parse(dataLine.slice('data: '.length))
    }
    return JSON.parse(responseText)
  }

  async function callTool(name, arguments_, id) {
    const response = await mcpRequest('tools/call', { name, arguments: arguments_ }, id)
    assert.equal(response.error, undefined)
    assert.equal(response.result.isError, undefined)
    return JSON.parse(response.result.content[0].text)
  }

  await mcpRequest('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } }, 1)
  await callTool('create_project', { name: 'MCP Conn Project', path: root }, 2)

  const result = await callTool('upsert_node', {
    sceneId: 'start',
    node: { id: 'mcp-node', type: 'DialogueNode', data: { text: '来自 MCP' } },
    connectFrom: 'nonexistent-node',
  }, 3)
  assert.ok(Array.isArray(result.warnings) && result.warnings.some(w => w.includes('nonexistent-node')), 'missing connect target must be surfaced as a warning')
  assert.ok(result.node, 'node itself must still be created')

  const graph = await callTool('get_scene_graph', { sceneId: 'start' }, 4)
  const dangling = graph.connections.filter(conn => conn.from.nodeId === 'nonexistent-node' || conn.to.nodeId === 'nonexistent-node')
  assert.equal(dangling.length, 0, 'no connection may reference the missing node')
})
