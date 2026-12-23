const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { GameRuntime, normalizeSceneGraph, applyCharacterControls } = require('../Visunovia.Core/src/index.mjs')

test('character effects keep the original actor until an exit removes only its slot', () => {
  for (const action of ['exitLeft', 'exitRight', 'shakeFallExit']) {
    const runtime = new GameRuntime()
    applyCharacterControls(runtime, [
      { slot: '1', mode: 'show', character: 'A', sprite: 'a.png', position: 'right' },
      { slot: '2', mode: 'show', character: 'B', sprite: 'b.png', position: 'left' },
    ])
    const original = structuredClone(runtime.characterSlots)
    for (const mode of ['rotate180', 'moveReturn']) {
      applyCharacterControls(runtime, [{ slot: '1', mode, character: 'old', position: 'left' }, { slot: '3', mode }])
      assert.deepEqual(runtime.characterSlots, original)
    }
    applyCharacterControls(runtime, [{ slot: '1', action }])
    original.delete('1')
    assert.deepEqual(runtime.characterSlots, original)
  }
})

function scene(id, steps) {
  const nodes = steps.map(([id, type, data = {}]) => ({ id, type: type + 'Node', data }))
  const connections = nodes.slice(1).map((n, i) => ({
    id: 'e' + i, from: { nodeId: nodes[i].id, port: 'execOut' }, to: { nodeId: n.id, port: 'execIn' },
  }))
  return { id, nodes, connections }
}

function control(id, ...commands) {
  return [id, 'CharacterControl', { characterControlsJson: JSON.stringify(commands) }]
}

const start = scene('start', [
  ['s', 'Start'],
  control('show',
    { slot: '1', mode: 'show', character: 'B', position: 'right', sprite: 'b.png' },
    { slot: '4', mode: 'show', character: 'A', position: 'left', sprite: 'a.png' }),
  control('move',
    { slot: '1', action: 'move', toPosition: 'left' },
    { slot: '4', mode: 'move', position: 'left', toPosition: 'right', expression: 'default' }),
  ['pause', 'Logic', { subType: 'delay', duration: 2 }],
  ['set', 'Logic', { subType: 'setVariable', varName: 'ran', value: '1', operation: 'add' }],
  ['line', 'Dialogue', { speakerCharacterId: 'A', speakerSlot: '1', text: 'moved' }],
  control('swap', { slot: '1', mode: 'move', character: 'A' }, { slot: '4', mode: 'move', character: 'B' }),
  ['swapLine', 'Dialogue', { speakerCharacterId: 'B', speakerSlot: '1', text: 'swapped' }],
  control('exit', { slot: '4', mode: 'hide' }),
  ['off', 'Dialogue', { speakerCharacterId: 'B', speakerSlot: '1', text: 'offstage' }],
  ['event', 'CustomEvent', { vnScript: 'VNScripts/demo.vnscript' }],
  ['jump', 'End', { eventType: 'jump_to_scene', sceneId: 'finish' }],
])
const finish = scene('finish', [
  ['s', 'Start'], ['line', 'Dialogue', { speakerSlot: 'all', text: 'narration' }],
  ['end', 'End', { eventType: 'return_to_menu' }],
])
const manifest = { title: 'Parity', entryScene: 'start', scenes: ['start', 'finish'],
  saveAliases: { start: { oldPause: 'pause', oldLine: 'line', line: 'off' } } }
const commands = [
  { kind: 'say', args: ['first', 'A'] },
  { kind: 'setVariable', args: ['done', true] },
  { kind: 'say', args: ['second', 'B'] },
]
const moved = ['1:B:left:b.png', '4:A:right:a.png']
const expectedLines = [
  { point: 'start/line:A:moved', actors: moved, calls: 0, vars: { ran: 1 } },
  { point: 'start/swapLine:B:swapped', actors: ['1:A:right:a.png', '4:B:left:b.png'], calls: 0, vars: { ran: 1 } },
  { point: 'start/off:B:offstage', actors: ['1:A:right:a.png'], calls: 0, vars: { ran: 1 } },
  { point: 'start/event:A:first', actors: ['1:A:right:a.png'], calls: 1, vars: { ran: 1 }, pending: commands.slice(1) },
  { point: 'start/event:B:second', actors: ['1:A:right:a.png'], calls: 1, vars: { ran: 1, done: true } },
  { point: 'finish/line::narration', actors: [], calls: 1, vars: { ran: 1, done: true } },
]

function nativeTrace(root) {
  const stdout = execFileSync('dotnet', ['run', '--project', path.join(__dirname, 'playback-parity/Parity.csproj'),
    '-c', 'Release', '--', root], { encoding: 'utf8', windowsHide: true, timeout: 120000 })
  const row = stdout.split(/\r?\n/).find(line => line.startsWith('TRACE '))
  assert.ok(row, stdout)
  return JSON.parse(row.slice(6))
}

