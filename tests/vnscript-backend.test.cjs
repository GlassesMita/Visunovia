// VNScript 路由：/vnscript/*。用真实的 backend 分发 + 真实的 .NET 宿主，
// 没有 .NET 或没有构建产物时自动跳过端到端用例（单元层已覆盖）。
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const { createBackendState, getVnScriptService, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')

const repoRoot = path.resolve(__dirname, '..')
const hostDll = path.join(repoRoot, 'apps', 'script-host', 'VNScriptHost', 'bin', 'Release', 'net10.0', 'VNScriptHost.dll')
const sampleOut = path.join(repoRoot, 'apps', 'script-host', 'samples', 'WeatherScripts', 'bin', 'Release', 'net10.0')
const sampleSource = path.join(repoRoot, 'apps', 'script-host', 'samples', 'WeatherScripts', 'Weather.cs')
const hasDotnet = spawnSync('dotnet', ['--version'], { encoding: 'utf8' }).status === 0
const canRunHost = hasDotnet
  && fs.existsSync(hostDll)
  && fs.existsSync(path.join(sampleOut, 'WeatherScripts.dll'))
const canCompile = canRunHost && fs.existsSync(sampleSource)

function makeApp(root) {
  return {
    getAppPath: () => repoRoot,
    getPath: () => path.join(root, 'user-data'),
  }
}

async function makeProject({ withBundle }) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vnscript-backend-'))
  const scripts = path.join(root, 'VNScripts')
  await fsp.mkdir(scripts, { recursive: true })
  await fsp.writeFile(path.join(scripts, 'weather.vnscript'), 'public class Weather {}\n', 'utf8')

  if (withBundle) {
    const bundle = path.join(scripts, 'bundle')
    await fsp.mkdir(bundle, { recursive: true })
    for (const name of await fsp.readdir(sampleOut)) {
      if (!name.toLowerCase().endsWith('.dll')) continue
      await fsp.copyFile(path.join(sampleOut, name), path.join(bundle, name))
    }
  }

  return { root, scripts }
}

async function createState(projectPath, root) {
  const state = createBackendState()
  state.currentProject = { projectPath }
  state.currentProjectPath = projectPath
  return state
}

