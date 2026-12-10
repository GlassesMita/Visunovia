const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { GameRuntime, normalizeSceneGraph, createSceneRunner } = require('../Visunovia.Core/src/index.mjs')
const { handleBackendRequest, createBackendState } = require('../apps/editor-desktop/backend.cjs')

test('call and return preserve the continuation through a JSON save', async () => {
  const nodes = [
    { id: 'start', type: 'StartNode' },
    { id: 'call', type: 'LogicNode', data: { subType: 'call', targetLabel: 'shared' } },
    { id: 'label', type: 'LabelNode', data: { labelName: 'shared' } },
    { id: 'shared', type: 'DialogueNode', data: { text: 'Shared scene' } },
    { id: 'return', type: 'LogicNode', data: { subType: 'return' } },
    { id: 'after', type: 'DialogueNode', data: { text: 'Continuation' } },
    { id: 'end', type: 'EndNode' },
  ]
  const connections = [['start', 'call'], ['call', 'after'], ['label', 'shared'], ['shared', 'return'], ['after', 'end']]
    .map(([from, to]) => ({ from: { nodeId: from, port: 'execOut' }, to: { nodeId: to, port: 'execIn' } }))
  const graph = normalizeSceneGraph({ id: 'start', nodes, connections })
  const runtime = new GameRuntime({ seed: 42 })
  let save
  const first = createSceneRunner({ graph, runtime, driver: { showDialogue(entry) {
    if (entry.nodeId === 'shared') {
      save = JSON.parse(JSON.stringify(runtime.snapshot()))
      first.abort()
    }
  } } })
  assert.equal((await first.run()).kind, 'aborted')
  const restored = new GameRuntime()
  restored.restore(save)
  assert.equal(runtime.random(), restored.random())
  const lines = []
  const resumed = createSceneRunner({ graph, runtime: restored, driver: { showDialogue: (entry) => lines.push(entry.text) } })
  assert.equal((await resumed.run({ startNodeId: 'return' })).kind, 'terminal')
  assert.deepEqual(lines, ['Continuation'])
  assert.deepEqual(restored.callStack, [])
})

test('named animations validate and reach the driver as reusable parallel tracks', async () => {
  const runtime = new GameRuntime({ manifest: { animations: {
    entrance: [{ characterId: 'Mika', steps: [{ x: 20 }, { rotation: -5, durationMs: 0, easing: 'ease-in' }] }],
  } } })
  const received = []
  const runner = createSceneRunner({ graph: {}, runtime, driver: { applyEvent: (payload) => received.push(payload.tracks) } })
  const node = { id: 'fx', type: 'EventNode', data: { subType: 'animateCharacter', animationName: 'entrance' } }
  assert.equal((await runner.executeNode(node)).kind, 'continue')
  assert.deepEqual(received[0], [{ characterId: 'Mika', steps: [
    { x: 20, durationMs: 300, easing: 'linear' }, { rotation: -5, durationMs: 0, easing: 'ease-in' },
  ] }])
  assert.equal((await runner.executeNode({ ...node, data: { ...node.data, animationName: 'missing' } })).kind, 'error')
})

test('editor folder rename updates graph, release graph, script and asset manifests', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-rename-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const old = path.join(root, 'Assets', 'Characters', 'Old Folder')
  const graphPath = path.join(root, 'Scripts', 'Main', 'start.lor')
  const editorGraph = path.join(root, 'Settings', 'Editor', 'start.scenegraph.json')
  const cast = path.join(root, 'Assets', 'Characters', 'Manifest.resona')
  await Promise.all([old, path.dirname(graphPath), path.dirname(editorGraph), path.join(root, 'Assets/Scripts')]
    .map((dir) => fs.mkdir(dir, { recursive: true })))
  const graph = { id: 'start', nodes: [{ id: 'd1', type: 'DialogueNode', data: {
    text: 'Assets/Characters/Old Folder/normal.png', sprite1: 'Old Folder/normal.png',
  } }], connections: [] }
  await Promise.all([
    fs.writeFile(graphPath, JSON.stringify(graph)),
    fs.writeFile(editorGraph, JSON.stringify(graph)),
    fs.writeFile(cast, JSON.stringify({ characters: [{ sprites: ['Old Folder/normal.png'] }] })),
    fs.writeFile(path.join(old, 'normal.png'), 'sample'),
  ])
  const state = createBackendState()
  state.currentProject = { projectPath: root }
  state.sceneGraphs.set('start', graph)
  const app = { getAppPath: () => path.resolve(__dirname, '..'), getPath: () => root }
  const rename = (target, newName) => handleBackendRequest({ method: 'PUT', url: '/project/assets/rename', data: { path: target, newName } }, app, state)
  const response = await rename(old, 'New Folder')
  assert.equal(response.status, 200, JSON.stringify(response))
  for (const file of [graphPath, editorGraph]) {
    const { data } = JSON.parse(await fs.readFile(file, 'utf8')).nodes[0]
    assert.equal(data.sprite1, 'New Folder/normal.png')
    assert.equal(data.text, graph.nodes[0].data.text)
  }
  assert.equal(JSON.parse(await fs.readFile(cast, 'utf8')).characters[0].sprites[0], 'New Folder/normal.png')
  assert.equal(state.sceneGraphs.get('start').nodes[0].data.sprite1, 'New Folder/normal.png')
  assert.equal(await fs.readFile(path.join(path.dirname(old), 'New Folder/normal.png'), 'utf8'), 'sample')
  const background = path.join(root, 'Assets/Backgrounds/Class Room')
  await fs.mkdir(background, { recursive: true })
  const script = path.join(root, 'Assets/Scripts/story.vns')
  await fs.writeFile(script, '背景 "Class Room/bg.png" 淡入 1\r\n旁白：Class Room/bg.png\r\n')
  assert.equal((await rename(background, 'Hall')).status, 200)
  assert.equal(await fs.readFile(script, 'utf8'), '背景 "Hall/bg.png" 淡入 1\r\n旁白：Class Room/bg.png\r\n')
})
