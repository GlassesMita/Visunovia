const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')
const { decodeIpcMultipart } = require('../apps/editor-desktop/lib/ipcMultipart.cjs')

test('persists recently opened projects', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-backend-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const userData = path.join(root, 'user-data')
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => userData,
  }

  const createResponse = await handleBackendRequest({
    method: 'POST',
    url: '/project/new',
    data: { name: 'Recent Test', path: root },
  }, app, createBackendState())
  assert.equal(createResponse.data.success, true)

  const restoredState = createBackendState()
  const currentResponse = await handleBackendRequest({
    method: 'GET',
    url: '/project/currentProject',
  }, app, restoredState)
  assert.equal(currentResponse.data.data, null)

  const recentResponse = await handleBackendRequest({
    method: 'GET',
    url: '/project/recentProjects',
  }, app, restoredState)
  assert.equal(recentResponse.data.success, true)
  assert.equal(recentResponse.data.data.length, 1)
  assert.equal(recentResponse.data.data[0].name, 'Recent Test')
  assert.equal(recentResponse.data.data[0].path, path.join(root, 'Recent Test', 'Project.tlor'))
  assert.ok(Date.parse(recentResponse.data.data[0].lastOpened))
})

test('creates a visible custom scripts asset directory for new projects', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-custom-scripts-directory-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const response = await handleBackendRequest({
    method: 'POST',
    url: '/project/new',
    data: { name: 'Custom Scripts Directory Test', path: root },
  }, app, createBackendState())
  assert.equal(response.data.success, true)

  const scriptsDirectory = path.join(root, 'Custom Scripts Directory Test', 'Assets', 'CustomScripts')
  assert.equal((await fs.stat(scriptsDirectory)).isDirectory(), true)
})

test('desktop multipart uploads preserve file bytes, names and relative paths', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-multipart-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  const projectName = 'Multipart Fixture'
  const created = await handleBackendRequest({
    method: 'POST', url: '/project/new', data: { name: projectName, path: root },
  }, app, state)
  assert.equal(created.status, 200)
  const assets = path.join(root, projectName, 'Assets')
  const content = Uint8Array.of(0, 0xFF, 0x80, 0x0D, 0x0A)
  const filename = '素材;原稿.bin'
  const relativePath = `Nested/${filename}`
  const decode = (entries) => decodeIpcMultipart(structuredClone(entries))
  const upload = (url, entries) => handleBackendRequest({ method: 'POST', url, data: decode(entries) }, app, state)

  const nested = await upload('/project/assets/import', [
    ['targetDirectory', root], ['targetDirectory', assets],
    ['relativePath', filename], ['relativePath', relativePath],
    ['file', { filename, contentType: 'application/x-binary', bytes: content.buffer }],
  ])
  assert.equal(nested.status, 200)
  assert.deepEqual(await fs.readFile(path.join(assets, relativePath)), Buffer.from(content))

  const pairedFiles = [
    ['file', { filename, contentType: 'application/x-binary', bytes: content.buffer }],
    ['file', { filename: 'empty.bin', contentType: 'application/octet-stream', bytes: new ArrayBuffer(0) }],
  ]
  const { files } = decode(pairedFiles)
  assert.deepEqual(files.file.map(({ filename, contentType }) => [filename, contentType]), [
    [filename, 'application/x-binary'], ['empty.bin', 'application/octet-stream'],
  ])
  assert.ok(files.file.every(({ buffer }) => Buffer.isBuffer(buffer)))
  const multiple = await upload('/project/assets/import', [['targetDirectory', assets], ...pairedFiles])
  assert.equal(multiple.status, 200)
  assert.deepEqual(await fs.readFile(path.join(assets, filename)), Buffer.from(content))
  assert.equal((await fs.stat(path.join(assets, 'empty.bin'))).size, 0)

  const text = '蓝图对白。'
  const jsonFilename = '蓝图.json'
  const document = JSON.stringify({ nodes: [{ id: 'dialogue', type: 'DialogueNode', data: { text } }] })
  const json = await upload('/json/upload/start', [
    ['file', { filename: jsonFilename, contentType: 'application/json', bytes: new TextEncoder().encode(document).buffer }],
  ])
  assert.equal(json.status, 200)
  assert.equal(json.data.data.fileName, jsonFilename)
  const graph = await handleBackendRequest({ method: 'GET', url: '/scenegraphs/start' }, app, state)
  assert.equal(graph.data.data.nodes.find((node) => node.id === 'dialogue').data.text, text)
})

