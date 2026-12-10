// 2026-11 审计修复回归测试（SEC-1..7 / PLG-A/1/2/3/6/7 / PKG-2/3/4/6）
// 每个用例对应审计报告中的一条已实证漏洞，防止修复被回归。
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const execFileAsync = promisify(execFile)

const { JsPluginSandbox } = require('../apps/editor-desktop/lib/plugins/jsRuntime.cjs')
const { scanEntry } = require('../apps/editor-desktop/lib/plugins/scanner.cjs')
const { analyzeAssembly } = require('../apps/editor-desktop/lib/plugins/il/scanner.cjs')
const { IlInterpreter } = require('../apps/editor-desktop/lib/plugins/il/interpreter.cjs')
const { IlBudgetExceeded } = require('../apps/editor-desktop/lib/plugins/il/interpreter.cjs')
const { packProject, loadPackage, PackageError } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { sanitizePackageId } = require('../apps/player-desktop/lib/source.cjs')
const { createPlayerServer } = require('../apps/player-desktop/lib/contentServer.cjs')
const { buildAssembly, tinyBody, methodSignatureBytes } = require('./il-assembly-builder.cjs')

const REPO_ROOT = path.resolve(__dirname, '..')

// ============================================================
// SEC-1：插件 node:vm 沙箱（宿主对象注入 + Function 构造器逃逸）
// ============================================================

async function activateAndProbe(source, command) {
  const sandbox = new JsPluginSandbox({ pluginId: 'sec.test', source, fileName: 'index.js', permissions: ['project:info'] })
  sandbox.onHostcall(async () => ({ nested: { deep: true } }))
  try {
    await sandbox.activate()
    if (!command) return { activationOnly: true }
    return await sandbox.invoke(command, [])
  } finally {
    await sandbox.terminate()
  }
}

test('SEC-1: 四种内建对象构造器逃逸全部被阻断（EvalError）', async () => {
  const escapes = [
    `const p = Math.abs.constructor('return process')()`,
    `console.log.constructor('return process')()`,
    `const p = this.constructor.constructor('return process')()`,
    `const p = new Function('return process')()`,
    `const p = eval('process')`,
    `JSON.parse.constructor('return process')()`,
  ]
  for (const escape of escapes) {
    await assert.rejects(() => activateAndProbe(escape), (error) => {
      assert.match(error.message, /Code generation from strings|not defined/i)
      return true
    }, `逃逸原语未被阻断: ${escape}`)
  }
})

test('SEC-1: 逃逸探针拿不到 process，宿主对象不进入插件值空间', async () => {
  const probe = await activateAndProbe(
    'api.registerCommand("probe", () => ({ p: typeof process, r: typeof require, b: typeof Buffer }))',
    'probe',
  )
  assert.strictEqual(probe.result.p, 'undefined')
  assert.strictEqual(probe.result.r, 'undefined')
  assert.strictEqual(probe.result.b, 'undefined')

  // hostcall 结果对象在插件侧必须是上下文 realm 的对象——constructor 逃逸失败
  const hostObj = await activateAndProbe(
    'api.registerCommand("esc", async () => { const info = await api.host.projectInfo(); try { const p = info.constructor("return process")(); return { escaped: Boolean(p && p.version) } } catch { return { escaped: false } } })',
    'esc',
  )
  assert.strictEqual(hostObj.result.escaped, false)
})

test('SEC-1/PLG-2: 上下文内 WebAssembly 不可用（JS 插件不能内嵌 WASM 绕过审查）', async () => {
  const probe = await activateAndProbe(
    'api.registerCommand("wasm", () => { try { return { wasm: typeof WebAssembly, compiled: Boolean(new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0]))) } } catch (e) { return { wasm: typeof WebAssembly, compiled: false } } })',
    'wasm',
  )
  assert.ok(probe.result.wasm === 'undefined' || probe.result.compiled === false, 'WebAssembly 在上下文内仍可用')
})

test('SEC-1: 跨 realm 原型污染被限制在上下文内（宿主 Object.prototype 不受影响）', async () => {
  const result = await activateAndProbe('Object.prototype.PWNED = 1; api.registerCommand("ok", () => 1)', 'ok')
  assert.strictEqual(result.result, 1)
  assert.strictEqual(({}).PWNED, undefined)
})

