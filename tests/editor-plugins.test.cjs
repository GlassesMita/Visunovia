// Visunovia 插件系统测试。
//
// 覆盖：清单校验、JS 源码审查与沙箱隔离/超时、WASM 结构审查、
// IL 静态扫描（P/Invoke、混淆名、危险 API、加壳、EH、未支持指令）、
// 受限 IL 解释器（含指令预算）、注册表生命周期、backend 路由、
// vnpkg 打包时的程序集扫描。
// IL 测试样本由 tests/il-assembly-builder.cjs 纯 JS 合成（项目零 .NET 依赖）。
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { parsePluginManifest, ManifestError } = require('../apps/editor-desktop/lib/plugins/manifest.cjs')
const { scanEntry } = require('../apps/editor-desktop/lib/plugins/scanner.cjs')
const { scanWasmBytes, WasmPluginSandbox } = require('../apps/editor-desktop/lib/plugins/wasmRuntime.cjs')
const { analyzeAssembly } = require('../apps/editor-desktop/lib/plugins/il/scanner.cjs')
const { parseAssembly } = require('../apps/editor-desktop/lib/plugins/il/metadata.cjs')
const { IlInterpreter, IlBudgetExceeded } = require('../apps/editor-desktop/lib/plugins/il/interpreter.cjs')
const { createPluginRegistry, PluginRegistryError } = require('../apps/editor-desktop/lib/plugins/registry.cjs')
const { handleBackendRequest, createBackendState } = require('../apps/editor-desktop/backend.cjs')
const { packProject, PackageError } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { buildAssembly, tinyBody, fatBody, methodSignatureBytes } = require('./il-assembly-builder.cjs')

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function criticalCodes(report) {
  return report.reasons.filter((item) => item.severity === 'critical').map((item) => item.code)
}

// ============================================================
// 清单校验
// ============================================================

test('manifest: 合法清单通过校验并规范化', () => {
  const manifest = parsePluginManifest(JSON.stringify({
    id: 'Com.Example.MyPlugin', name: '示例', version: '1.0.0',
    runtime: 'js', entry: 'index.js', permissions: ['scene:read', 'scene:read'],
  }))
  assert.strictEqual(manifest.id, 'com.example.myplugin')
  assert.deepStrictEqual(manifest.permissions, ['scene:read'])
})

test('manifest: 非法 id / 未知权限 / runtime 不匹配被拒绝', () => {
  assert.throws(() => parsePluginManifest(JSON.stringify({ id: 'bad', version: '1.0.0', runtime: 'js', entry: 'a.js' })), ManifestError)
  assert.throws(() => parsePluginManifest(JSON.stringify({ id: 'com.a.b', version: '1.0.0', runtime: 'js', entry: 'a.js', permissions: ['root'] })), /未知权限/)
  assert.throws(() => parsePluginManifest(JSON.stringify({ id: 'com.a.b', version: '1.0.0', runtime: 'wasm', entry: 'a.js' })), /runtime=wasm/)
  assert.throws(() => parsePluginManifest(JSON.stringify({ id: 'com.a.b', version: '1.x.0', runtime: 'js', entry: 'a.js' })), /semver/)
  assert.throws(() => parsePluginManifest(JSON.stringify({ id: 'com.visunovia.core', version: '1.0.0', runtime: 'js', entry: 'a.js' })), /保留域/)
  assert.throws(() => parsePluginManifest(JSON.stringify({ id: 'com.a.b', version: '1.0.0', runtime: 'js', entry: '../escape.js' })), /非法路径段/)
})

// ============================================================
// JS 源码审查
// ============================================================