test('reports non-zero space for mounted Windows drives', { skip: process.platform !== 'win32' }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-drives-'))
  try {
    const app = {
      getAppPath: () => path.resolve(__dirname, '..'),
      getPath: () => root,
    }
    const response = await handleBackendRequest({ method: 'GET', url: '/FileBrowser/drives' }, app, createBackendState())
    const systemDrive = `${path.parse(process.cwd()).root.slice(0, 2)}`.toUpperCase()
    const drive = response.data.data.find(item => item.letter.toUpperCase() === systemDrive)
    assert.ok(drive)
    assert.ok(drive.totalSpace > 0)
    assert.ok(drive.freeSpace > 0)
    assert.ok(drive.totalSpace >= drive.freeSpace)
    assert.ok(drive.fileSystem)
    assert.equal(drive.name.includes('\uFFFD'), false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('preserves scene connections after save and reopen', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-connections-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  await handleBackendRequest({
    method: 'POST',
    url: '/project/new',
    data: { name: 'Connection Test', path: root },
  }, app, state)

  const connection = {
    uuid: 'start:execOut->end:execIn',
    id: 'start:execOut->end:execIn',
    sourceNodeUuid: 'start',
    source: 'start',
    sourcePort: 'execOut',
    targetNodeUuid: 'end',
    target: 'end',
    targetPort: 'execIn',
  }
  const graph = {
    id: 'start',
    nodes: [
      { uuid: 'start', id: 'start', nodeType: 'StartNode', position: { x: 0, y: 0 }, properties: {}, nextNodeUuids: [] },
      { uuid: 'end', id: 'end', nodeType: 'EndNode', position: { x: 300, y: 0 }, properties: {}, nextNodeUuids: [] },
    ],
    connections: [connection],
  }
  const saveResponse = await handleBackendRequest({ method: 'PUT', url: '/scenegraphs/start', data: graph }, app, state)
  assert.equal(saveResponse.data.success, true)

  const reopenedState = createBackendState()
  await handleBackendRequest({
    method: 'POST',
    url: '/project/import',
    data: { projectPath: path.join(root, 'Connection Test') },
  }, app, reopenedState)
  const reopenedGraph = await handleBackendRequest({ method: 'GET', url: '/scenegraphs/start' }, app, reopenedState)
  assert.equal(reopenedGraph.data.data.connections.length, 1)
  assert.equal(reopenedGraph.data.data.connections[0].from.nodeId, 'start')
  assert.equal(reopenedGraph.data.data.connections[0].from.port, 'execOut')
  assert.equal(reopenedGraph.data.data.connections[0].to.nodeId, 'end')
  assert.equal(reopenedGraph.data.data.connections[0].to.port, 'execIn')
})

test('preserves LLM graph format with type properties and handle edges after restart', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-llm-scene-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  await handleBackendRequest({ method: 'POST', url: '/project/new', data: { name: 'LLM Scene Test', path: root } }, app, state)

  const llmGraph = {
    nodes: [
      { uuid: 'start-uuid', type: 'StartNode', position: { x: 320, y: 120 }, properties: {} },
      { uuid: 'dialogue-uuid', type: 'DialogueNode', position: { x: 640, y: 120 }, properties: { text: 'Persist me', unmanagedCharacter: 'Alice' } },
    ],
    edges: [{ source: 'start-uuid', target: 'dialogue-uuid', sourceHandle: 'execOut', targetHandle: 'execIn' }],
  }
  const saveResponse = await handleBackendRequest({ method: 'PUT', url: '/scenegraphs/start', data: llmGraph }, app, state)
  assert.equal(saveResponse.data.success, true)
  assert.equal(saveResponse.data.data.nodes[1].data.text, 'Persist me')

  const reopenedState = createBackendState()
  await handleBackendRequest({ method: 'POST', url: '/project/import', data: { projectPath: path.join(root, 'LLM Scene Test') } }, app, reopenedState)
  const reopenedGraph = await handleBackendRequest({ method: 'GET', url: '/scenegraphs/start' }, app, reopenedState)
  assert.equal(reopenedGraph.data.data.nodes.length, 2)
  assert.equal(reopenedGraph.data.data.nodes[1].data.text, 'Persist me')
  assert.equal(reopenedGraph.data.data.connections[0].from.nodeId, 'start-uuid')
  assert.equal(reopenedGraph.data.data.connections[0].to.nodeId, 'dialogue-uuid')
})

test('does not reuse same-named scene graphs across projects', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-scene-cache-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()

  for (const [projectName, nodeId] of [['First Project', 'first-node'], ['Second Project', 'second-node']]) {
    const createResponse = await handleBackendRequest({
      method: 'POST',
      url: '/project/new',
      data: { name: projectName, path: root },
    }, app, state)
    assert.equal(createResponse.data.success, true)

    const saveResponse = await handleBackendRequest({ method: 'PUT', url: '/scenegraphs/start', data: {
      id: 'start',
      nodes: [{ id: nodeId, type: 'EndNode', position: { x: 0, y: 0 }, data: {} }],
      connections: [],
    } }, app, state)
    assert.equal(saveResponse.data.success, true)
  }

  const secondProjectPath = path.join(root, 'Second Project')
  const importResponse = await handleBackendRequest({
    method: 'POST',
    url: '/project/import',
    data: { projectPath: secondProjectPath },
  }, app, state)
  assert.equal(importResponse.data.success, true)

  const sceneResponse = await handleBackendRequest({ method: 'GET', url: '/scenegraphs/start' }, app, state)
  assert.equal(sceneResponse.data.success, true)
  assert.equal(sceneResponse.data.data.nodes[0].id, 'second-node')
})

