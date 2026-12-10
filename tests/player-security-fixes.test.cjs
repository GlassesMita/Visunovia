// 2026-12 播放器侧安全/可靠性修复回归测试
//   P0-6a 程序集入口扩展名白名单（扫描 fail-open）
//   P0-6b scriptRef 扫描候选与运行时解析一致（Assets/v1.2/evil → Assets/v1.js）
//   P0-6c 包内 HTML 资源响应的 nosniff + sandbox CSP
//   P1-11 网页导出 localStorage 损坏后的存档恢复
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { pathToFileURL } = require('node:url')

const {
  packProject,
  loadPackage,
  PackageError,
  assertAssemblySafety,
  runtimeForAssemblyEntry,
} = require('../apps/player-desktop/lib/vnpkg.cjs')
const { openSource } = require('../apps/player-desktop/lib/source.cjs')
const { customScriptCandidates, scriptRefBase } = require('../apps/player-desktop/lib/scriptRefs.cjs')
const { createPlayerServer, ASSET_CSP } = require('../apps/player-desktop/lib/contentServer.cjs')

const REPO_ROOT = path.resolve(__dirname, '..')
const WEB_API = path.join(REPO_ROOT, 'Visunovia.Player', 'src', 'core', 'webApi.ts')

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-player-fix-'))
  fs.mkdirSync(path.join(dir, 'Scripts', 'Main'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'Project.tlor'), '<?xml version="1.0"?><project version="1.1"><metadata><title>安全修复</title></metadata></project>')
  fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes: [], connections: [] }))
  return dir
}

function writeScene(dir, nodes) {
  fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes, connections: [] }))
}

// ============================================================
// P0-6a：程序集入口扩展名白名单（fail-closed）
// ============================================================

test('P0-6a: 未知扩展名的程序集入口在打包时被拒绝', async (t) => {
  assert.equal(runtimeForAssemblyEntry('Assemblies/demo/index.js'), 'js')
  assert.equal(runtimeForAssemblyEntry('Assemblies/demo/index.mjs'), 'js')
  assert.equal(runtimeForAssemblyEntry('Assemblies/demo/index.wasm'), 'wasm')
  assert.equal(runtimeForAssemblyEntry('Assemblies/demo/index.dll'), 'il')
  assert.equal(runtimeForAssemblyEntry('Assemblies/demo/index.txt'), null)
  assert.equal(runtimeForAssemblyEntry(''), null)
  // assertAssemblySafety 不能因为「不认识这个扩展名」就放行（旧实现 return null）
  assert.throws(
    () => assertAssemblySafety('Assemblies/demo/index.txt', Buffer.from('visunovia.registerHooks({})'), '打包'),
    (error) => error instanceof PackageError && error.code === 'EUNSAFEASSEMBLY',
  )

  const dir = makeTempProject()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'Assemblies', 'demo'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'Assemblies', 'demo', 'assembly.json'),
    JSON.stringify({ id: 'demo', entry: 'Assemblies/demo/index.txt' }),
  )
  fs.writeFileSync(path.join(dir, 'Assemblies', 'demo', 'index.txt'), 'visunovia.registerHooks({})')
  const outputPath = path.join(dir, 'unsafe-entry.vnpkg')
  await assert.rejects(
    () => packProject({ projectDir: dir, outputPath }),
    (error) => error instanceof PackageError && error.code === 'EUNSAFEASSEMBLY' && /\.txt/.test(error.message),
  )
  assert.equal(fs.existsSync(outputPath), false, '被拒绝的包不能落盘')
})

