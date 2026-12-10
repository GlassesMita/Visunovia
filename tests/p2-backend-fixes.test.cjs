// 编辑器后端 P2 回归：
//   - assertSafePath 不再二次 decode、不再用子串 `..` 误杀合法路径；
//   - assertValidFileName 允许 a..b.json 这类合法名称；
//   - 损坏的 UuidRegistry 不会让工程永久打不开（备份后重建）。
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')

function createTestApp(userData) {
  return {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => userData,
    quit: () => {},
  }
}

function request(state, app, method, url, data, params) {
  return handleBackendRequest({ method, url, data, params }, app, state)
}

async function exists(targetPath) {
  try {
    await fs.access(targetPath)
    return true
  } catch {
    return false
  }
}

test('P2: 工程路径包含 % 与 .. 也能打开（不再二次 decode / 子串误杀）', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-p2-path-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = createTestApp(path.join(root, 'user-data'))
  const state = createBackendState()

  // 名称同时包含 `%`（旧实现二次 decode 会 URIError）和 `..`（旧实现子串判定会拒绝）
  const name = '100%完成..project'
  const created = await request(state, app, 'POST', '/project/new', { name, path: root })
  assert.equal(created.status, 200, JSON.stringify(created.data))
  const projectPath = path.join(root, name)
  assert.equal(await exists(path.join(projectPath, 'Project.tlor')), true)

  // 用新 state 重新打开：走 loadProject -> assertSafePath(projectPath)
  const reopened = createBackendState()
  const opened = await request(reopened, app, 'POST', '/project/import', { projectPath })
  assert.equal(opened.status, 200, JSON.stringify(opened.data))
  assert.equal(opened.data.success, true)
})

test('P2: 损坏的 UuidRegistry 会备份并重建，工程仍能打开', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-p2-uuid-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = createTestApp(path.join(root, 'user-data'))
  const state = createBackendState()
  const created = await request(state, app, 'POST', '/project/new', { name: 'UUID Project', path: root })
  assert.equal(created.status, 200, JSON.stringify(created.data))
  const projectPath = path.join(root, 'UUID Project')
  const registryPath = path.join(projectPath, 'Settings', 'Editor', 'UuidRegistry.json')
  await fs.writeFile(registryPath, '{ this is not json', 'utf8')

  const reopened = createBackendState()
  const opened = await request(reopened, app, 'POST', '/project/import', { projectPath })
  assert.equal(opened.status, 200, JSON.stringify(opened.data))
  assert.equal(opened.data.success, true)

  const files = await fs.readdir(path.join(projectPath, 'Settings', 'Editor'))
  assert.ok(files.some((name) => name.startsWith('UuidRegistry.json.corrupt-')),
    `expected corrupt backup, got: ${files.join(', ')}`)
})

test('P2: 保存场景只增量更新 scenes，不再全量重读所有 .lor', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-p2-save-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = createTestApp(path.join(root, 'user-data'))
  const state = createBackendState()
  const created = await request(state, app, 'POST', '/project/new', { name: 'Save Project', path: root })
  assert.equal(created.status, 200, JSON.stringify(created.data))
  const projectPath = path.join(root, 'Save Project')

  // 另一个场景文件的内容故意不可解析：旧实现每次保存都会 readProjectScenes 并解析它。
  // 新实现只更新当前场景的内存记录，不应触碰/解析其它文件。
  const otherPath = path.join(projectPath, 'Scripts', 'Main', 'other.lor')
  const broken = '<<<<<<< HEAD\nnot json\n>>>>>>> branch\n'
  await fs.writeFile(otherPath, broken, 'utf8')

  const graph = {
    id: 'start',
    nodes: [
      { id: 'start', type: 'StartNode', position: { x: 0, y: 0 }, data: {} },
      { id: 'end', type: 'EndNode', position: { x: 200, y: 0 }, data: {} },
    ],
    connections: [{ id: 'e1', from: { nodeId: 'start', port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } }],
  }
  const saved = await request(state, app, 'PUT', '/scenegraphs/start', graph)
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  // 其它损坏文件保持原样（只读保存路径不得修复它）
  assert.equal(await fs.readFile(otherPath, 'utf8'), broken)
  // 当前场景记录已更新
  const record = state.currentProject.scenes.find((scene) => scene.id === 'start')
  assert.ok(record && typeof record.content === 'string' && record.content.includes('StartNode'))
})