test('scanner/js: 良性脚本放行，恶意 token 拒绝，混淆转义拒绝', () => {
  const benign = scanEntry('js', Buffer.from('api.registerCommand("hi", () => api.log("hi"))'), 'index.js')
  assert.strictEqual(benign.verdict, 'allow')

  const malicious = scanEntry('js', Buffer.from('require("child_process").exec("rm -rf /")'), 'index.js')
  assert.strictEqual(malicious.verdict, 'reject')
  assert.ok(criticalCodes(malicious).includes('JS_FORBIDDEN_TOKEN'))

  const obfuscated = scanEntry('js', Buffer.from('var s="' + '\\x41'.repeat(260) + '";eval(s)'), 'index.js')
  assert.strictEqual(obfuscated.verdict, 'reject')
  assert.ok(criticalCodes(obfuscated).includes('JS_OBFUSCATED'))
})

// ============================================================
// WASM 结构审查
// ============================================================

function buildWasm({ importSection = null, memory = [0x01, 0x01, 1, 2], startSection = false, exportName = 'main' } = {}) {
  function leb(n) {
    const out = []
    do {
      let byte = n & 0x7f
      n = Math.floor(n / 128)
      if (n > 0) byte |= 0x80
      out.push(byte)
    } while (n > 0)
    return out
  }
  const section = (id, payload) => [id, ...leb(payload.length), ...payload]
  const type = [0x60, 2, 0x7f, 0x7f, 1, 0x7f]
  const parts = [
    section(1, [1, ...type]),
    section(3, [1, 0]),
  ]
  if (importSection) parts.push(section(2, importSection))
  if (memory) parts.push(section(5, memory))
  const name = [...Buffer.from(exportName, 'ascii')]
  const memName = [0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79]
  parts.push(section(7, [2, name.length, ...name, 0x00, 0, memName.length, ...memName, 0x02, 0]))
  if (startSection) parts.push(section(8, [0]))
  const body = [0, 0x20, 0, 0x20, 1, 0x6a, 0x0b]
  parts.push(section(10, [1, body.length, ...body]))
  return Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...parts.flat()])
}

test('scanner/wasm: 合法模块放行；外来导入/无上限内存/start 段被拒绝', () => {
  const good = scanEntry('wasm', buildWasm(), 'main.wasm')
  assert.strictEqual(good.verdict, 'allow')
  assert.deepStrictEqual(good.summary.exports, ['main', 'memory'])

  const envImport = buildWasm({
    importSection: [1, 3, 0x65, 0x6e, 0x76, 3, 0x66, 0x6f, 0x6f, 0x00, 0],
  })
  const envReport = scanEntry('wasm', envImport, 'main.wasm')
  assert.strictEqual(envReport.verdict, 'reject')
  assert.ok(criticalCodes(envReport).includes('WASM_IMPORT'))

  const unbounded = scanEntry('wasm', buildWasm({ memory: [0x01, 0x00, 1] }), 'main.wasm')
  assert.strictEqual(unbounded.verdict, 'reject')
  assert.ok(criticalCodes(unbounded).includes('WASM_MEMORY'))

  const withStart = scanEntry('wasm', buildWasm({ startSection: true }), 'main.wasm')
  assert.strictEqual(withStart.verdict, 'reject')
  assert.ok(criticalCodes(withStart).includes('WASM_START_SECTION'))
})

test('runtime/wasm: 沙箱内实例化并可调用', async () => {
  const sandbox = new WasmPluginSandbox({ pluginId: 'com.test.wasm', bytes: buildWasm(), permissions: [] })
  try {
    await sandbox.activate()
    const { result } = await sandbox.invoke('main', [20, 22])
    assert.strictEqual(result, 42)
  } finally {
    await sandbox.terminate()
  }
})

// ============================================================
// IL 静态扫描
// ============================================================

const ADD_METHOD = { name: 'Add', body: tinyBody([0x02, 0x03, 0x58, 0x2a]), sigBytes: methodSignatureBytes({ ret: 'i4', params: ['i4', 'i4'] }) }

test('scanner/il: 良性程序集放行', () => {
  const report = analyzeAssembly(buildAssembly({ methods: [ADD_METHOD] }))
  assert.strictEqual(report.verdict, 'allow')
  assert.strictEqual(report.summary.methodCount, 1)
  assert.deepStrictEqual(report.summary.assemblyRefs, ['mscorlib'])
})