test('P0-6a: 加载端拒绝清单里未知扩展名的程序集入口（即使入口文件不存在）', async (t) => {
  const dir = makeTempProject()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'Assemblies', 'demo'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'Assemblies', 'demo', 'assembly.json'), JSON.stringify({ id: 'demo', entry: 'Assemblies/demo/index.js' }))
  fs.writeFileSync(path.join(dir, 'Assemblies', 'demo', 'index.js'), 'visunovia.registerHooks({})')
  const outputPath = path.join(dir, 'declared.txt.vnpkg')
  // 用清单覆盖模拟「第三方工具打包」：包内实际没有 .txt 入口，但清单声明了它
  await packProject({
    projectDir: dir,
    outputPath,
    manifest: { assemblies: [{ id: 'demo', entry: 'Assemblies/demo/index.txt' }] },
  })
  await assert.rejects(
    () => loadPackage({ packagePath: outputPath }),
    (error) => error instanceof PackageError && error.code === 'EUNSAFEASSEMBLY' && /\.txt/.test(error.message),
  )
})

// ============================================================
// P0-6b：scriptRef 扫描候选与运行时解析一致
// ============================================================

test('P0-6b: Assets/v1.2/evil 的候选包含运行时真正读取的 Assets/v1.js', async (t) => {
  // 运行时规则：String(scriptRef).replace(/\.[^.]+$/, '')，最后一段允许含 "/"
  assert.equal(scriptRefBase('Assets/v1.2/evil'), 'Assets/v1')
  assert.deepEqual(
    customScriptCandidates('Assets/v1.2/evil'),
    ['Assets/v1.2/evil', 'Assets/v1.actelia', 'Assets/v1.js', 'Assets/v1.csx'],
  )
  // 顺序固定：原始路径 → 依次扩展名
  assert.deepEqual(customScriptCandidates('Assets/x/evt.actelia'), ['Assets/x/evt.actelia', 'Assets/x/evt.js', 'Assets/x/evt.csx'])
  // .vnscript 由编译产物负责，不参与 JS 脚本扫描
  assert.deepEqual(customScriptCandidates('VNScripts/Weather.vnscript'), [])

  // 运行时端：ProjectSource 与 PackageSource 都会解析到 Assets/v1.js
  const runtimeProject = makeTempProject()
  t.after(() => fs.rmSync(runtimeProject, { recursive: true, force: true }))
  fs.mkdirSync(path.join(runtimeProject, 'Assets'), { recursive: true })
  fs.writeFileSync(path.join(runtimeProject, 'Assets', 'v1.js'), 'visunovia.say("from-v1")')
  writeScene(runtimeProject, [{ id: 'evt', type: 'CustomEventNode', data: { scriptRef: 'Assets/v1.2/evil' } }])
  const project = await openSource({ projectPath: runtimeProject })
  t.after(() => project.close())
  assert.equal((await project.readScene('start')).nodes[0].data.code, 'visunovia.say("from-v1")')

  const packagePath = path.join(runtimeProject, 'script-ref.vnpkg')
  await packProject({ projectDir: runtimeProject, outputPath: packagePath })
  const packaged = await openSource({ packagePath })
  t.after(() => packaged.close())
  assert.equal((await packaged.readScene('start')).nodes[0].data.code, 'visunovia.say("from-v1")')
})

test('P0-6b: 借 Assets/v1.2/evil 落在 Assets/v1.js 的恶意脚本在打包时被扫描拒绝', async (t) => {
  const dir = makeTempProject()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'Assets'), { recursive: true })
  // 旧扫描端把基名算成 Assets/v1.2/evil（候选 Assets/v1.2/evil.*，都不存在），
  // 于是这份会被运行时执行的脚本完全漏扫。
  fs.writeFileSync(path.join(dir, 'Assets', 'v1.js'), `const proc = ({}).constructor('return process')()`)
  writeScene(dir, [{ id: 'evt', type: 'CustomEventNode', data: { scriptRef: 'Assets/v1.2/evil' } }])
  await assert.rejects(
    () => packProject({ projectDir: dir, outputPath: path.join(dir, 'evil.vnpkg') }),
    (error) => error instanceof PackageError && error.code === 'EUNSAFEASSEMBLY',
  )
})