test('没有项目时 /vnscript/scripts 返回 400', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vnscript-no-project-'))
  try {
    const response = await handleBackendRequest(
      { method: 'GET', url: '/vnscript/scripts', params: { projectPath: root } },
      makeApp(root),
      createBackendState(),
    )
    assert.strictEqual(response.status, 400)
    assert.strictEqual(response.data.success, false)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('没编译 bundle 时仍可列出源码，但执行未启用', async (t) => {
  const project = await makeProject({ withBundle: false })
  const state = await createState(project.root, project.root)
  t.after(async () => {
    await state.vnScriptService?.dispose()
    await fsp.rm(project.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const response = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/scripts' },
    makeApp(project.root),
    state,
  )

  assert.strictEqual(response.status, 200)
  assert.strictEqual(response.data.success, true)
  const data = response.data.data
  assert.deepStrictEqual(data.scripts.map((script) => script.id), ['weather'])
  assert.strictEqual(data.scripts[0].loaded, false)
  assert.strictEqual(data.bundle, null)
  assert.strictEqual(data.executionEnabled, false)
})

test('端到端：schema → setValues → 回读，值落进 .values.json', { skip: !canRunHost }, async (t) => {
  const project = await makeProject({ withBundle: true })
  const state = await createState(project.root, project.root)
  t.after(async () => {
    await state.vnScriptService?.dispose()
    await fsp.rm(project.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const app = makeApp(project.root)

  const list = await handleBackendRequest({ method: 'GET', url: '/vnscript/scripts' }, app, state)
  assert.strictEqual(list.data.success, true, JSON.stringify(list.data))
  assert.strictEqual(list.data.data.scripts[0].loaded, false)
  assert.strictEqual(list.data.data.host, null)
  const blocked = await handleBackendRequest({ method: 'GET', url: '/vnscript/schema', params: { script: 'weather' } }, app, state)
  assert.strictEqual(blocked.status, 403)
  assert.strictEqual(blocked.data.code, 'VNSCRIPT_EXECUTION_DISABLED')
  await getVnScriptService(state).enableExecution(project.root, async () => true)

  const schema = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/schema', params: { script: 'weather' } },
    app,
    state,
  )
  assert.strictEqual(schema.data.success, true, JSON.stringify(schema.data))
  const members = schema.data.data.members
  assert.ok(members.length >= 6)
  const chance = members.find((member) => member.name === 'Chance')
  assert.deepStrictEqual(chance.range, { min: 0, max: 1 })
  const ambience = members.find((member) => member.name === 'Ambience')
  assert.strictEqual(ambience.kind, 'asset')
  assert.strictEqual(ambience.asset, 'audio')
  assert.strictEqual(members.some((member) => member.name === 'RuntimeSeed'), false, 'HideInInspector 不应出现')

  const written = await handleBackendRequest(
    { method: 'PUT', url: '/vnscript/values', data: { script: 'weather', values: { Chance: 0.42 } } },
    app,
    state,
  )
  assert.strictEqual(written.data.success, true, JSON.stringify(written.data))
  assert.deepStrictEqual(written.data.data.applied, ['Chance'])

  const stored = JSON.parse(await fsp.readFile(path.join(project.scripts, 'weather.values.json'), 'utf8'))
  assert.strictEqual(stored.values.Chance, 0.42)
  assert.strictEqual(stored.version, 1)

  const patched = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/schema', params: { script: 'weather' } },
    app,
    state,
  )
  const chanceAfter = patched.data.data.members.find((member) => member.name === 'Chance')
  assert.strictEqual(chanceAfter.value, 0.42)

  const rejected = await handleBackendRequest(
    { method: 'PUT', url: '/vnscript/values', data: { script: 'weather', values: { Diagnostics: 'x' } } },
    app,
    state,
  )
  assert.strictEqual(rejected.data.data.applied.length, 0)
  assert.strictEqual(rejected.data.data.errors[0].code, 'READ_ONLY')
})

test('未知脚本返回 404 与 VNSCRIPT_UNKNOWN_SCRIPT', { skip: !canRunHost }, async (t) => {
  const project = await makeProject({ withBundle: true })
  const state = await createState(project.root, project.root)
  t.after(async () => {
    await state.vnScriptService?.dispose()
    await fsp.rm(project.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  await getVnScriptService(state).enableExecution(project.root, async () => true)
  const response = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/schema', params: { script: 'not_a_script' } },
    makeApp(project.root),
    state,
  )
  assert.strictEqual(response.status, 404)
  assert.strictEqual(response.data.code, 'VNSCRIPT_UNKNOWN_SCRIPT')
})

test('端到端：Roslyn 编译 .vnscript → 单独确认 → 检查器可用', { skip: !canCompile }, async (t) => {
  // 只有源码、没有 bundle：模拟「刚写完脚本还没构建」的真实状态
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vnscript-compile-'))
  await fsp.mkdir(path.join(root, 'VNScripts'), { recursive: true })
  await fsp.copyFile(sampleSource, path.join(root, 'VNScripts', 'Weather.vnscript'))

  const state = await createState(root, root)
  t.after(async () => {
    await state.vnScriptService?.dispose()
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const app = makeApp(root)

  // 编译前：源码可浏览，尚未生成程序集。
  const before = await handleBackendRequest({ method: 'GET', url: '/vnscript/scripts' }, app, state)
  assert.strictEqual(before.data.data.bundle, null)

  const compiled = await handleBackendRequest({ method: 'POST', url: '/vnscript/compile', data: {} }, app, state)
  assert.strictEqual(compiled.status, 200)
  assert.strictEqual(compiled.data.success, true)
  assert.strictEqual(compiled.data.data.compiled, true, JSON.stringify(compiled.data.data.diagnostics))
  assert.strictEqual(compiled.data.data.errors, 0)
  assert.ok(compiled.data.data.bundle.includes(path.join('build', 'win-x64')) || compiled.data.data.bundle.includes('build'), compiled.data.data.bundle)
  assert.strictEqual(getVnScriptService(state).status().host, null)

  await getVnScriptService(state).enableExecution(root, async () => true)
  const schema = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/schema', params: { script: 'weather' } },
    app,
    state,
  )
  assert.strictEqual(schema.status, 200)
  const names = schema.data.data.members.map((member) => member.name)
  assert.ok(names.includes('Chance'), names.join(','))
  assert.ok(names.includes('Ambience'), names.join(','))
  const updated = await handleBackendRequest(
    { method: 'PUT', url: '/vnscript/values', data: { script: 'weather', values: { Chance: 0.33 } } },
    app,
    state,
  )
  assert.strictEqual(updated.status, 200)

  // 再编译一次：新版本目录，必须重新授权。
  const second = await handleBackendRequest({ method: 'POST', url: '/vnscript/compile', data: {} }, app, state)
  assert.strictEqual(second.data.data.compiled, true)
  assert.notStrictEqual(second.data.data.bundle, compiled.data.data.bundle)

  const again = await handleBackendRequest({ method: 'GET', url: '/vnscript/schema' , params: { script: 'weather' } }, app, state)
  assert.strictEqual(again.status, 403)
  await getVnScriptService(state).enableExecution(root, async () => true)
  const restored = await handleBackendRequest({ method: 'GET', url: '/vnscript/schema', params: { script: 'weather' } }, app, state)
  assert.strictEqual(restored.status, 200)
  assert.strictEqual(restored.data.data.members.find((member) => member.name === 'Chance').value, 0.33)
})

test('编译错误时返回诊断且不写产物', { skip: !canCompile }, async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vnscript-badsource-'))
  await fsp.mkdir(path.join(root, 'VNScripts'), { recursive: true })
  await fsp.writeFile(
    path.join(root, 'VNScripts', 'Broken.vnscript'),
    'using Visunovia;\n\n[Script("broken")]\npublic class Broken\n{\n    public void Awake()\n    {\n        int x = "不是数字";\n    }\n}\n',
    'utf8',
  )

  const state = await createState(root, root)
  t.after(async () => {
    await state.vnScriptService?.dispose()
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const response = await handleBackendRequest({ method: 'POST', url: '/vnscript/compile', data: {} }, makeApp(root), state)
  assert.strictEqual(response.data.success, true)
  assert.strictEqual(response.data.data.compiled, false)
  assert.ok(response.data.data.errors >= 1)
  const first = response.data.data.diagnostics[0]
  assert.strictEqual(first.severity, 'error')
  assert.ok(first.id.startsWith('CS'), first.id)
  assert.strictEqual(first.file, 'VNScripts/Broken.vnscript')
  assert.ok(first.line > 0)
  assert.strictEqual(response.data.data.bundle, null)
})

test('读写脚本源码：GET/PUT /vnscript/content', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vnscript-content-'))
  await fsp.mkdir(path.join(root, 'VNScripts'), { recursive: true })
  await fsp.writeFile(path.join(root, 'VNScripts', 'Pet.vnscript'), 'public class Pet {}\n', 'utf8')

  const state = await createState(root, root)
  t.after(async () => {
    await state.vnScriptService?.dispose()
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const read = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/content', params: { script: 'Pet' } },
    makeApp(root),
    state,
  )
  assert.strictEqual(read.status, 200)
  assert.strictEqual(read.data.data.path, 'VNScripts/Pet.vnscript')
  assert.strictEqual(read.data.data.content, 'public class Pet {}\n')

  const write = await handleBackendRequest(
    { method: 'PUT', url: '/vnscript/content', data: { script: 'Pet', content: 'public class Pet { public int A; }\n' } },
    makeApp(root),
    state,
  )
  assert.strictEqual(write.status, 200)
  assert.ok(write.data.data.size > 0)
  const stored = await fsp.readFile(path.join(root, 'VNScripts', 'Pet.vnscript'), 'utf8')
  assert.ok(stored.includes('public int A;'), stored)
})

test('源码读写的路径与重名校验', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vnscript-paths-'))
  await fsp.mkdir(path.join(root, 'VNScripts'), { recursive: true })
  await fsp.writeFile(path.join(root, 'VNScripts', 'Pet.vnscript'), 'public class Pet {}\n', 'utf8')

  const state = await createState(root, root)
  t.after(async () => {
    await state.vnScriptService?.dispose()
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const traversal = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/content', params: { script: '../secret' } },
    makeApp(root),
    state,
  )
  assert.strictEqual(traversal.status, 400)
  assert.strictEqual(traversal.data.code, 'VNSCRIPT_INVALID_ID')

  const missing = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/content', params: { script: 'Nope' } },
    makeApp(root),
    state,
  )
  assert.strictEqual(missing.status, 404)
  assert.strictEqual(missing.data.code, 'VNSCRIPT_UNKNOWN_SCRIPT')

  const created = await handleBackendRequest(
    { method: 'POST', url: '/vnscript/scripts', data: { name: 'Fog' } },
    makeApp(root),
    state,
  )
  assert.strictEqual(created.status, 200)
  assert.strictEqual(created.data.data.id, 'Fog')
  const template = await fsp.readFile(path.join(root, 'VNScripts', 'Fog.vnscript'), 'utf8')
  assert.ok(template.includes('[Script("Fog")]'), template)
  assert.ok(template.includes('public class Fog'))

  const duplicate = await handleBackendRequest(
    { method: 'POST', url: '/vnscript/scripts', data: { name: 'fog.vnscript' } },
    makeApp(root),
    state,
  )
  assert.strictEqual(duplicate.status, 409)
  assert.strictEqual(duplicate.data.code, 'VNSCRIPT_SCRIPT_EXISTS')
})

test('新建的脚本模板能直接编译并出现在检查器里', { skip: !canCompile }, async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vnscript-template-'))
  await fsp.mkdir(path.join(root, 'VNScripts'), { recursive: true })

  const state = await createState(root, root)
  t.after(async () => {
    await state.vnScriptService?.dispose()
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const created = await handleBackendRequest(
    { method: 'POST', url: '/vnscript/scripts', data: { name: 'Atmosphere' } },
    makeApp(root),
    state,
  )
  assert.strictEqual(created.data.data.id, 'Atmosphere')

  const compiled = await handleBackendRequest({ method: 'POST', url: '/vnscript/compile', data: {} }, makeApp(root), state)
  assert.strictEqual(compiled.data.data.compiled, true, JSON.stringify(compiled.data.data.diagnostics))
  await getVnScriptService(state).enableExecution(root, async () => true)

  const schema = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/schema', params: { script: 'Atmosphere' } },
    makeApp(root),
    state,
  )
  assert.strictEqual(schema.status, 200)
  const names = schema.data.data.members.map((member) => member.name)
  assert.ok(names.includes('Value'), names.join(','))
  const value = schema.data.data.members.find((member) => member.name === 'Value')
  assert.deepStrictEqual(value.range, { min: 0, max: 1 })
})

test('文件名 id 与 [Script] id 都能用：列表给两个名字，schema 自动解析', { skip: !canCompile }, async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vnscript-ids-'))
  await fsp.mkdir(path.join(root, 'VNScripts'), { recursive: true })
  // 文件名 Weather，[Script("weather")]：两个 id 刻意不一致
  await fsp.copyFile(sampleSource, path.join(root, 'VNScripts', 'Weather.vnscript'))

  const state = await createState(root, root)
  t.after(async () => {
    await state.vnScriptService?.dispose()
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const app = makeApp(root)
  await handleBackendRequest({ method: 'POST', url: '/vnscript/compile', data: {} }, app, state)
  await getVnScriptService(state).enableExecution(root, async () => true)

  const list = await handleBackendRequest({ method: 'GET', url: '/vnscript/scripts' }, app, state)
  const entry = list.data.data.scripts[0]
  assert.strictEqual(entry.id, 'Weather')
  assert.strictEqual(entry.scriptId, 'weather')
  assert.strictEqual(entry.loaded, true)
  assert.strictEqual(entry.valuesPath, 'VNScripts/weather.values.json')

  // 传文件 id：服务端读源码解析出脚本 id
  const byFile = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/schema', params: { script: 'Weather' } },
    app,
    state,
  )
  assert.strictEqual(byFile.status, 200)
  assert.strictEqual(byFile.data.data.script, 'weather')

  // 传脚本 id：同样可用
  const byScript = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/schema', params: { script: 'weather' } },
    app,
    state,
  )
  assert.strictEqual(byScript.status, 200)

  // 读源码两种 id 都行
  const content = await handleBackendRequest(
    { method: 'GET', url: '/vnscript/content', params: { script: 'weather' } },
    app,
    state,
  )
  assert.strictEqual(content.data.data.id, 'Weather')
  assert.ok(content.data.data.content.includes('[Script("weather")]'))
})
