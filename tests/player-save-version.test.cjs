// S-1/S-2：存档版本号、旧档兼容、未来版本拒绝、自动存档槽位不冲突。
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { SaveStore } = require('../apps/player-desktop/lib/contentServer.cjs')

async function withStore(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-saves-'))
  try {
    return await run(new SaveStore(dir), dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

const snapshot = {
  sceneId: 'scene-1',
  nodeId: 'node-9',
  runtime: { variables: { trust: 3 }, characterSlots: {}, currentBackground: 'bg/room.webp' },
}

test('S-2: 新写的存档带 schemaVersion', async () => {
  await withStore(async (store) => {
    const result = await store.write({ slot: '1', name: '第一章', sceneId: 'scene-1', snapshot })
    assert.strictEqual(result.schemaVersion, 2)
    const record = await store.read('1')
    assert.strictEqual(record.schemaVersion, 2)
    assert.strictEqual(record.snapshot.nodeId, 'node-9')
  })
})

test('S-2: 无版本号的旧存档仍可读取（按 v1 迁移）', async () => {
  await withStore(async (store, dir) => {
    // 手工造一个旧版存档：没有 schemaVersion / auto 字段
    const legacy = { slot: '2', name: '旧档', savedAt: '2025-01-01T00:00:00.000Z', sceneId: 'scene-1', snapshot }
    await fs.writeFile(path.join(dir, '2.sav.json'), JSON.stringify(legacy), 'utf8')

    const record = await store.read('2')
    assert.strictEqual(record.schemaVersion, 1)
    assert.strictEqual(record.migrated, true)
    assert.strictEqual(record.auto, false)
    assert.strictEqual(record.snapshot.nodeId, 'node-9', '快照内容原样保留')
  })
})

test('S-2: 来自更新版本的存档被明确拒绝（而不是读成 undefined 后崩）', async () => {
  await withStore(async (store, dir) => {
    const future = { schemaVersion: 99, slot: '3', name: '未来档', sceneId: 'scene-1', snapshot }
    await fs.writeFile(path.join(dir, '3.sav.json'), JSON.stringify(future), 'utf8')

    await assert.rejects(
      () => store.read('3'),
      (error) => {
        assert.strictEqual(error.code, 'ESAVEVERSION')
        assert.match(error.message, /存档版本 99/)
        return true
      },
    )
  })
})

test('S-2: 存档版本拒绝发生在 read，list 仍能列出（玩家能看到档在那）', async () => {
  await withStore(async (store, dir) => {
    const future = { schemaVersion: 99, slot: '4', name: '未来档', sceneId: 'scene-1', snapshot }
    await fs.writeFile(path.join(dir, '4.sav.json'), JSON.stringify(future), 'utf8')
    const listed = await store.list()
    assert.strictEqual(listed.length, 1)
    assert.strictEqual(listed[0].slot, '4')
  })
})

test('S-1: 自动存档使用独立槽位，不覆盖手动存档', async () => {
  await withStore(async (store) => {
    await store.write({ slot: '1', name: '手动档', sceneId: 'scene-1', snapshot })
    await store.write({ slot: 'auto', name: '自动存档', sceneId: 'scene-2', auto: true, snapshot: { ...snapshot, sceneId: 'scene-2' } })

    const saves = await store.list()
    assert.deepStrictEqual(saves.map((save) => save.slot).sort(), ['1', 'auto'])

    const manual = await store.read('1')
    assert.strictEqual(manual.name, '手动档', '手动档没有被自动存档覆盖')
    assert.strictEqual(manual.auto, false)

    const auto = await store.read('auto')
    assert.strictEqual(auto.auto, true)
    assert.strictEqual(auto.snapshot.sceneId, 'scene-2')

    // 自动存档反复写入只更新自身
    await store.write({ slot: 'auto', name: '自动存档', sceneId: 'scene-3', auto: true, snapshot })
    assert.strictEqual((await store.list()).length, 2)
    assert.strictEqual((await store.read('auto')).snapshot.sceneId, 'scene-1')
  })
})

test('S-1: list 里能区分自动存档（auto 标记透传）', async () => {
  await withStore(async (store) => {
    await store.write({ slot: 'auto', name: '自动存档', sceneId: 's', auto: true, snapshot })
    const [auto] = await store.list()
    assert.strictEqual(auto.auto, true)
  })
})

test('S-2: 非法槽位仍被拒绝（回归 SEC）', async () => {
  await withStore(async (store) => {
    await assert.rejects(() => store.write({ slot: '../evil', snapshot }))
    await assert.rejects(() => store.read('../../etc/passwd'))
  })
})