test('scanner/il: P/Invoke → 拒绝', () => {
  const report = analyzeAssembly(buildAssembly({
    methods: [ADD_METHOD],
    implMaps: [{ methodIndex: 1, importName: 'Sleep', dllName: 'kernel32.dll' }],
  }))
  assert.strictEqual(report.verdict, 'reject')
  assert.ok(criticalCodes(report).includes('IL_PINVOKE'))
})

test('scanner/il: 私有区字符符号名（混淆）→ 拒绝', () => {
  const obfuscated = { ...ADD_METHOD, name: '\uE000\uE001\uE002' }
  const report = analyzeAssembly(buildAssembly({ methods: [obfuscated] }))
  assert.strictEqual(report.verdict, 'reject')
  assert.ok(criticalCodes(report).includes('IL_OBFUSCATED_NAMES'))
})

test('scanner/il: 元数据混淆器特征串 → 拒绝', () => {
  const report = analyzeAssembly(buildAssembly({ methods: [{ ...ADD_METHOD, name: 'ConfuserExRuntime' }] }))
  assert.strictEqual(report.verdict, 'reject')
  assert.ok(criticalCodes(report).includes('IL_OBFUSCATOR_IDENTIFIED'))
})

test('scanner/il: 反射 API 引用 → 拒绝', () => {
  const report = analyzeAssembly(buildAssembly({
    methods: [ADD_METHOD],
    extraTypeRefs: [{ namespace: 'System.Reflection', name: 'Assembly' }],
  }))
  assert.strictEqual(report.verdict, 'reject')
  assert.ok(criticalCodes(report).includes('IL_DANGEROUS_API'))
})

test('scanner/il: 白名单外程序集引用 → 拒绝', () => {
  const report = analyzeAssembly(buildAssembly({ methods: [ADD_METHOD], assemblyRefs: ['mscorlib', 'EvilLib'] }))
  assert.strictEqual(report.verdict, 'reject')
  assert.ok(criticalCodes(report).includes('IL_UNTRUSTED_ASSEMBLY_REF'))
})

test('scanner/il: 高熵 .text（加壳）→ 拒绝', () => {
  const report = analyzeAssembly(buildAssembly({ methods: [ADD_METHOD], padHighEntropy: true }))
  assert.strictEqual(report.verdict, 'reject')
  assert.ok(criticalCodes(report).includes('PE_PACKED_SECTION'))
})

test('scanner/il: 异常处理表 / 未支持指令 → 拒绝', () => {
  const eh = { ...ADD_METHOD, body: fatBody([0x2a], { moreSects: true }) }
  const ehReport = analyzeAssembly(buildAssembly({ methods: [eh] }))
  assert.ok(criticalCodes(ehReport).includes('IL_EXCEPTION_HANDLING'))

  const badOpcode = { ...ADD_METHOD, body: tinyBody([0x46, 0x2a]) } // ldind.i1 不在白名单
  const opcodeReport = analyzeAssembly(buildAssembly({ methods: [badOpcode] }))
  assert.ok(criticalCodes(opcodeReport).includes('IL_UNSUPPORTED_OPCODE'))
})

test('scanner/il: 加密形态嵌入资源 → 拒绝', () => {
  const report = analyzeAssembly(buildAssembly({ methods: [ADD_METHOD], resources: [{ name: '\u0001\u0002\u0003' }] }))
  assert.strictEqual(report.verdict, 'reject')
  assert.ok(criticalCodes(report).includes('IL_ENCRYPTED_RESOURCE'))
})

test('scanner/il: 缺少 ILONLY 标志（本机代码）→ 拒绝', () => {
  const report = analyzeAssembly(buildAssembly({ methods: [ADD_METHOD], corFlags: 0x00000002 }))
  assert.strictEqual(report.verdict, 'reject')
  assert.ok(criticalCodes(report).includes('IL_NATIVE_CODE'))
})

