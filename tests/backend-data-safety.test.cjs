// 编辑器 Node 后端 P0/P1 数据安全回归测试：
//   1. 读工程/保存场景绝不「修复」或覆盖损坏的 .lor（BOM、冲突标记、截断）
//   2. DELETE /project/assets 不能删除 Assets 根
//   3. 场景 PUT 的 revision 乐观锁（409 不写盘；无 revision 保持 last-write-wins）
//   4. Manifest.resona / .vns 原子写（内容始终可解析、无临时文件残留）
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')
const { sceneDigest } = require('../apps/editor-desktop/lib/lorVns.cjs')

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

async function createProjectFixture(root, name) {
  const app = createTestApp(path.join(root, 'user-data'))
  const state = createBackendState()
  const response = await request(state, app, 'POST', '/project/new', { name, path: root })
  assert.equal(response.status, 200, `project fixture failed: ${JSON.stringify(response.data)}`)
  assert.equal(response.data.success, true)
  return { app, state, projectPath: path.join(root, name) }
}

async function exists(targetPath) {
  try {
    await fs.access(targetPath)
    return true
  } catch {
    return false
  }
}

function sceneNode(id, type, data = {}) {
  return { id, type, position: { x: 0, y: 0 }, data }
}

// ---------------------------------------------------------------- P0：纯读

test('importing a project never rewrites a BOM .lor and creates no .backup', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-bom-lor-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, projectPath } = await createProjectFixture(root, 'BOM Project')

  const lorPath = path.join(projectPath, 'Scripts', 'Main', 'start.lor')
  const original = await fs.readFile(lorPath, 'utf8')
  const bomContent = `\uFEFF${original}`
  await fs.writeFile(lorPath, bomContent, 'utf8')

  // git 冲突标记 + 截断的 JSON：旧实现同样会被「修复」成空场景
  const conflictedPath = path.join(projectPath, 'Scripts', 'Main', 'conflicted.lor')
  const conflictedContent = '<<<<<<< HEAD\n{"nodes": [\n=======\n{"nodes": []}\n>>>>>>> other\n'
  await fs.writeFile(conflictedPath, conflictedContent, 'utf8')

  const reopenedState = createBackendState()
  const imported = await request(reopenedState, app, 'POST', '/project/import', { projectPath })
  assert.equal(imported.status, 200)
  assert.equal(imported.data.success, true)
  assert.equal(await fs.readFile(lorPath, 'utf8'), bomContent, 'BOM .lor must stay byte-for-byte')
  assert.equal(await fs.readFile(conflictedPath, 'utf8'), conflictedContent, 'conflicted .lor must stay untouched')
  assert.equal(await exists(`${lorPath}.backup`), false, 'no .backup may be created for a BOM scene')
  assert.equal(await exists(`${conflictedPath}.backup`), false, 'no .backup may be created for a damaged scene')

  const badScene = imported.data.data.scenes.find(scene => scene.id === 'conflicted')
  assert.equal(badScene.content, conflictedContent, 'the raw content must be returned as-is')
  assert.equal(badScene.invalid, true)

  // BOM 场景本身必须能按 canonical 正常加载（不是被清空的空图）
  const bomGraph = await request(reopenedState, app, 'GET', '/scenegraphs/start')
  assert.equal(bomGraph.status, 200)
  assert.equal(bomGraph.data.success, true)
  assert.ok(bomGraph.data.data.nodes.length >= 2)
  assert.equal(await fs.readFile(lorPath, 'utf8'), bomContent)

  // 保存另一个场景也不得顺手「修复」损坏场景
  await request(reopenedState, app, 'PUT', '/scenegraphs/start', {
    id: 'start',
    nodes: [sceneNode('n-start', 'StartNode'), sceneNode('n-end', 'EndNode')],
    connections: [],
  })
  assert.equal(await fs.readFile(conflictedPath, 'utf8'), conflictedContent, 'saving another scene must not touch damaged files')
  assert.equal(await exists(`${conflictedPath}.backup`), false)
})

// ------------------------------------------------- P1：Assets 根删除防护

test('DELETE /project/assets refuses to delete the Assets root', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-assets-root-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'Assets Safety Project')

  const assetsRoot = path.join(projectPath, 'Assets')
  const sentinel = path.join(assetsRoot, 'Backgrounds', 'keep.txt')
  await fs.mkdir(path.dirname(sentinel), { recursive: true })
  await fs.writeFile(sentinel, 'must-survive', 'utf8')

  const response = await request(state, app, 'DELETE', '/project/assets', undefined, { path: assetsRoot })
  assert.equal(response.status, 400, 'deleting the Assets root must be rejected')
  assert.equal(response.data.success, false)
  assert.equal((await fs.stat(assetsRoot)).isDirectory(), true)
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'must-survive')

  // 普通子目录仍然可以删除（不误伤正常功能）
  const removable = path.join(assetsRoot, 'Backgrounds', 'temp-folder')
  await fs.mkdir(removable)
  const deleted = await request(state, app, 'DELETE', '/project/assets', undefined, { path: removable })
  assert.equal(deleted.status, 200)
  assert.equal(await exists(removable), false)
})

