// VNScript 业务层：工程目录扫描、values 文件读写、宿主调用顺序。
// 宿主用假对象替代，纯 Node 测，不需要 .NET。
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  VnScriptService,
  listVnScripts,
  readValuesFile,
  writeValuesFile,
  resolveScriptPath,
  resolveBundleDir,
  valuesPathFor,
  currentRid,
} = require('../apps/editor-desktop/lib/vnscript/service.cjs')

class FakeHost {
  constructor() {
    this.calls = []
    this.stopped = false
  }

  status() {
    return { running: true, command: 'fake', pending: 0 }
  }

  async stop() {
    this.stopped = true
  }

  async call(method, params) {
    this.calls.push({ method, params })
    switch (method) {
      case 'load':
        return {
          bundle: params.bundle,
          scripts: [{ id: 'weather', type: 'Weather', hooks: ['Awake', 'Update'] }],
        }
      case 'schema':
        return {
          script: params.script,
          type: 'Weather',
          members: [{ name: 'Chance', kind: 'number', value: 0.5, range: { min: 0, max: 1 } }],
        }
      case 'setValues':
        return {
          applied: Object.keys(params.values),
          clamped: [],
          errors: [],
          values: { ...params.values },
        }
      case 'dispose':
        return { ok: true }
      default:
        throw new Error(`unexpected ${method}`)
    }
  }
}

async function createProject({ withBundle = true, values = null } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vnscript-'))
  const scripts = path.join(root, 'VNScripts')
  await fs.mkdir(scripts, { recursive: true })
  await fs.writeFile(path.join(scripts, 'weather.vnscript'), 'public class Weather {}\n', 'utf8')

  if (withBundle) {
    const bundle = path.join(scripts, 'bundle')
    await fs.mkdir(bundle, { recursive: true })
    await fs.writeFile(path.join(bundle, 'WeatherScripts.dll'), 'not-a-real-dll', 'utf8')
  }
  if (values) {
    await fs.writeFile(
      path.join(scripts, 'weather.values.json'),
      JSON.stringify({ version: 1, script: 'weather', values }),
      'utf8',
    )
  }

  return { root, cleanup: () => fs.rm(root, { recursive: true, force: true }) }
}

test('扫描 VNScripts/ 下的 .vnscript，忽略其它文件', async () => {
  const project = await createProject()
  try {
    await fs.writeFile(path.join(project.root, 'VNScripts', 'readme.md'), '# x', 'utf8')
    const result = await listVnScripts(project.root)
    assert.strictEqual(result.root, 'VNScripts')
    assert.deepStrictEqual(result.scripts.map((script) => script.id), ['weather'])
    assert.strictEqual(result.scripts[0].path, 'VNScripts/weather.vnscript')
    assert.strictEqual(result.scripts[0].valuesPath, 'VNScripts/weather.values.json')
  } finally {
    await project.cleanup()
  }
})

