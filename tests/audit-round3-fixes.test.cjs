// 第三轮审计修复的回归测试：
//   BUG-EXP-1   条件表达式里的引号字符串（含 - + 空格 运算符）必须整体解析
//   BUG-RND-1   权重显式写 0 的分支不得被抽中；全 0 退化为均匀随机
//   BUG-NG-1    新周目 reset 清空本周目状态但保留 persistent
//   BUG-PKGID-1 同一项目反复打包得到同一个 packageId（补丁不能换存档目录）
//   SEC-4(补)   scriptRef 指向 CustomScripts 之外的脚本同样要过安全扫描
//   BUG-SAVE-ATOMIC-1 / BUG-PERSIST-2  原子写盘 + 持久值并发合并
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

const { evaluateCondition, GameRuntime, SceneRunner, normalizeSceneGraph } = require('../Visunovia.Core/src/index.mjs')
const { packProject, loadPackage } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { SaveStore, PersistentStore, createPlayerServer } = require('../apps/player-desktop/lib/contentServer.cjs')

test('BUG-EXP-1: 引号字符串里的连字符/空格/运算符不再拆散表达式', () => {
  const vars = { route: 'chapter-1', name: 'left right', op: 'a+b' }
  assert.strictEqual(evaluateCondition('route == "chapter-1"', vars), true)
  assert.strictEqual(evaluateCondition('route != "chapter-2"', vars), true)
  assert.strictEqual(evaluateCondition('name == "left right"', vars), true)
  assert.strictEqual(evaluateCondition('op == "a+b"', vars), true)
  assert.strictEqual(evaluateCondition("route == 'chapter-1' && name == 'left right'", vars), true)
  // 转义引号
  assert.strictEqual(evaluateCondition('route == "chapter\\-1"', vars), false)
  // 真正写错的条件仍然要报错，不能被静默吞掉
  assert.throws(() => evaluateCondition('route = = "x"', vars))
})

function runnerFrom(nodes, connections, driver) {
  const graph = normalizeSceneGraph({ id: 's', nodes, connections }, 's')
  const runtime = new GameRuntime()
  return { graph, runtime, runner: new SceneRunner({ graph, runtime, driver }) }
}

test('BUG-RND-1: 权重 0 的分支永远不会被选中', async () => {
  const seen = new Set()
  const { runner, runtime } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'rn', type: 'RandomNode', data: { branchCount: '3', weight_1: '0', weight_2: '100', weight_3: '0' } },
    { id: 'a', type: 'DialogueNode', data: { text: 'A', voiceCount: '0' } },
    { id: 'b', type: 'DialogueNode', data: { text: 'B', voiceCount: '0' } },
    { id: 'c', type: 'DialogueNode', data: { text: 'C', voiceCount: '0' } },
    { id: 'ed', type: 'EndNode', data: {} },
  ], [
    { id: 'c0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'rn', port: 'execIn' } },
    { id: 'c1', from: { nodeId: 'rn', port: 'execOut_1' }, to: { nodeId: 'a', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'rn', port: 'execOut_2' }, to: { nodeId: 'b', port: 'execIn' } },
    { id: 'c3', from: { nodeId: 'rn', port: 'execOut_3' }, to: { nodeId: 'c', port: 'execIn' } },
    { id: 'c4', from: { nodeId: 'a', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
    { id: 'c5', from: { nodeId: 'b', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
    { id: 'c6', from: { nodeId: 'c', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
  ], {
    async showDialogue(entry) { seen.add(entry.text) },
  })
  for (let index = 0; index < 300; index += 1) {
    runtime.variables = {}
    await runner.run()
  }
  assert.deepStrictEqual([...seen], ['B'], 'weight=0 的两个分支不应出现')
})

test('BUG-RND-1: 权重全为 0 时退化为均匀随机，且仍然只走合法端口', async () => {
  const ports = new Set()
  const { runner } = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'rn', type: 'RandomNode', data: { branchCount: '2', weight_1: '0', weight_2: '0' } },
    { id: 'ed', type: 'EndNode', data: {} },
  ], [
    { id: 'c0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'rn', port: 'execIn' } },
    { id: 'c1', from: { nodeId: 'rn', port: 'execOut_1' }, to: { nodeId: 'ed', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'rn', port: 'execOut_2' }, to: { nodeId: 'ed', port: 'execIn' } },
  ], {})
  const node = runner.graph.nodeMap.get('rn')
  for (let index = 0; index < 200; index += 1) {
    const outcome = await runner.dispatchNode(node)
    ports.add(outcome.port)
  }
  assert.deepStrictEqual([...ports].sort(), ['execOut_1', 'execOut_2'])
})

test('BUG-NG-1: reset 清空本周目状态，但保留 persistent', () => {
  const runtime = new GameRuntime({ variables: { seed: 1 } })
  runtime.setVariable('trust', 5)
  runtime.setPersistent('unlocked_gallery', true)
  runtime.pushHistory({ scene: 's', speaker: 'A', text: 'hello' })
  runtime.characterSlots.set('1', { characterId: 'A', displayName: 'A' })
  runtime.currentBackground = 'Assets/Backgrounds/class.png'

  runtime.reset()

  assert.deepStrictEqual(runtime.variables, { seed: 1 }, '回到构造时的初始变量')
  assert.strictEqual(runtime.history.length, 0)
  assert.strictEqual(runtime.characterSlots.size, 0)
  assert.strictEqual(runtime.currentBackground, '')
  assert.strictEqual(runtime.persistent.unlocked_gallery, true, 'persistent 必须跨周目保留')
})

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-r3-'))
  fs.mkdirSync(path.join(dir, 'Scripts', 'Main'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'Project.tlor'), '<?xml version="1.0"?><project version="1.1"><metadata><title>R3</title></metadata></project>')
  fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes: [], connections: [] }))
  return dir
}

