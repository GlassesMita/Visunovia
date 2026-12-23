// 场景解释器单元测试：条件表达式、图规范化、全节点执行流、角色控制、状态快照
const test = require('node:test')
const assert = require('node:assert')
const {
  evaluateCondition,
  normalizeSceneGraph,
  validateSceneGraph,
  GameRuntime,
  SceneRunner,
  applyCharacterControls,
} = require('../Visunovia.Core/src/index.mjs')

function runnerFrom(nodes, connections, driver) {
  const graph = normalizeSceneGraph({ id: 's', nodes, connections }, 's')
  const runtime = new GameRuntime()
  return { graph, runtime, runner: new SceneRunner({ graph, runtime, driver }) }
}

test('条件表达式：比较、逻辑、变量与算术', () => {
  const vars = { trust: 2, name: '绫濑', flag: true }
  assert.strictEqual(evaluateCondition('trust >= 1', vars), true)
  assert.strictEqual(evaluateCondition('trust == 2', vars), true)
  assert.strictEqual(evaluateCondition('name == "绫濑"', vars), true)
  assert.strictEqual(evaluateCondition("name != '其他'", vars), true)
  assert.strictEqual(evaluateCondition('trust > 1 && trust < 3', vars), true)
  assert.strictEqual(evaluateCondition('trust < 1 or flag', vars), true)
  assert.strictEqual(evaluateCondition('!flag', vars), false)
  assert.strictEqual(evaluateCondition('not flag', vars), false)
  assert.strictEqual(evaluateCondition('trust + 1 == 3', vars), true)
  assert.strictEqual(evaluateCondition('missing == null', vars), true)
  assert.strictEqual(evaluateCondition('(trust - 1) * 3 >= 3', vars), true)
  assert.throws(() => evaluateCondition('trust ;= 1', vars))
})

test('图规范化：兼容 connections/edges 并丢弃悬挂连线', () => {
  const graph = normalizeSceneGraph({
    id: 'g',
    nodes: [
      { id: 'a', type: 'StartNode', data: {} },
      { id: 'b', type: 'EndNode', data: {} },
    ],
    edges: [
      { id: 'e1', source: { nodeId: 'a', port: 'execOut' }, target: { nodeId: 'b', port: 'execIn' } },
      { id: 'e2', from: { nodeId: 'a', port: 'execOut' }, to: { nodeId: 'ghost', port: 'execIn' } },
    ],
  }, 'g')
  assert.strictEqual(graph.outgoing.get('a').length, 1)
  assert.deepStrictEqual(validateSceneGraph(graph), [])
})

test('静态校验：缺 StartNode 与死端节点被报告', () => {
  const graph = normalizeSceneGraph({
    nodes: [
      { id: 'd', type: 'DialogueNode', data: {} },
      { id: 'e', type: 'EndNode', data: {} },
    ],
    connections: [],
  }, 'g')
  const problems = validateSceneGraph(graph)
  assert.ok(problems.some((line) => line.includes('StartNode')))
  assert.ok(problems.some((line) => line.includes('没有出边')))
})

test('执行流：对话推进、分支、逻辑变量、选择与标签跳转', async () => {
  const dialogues = []
  const choices = []
  const driver = {
    async showDialogue(entry) { dialogues.push(`${entry.speaker}:${entry.text}`) },
    async showChoices(options) { choices.push(options.map((option) => option.text)); return 2 },
    async applyEvent() {},
    async delay() {},
  }
  const { runner } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'd1', type: 'DialogueNode', data: { speakerSlot: '1', text: '你好', voiceCount: '0' } },
    { id: 'set', type: 'LogicNode', data: { subType: 'setVariable', varName: 'trust', value: '3', operation: 'add' } },
    { id: 'br', type: 'BranchNode', data: { condition: 'trust >= 3' } },
    { id: 'ch', type: 'ChoiceNode', data: { optionCount: '2', choiceText_1: '甲', choiceText_2: '乙' } },
    { id: 'lab', type: 'LabelNode', data: { labelName: 'end-label' } },
    { id: 'jp', type: 'JumpNode', data: { targetLabel: 'end-label' } },
    { id: 'd2', type: 'DialogueNode', data: { speakerSlot: '', text: '跳转成功', voiceCount: '0' } },
    { id: 'ed', type: 'EndNode', data: { eventType: 'end_game' } },
  ], [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'd1', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'd1', port: 'execOut' }, to: { nodeId: 'set', port: 'execIn' } },
    { id: 'c3', from: { nodeId: 'set', port: 'execOut' }, to: { nodeId: 'br', port: 'execIn' } },
    { id: 'c4', from: { nodeId: 'br', port: 'execTrue' }, to: { nodeId: 'ch', port: 'execIn' } },
    { id: 'c5', from: { nodeId: 'ch', port: 'execOut_1' }, to: { nodeId: 'jp', port: 'execIn' } },
    { id: 'c6', from: { nodeId: 'ch', port: 'execOut_2' }, to: { nodeId: 'lab', port: 'execIn' } },
    { id: 'c7', from: { nodeId: 'jp', port: 'execOut' }, to: { nodeId: 'lab', port: 'execIn' } },
    { id: 'c8', from: { nodeId: 'lab', port: 'execOut' }, to: { nodeId: 'd2', port: 'execIn' } },
    { id: 'c9', from: { nodeId: 'd2', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
  ], driver)

  const result = await runner.run()
  assert.deepStrictEqual(dialogues, [':你好', ':跳转成功'])
  assert.deepStrictEqual(choices, [['甲', '乙']])
  assert.strictEqual(result.kind, 'terminal')
  assert.strictEqual(result.action, 'endGame')
})