// ============================================================
// P0-6c：包内 HTML 资源响应的安全头
// ============================================================

test('P0-6c: /api/player/asset/**.html 带 nosniff + sandbox CSP，其它资源带 nosniff', async (t) => {
  const html = Buffer.from('<!doctype html><html><body><script>fetch("https://evil.example/x")</script></body></html>', 'utf8')
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const assets = new Map([
    ['Assets/leak.html', html],
    ['Assets/pic.png', png],
  ])
  const source = {
    kind: 'package',
    savesDir: path.join(os.tmpdir(), `vn-asset-saves-${process.pid}`),
    manifest: { scenes: [] },
    packageId: 'asset-headers',
    hasAsset: (name) => assets.has(name),
    assetSize: (name) => assets.get(name).length,
    readAsset: async (name) => assets.get(name),
    readAssetRange: async (name, start, end) => {
      const body = assets.get(name).subarray(start, end + 1)
      return { stream: Readable.from([body]), length: body.length }
    },
  }
  const handle = await createPlayerServer({ port: 0, staticRoot: path.join(os.tmpdir(), 'vn-asset-static'), source })
  t.after(() => handle.close())

  const htmlResponse = await fetch(new URL('/api/player/asset/Assets/leak.html', handle.url))
  assert.equal(htmlResponse.status, 200)
  assert.match(htmlResponse.headers.get('content-type'), /^text\/html/)
  assert.equal(htmlResponse.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(htmlResponse.headers.get('content-security-policy'), ASSET_CSP)
  assert.match(htmlResponse.headers.get('content-security-policy'), /sandbox/)
  assert.match(htmlResponse.headers.get('content-security-policy'), /default-src 'none'/)
  await htmlResponse.arrayBuffer()

  const pngResponse = await fetch(new URL('/api/player/asset/Assets/pic.png', handle.url))
  assert.equal(pngResponse.status, 200)
  assert.equal(pngResponse.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(pngResponse.headers.get('content-security-policy'), null, '非 HTML 资源不需要 CSP')
  await pngResponse.arrayBuffer()

  const ranged = await fetch(new URL('/api/player/asset/Assets/pic.png', handle.url), { headers: { Range: 'bytes=0-3' } })
  assert.equal(ranged.status, 206)
  assert.equal(ranged.headers.get('x-content-type-options'), 'nosniff')
  await ranged.arrayBuffer()

  const badRange = await fetch(new URL('/api/player/asset/Assets/pic.png', handle.url), { headers: { Range: 'bytes=99-100' } })
  assert.equal(badRange.status, 416)
  assert.equal(badRange.headers.get('x-content-type-options'), 'nosniff')
  await badRange.arrayBuffer().catch(() => {})
})

// ============================================================
// P1-11：网页导出 localStorage 损坏后的存档恢复
// ============================================================

// webApi.ts 是 TypeScript：Node 22.18+ 默认剥离类型，可直接 import；
// 更老的 Node 退回用播放器自带的 TypeScript 转译成临时 .mjs。
async function loadWebApi(t) {
  try {
    return await import(pathToFileURL(WEB_API).href)
  } catch (error) {
    const unsupported = error?.code === 'ERR_UNKNOWN_FILE_EXTENSION'
      || /Unknown file extension|strip types|--experimental-strip-types/i.test(String(error?.message || ''))
    if (!unsupported) throw error
    const ts = require('../Visunovia.Player/node_modules/typescript')
    const output = ts.transpileModule(fs.readFileSync(WEB_API, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020 },
    }).outputText
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-webapi-'))
    t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }))
    const file = path.join(tempDir, 'webApi.mjs')
    fs.writeFileSync(file, output)
    return import(pathToFileURL(file).href)
  }
}