test('SEC-1: 良性插件全流程不受影响；PLG-3 hostcall 配额生效', async () => {
  const sandbox = new JsPluginSandbox({
    pluginId: 'sec.quota',
    source: `api.registerCommand('flood', async () => { for (let i = 0; i < 100000; i++) await api.host.storageGet('k'); return 'done' })`,
    fileName: 'index.js',
    permissions: ['storage'],
  })
  let hostCalls = 0
  sandbox.onHostcall(async () => { hostCalls += 1; return null })
  try {
    await sandbox.activate()
    await assert.rejects(() => sandbox.invoke('flood', []), /配额已用尽/)
    assert.ok(hostCalls <= 2100, `hostcall 配额未生效（执行了 ${hostCalls} 次）`)
  } finally {
    await sandbox.terminate()
  }
})

// ============================================================
// SEC-1 根因 B：扫描器骨架规则（constructor/动态调用/拼接绕过）
// ============================================================

test('SEC-1: 扫描器拒绝 constructor 逃逸链 / 拼接绕过 / 动态成员调用', () => {
  const payloads = [
    `const p = Object.constructor('return process')()`,
    `const p = ({}).constructor('return pro' + 'cess')()`,
    `proc.getBuiltinModule('child' + '_process')`,
    `const f = {}; f['ev'+'al'] && f["x"]()`,
    `obj.__proto__.polluted = true`,
  ]
  for (const payload of payloads) {
    const report = scanEntry('js', Buffer.from(payload), 'index.js')
    assert.strictEqual(report.verdict, 'reject', `扫描器放行了: ${payload}`)
  }
  // 字符串里提到敏感词不再误报（骨架扫描剥离了字面量内容）
  const benign = scanEntry('js', Buffer.from('api.registerCommand("hi", () => api.log("use eval carefully"))'), 'index.js')
  assert.strictEqual(benign.verdict, 'allow')
})

// ============================================================
// PLG-A：IL 元数据行数炸弹必须在分配前被拒绝
// ============================================================

// 在构建出的 PE 中定位指定表的 rowCount 字段偏移（解析 .NET 元数据根）
function findRowCountOffset(buffer, tableId) {
  const rootOffset = buffer.indexOf(Buffer.from('BSJB', 'ascii'))
  assert.ok(rootOffset >= 0, '未找到元数据根')
  const versionLength = buffer.readUInt32LE(rootOffset + 12)
  let cursor = rootOffset + 16 + versionLength
  cursor += 4 // flags(u16) + streams(u16)
  const streamCount = buffer.readUInt16LE(rootOffset + 16 + versionLength + 2)
  let tablesDataOffset = -1
  for (let i = 0; i < streamCount; i++) {
    const headerOffset = cursor
    const streamOffset = buffer.readUInt32LE(headerOffset)
    const nameStart = headerOffset + 8
    let nameEnd = nameStart
    while (buffer[nameEnd] !== 0) nameEnd++
    const name = buffer.subarray(nameStart, nameEnd).toString('ascii')
    if (name === '#~') tablesDataOffset = rootOffset + streamOffset
    cursor = nameEnd + 1
    cursor = Math.ceil(cursor / 4) * 4
  }
  assert.ok(tablesDataOffset >= 0, '未找到 #~ 流')
  const validMask = buffer.readBigUInt64LE(tablesDataOffset + 8)
  let index = 0
  for (let id = 0; id < tableId; id++) {
    if ((validMask >> BigInt(id)) & 1n) index++
  }
  if (!((validMask >> BigInt(tableId)) & 1n)) return null
  return tablesDataOffset + 24 + 4 * index
}

test('PLG-A: 声明百万行的 1.4KB 程序集在分配前被拒绝（EBADMETA）', () => {
  const add = { name: 'Add', body: tinyBody([0x02, 0x03, 0x58, 0x2a]), sigBytes: methodSignatureBytes({ ret: 'i4', params: ['i4', 'i4'] }) }
  const buffer = Buffer.from(buildAssembly({ methods: [add] }))
  const offset = findRowCountOffset(buffer, 0x01) // TypeRef 表必然存在
  assert.ok(offset !== null)
  buffer.writeUInt32LE(1_000_000, offset)
  const before = process.memoryUsage().heapUsed
  const report = analyzeAssembly(buffer)
  const delta = process.memoryUsage().heapUsed - before
  assert.strictEqual(report.verdict, 'reject')
  assert.ok(report.reasons.some((item) => item.code === 'EBADMETA'), '应为 EBADMETA 拒绝: ' + JSON.stringify(report.reasons))
  assert.ok(delta < 64 * 1024 * 1024, `行数炸弹仍造成分配: +${(delta / 1024 / 1024).toFixed(1)}MB`)
})

