// 项目级 Editor/ 扩展测试。
//
// 覆盖：Unity 风格 Editor/ 约定、单文件/目录清单发现、启用与命令调用、
// 静态安全扫描拒绝、宿主能力权限、backend 路由，以及 Player 打包/读取隔离。
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const {
  EditorExtensionHost,
  discoverEditorExtensions,
} = require('../apps/editor-desktop/lib/extensions/editorExtensions.cjs')
const { handleBackendRequest, createBackendState } = require('../apps/editor-desktop/backend.cjs')
const { packProject, loadPackage } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { ProjectSource } = require('../apps/player-desktop/lib/source.cjs')

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeProject(root) {
  fs.mkdirSync(path.join(root, 'Scripts', 'Main'), { recursive: true })
  fs.writeFileSync(path.join(root, 'Project.tlor'), '<?xml version="1.0" encoding="utf-8"?><project version="1.1"><metadata><title>扩展测试</title><version>1.0</version></metadata><scenes><scene id="start" /></scenes></project>')
  fs.writeFileSync(path.join(root, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes: [], connections: [] }))
  fs.mkdirSync(path.join(root, 'Editor'), { recursive: true })
}

function makeMockApp(userData) {
  return {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => userData,
    quit: () => {},
  }
}

test('discover: 单文件脚本与目录扩展都能被发现', async () => {
  const root = tempDir('vn-ext-discover-')
  makeProject(root)
  fs.writeFileSync(path.join(root, 'Editor', 'hello.js'), 'api.registerCommand("local.hello.run", () => "hi")')
  fs.mkdirSync(path.join(root, 'Editor', 'world'), { recursive: true })
  fs.writeFileSync(path.join(root, 'Editor', 'world', 'extension.json'), JSON.stringify({
    id: 'com.example.world',
    name: 'World',
    version: '1.2.0',
    entry: 'index.js',
    permissions: ['project:info'],
    commands: [{ id: 'world.hello', title: 'World Hello', menu: 'tools', order: 5 }],
  }))
  fs.writeFileSync(path.join(root, 'Editor', 'world', 'index.js'), 'api.registerCommand("world.hello", () => "world")')

  try {
    const result = await discoverEditorExtensions(root)
    assert.strictEqual(result.exists, true)
    assert.deepStrictEqual(result.extensions.map((item) => item.id).sort(), ['com.example.world', 'local.hello'])
    const world = result.extensions.find((item) => item.id === 'com.example.world')
    assert.strictEqual(world.kind, 'package')
    assert.strictEqual(world.commands[0].menu, 'tools')
    assert.deepStrictEqual(world.permissions, ['project:info'])

    const emptyProject = tempDir('vn-ext-none-')
    try {
      const noEditor = await discoverEditorExtensions(emptyProject)
      assert.strictEqual(noEditor.exists, false)
      assert.deepStrictEqual(noEditor.extensions, [])
    } finally {
      fs.rmSync(emptyProject, { recursive: true, force: true })
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('host: 启用后命令可调用，菜单贡献随激活返回', async () => {
  const root = tempDir('vn-ext-host-')
  const userData = tempDir('vn-ext-userdata-')
  makeProject(root)
  fs.writeFileSync(path.join(root, 'Editor', 'hello.js'), `
api.registerCommand('local.hello.run', function () { return 'hello from editor' })
api.registerMenuItem({ command: 'local.hello.run', label: 'Hello', menu: 'extensions', order: 10 })
`)
  const host = new EditorExtensionHost({
    userDataDir: userData,
    getProjectInfo: () => ({ projectName: 'Demo' }),
    getSceneGraph: (id) => ({ id }),
    listScenes: () => ['start'],
  })
  try {
    const initial = await host.setProject(root)
    assert.strictEqual(initial.extensions[0].enabled, false)
    assert.strictEqual(initial.extensions[0].active, false)

    const enabled = await host.enable('local.hello')
    assert.strictEqual(enabled.extensions[0].active, true)
    assert.deepStrictEqual(enabled.extensions[0].registeredCommands, ['local.hello.run'])
    assert.strictEqual(enabled.extensions[0].menuItems[0].menu, 'extensions')

    const outcome = await host.invoke('local.hello', 'local.hello.run', [])
    assert.strictEqual(outcome.result, 'hello from editor')

    const disabled = await host.disable('local.hello')
    assert.strictEqual(disabled.extensions[0].active, false)
    await assert.rejects(() => host.invoke('local.hello', 'local.hello.run', []), /未启用/)
  } finally {
    await host.dispose()
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

test('host: export 指定的激活函数会被调用', async () => {
  const root = tempDir('vn-ext-export-')
  const userData = tempDir('vn-ext-export-user-')
  makeProject(root)
  fs.mkdirSync(path.join(root, 'Editor', 'exported'), { recursive: true })
  fs.writeFileSync(path.join(root, 'Editor', 'exported', 'extension.json'), JSON.stringify({
    id: 'com.example.exported',
    name: 'Exported',
    entry: 'index.js',
    export: 'activate',
    permissions: [],
  }))
  fs.writeFileSync(path.join(root, 'Editor', 'exported', 'index.js'), `
function activate(api) {
  api.registerCommand('com.example.exported.run', function () { return 'activated' })
}
`)
  const host = new EditorExtensionHost({
    userDataDir: userData,
    getProjectInfo: () => null,
    getSceneGraph: () => null,
    listScenes: () => [],
  })
  try {
    await host.setProject(root)
    await host.enable('com.example.exported')
    const outcome = await host.invoke('com.example.exported', 'com.example.exported.run', [])
    assert.strictEqual(outcome.result, 'activated')
  } finally {
    await host.dispose()
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

test('host: storage 按项目隔离且跨实例保留', async () => {
  const root = tempDir('vn-ext-storage-')
  const userData = tempDir('vn-ext-storage-user-')
  makeProject(root)
  fs.writeFileSync(path.join(root, 'Editor', 'store.js'), `
api.registerCommand('local.store.run', async function () {
  var before = await api.host.storageGet('count')
  var next = Number(before || 0) + 1
  await api.host.storageSet('count', next)
  return next
})
`)
  try {
    const first = new EditorExtensionHost({
      userDataDir: userData,
      getProjectInfo: () => null,
      getSceneGraph: () => null,
      listScenes: () => [],
    })
    await first.setProject(root)
    await first.enable('local.store')
    assert.strictEqual((await first.invoke('local.store', 'local.store.run', [])).result, 1)
    assert.strictEqual((await first.invoke('local.store', 'local.store.run', [])).result, 2)
    await first.dispose()

    const second = new EditorExtensionHost({
      userDataDir: userData,
      getProjectInfo: () => null,
      getSceneGraph: () => null,
      listScenes: () => [],
    })
    try {
      await second.setProject(root)
      assert.strictEqual((await second.invoke('local.store', 'local.store.run', [])).result, 3)
    } finally {
      await second.dispose()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

test('host: 静态扫描拒绝危险脚本，权限之外的宿主能力不可用', async () => {  const root = tempDir('vn-ext-sec-')
  const userData = tempDir('vn-ext-sec-user-')
  makeProject(root)
  fs.writeFileSync(path.join(root, 'Editor', 'bad.js'), 'require("node:fs")')
  fs.mkdirSync(path.join(root, 'Editor', 'limited'), { recursive: true })
  fs.writeFileSync(path.join(root, 'Editor', 'limited', 'extension.json'), JSON.stringify({
    id: 'com.example.limited',
    name: 'Limited',
    version: '1.0.0',
    entry: 'index.js',
    permissions: ['project:info'],
  }))
  fs.writeFileSync(path.join(root, 'Editor', 'limited', 'index.js'), `
api.registerCommand('com.example.limited.read', function () { return api.host.storageGet('secret') })
`)
  const host = new EditorExtensionHost({
    userDataDir: userData,
    getProjectInfo: () => ({ projectName: 'Demo' }),
    getSceneGraph: () => null,
    listScenes: () => [],
  })
  try {
    await host.setProject(root)
    await assert.rejects(() => host.enable('local.bad'), /静态安全检查拒绝/)
    await host.enable('com.example.limited')
    await assert.rejects(() => host.invoke('com.example.limited', 'com.example.limited.read', []), /未申请宿主能力/)
  } finally {
    await host.dispose()
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

test('backend: /editor-extensions 路由可列出、启用、调用、停用', async () => {
  const root = tempDir('vn-ext-route-')
  const userData = tempDir('vn-ext-route-user-')
  makeProject(root)
  fs.writeFileSync(path.join(root, 'Editor', 'hello.js'), 'api.registerCommand("local.hello.run", () => "pong")')
  const state = createBackendState()
  try {
    const load = await handleBackendRequest({ method: 'POST', url: '/project/import', data: { projectPath: root } }, makeMockApp(userData), state)
    assert.strictEqual(load.status, 200)

    const list = await handleBackendRequest({ method: 'GET', url: '/editor-extensions' }, makeMockApp(userData), state)
    assert.strictEqual(list.status, 200)
    assert.deepStrictEqual(list.data.data.extensions.map((item) => item.id), ['local.hello'])

    const enable = await handleBackendRequest({ method: 'POST', url: '/editor-extensions/enable', data: { id: 'local.hello' } }, makeMockApp(userData), state)
    assert.strictEqual(enable.data.data.extensions[0].active, true)

    const invoke = await handleBackendRequest({ method: 'POST', url: '/editor-extensions/invoke', data: { id: 'local.hello', command: 'local.hello.run', args: [] } }, makeMockApp(userData), state)
    assert.strictEqual(invoke.data.data.result, 'pong')

    const disable = await handleBackendRequest({ method: 'POST', url: '/editor-extensions/disable', data: { id: 'local.hello' } }, makeMockApp(userData), state)
    assert.strictEqual(disable.data.data.extensions[0].active, false)
  } finally {
    await state.editorExtensions.dispose()
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

test('player: 打包与 ProjectSource 都不会暴露 Editor/', async () => {
  const root = tempDir('vn-ext-player-')
  makeProject(root)
  fs.writeFileSync(path.join(root, 'Editor', 'secret.js'), 'api.registerCommand("local.secret.run", () => 1)')
  fs.mkdirSync(path.join(root, 'Assets'), { recursive: true })
  fs.writeFileSync(path.join(root, 'Assets', 'note.txt'), 'public')
  const outputPath = path.join(root, 'game.vnpkg')
  try {
    const packed = await packProject({ projectDir: root, outputPath })
    assert.ok(packed.fileCount > 0)
    const reader = await loadPackage({ packagePath: outputPath })
    try {
      assert.strictEqual(reader.has('Editor/secret.js'), false)
      assert.ok(reader.list().every((entry) => !entry.toLowerCase().startsWith('editor/')))
    } finally {
      await reader.close()
    }

    const source = new ProjectSource(root)
    assert.strictEqual(source._resolve('Editor/secret.js'), null)
    assert.strictEqual(source._resolve('Assets/Editor/secret.js'), null)
    assert.ok(source._resolve('Assets/note.txt'))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('player: 源码中没有 Editor 扩展宿主依赖', async () => {
  const files = []
  const walk = async (dir) => {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (/\.(cjs|mjs|js)$/i.test(entry.name)) files.push(full)
    }
  }
  await walk(path.resolve(__dirname, '..', 'apps', 'player-desktop'))
  for (const file of files) {
    const source = await fsp.readFile(file, 'utf8')
    assert.ok(!/editorExtensions|editor-extensions/.test(source), `${file} 不应依赖编辑器扩展宿主`)
  }
})