test('P1-11: webApi 的存档在 localStorage 损坏时备份并重建，写入不再被卡死', async (t) => {
  const store = new Map()
  const failures = new Set()
  const localStorageMock = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      if (failures.has(key)) throw new Error('QuotaExceededError: storage full')
      store.set(key, String(value))
    },
  }
  const release = {
    manifest: { packageId: 'web-pkg', theme: {}, assemblies: [] },
    scenes: {},
    characters: null,
    localization: {},
    assemblyCode: {},
  }
  const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const previousFetch = globalThis.fetch
  globalThis.localStorage = localStorageMock
  globalThis.fetch = async () => ({ ok: true, json: async () => release })
  t.after(() => {
    if (previousLocalStorage) Object.defineProperty(globalThis, 'localStorage', previousLocalStorage)
    else delete globalThis.localStorage
    globalThis.fetch = previousFetch
  })

  const api = await loadWebApi(t)
  api.configureWebGame('http://127.0.0.1:9/')
  const request = (route, body) => api.webRequest(`http://127.0.0.1:9/api/player/${route}`, body === undefined
    ? undefined
    : { method: 'POST', body: JSON.stringify(body) })

  // 1) 损坏的 JSON：读取不抛错，原值备份到 :corrupt:<timestamp>，并重建空结构
  store.set('visunovia:game:web-pkg', '{not-json')
  assert.deepEqual(await request('persistent'), {})
  const backupKeys = [...store.keys()].filter((key) => key.startsWith('visunovia:game:web-pkg:corrupt:'))
  assert.equal(backupKeys.length, 1, `应备份一份损坏值，实际备份键：${backupKeys.join(',')}`)
  assert.equal(store.get(backupKeys[0]), '{not-json')
  assert.deepEqual(JSON.parse(store.get('visunovia:game:web-pkg')), { slots: {}, persistent: {} })

  // 2) 损坏后写入必须成功（旧实现读取即抛 SyntaxError，连保存都失败）
  const written = await request('saves/write', { slot: '1', name: '第一章', sceneId: 'start' })
  assert.equal(written.slot, '1')
  assert.equal(written.schemaVersion, 2)
  const read = await request('saves/read', { slot: '1' })
  assert.equal(read.slot, '1')
  assert.equal(read.name, '第一章')
  assert.equal(read.schemaVersion, 2)
  assert.deepEqual((await request('saves')).map((entry) => entry.slot), ['1'])

  // 3) persistent 永远是对象，损坏/缺失字段都降级成 {}
  store.set('visunovia:game:web-pkg', JSON.stringify({ slots: {} }))
  assert.deepEqual(await request('persistent'), {})
  assert.deepEqual(await request('persistent/write', { updates: { unlocked: true } }), { unlocked: true })
  store.set('visunovia:game:web-pkg', JSON.stringify({ persistent: 'broken', slots: {} }))
  assert.deepEqual(await request('persistent'), {}, 'persistent 非对象时按损坏恢复，不能返回 undefined')

  // 4) 损坏槽位不再出现在列表中
  store.set('visunovia:game:web-pkg', JSON.stringify({ slots: { good: { slot: 'good', name: 'ok' }, bad: 'oops' }, persistent: {} }))
  assert.deepEqual((await request('saves')).map((entry) => entry.slot), ['good'])

  // 5) 更新版本的存档：明确拒绝（ESAVEVERSION），而不是读成半截记录
  store.set('visunovia:game:web-pkg', JSON.stringify({ slots: { future: { slot: 'future', schemaVersion: 99 } }, persistent: {} }))
  await assert.rejects(
    () => request('saves/read', { slot: 'future' }),
    (error) => error.code === 'ESAVEVERSION' && /存档版本 99/.test(error.message),
  )

  // 6) 写入失败（配额/隐私模式）给出可读错误，调用方可以展示 notice
  failures.add('visunovia:game:web-pkg')
  await assert.rejects(
    () => request('saves/write', { slot: '2' }),
    (error) => error.code === 'ESAVEWRITE' && /无法保存网页存档/.test(error.message) && /storage full/.test(error.message),
  )
})