// ============================================================
// PLG-1：IL 预算约束内存（String.Concat 翻倍循环被上限/计费拦住）
// ============================================================

test('PLG-1: 指数级字符串分配被单值上限/分配计费终止', () => {
  // static void Grow(string s): while(true) s = String.Concat(s, s);
  // ldarg.0(02) ldarg.0(02) call(28, token) starg.s(0e 00) br.s(2b, -11)
  const il = [0x02, 0x02, 0x28, 0x01, 0x00, 0x00, 0x0a, 0x0e, 0x00, 0x2b, 0xf5]
  const file = buildAssembly({
    methods: [{ name: 'Grow', body: tinyBody(il), sigBytes: methodSignatureBytes({ ret: 'void', params: ['string'] }) }],
    extraTypeRefs: [{ namespace: 'System', name: 'String' }],
    memberRefs: [{ typeRefIndex: 2, name: 'Concat', sigBytes: methodSignatureBytes({ ret: 'string', params: ['string', 'string'] }) }],
  })
  const { parseAssembly } = require('../apps/editor-desktop/lib/plugins/il/metadata.cjs')
  const assembly = parseAssembly(file)
  const interpreter = new IlInterpreter(assembly, { log: () => {} })
  const before = process.memoryUsage().heapUsed
  assert.throws(() => interpreter.invoke('Sample.Plugin::Grow', ['a']), (error) => error instanceof IlBudgetExceeded || /上限|预算/.test(error.message))
  const delta = process.memoryUsage().heapUsed - before
  assert.ok(delta < 256 * 1024 * 1024, `分配未受约束: +${(delta / 1024 / 1024).toFixed(1)}MB`)
})

// ============================================================
// VNPKG：PKG-2 长度炸弹 / SEC-7 双因子 / PKG-3 packageId / SEC-4 全内容扫描
// ============================================================

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-sec-test-'))
  fs.mkdirSync(path.join(dir, 'Scripts', 'Main'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'Assets', 'Backgrounds'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'Project.tlor'), '<?xml version="1.0"?><project version="1.1"><metadata><title>安全测试</title></metadata></project>')
  fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes: [], connections: [] }))
  fs.writeFileSync(path.join(dir, 'Assets', 'Backgrounds', 'a.png'), crypto.randomBytes(2048))
  return dir
}