test('reads a secondary Lor scene through the project file endpoint', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-secondary-scene-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  await handleBackendRequest({
    method: 'POST',
    url: '/project/new',
    data: { name: 'Secondary Scene Test', path: root },
  }, app, state)

  const createResponse = await handleBackendRequest({
    method: 'POST',
    url: '/project/scenes',
    data: { sceneId: 'chapter-2' },
  }, app, state)
  assert.equal(createResponse.data.success, true)

  const scenePath = path.join(root, 'Secondary Scene Test', 'Scripts', 'Main', 'chapter-2.lor')
  const contentResponse = await handleBackendRequest({
    method: 'GET',
    url: '/project/file-content',
    params: { path: scenePath },
  }, app, state)
  assert.equal(contentResponse.status, 200)
  assert.equal(contentResponse.data.success, true)
  assert.equal(contentResponse.data.data.name, 'chapter-2.lor')
  assert.equal(JSON.parse(contentResponse.data.data.content).id, 'chapter-2')
})

test('opens a project with damaged LOR scenes without modifying disk', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-damaged-scene-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  const createResponse = await handleBackendRequest({
    method: 'POST',
    url: '/project/new',
    data: { name: 'Damaged Scene Test', path: root },
  }, app, state)
  assert.equal(createResponse.data.success, true)

  const projectPath = path.join(root, 'Damaged Scene Test')
  const damagedPath = path.join(projectPath, 'Scripts', 'Main', 'broken.lor')
  const damagedContent = '{"nodes": ['
  await fs.writeFile(damagedPath, damagedContent, 'utf8')

  const reopenedState = createBackendState()
  const importResponse = await handleBackendRequest({
    method: 'POST',
    url: '/project/import',
    data: { projectPath },
  }, app, reopenedState)

  // DATA-7：打开工程是只读操作。无法解析的 .lor 只记录警告、原样返回，
  // 绝不能被 rename 成 .backup 再覆盖成空场景，也不能让整个工程打不开。
  assert.equal(importResponse.status, 200)
  assert.equal(importResponse.data.success, true, 'a damaged .lor must not prevent opening the project')
  assert.deepEqual(importResponse.data.data.scenes.map(scene => scene.id).sort(), ['broken', 'start'])
  const importedBroken = importResponse.data.data.scenes.find(scene => scene.id === 'broken')
  assert.equal(importedBroken.content, damagedContent, 'the raw disk content must be returned as-is')
  assert.equal(importedBroken.invalid, true)
  assert.equal(await fs.readFile(damagedPath, 'utf8'), damagedContent, 'opening a project must not rewrite the damaged .lor')
  await assert.rejects(fs.access(`${damagedPath}.backup`), { code: 'ENOENT' }, 'no destructive .backup may be created')

  const sceneListResponse = await handleBackendRequest({
    method: 'GET',
    url: '/project/scenes',
    params: { projectPath },
  }, app, reopenedState)
  assert.deepEqual(sceneListResponse.data.data.map(scene => scene.id).sort(), ['broken', 'start'])
})