async function playerTrace(t, root, remaining) {
  const player = path.resolve(__dirname, '../Visunovia.Player')
  const vite = require.resolve('vite/package.json', { paths: [player] })
  const { createServer } = await import(pathToFileURL(path.join(path.dirname(vite), 'dist/node/index.js')).href)
  const server = await createServer({
    configFile: false, root: player, appType: 'custom',
    resolve: { alias: { '@core': path.resolve(__dirname, '../Visunovia.Core/src/index.mjs') } },
    server: { middlewareMode: true, hmr: false, watch: null },
  })
  t.after(() => server.close())
  const { game } = await server.ssrLoadModule('/src/state/gameState.ts')
  const { GameSession } = await server.ssrLoadModule('/src/runtime/gameSession.ts')
  const { restorePosition } = await server.ssrLoadModule('/src/runtime/restorePosition.ts')
  const { playerApi } = await server.ssrLoadModule('/src/core/api.ts')
  const session = new GameSession()
  game.manifest = manifest
  game.prefs.textSpeed = 0
  session.runtime = new GameRuntime({ manifest })
  let calls = 0
  let now = 0
  const trace = []
  const saved = new Map()
  // Leave scene execution, command queuing, character projection and save/resume on the production path.
  global.window = { visunoviaPlayer: { invokeVnScript: async ref => {
    if (!ref) return
    calls++
    return { commands: structuredClone(commands) }
  } } }
  t.after(() => { session.returnToTitle(); delete global.window })
  session.assemblies = { onSceneStart() {}, onSceneEnd() {}, onDialogue() {}, onVariableSet() {} }
  session.saves = {
    write(record) { saved.set(record.slot, JSON.parse(JSON.stringify(record))) },
    read(slot) { return Promise.resolve(structuredClone(saved.get(slot))) },
  }
  playerApi.writePersistent = async () => ({})
  playerApi.scene = async id => JSON.parse(fs.readFileSync(path.join(root, 'Scripts/Main', id + '.lor'), 'utf8'))
  const graph = normalizeSceneGraph(await playerApi.scene('start'), 'start')
  const old = { sceneId: 'start', nodeId: 'oldPause', runtime: { callStack: [{ sceneId: 'start', nodeId: 'oldLine' }] } }
  const mapped = restorePosition(graph, old, manifest.saveAliases)
  assert.equal(mapped.runtime.callStack[0].nodeId, 'line')
  assert.equal(old.runtime.callStack[0].nodeId, 'oldLine')
  assert.deepEqual(restorePosition(graph, mapped, manifest.saveAliases), mapped)
  const legacy = { sceneId: 'start', nodeId: 'oldLine', runtime: { variables: { ran: 1 } } }
  assert.deepEqual(restorePosition(graph, legacy, manifest.saveAliases), { ...legacy, nodeId: 'line' })
  for (const invalid of [
    { nodeId: 'absent' },
    { nodeId: 'line', delayRemainingMs: 1000 },
    { nodeId: 'pause', delayRemainingMs: -1 },
    { nodeId: 'line', pendingCommands: commands },
    { nodeId: 'event', pendingCommands: [{ kind: 'unsupported', args: ['x', 'y'] }] },
    { nodeId: 'event', pendingCommands: [{ kind: 'playSfx', args: ['sound.wav', 2] }] },
    { runtime: { callStack: [{ sceneId: 'finish', nodeId: 'line' }] } },
  ]) assert.equal(restorePosition(graph, { ...legacy, ...invalid }, manifest.saveAliases), null)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(performance, 'now', () => now)
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const advanceClock = async ms => { now += ms; t.mock.timers.tick(ms); await settle() }
  function record(point) {
    const actors = game.characters.map(c => [c.slot, c.characterId, c.position, c.sprite].join(':'))
    trace.push({ point, actors, calls, vars: { ...session.runtime.variables } })
  }
  const playing = session.startGame()
  await settle()
  assert.equal(session.runner.currentNodeId, 'pause')
  await advanceClock(750)
  session.openOverlay('save')
  await advanceClock(3000)
  assert.equal(await session.saveToSlot('test'), true)
  saved.get('test').snapshot.nodeId = 'oldPause'
  const bad = structuredClone(saved.get('test'))
  bad.snapshot.runtime.callStack = [{ sceneId: 'start', nodeId: 'deleted' }]
  saved.set('bad', bad)
  const live = session.runner
  assert.equal(await session.loadFromSlot('bad'), false)
  assert.equal(session.runner, live)
  assert.equal(await session.loadFromSlot('test'), true)
  await playing
  await settle()
  session.advance()
  record('delay:' + session.delay.remainingMs)
  await advanceClock(remaining - 1)
  assert.equal(session.runner.currentNodeId, 'pause')
  await advanceClock(1)
  for (let i = 0; game.screen === 'stage' && i < 12; i++) {
    const { speaker, text } = game.dialogue
    record([session.runner.graph.id + '/' + session.runner.currentNodeId, speaker, text].join(':'))
    if (text === 'first') {
      assert.equal(await session.saveToSlot('script'), true)
      trace.at(-1).pending = saved.get('script').snapshot.pendingCommands
      assert.equal(await session.loadFromSlot('script'), true)
    } else session.advance()
    await settle()
  }
  record(game.screen)
  return trace
}

for (const { duration, remaining, eventType, screen } of [
  { duration: 2, remaining: 1250, eventType: 'return_to_menu', screen: 'title' },
  { duration: 8.037, remaining: 7287, eventType: 'end_game', screen: 'end' },
]) test('同一 LOR 跨引擎回归：角色换位、延时读档、脚本命令、跳场和 ' + eventType, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-parity-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'Scripts/Main'), { recursive: true })
  fs.writeFileSync(path.join(root, 'project.json'), JSON.stringify(manifest))
  fs.writeFileSync(path.join(root, 'commands.json'), JSON.stringify(commands))
  const scenes = structuredClone([start, finish])
  scenes[0].nodes.find(node => node.id === 'pause').data.duration = duration
  scenes[1].nodes.find(node => node.id === 'end').data.eventType = eventType
  for (const scene of scenes) fs.writeFileSync(path.join(root, 'Scripts/Main', scene.id + '.lor'), JSON.stringify(scene))
  const native = nativeTrace(root)
  assert.deepEqual(native, [
    { point: 'delay:' + remaining, actors: moved, calls: 0, vars: {} },
    ...expectedLines,
    { point: screen, actors: [], calls: 1, vars: { ran: 1, done: true } },
  ])
  const player = await playerTrace(t, root, remaining)
  assert.deepEqual(player, native)
})