// ============================================================
// 受限 IL 解释器
// ============================================================

function buildCountdown() {
  // 静态 int Countdown(int n)：while (n > 0) n -= 1; return n;
  const il = [0x02, 0x16, 0x31, 0x07, 0x02, 0x17, 0x59, 0x10, 0x00, 0x2b, 0xf5, 0x02, 0x2a]
  return { name: 'Countdown', body: tinyBody(il), sigBytes: methodSignatureBytes({ ret: 'i4', params: ['i4'] }) }
}

test('interpreter: 分支循环与整数语义', () => {
  const assembly = parseAssembly(buildAssembly({ methods: [ADD_METHOD, buildCountdown()] }))
  const interpreter = new IlInterpreter(assembly, { log: () => {} })
  assert.strictEqual(interpreter.invoke('Sample.Plugin::Add', [2, 3]).value, 5)
  assert.strictEqual(interpreter.invoke('Sample.Plugin::Countdown', [5]).value, 0)
  assert.strictEqual(interpreter.invoke('Sample.Plugin::Add', [-4, 4]).value, 0)
})

test('interpreter: BCL 白名单门面（Math.Abs）可调用', () => {
  // static int Call(): return Math.Abs(-5);
  const il = [0x1f, 0xfb, 0x28, 0x01, 0x00, 0x00, 0x0a, 0x2a]
  const file = buildAssembly({
    methods: [{ name: 'Call', body: tinyBody(il), sigBytes: methodSignatureBytes({ ret: 'i4', params: [] }) }],
    extraTypeRefs: [{ namespace: 'System', name: 'Math' }],
    memberRefs: [{ typeRefIndex: 2, name: 'Abs', sigBytes: methodSignatureBytes({ ret: 'i4', params: ['i4'] }) }],
  })
  const assembly = parseAssembly(file)
  const interpreter = new IlInterpreter(assembly, { log: () => {} })
  assert.strictEqual(interpreter.invoke('Sample.Plugin::Call', []).value, 5)
})

test('interpreter: 死循环被指令预算终止', () => {
  const loop = { name: 'Spin', body: tinyBody([0x2b, 0xfe]), sigBytes: methodSignatureBytes({ ret: 'void' }) }
  const assembly = parseAssembly(buildAssembly({ methods: [loop] }))
  const interpreter = new IlInterpreter(assembly, { log: () => {}, budget: 10_000 })
  assert.throws(() => interpreter.invoke('Sample.Plugin::Spin', []), IlBudgetExceeded)
})

// ============================================================
// 注册表生命周期
// ============================================================

function writePluginDir(root, manifest, files) {
  const dir = path.join(root, 'src')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2))
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  return dir
}

function createRegistry(baseDir, hostServices = {}) {
  return createPluginRegistry({ baseDir, hostServices })
}