test('keeps the default scene and its settings in one LOR across Blueprint and VNS edits', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-canonical-lor-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  const request = (method, url, data) => handleBackendRequest({ method, url, data }, app, state)
  const created = await request('POST', '/project/new', { name: 'Single LOR', path: root })
  assert.equal(created.status, 200)
  const projectPath = path.join(root, 'Single LOR')
  const lorPath = path.join(projectPath, 'Scripts', 'Main', 'start.lor')
  const sidecarPath = path.join(projectPath, 'Settings', 'Editor', 'start.scenegraph.json')
  const readLor = async () => JSON.parse(await fs.readFile(lorPath, 'utf8'))
  const initial = await readLor()
  assert.equal(initial.sceneGraphAuthority, 'lor')
  assert.equal(initial.vns, undefined)
  assert.deepEqual(initial.nodes.map(node => node.type), ['StartNode', 'EndNode'])
  const sceneConfig = {
    background: 'Assets/Backgrounds/room.png',
    bgm: { path: 'Assets/Musics/theme.ogg', volume: 32, loop: false },
    speakerPlacement: [{ x: 42, y: 20 }],
  }
  const firstSave = await request('PUT', '/scenegraphs/start', {
    nodes: initial.nodes, connections: initial.connections, sceneConfig,
  })
  assert.equal(firstSave.status, 200)
  const blueprintSave = await request('PUT', '/scenegraphs/start', {
    nodes: firstSave.data.data.nodes, connections: firstSave.data.data.connections,
  })
  assert.equal(blueprintSave.status, 200)
  assert.deepEqual((await readLor()).sceneConfig, sceneConfig)
  await assert.rejects(fs.stat(sidecarPath), { code: 'ENOENT' })

  const opened = await request('GET', '/scenegraphs/start/vns')
  assert.equal(opened.status, 200)
  assert.equal(opened.data.data.content, null)
  assert.deepEqual(opened.data.data.graph.sceneConfig, sceneConfig)
  const source = 'Narrator: 开始。\nend\n'
  const { compileVns } = require('../Visunovia.Editor/src/script/vnsCompile.mjs')
  const scriptSave = await request('PUT', '/scenegraphs/start/vns', {
    content: source,
    revision: opened.data.data.revision,
    graph: compileVns(source, { sceneId: 'start' }).graph,
    refreshSource: true,
  })
  assert.equal(scriptSave.status, 200)
  const saved = await readLor()
  assert.equal(saved.vns.source, source)
  assert.deepEqual(saved.sceneConfig, sceneConfig)
  await assert.rejects(fs.stat(sidecarPath), { code: 'ENOENT' })
})

test('stores custom event source in an .actelia file instead of scene JSON', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-custom-event-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  await handleBackendRequest({
    method: 'POST',
    url: '/project/new',
    data: { name: 'Custom Event Test', path: root },
  }, app, state)

  const code = 'using System;\n\nEvent.CreateWindow(1, 100, 100, 1280, 720);\nExtension.Broadcast("ready");'
  const graph = {
    id: 'start',
    nodes: [{
      id: 'custom-event-1',
      type: 'CustomEventNode',
      position: { x: 0, y: 0 },
      data: { code },
    }],
    connections: [],
  }
  const saveResponse = await handleBackendRequest({ method: 'PUT', url: '/scenegraphs/start', data: graph }, app, state)
  assert.equal(saveResponse.data.success, true)
  assert.equal(saveResponse.data.data.nodes[0].data.code, code)
  assert.equal(saveResponse.data.data.nodes[0].data.scriptRef, 'Assets/CustomScripts/custom-event-1.actelia')

  const projectRoot = path.join(root, 'Custom Event Test')
  const scriptPath = path.join(projectRoot, 'Assets', 'CustomScripts', 'custom-event-1.actelia')
  assert.equal(await fs.readFile(scriptPath, 'utf8'), code)

  const persistedGraph = JSON.parse(await fs.readFile(path.join(projectRoot, 'Scripts', 'Main', 'start.lor'), 'utf8'))
  assert.equal(persistedGraph.nodes[0].data.code, undefined)
  assert.equal(persistedGraph.nodes[0].data.scriptRef, 'Assets/CustomScripts/custom-event-1.actelia')

  const reopenedState = createBackendState()
  await handleBackendRequest({
    method: 'POST',
    url: '/project/import',
    data: { projectPath: projectRoot },
  }, app, reopenedState)
  const reopenedGraph = await handleBackendRequest({ method: 'GET', url: '/scenegraphs/start' }, app, reopenedState)
  assert.equal(reopenedGraph.data.data.nodes[0].data.code, code)
})