// ------------------------------------------------------- P1：revision 乐观锁

test('scene PUT enforces an optional revision and returns the new revision', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-scene-revision-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'Revision Project')
  const lorPath = path.join(projectPath, 'Scripts', 'Main', 'start.lor')

  const initial = await request(state, app, 'GET', '/scenegraphs/start')
  assert.equal(initial.status, 200)
  const initialRevision = initial.data.data.revision
  assert.equal(typeof initialRevision, 'string')
  assert.ok(initialRevision.length > 0, 'GET must expose a stable revision string')
  // canonical：revision 就是对 .lor 文本的 sceneDigest
  assert.equal(initialRevision, sceneDigest(await fs.readFile(lorPath, 'utf8')))

  const before = await fs.readFile(lorPath, 'utf8')
  const conflicting = await request(state, app, 'PUT', '/scenegraphs/start', {
    id: 'start',
    nodes: [sceneNode('n-dialogue', 'DialogueNode', { text: '冲突写入' })],
    connections: [],
    revision: 'not-the-current-revision',
  })
  assert.equal(conflicting.status, 409)
  assert.equal(conflicting.data.success, false)
  assert.equal(conflicting.data.code, 'SCENE_CONFLICT')
  assert.equal(conflicting.data.error, '场景已在其他窗口被修改，请重新加载后再保存')
  assert.equal(await fs.readFile(lorPath, 'utf8'), before, 'a conflicting PUT must not write anything')

  const saved = await request(state, app, 'PUT', '/scenegraphs/start', {
    id: 'start',
    nodes: [sceneNode('n-dialogue', 'DialogueNode', { text: '带 revision 的保存' })],
    connections: [],
    revision: initialRevision,
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.success, true)
  const savedRevision = saved.data.data.revision
  assert.equal(typeof savedRevision, 'string')
  assert.notEqual(savedRevision, initialRevision, 'changed content must produce a new revision')
  const afterSave = await request(state, app, 'GET', '/scenegraphs/start')
  assert.equal(savedRevision, afterSave.data.data.revision, 'PUT and GET must agree on the new revision')

  const stale = await request(state, app, 'PUT', '/scenegraphs/start', {
    id: 'start',
    nodes: [sceneNode('n-dialogue', 'DialogueNode', { text: '过期 revision' })],
    connections: [],
    revision: initialRevision,
  })
  assert.equal(stale.status, 409, 'an older revision must conflict')
  assert.equal(stale.data.code, 'SCENE_CONFLICT')

  // 旧客户端/测试不传 revision：保持 last-write-wins，不返回 409
  const legacySave = await request(state, app, 'PUT', '/scenegraphs/start', {
    id: 'start',
    nodes: [sceneNode('n-dialogue', 'DialogueNode', { text: '无 revision 的保存' })],
    connections: [],
  })
  assert.equal(legacySave.status, 200)
  assert.equal(typeof legacySave.data.data.revision, 'string')
  const afterLegacy = await request(state, app, 'GET', '/scenegraphs/start')
  assert.equal(legacySave.data.data.revision, afterLegacy.data.data.revision)

  // data.revision 为 null（场景没有 revision / 旧数据）与 undefined 一样视为未提供
  const nullRevisionSave = await request(state, app, 'PUT', '/scenegraphs/start', {
    id: 'start',
    nodes: [sceneNode('n-dialogue', 'DialogueNode', { text: 'null revision 的保存' })],
    connections: [],
    revision: null,
  })
  assert.equal(nullRevisionSave.status, 200)

  // 不存在的场景 GET 也允许返回 data.revision = null
  const missing = await request(state, app, 'GET', '/scenegraphs/does-not-exist')
  assert.equal(missing.status, 200)
  assert.equal(missing.data.data.revision, null)

  // revision 是协议字段，不能混进 .lor
  const onDisk = JSON.parse(await fs.readFile(lorPath, 'utf8'))
  assert.equal(Object.hasOwn(onDisk, 'revision'), false, 'protocol revision must not be persisted')
})