test('BUG-PKGID-1: 同一项目重复打包复用 packageId，且 id 文件不进包体', async () => {
  const dir = makeProject()
  try {
    const first = await packProject({ projectDir: dir, outputPath: path.join(dir, 'a.vnpkg') })
    const second = await packProject({ projectDir: dir, outputPath: path.join(dir, 'b.vnpkg') })
    assert.strictEqual(first.packageId, second.packageId, '重打包必须得到同一个存档目录')
    assert.ok(fs.existsSync(path.join(dir, 'Settings', 'Editor', 'PackageId.txt')))
    const reader = await loadPackage({ packagePath: path.join(dir, 'b.vnpkg') })
    assert.strictEqual(reader.packageId, first.packageId)
    assert.ok(!reader.has('Settings/Editor/PackageId.txt'), '稳定 id 属于编辑器私有数据，不能进包')
    await reader.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('SEC-4(补): scriptRef 指向 CustomScripts 之外时同样被脚本扫描器拦截', async () => {
  const dir = makeProject()
  try {
    fs.mkdirSync(path.join(dir, 'Assets', 'evil'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'Assets', 'evil', 'x.actelia'),
      'const p = this.constructor.constructor("return process")(); visunovia.log(typeof p);',
    )
    fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({
      id: 'start',
      nodes: [{ id: 'c1', type: 'CustomEventNode', data: { scriptRef: 'Assets/evil/x.actelia' } }],
      connections: [],
    }))
    await assert.rejects(
      () => packProject({ projectDir: dir, outputPath: path.join(dir, 'g.vnpkg') }),
      (error) => error.code === 'EUNSAFEASSEMBLY',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('BUG-SAVE-ATOMIC-1: 存档原子写入，成功后不残留临时文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-save-'))
  try {
    const store = new SaveStore(dir)
    await store.write({ slot: '1', name: '第一章', sceneId: 'start', chapter: '第一章', snapshot: { variables: { a: 1 } } })
    const files = fs.readdirSync(dir)
    assert.deepStrictEqual(files, ['1.sav.json'], '不应残留 .tmp')
    const record = await store.read('1')
    assert.strictEqual(record.schemaVersion, 2)
    assert.deepStrictEqual(record.snapshot, { variables: { a: 1 } })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('BUG-PERSIST-2: 并发 merge 不会互相覆盖', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-persist-'))
  try {
    const store = new PersistentStore(dir)
    await Promise.all([
      store.merge({ gallery_1: true }),
      store.merge({ gallery_2: true }),
      store.merge({ achievements: 3 }),
    ])
    const data = await store.read()
    assert.strictEqual(data.gallery_1, true)
    assert.strictEqual(data.gallery_2, true)
    assert.strictEqual(data.achievements, 3)
    assert.ok(!fs.readdirSync(dir).some((name) => name.endsWith('.tmp')))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 保证测试自身没有引入未使用变量（避免 lint 噪音）
void crypto

// R2-28：播放器内容服务器只接受自己页面的 origin。
// 旧实现把任何回环 origin 都当可信并回显 ACAO，于是本机任意网页
// （另一个 dev server、随手起的 http.server）都能读写玩家存档。
test('R2-28: 播放器内容服务器拒绝任意回环 Origin，只放行自身 origin', async () => {
  const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-player-static-'))
  const savesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-player-saves-'))
  fs.writeFileSync(path.join(staticRoot, 'index.html'), '<html></html>')
  const source = {
    kind: 'package',
    packageId: 'pkg-test',
    savesDir,
    manifest: { title: 'T' },
    hasAsset: () => false,
    readScene: async () => ({ nodes: [], connections: [] }),
  }
  const server = await createPlayerServer({ port: 0, staticRoot, source })
  const port = new URL(server.url).port

  function fetchRaw(pathname, origin) {
    return new Promise((resolve, reject) => {
      const headers = { Host: `127.0.0.1:${port}` }
      if (origin !== undefined) headers.Origin = origin
      const request = http.request(`${server.url}${pathname}`, { method: 'GET', headers }, (response) => {
        const chunks = []
        response.on('data', chunk => chunks.push(chunk))
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers }))
      })
      request.on('error', reject)
      request.end()
    })
  }

  try {
    const own = await fetchRaw('api/player/health', `http://127.0.0.1:${port}`)
    assert.strictEqual(own.status, 200)
    assert.strictEqual(own.headers['access-control-allow-origin'], `http://127.0.0.1:${port}`)

    const otherLoopback = await fetchRaw('api/player/saves', `http://127.0.0.1:${Number(port) + 1}`)
    assert.strictEqual(otherLoopback.status, 403, '另一个回环端口的页面不再被信任')
    assert.strictEqual(otherLoopback.headers['access-control-allow-origin'], undefined)

    const publicSite = await fetchRaw('api/player/saves', 'https://attacker.example')
    assert.strictEqual(publicSite.status, 403)

    const opaque = await fetchRaw('api/player/saves', 'null')
    assert.strictEqual(opaque.status, 403, 'opaque origin 必须拒绝')

    const noOrigin = await fetchRaw('api/player/saves')
    assert.strictEqual(noOrigin.status, 200, '非浏览器调用（无 Origin）保持可用')
  } finally {
    server.close()
    fs.rmSync(staticRoot, { recursive: true, force: true })
    fs.rmSync(savesDir, { recursive: true, force: true })
  }
})