test('loads custom event source from legacy .csx files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-legacy-custom-event-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  await handleBackendRequest({
    method: 'POST',
    url: '/project/new',
    data: { name: 'Legacy Custom Event Test', path: root },
  }, app, state)

  const projectRoot = path.join(root, 'Legacy Custom Event Test')
  const scriptPath = path.join(projectRoot, 'Assets', 'CustomScripts', 'legacy-event.csx')
  await fs.mkdir(path.dirname(scriptPath), { recursive: true })
  await fs.writeFile(scriptPath, 'Event.HideWindow(1);', 'utf8')
  const saveResponse = await handleBackendRequest({ method: 'PUT', url: '/scenegraphs/start', data: {
    id: 'start',
    nodes: [{ id: 'legacy-event', type: 'CustomEventNode', data: { code: 'Event.HideWindow(1);', scriptRef: 'Assets/CustomScripts/legacy-event.csx' } }],
    connections: [],
  } }, app, state)
  assert.equal(saveResponse.data.data.nodes[0].data.scriptRef, 'Assets/CustomScripts/legacy-event.csx')

  const reopenedState = createBackendState()
  await handleBackendRequest({ method: 'POST', url: '/project/import', data: { projectPath: projectRoot } }, app, reopenedState)
  const reopenedGraph = await handleBackendRequest({ method: 'GET', url: '/scenegraphs/start' }, app, reopenedState)
  assert.equal(reopenedGraph.data.data.nodes[0].data.scriptRef, 'Assets/CustomScripts/legacy-event.csx')
  assert.equal(reopenedGraph.data.data.nodes[0].data.code, 'Event.HideWindow(1);')
})

test('accepts custom event script references with different directory casing', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-custom-event-casing-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  await handleBackendRequest({
    method: 'POST',
    url: '/project/new',
    data: { name: 'Custom Event Casing Test', path: root },
  }, app, state)

  const response = await handleBackendRequest({ method: 'PUT', url: '/scenegraphs/start', data: {
    id: 'start',
    nodes: [{ id: 'case-event', type: 'CustomEventNode', data: { code: 'Event.ShowWindow(1);', scriptRef: 'assets/customscripts/case-event.actelia' } }],
    connections: [],
  } }, app, state)
  assert.equal(response.status, 200)
  assert.equal(response.data.success, true)
})

test('normalizes connections with fromHandle/toHandle after reopen', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-from-handle-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  await handleBackendRequest({ method: 'POST', url: '/project/new', data: { name: 'FromHandle Test', path: root } }, app, state)

  const llmGraph = {
    nodes: [
      { uuid: 'start-node', type: 'StartNode', position: { x: 80, y: 120 }, properties: {} },
      { uuid: 'dialogue-node', type: 'DialogueNode', position: { x: 400, y: 120 }, properties: { speaker: 'Test', text: 'Hello' } },
    ],
    connections: [
      { from: { nodeId: 'start-node' }, to: { nodeId: 'dialogue-node' }, fromHandle: 'execOut', toHandle: 'execIn' },
    ],
  }
  const saveResponse = await handleBackendRequest({ method: 'PUT', url: '/scenegraphs/start', data: llmGraph }, app, state)
  assert.equal(saveResponse.data.success, true)

  const reopenedState = createBackendState()
  await handleBackendRequest({ method: 'POST', url: '/project/import', data: { projectPath: path.join(root, 'FromHandle Test') } }, app, reopenedState)
  const reopenedGraph = await handleBackendRequest({ method: 'GET', url: '/scenegraphs/start' }, app, reopenedState)
  assert.equal(reopenedGraph.data.data.connections.length, 1)
  assert.equal(reopenedGraph.data.data.connections[0].from.nodeId, 'start-node')
  assert.equal(reopenedGraph.data.data.connections[0].from.port, 'execOut')
  assert.equal(reopenedGraph.data.data.connections[0].to.nodeId, 'dialogue-node')
  assert.equal(reopenedGraph.data.data.connections[0].to.port, 'execIn')
})

