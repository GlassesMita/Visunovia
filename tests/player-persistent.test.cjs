// N-4：持久化变量（persistent）。
// 语义要点：不进存档快照（读档/重开不回滚）、条件表达式中本地变量优先、写盘走 driver。
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  GameRuntime,
  normalizeSceneGraph,
  SceneRunner,
} = require('../Visunovia.Core/src/index.mjs')
const { PersistentStore } = require('../apps/player-desktop/lib/contentServer.cjs')

function runnerFrom(nodes, connections, driver, runtime = new GameRuntime()) {
  const graph = normalizeSceneGraph({ id: 's', nodes, connections }, 's')
  return { graph, runtime, runner: new SceneRunner({ graph, runtime, driver }) }
}

test('N-4: persistent 不进快照，读档不会回滚跨周目进度', () => {
  const runtime = new GameRuntime({ persistent: { unlocked_cg: 3 } })
  runtime.setVariable('trust', 1)
  const snapshot = runtime.snapshot()
  assert.strictEqual(snapshot.variables.trust, 1)
  assert.strictEqual(snapshot.persistent, undefined, '快照里不应出现 persistent')

  // 一周目拿到第 4 张 CG 后读回旧档：变量回滚，持久值保持
  runtime.setPersistent('unlocked_cg', 4)
  runtime.restore(snapshot)
  assert.strictEqual(runtime.variables.trust, 1)
  assert.strictEqual(runtime.persistent.unlocked_cg, 4, '持久值必须跨读档保留')
})

test('N-4: 条件表达式里本地变量优先，其次 persistent', () => {
  const runtime = new GameRuntime({ persistent: { flag: true, unlocked_cg: 2 } })
  runtime.setVariable('unlocked_cg', 0)
  const scope = runtime.scope()
  assert.strictEqual(scope.flag, true, '只存在于 persistent 的键可见')
  assert.strictEqual(scope.unlocked_cg, 0, '同名时本地变量优先')
})

test('N-4: setPersistent 节点写持久值，且经 driver 落盘', async () => {
  const written = []
  const runtime = new GameRuntime({ persistent: { unlocked_cg: 1 } })
  const { runner } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'p', type: 'LogicNode', data: { subType: 'setPersistent', varName: 'unlocked_cg', value: '1', operation: 'add' } },
    { id: 'br', type: 'BranchNode', data: { condition: 'unlocked_cg >= 2' } },
    { id: 'ok', type: 'EndNode', data: { eventType: 'end_game' } },
    { id: 'no', type: 'EndNode', data: { eventType: 'return_to_menu' } },
  ], [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'p', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'p', port: 'execOut' }, to: { nodeId: 'br', port: 'execIn' } },
    { id: 'c3', from: { nodeId: 'br', port: 'execTrue' }, to: { nodeId: 'ok', port: 'execIn' } },
    { id: 'c4', from: { nodeId: 'br', port: 'execFalse' }, to: { nodeId: 'no', port: 'execIn' } },
  ], {
    async showDialogue() {},
    setPersistent(name, value) {
      written.push([name, value])
      runtime.setPersistent(name, value)
    },
  }, runtime)

  const result = await runner.run()
  assert.deepStrictEqual(written, [['unlocked_cg', 2]], '写入必须经 driver，才能落盘')
  assert.strictEqual(result.action, 'endGame', 'persistent 参与了分支判定')
})

test('N-4: 没有 driver.setPersistent 时退化为内存写入（不抛错）', async () => {
  const runtime = new GameRuntime()
  const { runner } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'p', type: 'LogicNode', data: { subType: 'setPersistent', varName: 'seen', value: '1' } },
    { id: 'ed', type: 'EndNode', data: {} },
  ], [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'p', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'p', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
  ], { async showDialogue() {} }, runtime)

  await runner.run()
  assert.ok(runtime.persistent.seen)
})

test('N-4: 条件节点能直接比较 persistent 里的键', async () => {
  const runtime = new GameRuntime({ persistent: { ending_a: 'yes' } })
  const { runner } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'lc', type: 'LogicNode', data: { subType: 'conditional', variable: 'ending_a', operator: '==', compareValue: 'yes' } },
    { id: 'ok', type: 'EndNode', data: { eventType: 'end_game' } },
    { id: 'no', type: 'EndNode', data: { eventType: 'return_to_menu' } },
  ], [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'lc', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'lc', port: 'execTrue' }, to: { nodeId: 'ok', port: 'execIn' } },
    { id: 'c3', from: { nodeId: 'lc', port: 'execFalse' }, to: { nodeId: 'no', port: 'execIn' } },
  ], { async showDialogue() {} }, runtime)

  const result = await runner.run()
  assert.strictEqual(result.action, 'endGame')
})

test('N-4: PersistentStore 合并写、跨次读取保留、坏文件当新玩家', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-persist-'))
  try {
    const store = new PersistentStore(dir)
    assert.deepStrictEqual(await store.read(), {})

    await store.merge({ unlocked_cg: 1, seen_intro: true })
    await store.merge({ unlocked_cg: 3 })
    const data = await store.read()
    assert.deepStrictEqual(data, { unlocked_cg: 3, seen_intro: true })

    // 损坏的文件不应让游戏起不来
    await fs.writeFile(path.join(dir, 'persistent.json'), '{ broken', 'utf8')
    assert.deepStrictEqual(await store.read(), {})

    // 非法键名被忽略（防污染）
    await store.merge({ 'bad key': 1, ok_key: 1 })
    assert.deepStrictEqual(await store.read(), { ok_key: 1 })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('N-4: 持久文件与存档分文件，删档不清解锁', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-persist2-'))
  try {
    const store = new PersistentStore(dir)
    await store.merge({ unlocked_cg: 7 })
    const files = await fs.readdir(dir)
    assert.deepStrictEqual(files, ['persistent.json'], '不写 .sav.json，SaveStore.list 不会把它当存档')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