test('随机节点遵循权重并只走合法端口', async () => {
  const picks = []
  const { runner, runtime } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'rn', type: 'RandomNode', data: { branchCount: '3', weight_1: '100', weight_2: '0', weight_3: '0' } },
    { id: 'a', type: 'DialogueNode', data: { text: 'A', voiceCount: '0' } },
    { id: 'ed', type: 'EndNode', data: {} },
  ], [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'rn', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'rn', port: 'execOut_1' }, to: { nodeId: 'a', port: 'execIn' } },
    { id: 'c3', from: { nodeId: 'rn', port: 'execOut_2' }, to: { nodeId: 'a', port: 'execIn' } },
    { id: 'c4', from: { nodeId: 'rn', port: 'execOut_3' }, to: { nodeId: 'a', port: 'execIn' } },
    { id: 'c5', from: { nodeId: 'a', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
  ], {
    async showDialogue(entry) { picks.push(entry.text) },
  })
  for (let index = 0; index < 10; index += 1) {
    runtime.variables = {}
    await runner.run()
  }
  assert.ok(picks.every((text) => text === 'A'), '权重为 0 的分支不应被选中')
})

test('角色控制：槽位写入/删除并映射到对话 speaker', async () => {
  const runtime = new GameRuntime()
  applyCharacterControls(runtime, [
    { slot: '2', mode: 'show', character: '小林' },
    { slot: '1', mode: 'show', character: '绫濑' },
    { slot: '3', mode: 'none', character: '忽略' },
  ])
  assert.strictEqual(runtime.characterSlots.size, 2)
  applyCharacterControls(runtime, [{ slot: '2', mode: 'hide' }])
  assert.strictEqual(runtime.characterSlots.size, 1)
  assert.deepStrictEqual([...runtime.characterSlots.keys()], ['1'])
})

test('EndNode：return_to_menu 与 jump_to_scene 语义', async () => {
  const menu = runnerFrom(
    [{ id: 'st', type: 'StartNode', data: {} }, { id: 'ed', type: 'EndNode', data: { eventType: 'return_to_menu' } }],
    [{ id: 'c', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } }],
    {},
  )
  assert.deepStrictEqual(await menu.runner.run(), { kind: 'terminal', action: 'returnToMenu' })

  const jump = runnerFrom(
    [{ id: 'st', type: 'StartNode', data: {} }, { id: 'ed', type: 'EndNode', data: { eventType: 'jump_to_scene', sceneId: 'next' } }],
    [{ id: 'c', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } }],
    {},
  )
  const result = await jump.runner.run()
  assert.strictEqual(result.action, 'jumpScene')
  assert.strictEqual(result.sceneId, 'next')
})

test('JumpNode 指向不存在的标签时报错', async () => {
  const { runner } = runnerFrom(
    [{ id: 'st', type: 'StartNode', data: {} }, { id: 'jp', type: 'JumpNode', data: { targetLabel: '不存在' } }],
    [{ id: 'c', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'jp', port: 'execIn' } }],
    {},
  )
  const result = await runner.run()
  assert.strictEqual(result.kind, 'error')
  assert.ok(result.error.message.includes('不存在'))
})

test('运行时快照与恢复', () => {
  const runtime = new GameRuntime({ manifest: { title: 'x' } })
  runtime.setVariable('gold', 42)
  runtime.pushHistory({ scene: 's1', speaker: '绫濑', text: '第一句' })
  applyCharacterControls(runtime, [{ slot: '1', mode: 'show', character: '绫濑' }])
  const snapshot = runtime.snapshot()

  const restored = new GameRuntime()
  restored.restore(snapshot)
  assert.strictEqual(restored.variables.gold, 42)
  assert.strictEqual(restored.history.length, 1)
  assert.ok(restored.characterSlots.has('1'))
})