test('没有 VNScripts/ 时返回空列表而不是抛错', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vnscript-empty-'))
  try {
    const result = await listVnScripts(root)
    assert.deepStrictEqual(result.scripts, [])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('values 文件缺失/损坏都退化成空值，不掩盖错误码', async () => {
  const project = await createProject()
  try {
    const missing = await readValuesFile(project.root, 'weather')
    assert.strictEqual(missing.exists, false)
    assert.deepStrictEqual(missing.values, {})

    await fs.writeFile(path.join(project.root, 'VNScripts', 'weather.values.json'), '{ broken', 'utf8')
    const broken = await readValuesFile(project.root, 'weather')
    assert.strictEqual(broken.exists, true)
    assert.deepStrictEqual(broken.values, {})
    assert.ok(broken.error)
  } finally {
    await project.cleanup()
  }
})

test('写入 values 用临时文件 + rename，内容含 version/script/values', async () => {
  const project = await createProject()
  try {
    const written = await writeValuesFile(project.root, 'weather', { Chance: 0.9 })
    const parsed = JSON.parse(await fs.readFile(written.file, 'utf8'))
    assert.deepStrictEqual(parsed, { version: 1, script: 'weather', values: { Chance: 0.9 } })
  } finally {
    await project.cleanup()
  }
})

test('脚本 id 被消毒，不能越出 VNScripts/', () => {
  const root = 'D:/project/VNScripts'
  const sanitized = valuesPathFor('D:/project', '../../evil')
  assert.ok(path.resolve(sanitized).startsWith(path.resolve(root)))
})

test('resolveScriptPath 拒绝绝对路径与 ..', () => {
  assert.throws(() => resolveScriptPath('D:/project', 'C:/Windows/x.vnscript'), (error) => error.code === 'VNSCRIPT_INVALID_PATH')
  assert.throws(() => resolveScriptPath('D:/project', '../outside.vnscript'), (error) => error.code === 'VNSCRIPT_INVALID_PATH')
  assert.strictEqual(resolveScriptPath('D:/project', 'weather.vnscript').relative, 'weather.vnscript')
})

test('bundle 目录优先 bundle/，其次 build/<rid>/', async () => {
  const project = await createProject({ withBundle: false })
  try {
    assert.strictEqual(resolveBundleDir(project.root), null)
    const built = path.join(project.root, 'VNScripts', 'build', currentRid())
    await fs.mkdir(built, { recursive: true })
    await fs.writeFile(path.join(built, 'x.dll'), 'dll', 'utf8')
    assert.strictEqual(resolveBundleDir(project.root), built)
  } finally {
    await project.cleanup()
  }
})

test('列表、检查器和重新加载默认不会启动 VNScript 宿主', async () => {
  const project = await createProject()
  const host = new FakeHost()
  const service = new VnScriptService({ hostFactory: () => host })
  try {
    const result = await service.list(project.root)
    assert.strictEqual(result.scripts.length, 1)
    assert.strictEqual(result.executionEnabled, false)
    assert.strictEqual(result.scripts[0].loaded, false)
    assert.strictEqual(result.host, null)
    await assert.rejects(service.schema(project.root, 'weather'), { code: 'VNSCRIPT_EXECUTION_DISABLED' })
    await assert.rejects(service.reload(project.root), { code: 'VNSCRIPT_EXECUTION_DISABLED' })
    assert.strictEqual(await service.enableExecution(project.root, async () => false), false)
    assert.deepStrictEqual(host.calls, [])

    await service.enableExecution(project.root, async () => true)
    const authorized = await service.list(project.root)
    assert.strictEqual(authorized.executionEnabled, true)
    assert.strictEqual(authorized.scripts[0].loaded, true)
    assert.strictEqual(authorized.scripts[0].type, 'Weather')
    assert.deepStrictEqual(authorized.scripts[0].hooks, ['Awake', 'Update'])
    assert.deepStrictEqual(host.calls.map((call) => call.method), ['load'])
  } finally {
    await service.dispose()
    await project.cleanup()
  }
})

test('没有编译产物时仍能浏览源码列表', async () => {
  const project = await createProject({ withBundle: false })
  const service = new VnScriptService({ hostFactory: () => new FakeHost() })
  try {
    const result = await service.list(project.root)
    assert.strictEqual(result.scripts.length, 1)
    assert.strictEqual(result.scripts[0].loaded, false)
    assert.strictEqual(result.bundle, null)
    await assert.rejects(service.enableExecution(project.root, async () => true), { code: 'VNSCRIPT_BUNDLE_MISSING' })
  } finally {
    await service.dispose()
    await project.cleanup()
  }
})

test('schema 先用 values 文件灌值，再读 schema', async () => {
  const project = await createProject({ values: { Chance: 0.25 } })
  const host = new FakeHost()
  const service = new VnScriptService({ hostFactory: () => host })
  try {
    await service.enableExecution(project.root, async () => true)
    const schema = await service.schema(project.root, 'weather')
    assert.strictEqual(schema.script, 'weather')
    assert.strictEqual(schema.valuesFile, 'VNScripts/weather.values.json')

    const methods = host.calls.map((call) => call.method)
    assert.deepStrictEqual(methods, ['load', 'setValues', 'schema'])
    assert.deepStrictEqual(host.calls[1].params, { script: 'weather', values: { Chance: 0.25 } })

    // 第二次不应重复灌值
    await service.schema(project.root, 'weather')
    assert.strictEqual(host.calls.filter((call) => call.method === 'setValues').length, 1)
  } finally {
    await service.dispose()
    await project.cleanup()
  }
})

test('setValues 只把宿主接受的字段落盘', async () => {
  const project = await createProject({ values: { Chance: 0.2 } })
  const host = new FakeHost()
  const originalCall = host.call.bind(host)
  host.call = async (method, params) => {
    if (method !== 'setValues' || params.values.Missing === undefined) return originalCall(method, params)
    return {
      applied: ['Chance'],
      clamped: [],
      errors: [{ name: 'Missing', code: 'UNKNOWN_FIELD', message: '字段不存在' }],
      values: { Chance: 0.7 },
    }
  }
  const service = new VnScriptService({ hostFactory: () => host })
  try {
    await service.enableExecution(project.root, async () => true)
    const result = await service.setValues(project.root, 'weather', { Chance: 0.7, Missing: 1 })
    assert.deepStrictEqual(result.applied, ['Chance'])
    assert.strictEqual(result.errors.length, 1)

    const stored = await readValuesFile(project.root, 'weather')
    assert.deepStrictEqual(stored.values, { Chance: 0.7 })
    assert.strictEqual(stored.values.Missing, undefined)
  } finally {
    await service.dispose()
    await project.cleanup()
  }
})

test('未知脚本 / 非法 values 报明确错误码', async () => {
  const project = await createProject()
  const service = new VnScriptService({ hostFactory: () => new FakeHost() })
  try {
    await service.enableExecution(project.root, async () => true)
    await assert.rejects(service.schema(project.root, 'nope'), (error) => error.code === 'VNSCRIPT_UNKNOWN_SCRIPT' && error.status === 404)
    await assert.rejects(service.setValues(project.root, 'weather', [1, 2]), (error) => error.code === 'VNSCRIPT_INVALID_VALUES')
  } finally {
    await service.dispose()
    await project.cleanup()
  }
})

test('reload 会先停宿主再重新加载', async () => {
  const project = await createProject()
  const hosts = []
  const service = new VnScriptService({
    hostFactory: () => {
      const host = new FakeHost()
      hosts.push(host)
      return host
    },
  })
  try {
    await service.enableExecution(project.root, async () => true)
    await service.reload(project.root)
    assert.strictEqual(hosts.length, 2)
    assert.strictEqual(hosts[0].stopped, true)
    assert.strictEqual(service.status().scripts.length, 1)
  } finally {
    await service.dispose()
    await project.cleanup()
  }
})

test('编译成功提供产物，只有确认后才将副本载入宿主', async () => {
  const project = await createProject({ withBundle: false })
  const host = new FakeHost()
  const originalCall = host.call.bind(host)
  let bundle = null
  host.call = async (method, params) => {
    if (method !== 'compile') return originalCall(method, params)
    host.calls.push({ method, params })
    bundle = path.join(project.root, 'VNScripts', 'build', currentRid(), 'v1000')
    await fs.mkdir(bundle, { recursive: true })
    await fs.writeFile(path.join(bundle, 'VNScript.test.dll'), 'dll', 'utf8')
    return { compiled: true, bundle, files: 1, errors: 0, warnings: 0, elapsedMs: 7, diagnostics: [] }
  }

  const service = new VnScriptService({ hostFactory: () => host })
  try {
    const result = await service.compile(project.root)
    assert.strictEqual(result.compiled, true)
    assert.strictEqual(result.bundle, bundle)
    assert.deepStrictEqual(host.calls.map((call) => call.method), ['compile'])
    const list = await service.list(project.root)
    assert.strictEqual(list.bundle, bundle)
    assert.strictEqual(list.executionEnabled, false)

    await service.enableExecution(project.root, async () => true)
    const loadCall = host.calls.find((call) => call.method === 'load')
    assert.notStrictEqual(loadCall.params.bundle, bundle)
    assert.strictEqual(await fs.readFile(path.join(loadCall.params.bundle, 'VNScript.test.dll'), 'utf8'), 'dll')
  } finally {
    await service.dispose()
    await project.cleanup()
  }
})

test('替换已授权的编译产物会撤销执行，切换工程不能继承授权', async (t) => {
  const project = await createProject()
  const other = await createProject()
  const host = new FakeHost()
  const service = new VnScriptService({ hostFactory: () => host })
  t.after(async () => {
    await service.dispose()
    await Promise.all([project.cleanup(), other.cleanup()])
  })

  await service.enableExecution(project.root, async () => true)
  await assert.rejects(service.schema(other.root, 'weather'), { code: 'VNSCRIPT_EXECUTION_DISABLED' })
  await fs.writeFile(path.join(project.root, 'VNScripts', 'bundle', 'WeatherScripts.dll'), 'new build output')
  await assert.rejects(service.schema(project.root, 'weather'), { code: 'VNSCRIPT_BUNDLE_CHANGED' })
  assert.deepStrictEqual(host.calls.map(({ method }) => method), ['load'])
  assert.strictEqual(host.stopped, true)
  assert.strictEqual((await service.list(project.root)).executionEnabled, false)
})

test('compile 失败时保留诊断且不重新加载', async () => {
  const project = await createProject({ withBundle: false })
  const host = new FakeHost()
  const originalCall = host.call.bind(host)
  host.call = async (method, params) => {
    if (method !== 'compile') return originalCall(method, params)
    return {
      compiled: false,
      bundle: null,
      files: 1,
      errors: 1,
      warnings: 0,
      elapsedMs: 3,
      diagnostics: [{ severity: 'error', id: 'CS0103', message: '名称不存在', file: 'VNScripts/weather.vnscript', line: 3, column: 5 }],
    }
  }

  const service = new VnScriptService({ hostFactory: () => host })
  try {
    const result = await service.compile(project.root)
    assert.strictEqual(result.compiled, false)
    assert.strictEqual(result.errors, 1)
    assert.strictEqual(result.diagnostics[0].id, 'CS0103')
    assert.strictEqual(host.calls.some((call) => call.method === 'load'), false)
  } finally {
    await service.dispose()
    await project.cleanup()
  }
})

test('播放器版宿主没有 compile 方法时翻译成 501', async () => {
  const project = await createProject({ withBundle: false })
  const host = new FakeHost()
  host.call = async () => {
    const error = new Error('UNKNOWN_METHOD: compile')
    error.code = 'UNKNOWN_METHOD'
    error.status = 400
    throw error
  }

  const service = new VnScriptService({ hostFactory: () => host })
  try {
    await assert.rejects(service.compile(project.root), (error) => {
      assert.strictEqual(error.code, 'VNSCRIPT_COMPILER_UNAVAILABLE')
      assert.strictEqual(error.status, 501)
      return true
    })
  } finally {
    await service.dispose()
    await project.cleanup()
  }
})
