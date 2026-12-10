// N-2：回退（rollback）语义。
// GameClient 需要 DOM 才能实例化，这里验证回退依赖的**引擎保证**：
//  1) 快照 = 进入某节点那一刻的完整状态（变量 / 立绘 / 背景 / 历史）
//  2) 用快照 + startNodeId 重跑，会重新经过同一句台词并产生相同的后续状态
//  3) 历史栈有上限，回退不会无限增长
const test = require('node:test')
const assert = require('node:assert')
const {
  GameRuntime,
  normalizeSceneGraph,
  SceneRunner,
} = require('../Visunovia.Core/src/index.mjs')

function build() {
  const nodes = [
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'set', type: 'LogicNode', data: { subType: 'setVariable', varName: 'trust', value: '5' } },
    { id: 'd1', type: 'DialogueNode', data: { text: '第一句', voiceCount: '0' } },
    { id: 'set2', type: 'LogicNode', data: { subType: 'setVariable', varName: 'trust', value: '1', operation: 'add' } },
    { id: 'd2', type: 'DialogueNode', data: { text: '第二句', voiceCount: '0' } },
    { id: 'ed', type: 'EndNode', data: {} },
  ]
  const connections = [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'set', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'set', port: 'execOut' }, to: { nodeId: 'd1', port: 'execIn' } },
    { id: 'c3', from: { nodeId: 'd1', port: 'execOut' }, to: { nodeId: 'set2', port: 'execIn' } },
    { id: 'c4', from: { nodeId: 'set2', port: 'execOut' }, to: { nodeId: 'd2', port: 'execIn' } },
    { id: 'c5', from: { nodeId: 'd2', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
  ]
  return normalizeSceneGraph({ id: 's', nodes, connections }, 's')
}

test('N-2: 每句台词的快照记录「进入该节点时」的变量值', async () => {
  const graph = build()
  const runtime = new GameRuntime()
  const points = []
  const driver = {
    async showDialogue(entry) {
      // 模拟 GameClient.pushRollbackPoint：显示前抓快照
      points.push({ text: entry.text, nodeId: this.runner.currentNodeId, trust: runtime.variables.trust })
    },
  }
  const runner = new SceneRunner({ graph, runtime, driver })
  driver.runner = runner
  await runner.run()

  assert.deepStrictEqual(points, [
    { text: '第一句', nodeId: 'd1', trust: 5 },
    { text: '第二句', nodeId: 'd2', trust: 6 },
  ], '第二句前的快照必须包含前面 set2 的效果')
})

test('N-2: 用回退点重跑，会重新显示该句并复现后续状态', async () => {
  const graph = build()
  const runtime = new GameRuntime()

  // 1) 首次运行到结束，记录第二句之前的快照
  let rollbackPoint = null
  const firstDriver = {
    async showDialogue(entry) {
      if (entry.text === '第二句' && !rollbackPoint) {
        rollbackPoint = { runtime: runtime.snapshot(), nodeId: 'd2' }
      }
    },
  }
  await new SceneRunner({ graph, runtime, driver: firstDriver }).run()
  assert.strictEqual(runtime.variables.trust, 6)

  // 2) 回退：恢复快照 + 从 d2 重跑
  const spoken = []
  runtime.restore(rollbackPoint.runtime)
  assert.strictEqual(runtime.variables.trust, 6, '恢复到进入 d2 时的状态')
  await new SceneRunner({
    graph,
    runtime,
    driver: { async showDialogue(entry) { spoken.push(entry.text) } },
  }).run({ startNodeId: rollbackPoint.nodeId })

  assert.deepStrictEqual(spoken, ['第二句'], '从该节点重跑，不会重放第一句')
  assert.strictEqual(runtime.variables.trust, 6, '后续状态一致，没有二次累加')
})

test('N-2: 回退到更早的位置，变量会真正回滚（区分「回退」与「翻历史文本」）', async () => {
  const graph = build()
  const runtime = new GameRuntime()
  let pointAtD1 = null
  await new SceneRunner({
    graph,
    runtime,
    driver: {
      async showDialogue(entry) {
        if (entry.text === '第一句') pointAtD1 = runtime.snapshot()
      },
    },
  }).run()
  assert.strictEqual(runtime.variables.trust, 6)

  runtime.restore(pointAtD1)
  assert.strictEqual(runtime.variables.trust, 5, '回到第一句时 trust 必须是 5，不是 6')
})

test('N-2: 历史记录上限 500 条（回退栈不会无限增长的内存侧保证）', () => {
  const runtime = new GameRuntime()
  for (let i = 0; i < 620; i += 1) runtime.pushHistory({ scene: 's', speaker: '', text: `第 ${i} 句` })
  assert.strictEqual(runtime.history.length, 500)
  assert.strictEqual(runtime.history[runtime.history.length - 1].text, '第 619 句')
})

test('N-2: 快照可 JSON 往返（存档/回退存的是纯数据，不含 Map）', () => {
  const runtime = new GameRuntime()
  runtime.setVariable('trust', 2)
  runtime.characterSlots.set('1', { characterId: 'c1', position: 'center', sprite: 'a.png', displayName: '甲' })
  runtime.currentBackground = 'bg/room.webp'

  const roundTrip = JSON.parse(JSON.stringify(runtime.snapshot()))
  const restored = new GameRuntime()
  restored.restore(roundTrip)
  assert.strictEqual(restored.variables.trust, 2)
  assert.strictEqual(restored.currentBackground, 'bg/room.webp')
  assert.strictEqual(restored.characterSlots.get('1').characterId, 'c1')
})