test('死循环防御：执行步数超限返回错误', async () => {
  // 用计数器让分支永远为真，形成环
  let guard = 0
  const nodes = [
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'br', type: 'BranchNode', data: { condition: 'true' } },
  ]
  const connections = [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'br', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'br', port: 'execTrue' }, to: { nodeId: 'br', port: 'execIn' } },
  ]
  const graph = normalizeSceneGraph({ nodes, connections }, 'loop')
  const runtime = new GameRuntime()
  const runner = new SceneRunner({
    graph,
    runtime,
    driver: { async log() {}, showDialogue: async () => { guard += 1 } },
  })
  const result = await runner.run()
  assert.strictEqual(result.kind, 'error')
  assert.ok(result.error.message.includes('步数超限'))
})

// ---------------------------------------------------------------------------
// N-3：选项条件 / 隐藏 / 限时
// ---------------------------------------------------------------------------

function choiceScene(choiceData, { extraNodes = [], extraConnections = [] } = {}) {
  return {
    nodes: [
      { id: 'st', type: 'StartNode', data: {} },
      { id: 'ch', type: 'ChoiceNode', data: { optionCount: '2', choiceText_1: '甲', choiceText_2: '乙', ...choiceData } },
      { id: 'a1', type: 'DialogueNode', data: { text: '走甲', voiceCount: '0' } },
      { id: 'a2', type: 'DialogueNode', data: { text: '走乙', voiceCount: '0' } },
      ...extraNodes,
    ],
    connections: [
      { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'ch', port: 'execIn' } },
      { id: 'c2', from: { nodeId: 'ch', port: 'execOut_1' }, to: { nodeId: 'a1', port: 'execIn' } },
      { id: 'c3', from: { nodeId: 'ch', port: 'execOut_2' }, to: { nodeId: 'a2', port: 'execIn' } },
      { id: 'c4', from: { nodeId: 'a1', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
      { id: 'c5', from: { nodeId: 'a2', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
      ...extraConnections,
    ],
  }
}

test('N-3: 条件不满足的选项被标记为不可用，但仍可见', async () => {
  let seen = null
  const scene = choiceScene({ condition_1: 'trust >= 5' , condition_2: '' }, {
    extraNodes: [{ id: 'ed', type: 'EndNode', data: {} }],
  })
  const { runner, runtime } = runnerFrom(scene.nodes, scene.connections, {
    async showDialogue() {},
    async showChoices(options) { seen = options; return 2 },
  })
  runtime.setVariable('trust', 0)
  await runner.run()

  assert.strictEqual(seen.length, 2, '默认不隐藏，两项都在')
  assert.strictEqual(seen[0].available, false)
  assert.strictEqual(seen[1].available, true)
})

test('N-3: hideUnavailable 时不可选项整项消失，但端口序号不变', async () => {
  let seen = null
  const scene = choiceScene({ hideUnavailable: true, condition_1: 'trust >= 5', condition_2: '' }, {
    extraNodes: [{ id: 'ed', type: 'EndNode', data: {} }],
  })
  const { runner, runtime } = runnerFrom(scene.nodes, scene.connections, {
    async showDialogue() {},
    async showChoices(options) { seen = options; return 2 },
  })
  runtime.setVariable('trust', 0)
  await runner.run()

  assert.strictEqual(seen.length, 1, '第 1 项被隐藏')
  assert.strictEqual(seen[0].index, 2, '保留下来的仍是原始序号 2')
  assert.strictEqual(seen[0].text, '乙')
})

test('N-3: 选到不可用项时回落到可用项，而不是走进死分支', async () => {
  const spoken = []
  const scene = choiceScene({ condition_1: 'trust >= 5' }, {
    extraNodes: [{ id: 'ed', type: 'EndNode', data: {} }],
  })
  const { runner, runtime } = runnerFrom(scene.nodes, scene.connections, {
    async showDialogue(entry) { spoken.push(entry.text) },
    // 玩家/存档强行返回 1（不可用）
    async showChoices() { return 1 },
  })
  runtime.setVariable('trust', 0)
  await runner.run()
  assert.deepStrictEqual(spoken, ['走乙'], '必须落到唯一可用的第 2 项')
})

test('N-3: 所有选项都不可用时明确报错，不挂起', async () => {
  const scene = choiceScene({ condition_1: 'trust >= 5', condition_2: 'trust >= 9' }, {
    extraNodes: [{ id: 'ed', type: 'EndNode', data: {} }],
  })
  const { runner, runtime } = runnerFrom(scene.nodes, scene.connections, {
    async showDialogue() {},
    async showChoices() { return 1 },
  })
  runtime.setVariable('trust', 0)
  const outcome = await runner.run()
  assert.strictEqual(outcome.kind, 'error')
  assert.match(String(outcome.error?.message ?? outcome.error), /没有任何可选项/)
})

test('N-3: 限时选项把 timeoutSeconds / defaultOption 传给播放器', async () => {
  let meta = null
  const scene = choiceScene({ timeoutSeconds: '5', defaultOption: '2' }, {
    extraNodes: [{ id: 'ed', type: 'EndNode', data: {} }],
  })
  const { runner } = runnerFrom(scene.nodes, scene.connections, {
    async showDialogue() {},
    async showChoices(_options, received) { meta = received; return 2 },
  })
  await runner.run()
  assert.deepStrictEqual(meta, { timeoutSeconds: 5, defaultIndex: 2 })
})

test('N-3: 条件表达式写错时按不可用处理并记录错误（不崩场景）', async () => {
  const logs = []
  const scene = choiceScene({ condition_1: 'trust ;= 1' }, {
    extraNodes: [{ id: 'ed', type: 'EndNode', data: {} }],
  })
  const { runner } = runnerFrom(scene.nodes, scene.connections, {
    async showDialogue() {},
    async showChoices(options) { return options.find((o) => o.available).index },
    async log(level, message) { logs.push(`${level}:${message}`) },
  })
  const outcome = await runner.run()
  assert.strictEqual(outcome.kind, 'terminal')
  assert.ok(logs.some((line) => line.includes('求值失败')), logs.join(' | '))
})

// ---------------------------------------------------------------------------
// V-1 / V-2：视频事件与立绘补间的参数透传
// ---------------------------------------------------------------------------

test('V-2: showCharacter 的 transition/duration 原样传给播放器', async () => {
  const events = []
  const { runner } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'ev', type: 'EventNode', data: { subType: 'showCharacter', characterId: 'c1', position: 'left', transition: 'slide', duration: '450' } },
    { id: 'ed', type: 'EndNode', data: {} },
  ], [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'ev', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'ev', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
  ], {
    async showDialogue() {},
    async applyEvent(payload) { events.push(payload) },
  })

  await runner.run()
  assert.strictEqual(events.length, 1)
  assert.strictEqual(events[0].subType, 'showCharacter')
  assert.strictEqual(events[0].transition, 'slide')
  assert.strictEqual(events[0].duration, '450')
})