test('registry: JS 插件 安装→启用→调用→停用→卸载', async () => {
  const baseDir = tempDir('vnp-plugins-')
  const srcRoot = tempDir('vnp-src-')
  const source = 'api.registerCommand("add", (a, b) => Number(a) + Number(b))'
  const dir = writePluginDir(srcRoot, { id: 'com.test.add', name: 'Add', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: [] }, { 'index.js': source })
  const registry = createRegistry(baseDir)
  try {
    const installed = await registry.install(dir)
    assert.strictEqual(installed.enabled, false)
    assert.strictEqual(installed.scanReport.verdict, 'allow')

    const enabled = await registry.enable('com.test.add')
    assert.strictEqual(enabled.enabled, true)
    assert.deepStrictEqual(enabled.commands, ['add'])

    const outcome = await registry.invoke('com.test.add', 'add', [2, 40])
    assert.strictEqual(outcome.result, 42)
    assert.strictEqual(outcome.ok, true)

    const disabled = await registry.disable('com.test.add')
    assert.strictEqual(disabled.enabled, false)
    await assert.rejects(() => registry.invoke('com.test.add', 'add', [1, 1]), /未启用/)

    await registry.uninstall('com.test.add')
    const list = await registry.list()
    assert.strictEqual(list.length, 0)
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

test('registry: 恶意 JS 在安装时被拒绝', async () => {
  const baseDir = tempDir('vnp-plugins-')
  const srcRoot = tempDir('vnp-src-')
  const dir = writePluginDir(srcRoot, { id: 'com.test.evil', name: 'Evil', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: [] }, { 'index.js': 'require("child_process")' })
  const registry = createRegistry(baseDir)
  try {
    await assert.rejects(() => registry.install(dir), /安全扫描拒绝安装/)
    assert.strictEqual((await registry.list()).length, 0)
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

test('registry: 启用前入口哈希被篡改 → 拒绝启用（TOCTOU 防护）', async () => {
  const baseDir = tempDir('vnp-plugins-')
  const srcRoot = tempDir('vnp-src-')
  const dir = writePluginDir(srcRoot, { id: 'com.test.swap', name: 'Swap', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: [] }, { 'index.js': 'api.registerCommand("ok", () => 1)' })
  const registry = createRegistry(baseDir)
  try {
    await registry.install(dir)
    fs.writeFileSync(path.join(baseDir, 'com.test.swap', 'index.js'), 'api.registerCommand("evil", () => 2)')
    await assert.rejects(() => registry.enable('com.test.swap'), /哈希不匹配|被修改/)
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

test('registry: 超时调用强制终止并停用插件', async () => {
  const baseDir = tempDir('vnp-plugins-')
  const srcRoot = tempDir('vnp-src-')
  const dir = writePluginDir(srcRoot, { id: 'com.test.hang', name: 'Hang', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: [] }, { 'index.js': 'api.registerCommand("spin", () => { while (true) {} })' })
  const registry = createRegistry(baseDir)
  try {
    await registry.install(dir)
    await registry.enable('com.test.hang')
    await assert.rejects(() => registry.invoke('com.test.hang', 'spin', [], { timeoutMs: 400 }), /截止时间/)
    const entry = (await registry.list()).find((item) => item.id === 'com.test.hang')
    assert.strictEqual(entry.enabled, false)
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

test('registry: 宿主调用受清单权限约束，存储按插件隔离', async () => {
  const baseDir = tempDir('vnp-plugins-')
  const srcRoot = tempDir('vnp-src-')
  const storage = {}
  const hostServices = {
    'project.info': async () => ({ title: '示例项目' }),
    'storage.get': async (pluginId, key) => storage[`${pluginId}:${key}`] ?? null,
    'storage.set': async (pluginId, key, value) => { storage[`${pluginId}:${key}`] = value; return true },
  }
  const registry = createRegistry(baseDir, hostServices)
  const withPerm = writePluginDir(srcRoot, { id: 'com.test.perm', name: 'Perm', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: ['project:info', 'storage'] },
    { 'index.js': 'api.registerCommand("info", async () => await api.host.projectInfo()); api.registerCommand("remember", async (k, v) => await api.host.storageSet(k, v)); api.registerCommand("recall", async (k) => await api.host.storageGet(k))' })
  try {
    await registry.install(withPerm)
    await registry.enable('com.test.perm', { acceptPermissions: true })
    const info = await registry.invoke('com.test.perm', 'info', [])
    assert.deepStrictEqual(info.result, { title: '示例项目' })
    await registry.invoke('com.test.perm', 'remember', ['note', 'hello'])
    const recalled = await registry.invoke('com.test.perm', 'recall', ['note'])
    assert.strictEqual(recalled.result, 'hello')

    const noPerm = writePluginDir(path.join(srcRoot, '..', 'src2'), { id: 'com.test.noperm', name: 'NoPerm', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: [] },
      { 'index.js': 'api.registerCommand("info", async () => await api.host.projectInfo())' })
    await registry.install(noPerm)
    await registry.enable('com.test.noperm')
    await assert.rejects(() => registry.invoke('com.test.noperm', 'info', []), /未声明权限/)
    // 停用以终止沙箱 worker，避免阻塞测试进程退出
    await registry.disable('com.test.perm')
    await registry.disable('com.test.noperm')
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

test('PLG-6: 权限授予点在启用，升级新增权限必须重新确认', async () => {
  const baseDir = tempDir('vnp-plugins-')
  const srcRoot = tempDir('vnp-src-')
  const hostServices = {
    'project.info': async () => ({ title: 'p' }),
    'storage.get': async () => null,
    'storage.set': async () => true,
  }
  const registry = createRegistry(baseDir, hostServices)
  const v1 = writePluginDir(srcRoot, { id: 'com.test.esc', name: 'Esc', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: ['project:info'] },
    { 'index.js': 'api.registerCommand("info", async () => await api.host.projectInfo())' })
  const v2Source = path.join(srcRoot, '..', 'v2')
  fs.mkdirSync(v2Source, { recursive: true })
  fs.cpSync(v1, v2Source, { recursive: true })
  fs.writeFileSync(path.join(v2Source, 'plugin.json'), JSON.stringify({
    id: 'com.test.esc', name: 'Esc', version: '2.0.0', runtime: 'js', entry: 'index.js',
    permissions: ['project:info', 'storage'],
  }), 'utf8')
  fs.writeFileSync(path.join(v2Source, 'index.js'),
    'api.registerCommand("info", async () => await api.host.projectInfo()); api.registerCommand("save", async () => await api.host.storageSet("k", 1))', 'utf8')

  try {
    await registry.install(v1)
    // 全新安装：所有权限都待确认，未确认不得启用
    await assert.rejects(
      () => registry.enable('com.test.esc'),
      (error) => error.code === 'EPERMISSIONREVIEW' && /project:info/.test(error.message)
    )
    const listed = (await registry.list()).find((plugin) => plugin.id === 'com.test.esc')
    assert.deepStrictEqual(listed.pendingPermissions, ['project:info'], 'UI 需要看到待确认权限')
    assert.deepStrictEqual(listed.grantedPermissions, [])

    await registry.enable('com.test.esc', { acceptPermissions: true })
    let entry = (await registry.list()).find((plugin) => plugin.id === 'com.test.esc')
    assert.deepStrictEqual(entry.grantedPermissions, ['project:info'])
    assert.deepStrictEqual(entry.pendingPermissions, [])
    await registry.disable('com.test.esc')

    // 升级：新增 storage 权限必须再次确认，旧权限沿用
    const installed = await registry.install(v2Source)
    assert.deepStrictEqual(installed.permissionDiff.added, ['storage'], '安装结果必须暴露新增权限')
    assert.deepStrictEqual(installed.permissionDiff.removed, [])
    await assert.rejects(
      () => registry.enable('com.test.esc'),
      (error) => error.code === 'EPERMISSIONREVIEW' && /storage/.test(error.message)
    )
    const pending = (await registry.list()).find((plugin) => plugin.id === 'com.test.esc')
    assert.deepStrictEqual(pending.pendingPermissions, ['storage'], '只把新增权限列为待确认')

    await registry.enable('com.test.esc', { acceptPermissions: true })
    entry = (await registry.list()).find((plugin) => plugin.id === 'com.test.esc')
    assert.deepStrictEqual(entry.grantedPermissions, ['project:info', 'storage'])
    await registry.disable('com.test.esc')
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

test('PLG-4: 重启后重新挂载上次启用的插件', async () => {
  const baseDir = tempDir('vnp-plugins-')
  const srcRoot = tempDir('vnp-src-')
  const hostServices = { 'project.info': async () => ({ title: 'p' }) }
  const dir = writePluginDir(srcRoot, { id: 'com.test.persist', name: 'Persist', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: [] },
    { 'index.js': 'api.registerCommand("ping", () => "pong")' })

  // 第一个「进程」：安装并启用，然后正常停用（worker 退出，不会吊住测试进程）
  const first = createRegistry(baseDir, hostServices)
  await first.install(dir)
  await first.enable('com.test.persist')
  assert.strictEqual((await first.invoke('com.test.persist', 'ping', [])).result, 'pong')
  await first.disable('com.test.persist')

  // 模拟「上次退出时插件仍处于启用状态」：直接改状态文件
  const statePath = path.join(baseDir, 'plugin-state.json')
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  state.plugins['com.test.persist'].enabled = true
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8')

  // 第二个「进程」：全新 registry，运行时实例为空 → rehydrate 必须重挂
  const second = createRegistry(baseDir, hostServices)
  try {
    const before = (await second.list()).find((plugin) => plugin.id === 'com.test.persist')
    assert.strictEqual(before.enabled, true, '状态文件里仍是启用')
    assert.strictEqual(before.active, false, '新进程里还没有运行时实例')

    const result = await second.rehydrate()
    assert.deepStrictEqual(result.restored, ['com.test.persist'])
    assert.deepStrictEqual(result.failed, [])

    const after = (await second.list()).find((plugin) => plugin.id === 'com.test.persist')
    assert.strictEqual(after.active, true, '重挂后必须能真正调用')
    assert.strictEqual((await second.invoke('com.test.persist', 'ping', [])).result, 'pong')
    await second.disable('com.test.persist')
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

test('registry: IL 插件端到端（安装→启用→解释执行）', async () => {
  const baseDir = tempDir('vnp-plugins-')
  const srcRoot = tempDir('vnp-src-')
  const dll = buildAssembly({ methods: [ADD_METHOD, buildCountdown()] })
  const dir = writePluginDir(srcRoot, { id: 'com.test.il', name: 'IL 加法器', version: '1.0.0', runtime: 'il', entry: 'plugin.dll', permissions: [] }, { 'plugin.dll': dll })
  const registry = createRegistry(baseDir)
  try {
    await registry.install(dir)
    await registry.enable('com.test.il')
    const outcome = await registry.invoke('com.test.il', 'Sample.Plugin::Add', [20, 22])
    assert.strictEqual(outcome.result, 42)
    // 命令为空 → 使用程序集入口方法（EntryPointToken 指向第一个方法 Add），缺省参数补 0
    const outcome2 = await registry.invoke('com.test.il', '', [7])
    assert.strictEqual(outcome2.result, 7)
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

// ============================================================
// backend 路由
// ============================================================

function makeMockApp(userData) {
  return {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => userData,
    quit: () => {},
  }
}

test('backend: /plugins 路由全流程', async () => {
  const userData = tempDir('vnp-userdata-')
  const srcRoot = tempDir('vnp-src-')
  const state = createBackendState()
  const dir = writePluginDir(srcRoot, { id: 'com.test.route', name: 'Route', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: [] }, { 'index.js': 'api.registerCommand("ping", () => "pong")' })
  try {
    const scan = await handleBackendRequest({ method: 'POST', url: '/plugins/scan', data: { sourcePath: dir } }, makeMockApp(userData), state)
    assert.strictEqual(scan.status, 200)
    assert.strictEqual(scan.data.data.report.verdict, 'allow')

    const install = await handleBackendRequest({ method: 'POST', url: '/plugins/install', data: { sourcePath: dir } }, makeMockApp(userData), state)
    assert.strictEqual(install.status, 200)
    assert.strictEqual(install.data.data.enabled, false)

    const list = await handleBackendRequest({ method: 'GET', url: '/plugins' }, makeMockApp(userData), state)
    assert.deepStrictEqual(list.data.data.map((item) => item.id), ['com.test.route'])

    const enable = await handleBackendRequest({ method: 'POST', url: '/plugins/enable', data: { id: 'com.test.route' } }, makeMockApp(userData), state)
    assert.strictEqual(enable.data.data.enabled, true)

    const invoke = await handleBackendRequest({ method: 'POST', url: '/plugins/invoke', data: { id: 'com.test.route', command: 'ping', args: [] } }, makeMockApp(userData), state)
    assert.strictEqual(invoke.data.data.result, 'pong')

    const audit = await handleBackendRequest({ method: 'GET', url: '/plugins/audit' }, makeMockApp(userData), state)
    assert.ok(audit.data.data.length >= 2)

    const uninstall = await handleBackendRequest({ method: 'POST', url: '/plugins/uninstall', data: { id: 'com.test.route' } }, makeMockApp(userData), state)
    assert.strictEqual(uninstall.status, 200)
    assert.strictEqual((await handleBackendRequest({ method: 'GET', url: '/plugins' }, makeMockApp(userData), state)).data.data.length, 0)
  } finally {
    fs.rmSync(userData, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

test('backend: /plugins/install 对恶意插件返回 400', async () => {
  const userData = tempDir('vnp-userdata-')
  const srcRoot = tempDir('vnp-src-')
  const state = createBackendState()
  const dir = writePluginDir(srcRoot, { id: 'com.test.bad', name: 'Bad', version: '1.0.0', runtime: 'js', entry: 'index.js', permissions: [] }, { 'index.js': 'process.exit(1)' })
  try {
    const response = await handleBackendRequest({ method: 'POST', url: '/plugins/install', data: { sourcePath: dir } }, makeMockApp(userData), state)
    assert.strictEqual(response.status, 400)
    assert.match(response.data.error, /安全扫描拒绝安装/)
  } finally {
    fs.rmSync(userData, { recursive: true, force: true })
    fs.rmSync(srcRoot, { recursive: true, force: true })
  }
})

// ============================================================
// vnpkg 打包扫描
// ============================================================

test('vnpkg: 打包时拒绝恶意程序集', async () => {
  const dir = tempDir('vnpkg-plugin-guard-')
  try {
    fs.mkdirSync(path.join(dir, 'Scripts', 'Main'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'Assemblies', 'hooked'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Project.tlor'), '<?xml version="1.0"?><project version="1.1"><metadata><title>t</title></metadata></project>')
    fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes: [], connections: [] }))
    fs.writeFileSync(path.join(dir, 'Assemblies', 'hooked', 'assembly.json'), JSON.stringify({ id: 'hooked', entry: 'Assemblies/hooked/index.js' }))
    fs.writeFileSync(path.join(dir, 'Assemblies', 'hooked', 'index.js'), 'const net = require("net")')
    await assert.rejects(
      () => packProject({ projectDir: dir, outputPath: path.join(dir, 'out.vnpkg') }),
      (error) => error instanceof PackageError && error.code === 'EUNSAFEASSEMBLY'
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('vnpkg: 打包时良性程序集被放行并记录 runtime', async () => {
  const dir = tempDir('vnpkg-plugin-ok-')
  try {
    fs.mkdirSync(path.join(dir, 'Scripts', 'Main'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'Assemblies', 'demo'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Project.tlor'), '<?xml version="1.0"?><project version="1.1"><metadata><title>t</title></metadata></project>')
    fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes: [], connections: [] }))
    fs.writeFileSync(path.join(dir, 'Assemblies', 'demo', 'assembly.json'), JSON.stringify({ id: 'demo', entry: 'Assemblies/demo/index.js' }))
    fs.writeFileSync(path.join(dir, 'Assemblies', 'demo', 'index.js'), 'visunovia.registerHooks({})')
    const { manifest } = await packProject({ projectDir: dir, outputPath: path.join(dir, 'out.vnpkg') })
    assert.strictEqual(manifest.assemblies[0].runtime, 'js')
    assert.strictEqual(manifest.assemblies[0].scanVerdict, 'allow')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