test('PKG-2: 信封长度字段炸弹被立即拒绝（不再 512MB 预分配）', async () => {
  const dir = makeTempProject()
  try {
    const out = path.join(dir, 'out.vnpkg')
    await packProject({ projectDir: dir, outputPath: out })
    const tampered = fs.readFileSync(out)
    tampered.writeUInt32LE(0xfffffff0, 66)
    const tamperedPath = path.join(dir, 'bomb.vnpkg')
    fs.writeFileSync(tamperedPath, tampered)
    const before = process.memoryUsage().rss
    await assert.rejects(() => loadPackage({ packagePath: tamperedPath }), (error) => error.code === 'EBADFORMAT')
    const delta = process.memoryUsage().rss - before
    assert.ok(delta < 128 * 1024 * 1024, `长度炸弹仍造成分配: +${(delta / 1024 / 1024).toFixed(1)}MB`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('PKG-2: entries 表长度字段与文件大小对账', async () => {
  const dir = makeTempProject()
  try {
    const out = path.join(dir, 'out.vnpkg')
    await packProject({ projectDir: dir, outputPath: out })
    const tampered = fs.readFileSync(out)
    // entries 长度位于 70(头) + 112(信封) + 12(nonce) = 194
    tampered.writeUInt32LE(0x0fffffff, 70 + 112 + 12)
    const tamperedPath = path.join(dir, 'bomb2.vnpkg')
    fs.writeFileSync(tamperedPath, tampered)
    await assert.rejects(() => loadPackage({ packagePath: tamperedPath }), (error) => error.code === 'ETRUNCATED')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('SEC-7: 破坏临时公钥后，正确口令也无法解封（口令层不再独立成立）', async () => {
  const dir = makeTempProject()
  try {
    const out = path.join(dir, 'out.vnpkg')
    await packProject({ projectDir: dir, outputPath: out, passphrase: '发布口令' })
    // 未破坏时：正确口令通过
    const okReader = await loadPackage({ packagePath: out, passphrase: '发布口令' })
    await okReader.close()
    // 破坏头部偏移 6..37 的临时公钥中的一个字节 → sharedSecret 改变。
    // 旧实现 KEK 只依赖口令，这里仍会解封成功；新实现必须 EWRONGKEY。
    const tampered = fs.readFileSync(out)
    tampered[10] ^= 0xff
    const tamperedPath = path.join(dir, 'tampered.vnpkg')
    fs.writeFileSync(tamperedPath, tampered)
    await assert.rejects(() => loadPackage({ packagePath: tamperedPath, passphrase: '发布口令' }), (error) => error.code === 'EWRONGKEY')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('PKG-3: 非法 packageId 降级为摘要，不再目录穿越', () => {
  assert.strictEqual(sanitizePackageId('../../vn-write-proof'), `pkg-${crypto.createHash('sha256').update('../../vn-write-proof').digest('hex').slice(0, 24)}`)
  assert.strictEqual(sanitizePackageId('..\\windows'), sanitizePackageId('..\\windows'))
  assert.ok(sanitizePackageId('..\\windows').startsWith('pkg-'))
  assert.strictEqual(sanitizePackageId('my-game.2024'), 'my-game.2024')
  assert.strictEqual(sanitizePackageId(''), sanitizePackageId(''))
  assert.ok(sanitizePackageId('').startsWith('pkg-'))
})

test('PKG-7: 编辑器本地 API 的请求体有上限，超限立即中断', async () => {
  const { Readable } = require('node:stream')
  const server = require('../apps/editor-desktop/server.cjs')

  // 正常 JSON 照常解析
  const okBody = Readable.from([Buffer.from(JSON.stringify({ hello: 'world' }))])
  assert.deepEqual(await server.readJsonBody(okBody), { hello: 'world' })

  assert.ok(server.MAX_JSON_BODY_BYTES > 0 && server.MAX_JSON_BODY_BYTES <= 16 * 1024 * 1024)
  assert.ok(server.MAX_UPLOAD_BODY_BYTES >= 64 * 1024 * 1024, '上传上限要够大，不能卡住正常工程导入')

  // 超过上限：必须 reject，而不是一直往内存里堆
  const oversized = Readable.from([Buffer.alloc(server.MAX_JSON_BODY_BYTES + 1)])
  await assert.rejects(() => server.readJsonBody(oversized), /超过上限/)

  // multipart 上传同样有上限（但比 JSON 宽松）
  const bigUpload = Readable.from([Buffer.alloc(server.MAX_UPLOAD_BODY_BYTES + 1)])
  await assert.rejects(
    () => server.readMultipartBody(bigUpload, 'multipart/form-data; boundary=xyz'),
    /超过上限/
  )
})

test('PKG-7: multipart 上限内正常解析字段与文件', async () => {
  const { Readable } = require('node:stream')
  const server = require('../apps/editor-desktop/server.cjs')
  const boundary = 'test-boundary'
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="projectName"\r\n\r\n示例工程\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n`),
    Buffer.from(`--${boundary}--\r\n`),
  ])
  const parsed = await server.readMultipartBody(Readable.from([body]), `multipart/form-data; boundary=${boundary}`)
  assert.equal(parsed.fields.projectName, '示例工程')
  assert.equal(parsed.files.file.filename, 'a.txt')
  assert.equal(parsed.files.file.buffer.toString('utf8'), 'hello')
})

test('SEC-4: 打包端扫描主题 JS / CustomScripts / 场景内联脚本', async () => {
  const malicious = `const proc = ({}).constructor('return process')()`
  const cases = [
    ['UI/Theme/dialogue.js', malicious],
    ['Assets/CustomScripts/evil.actelia', malicious],
  ]
  for (const [relative, code] of cases) {
    const dir = makeTempProject()
    try {
      fs.mkdirSync(path.join(dir, path.dirname(relative)), { recursive: true })
      fs.writeFileSync(path.join(dir, relative), code)
      await assert.rejects(() => packProject({ projectDir: dir, outputPath: path.join(dir, 'out.vnpkg') }), (error) => error.code === 'EUNSAFEASSEMBLY')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
  // 场景 JSON 内联脚本同样被扫描
  const dir = makeTempProject()
  try {
    const scene = {
      id: 'start',
      nodes: [
        { id: 'ce1', type: 'CustomEventNode', data: { code: malicious } },
      ],
      connections: [],
    }
    fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify(scene))
    await assert.rejects(() => packProject({ projectDir: dir, outputPath: path.join(dir, 'out.vnpkg') }), (error) => error.code === 'EUNSAFEASSEMBLY')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('SEC-4/6: headless 过图子进程能解释包内数据指令', async () => {
  const dir = makeTempProject()
  try {
    const scriptRef = 'Assets/CustomScripts/ce1.actelia'
    fs.mkdirSync(path.dirname(path.join(dir, scriptRef)), { recursive: true })
    fs.writeFileSync(path.join(dir, scriptRef), 'visunovia.setVar("ran", 1); visunovia.log(visunovia.getVar("ran")); visunovia.log("script-marker-ok")')
    const scene = {
      id: 'start',
      nodes: [
        { id: 's1', type: 'StartNode', data: {} },
        { id: 'ce1', type: 'CustomEventNode', data: { scriptRef } },
        { id: 'e1', type: 'EndNode', data: { endAction: 'end_game' } },
      ],
      connections: [
        { id: 'c1', from: { nodeId: 's1', port: 'execOut' }, to: { nodeId: 'ce1', port: 'execIn' } },
        { id: 'c2', from: { nodeId: 'ce1', port: 'execOut' }, to: { nodeId: 'e1', port: 'execIn' } },
      ],
    }
    fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify(scene))
    const out = path.join(dir, 'out.vnpkg')
    await packProject({ projectDir: dir, outputPath: out })
    const workerPath = path.join(REPO_ROOT, 'apps', 'player-desktop', 'lib', 'headlessWorker.cjs')
    const { stdout } = await execFileAsync(process.execPath, [workerPath, out], { timeout: 60_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })
    const markerIndex = stdout.indexOf('__VNPKG_WALKTHROUGH__')
    assert.ok(markerIndex >= 0, '子进程未输出报告')
    const report = JSON.parse(stdout.slice(markerIndex + '__VNPKG_WALKTHROUGH__'.length).split('\n', 1)[0])
    assert.strictEqual(report.completed, true)
    const trace = report.scenes.start
    assert.ok(trace, '缺少场景 trace')
    assert.deepStrictEqual(trace.errors, [])
    assert.deepStrictEqual(trace.dialogues, [
      { speaker: 'script', text: '1' },
      { speaker: 'script', text: 'script-marker-ok' },
    ])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, { timeout: 90_000 })

// ============================================================
// SEC-5：内容服务器安全响应头
// ============================================================

test('SEC-5: 内容服务器对 HTML 响应附带 CSP 与 nosniff', async () => {
  const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vn-static-'))
  fs.writeFileSync(path.join(staticRoot, 'index.html'), '<!DOCTYPE html><html><body>ok</body></html>')
  const source = {
    kind: 'project',
    savesDir: path.join(staticRoot, 'saves'),
    manifest: { scenes: ['start'] },
    packageId: 'sec-test',
    hasAsset: () => false,
  }
  const handle = await createPlayerServer({ port: 0, staticRoot, source })
  try {
    const response = await fetch(`${handle.url}index.html`)
    assert.strictEqual(response.status, 200)
    assert.match(response.headers.get('content-security-policy') || '', /default-src 'self'/)
    assert.strictEqual(response.headers.get('x-content-type-options'), 'nosniff')
    assert.strictEqual(response.headers.get('x-frame-options'), 'DENY')
  } finally {
    handle.close()
    fs.rmSync(staticRoot, { recursive: true, force: true })
  }
})