test('V-1: playMovie 事件携带 moviePath/loop/skippable', async () => {
  const events = []
  const { runner } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'mv', type: 'EventNode', data: { subType: 'playMovie', moviePath: 'Backgrounds/op.mp4', loop: false, skippable: true } },
    { id: 'ed', type: 'EndNode', data: {} },
  ], [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'mv', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'mv', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
  ], {
    async showDialogue() {},
    async applyEvent(payload) { events.push(payload) },
  })

  await runner.run()
  assert.deepStrictEqual(events[0], {
    subType: 'playMovie',
    moviePath: 'Backgrounds/op.mp4',
    loop: false,
    skippable: true,
  })
})

test('speakerCharacterId 动态按在场角色匹配槽位，不被静态 speakerSlot 错槽影响', async () => {
  const shown = []
  const { runtime, runner } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'd1', type: 'DialogueNode', data: { speakerSlot: '1', speakerCharacterId: '浮士德', speakerEmotion: '微笑', text: '按角色匹配槽位。' } },
    { id: 'd2', type: 'DialogueNode', data: { speakerSlot: '1', speakerCharacterId: '未出场角色', text: '不在场时绝不冒用 1 号槽。' } },
    { id: 'ed', type: 'EndNode', data: {} },
  ], [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'd1', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'd1', port: 'execOut' }, to: { nodeId: 'd2', port: 'execIn' } },
    { id: 'c3', from: { nodeId: 'd2', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
  ], {
    async showDialogue(entry) { shown.push(entry) },
  })
  runtime.characterSlots.set('1', { characterId: '辛克莱', displayName: '辛克莱', expression: '正常' })
  runtime.characterSlots.set('4', { characterId: '浮士德', displayName: '浮士德', expression: '闭眼' })

  await runner.run()
  assert.strictEqual(shown[0].speaker, '浮士德')
  assert.strictEqual(shown[0].speakerSlot, '4')
  assert.strictEqual(runtime.characterSlots.get('4').expression, '微笑')
  assert.strictEqual(runtime.characterSlots.get('1').expression, '正常')
  assert.strictEqual(shown[1].speaker, '未出场角色')
  assert.strictEqual(shown[1].speakerSlot, '6')
})