test('preserves node-level subType for EventNode after reopen', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-subtype-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  await handleBackendRequest({ method: 'POST', url: '/project/new', data: { name: 'SubType Test', path: root } }, app, state)

  const llmGraph = {
    nodes: [
      { uuid: 'start', type: 'StartNode', position: { x: 80, y: 120 }, properties: {} },
      { uuid: 'bgm-1', type: 'EventNode', position: { x: 400, y: 120 }, properties: {}, subType: 'playBgm' },
      { uuid: 'dialogue-1', type: 'DialogueNode', position: { x: 720, y: 120 }, properties: { speaker: 'Narrator', text: 'Scene starts' } },
    ],
    edges: [
      { source: 'start', target: 'bgm-1', sourceHandle: 'execOut', targetHandle: 'execIn' },
      { source: 'bgm-1', target: 'dialogue-1', sourceHandle: 'execOut', targetHandle: 'execIn' },
    ],
  }
  const saveResponse = await handleBackendRequest({ method: 'PUT', url: '/scenegraphs/start', data: llmGraph }, app, state)
  assert.equal(saveResponse.data.success, true)
  assert.equal(saveResponse.data.data.nodes[1].data.subType, 'playBgm')

  const reopenedState = createBackendState()
  await handleBackendRequest({ method: 'POST', url: '/project/import', data: { projectPath: path.join(root, 'SubType Test') } }, app, reopenedState)
  const reopenedGraph = await handleBackendRequest({ method: 'GET', url: '/scenegraphs/start' }, app, reopenedState)
  assert.equal(reopenedGraph.data.data.nodes.length, 3)
  assert.equal(reopenedGraph.data.data.nodes[1].data.subType, 'playBgm')
  assert.equal(reopenedGraph.data.data.nodes[1].type, 'EventNode')
  assert.equal(reopenedGraph.data.data.connections.length, 2)
})

test('handles full LLM dialogue scene with mixed edge formats', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-llm-full-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const state = createBackendState()
  await handleBackendRequest({ method: 'POST', url: '/project/new', data: { name: 'LLM Full Scene', path: root } }, app, state)

  const llmScene = {
    nodes: [
      { uuid: 'start', id: 'start', type: 'StartNode', position: { x: 80, y: 120 }, properties: {} },
      { uuid: 'bgm_start', id: 'bgm_start', type: 'EventNode', position: { x: 260, y: 120 }, properties: {}, subType: 'playBgm' },
      { uuid: 'dialogue-1', id: 'dialogue-1', type: 'DialogueNode', position: { x: 440, y: 120 }, properties: { speaker: '西梅汁', text: 'Hello world' } },
      { uuid: 'end', id: 'end', type: 'EndNode', position: { x: 620, y: 120 }, properties: {} },
    ],
    edges: [
      { source: 'start', target: 'bgm_start', sourceHandle: 'execOut', targetHandle: 'execIn' },
      { source: 'bgm_start', target: 'dialogue-1', sourceHandle: 'execOut', targetHandle: 'execIn' },
    ],
    connections: [
      { from: { nodeId: 'dialogue-1' }, to: { nodeId: 'end' }, fromHandle: 'execOut', toHandle: 'execIn' },
    ],
  }
  const saveResponse = await handleBackendRequest({ method: 'PUT', url: '/scenegraphs/start', data: llmScene }, app, state)
  assert.equal(saveResponse.data.success, true)
  assert.equal(saveResponse.data.data.nodes.length, 4)

  const reopenedState = createBackendState()
  await handleBackendRequest({ method: 'POST', url: '/project/import', data: { projectPath: path.join(root, 'LLM Full Scene') } }, app, reopenedState)
  const reopenedGraph = await handleBackendRequest({ method: 'GET', url: '/scenegraphs/start' }, app, reopenedState)
  assert.equal(reopenedGraph.data.data.nodes.length, 4)
  assert.equal(reopenedGraph.data.data.nodes[1].data.subType, 'playBgm')
  assert.equal(reopenedGraph.data.data.nodes[2].data.speaker, '西梅汁')
  assert.equal(reopenedGraph.data.data.nodes[2].data.text, 'Hello world')
  assert.equal(reopenedGraph.data.data.connections.length, 3)
  const conn = reopenedGraph.data.data.connections[0]
  assert.ok(conn.from.nodeId)
  assert.ok(conn.to.nodeId)
  assert.ok(conn.from.port)
  assert.ok(conn.to.port)
})