test('legacy scene revision covers both .lor and its scenegraph sidecar', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-legacy-revision-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, projectPath } = await createProjectFixture(root, 'Legacy Revision Project')

  const lorPath = path.join(projectPath, 'Scripts', 'Main', 'chapter.lor')
  const graphPath = path.join(projectPath, 'Settings', 'Editor', 'chapter.scenegraph.json')
  const legacyLor = JSON.stringify({ id: 'chapter', dialogues: [{ speaker: '', text: '旧场景' }] }, null, 2)
  const legacyGraph = {
    id: 'chapter',
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [sceneNode('n-start', 'StartNode'), sceneNode('n-end', 'EndNode')],
    connections: [{ id: 'c1', from: { nodeId: 'n-start', port: 'execOut' }, to: { nodeId: 'n-end', port: 'execIn' } }],
    sceneConfig: {},
  }
  await fs.writeFile(lorPath, legacyLor, 'utf8')
  await fs.writeFile(graphPath, JSON.stringify(legacyGraph, null, 2), 'utf8')

  const state = createBackendState()
  const imported = await request(state, app, 'POST', '/project/import', { projectPath })
  assert.equal(imported.status, 200)

  const initial = await request(state, app, 'GET', '/scenegraphs/chapter')
  const revision = initial.data.data.revision
  assert.equal(typeof revision, 'string')
  // legacy：revision 覆盖 .lor 与 sidecar 两份磁盘文本
  assert.equal(revision, sceneDigest(JSON.stringify([
    legacyLor, JSON.stringify(legacyGraph, null, 2), null,
  ])))

  const saved = await request(state, app, 'PUT', '/scenegraphs/chapter', {
    id: 'chapter',
    nodes: [sceneNode('n-start', 'StartNode'), sceneNode('n-dialogue', 'DialogueNode', { text: '保存后' }), sceneNode('n-end', 'EndNode')],
    connections: [],
    revision,
  })
  assert.equal(saved.status, 200)
  assert.equal(typeof saved.data.data.revision, 'string')
  assert.equal(saved.data.data.revision, (await request(state, app, 'GET', '/scenegraphs/chapter')).data.data.revision)
  assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(graphPath, 'utf8')), 'revision'), false)

  // 外部直接改 sidecar：revision 必须变化，旧 revision 的 PUT 必须 409 且不写盘
  const externallyEdited = { ...legacyGraph, sceneConfig: { background: 'Assets/Backgrounds/ext.png' } }
  await fs.writeFile(graphPath, JSON.stringify(externallyEdited, null, 2), 'utf8')
  const afterExternal = await request(state, app, 'GET', '/scenegraphs/chapter')
  assert.notEqual(afterExternal.data.data.revision, saved.data.data.revision)

  const lorBeforeConflict = await fs.readFile(lorPath, 'utf8')
  const graphBeforeConflict = await fs.readFile(graphPath, 'utf8')
  const conflict = await request(state, app, 'PUT', '/scenegraphs/chapter', {
    id: 'chapter',
    nodes: [sceneNode('n-start', 'StartNode'), sceneNode('n-end', 'EndNode')],
    connections: [],
    revision: saved.data.data.revision,
  })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.data.code, 'SCENE_CONFLICT')
  assert.equal(await fs.readFile(lorPath, 'utf8'), lorBeforeConflict)
  assert.equal(await fs.readFile(graphPath, 'utf8'), graphBeforeConflict)
})

// ------------------------------------------------------- P1：原子写

test('writes Manifest.resona atomically and keeps it parseable', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-manifest-atomic-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'Manifest Project')

  const manifestPath = path.join(projectPath, 'Assets', 'Characters', 'Manifest.resona')
  const config = { characters: [{ id: 'alice', displayId: 'Alice', sprites: ['Assets/Characters/alice.png'] }] }
  const response = await request(state, app, 'PUT', '/project/characters/config', config)
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(await fs.readFile(manifestPath, 'utf8')), config)
  assert.deepEqual(
    (await fs.readdir(path.dirname(manifestPath))).filter(name => name.endsWith('.tmp')),
    [],
    'atomic write must not leave temp files behind',
  )

  // 覆盖写同样保持完整可解析
  const next = { characters: [{ id: 'bob', displayId: 'Bob' }] }
  await request(state, app, 'PUT', '/project/characters/config', next)
  assert.deepEqual(JSON.parse(await fs.readFile(manifestPath, 'utf8')), next)
})

test('writes .vns scripts atomically', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-vns-atomic-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'VNS Atomic Project')

  const content = 'Narrator: 原子写入。\nend\n'
  const response = await request(state, app, 'PUT', '/scripts/content', {
    path: 'Assets/Scripts/chapter.vns',
    content,
  })
  assert.equal(response.status, 200)
  assert.equal(response.data.success, true)
  const scriptPath = path.join(projectPath, 'Assets', 'Scripts', 'chapter.vns')
  assert.equal(await fs.readFile(scriptPath, 'utf8'), content)
  assert.deepEqual(
    (await fs.readdir(path.dirname(scriptPath))).filter(name => name.endsWith('.tmp')),
    [],
    'atomic write must not leave temp files behind',
  )
})
