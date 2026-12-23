const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')
const { inspectNativeProject } = require('../apps/player-desktop/lib/nativeProject.cjs')
const { compileVns } = require('../Visunovia.Editor/src/script/vnsCompile.mjs')

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-rename-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const state = createBackendState()
  state.initialized = true
  state.currentProject = { projectPath: root }
  const request = (method, url, data) => handleBackendRequest({ method, url, data }, { quit() {} }, state)
  const scene = id => path.join(root, 'Scripts', 'Main', id + '.lor')
  const graph = id => path.join(root, 'Settings', 'Editor', id + '.scenegraph.json')
  const project = path.join(root, 'Project.tlor')
  await fs.writeFile(project, '<project><entryScene>second</entryScene></project>')
  await fs.mkdir(path.dirname(graph('second')), { recursive: true })
  assert.equal((await request('POST', '/project/scenes', { sceneId: 'second' })).status, 200)
  return { root, project, request, scene, graph }
}

const read = async file => JSON.parse(await fs.readFile(file, 'utf8'))
const jump = document => document.nodes.find(node => node.data?.eventType === 'jump_to_scene').data.sceneId
const rename = request => request('PUT', '/project/scenes/second/rename', { newSceneId: 'ep2' })

test('重命名同步 LOR、旧图、起始场景和自跳转，刷新缓存并拒绝旧图覆盖', async t => {
  const { root, request, scene, graph, project } = await workspace(t)
  const legacy = id => ({
    id, metadata: { scene_id: id, note: 'second' },
    nodes: [
      { id: 'start', type: 'StartNode', data: {} },
      { id: 'end', type: 'EndNode', data: { eventType: 'jump_to_scene', sceneId: 'second' } },
    ],
    connections: [{ id: 'edge', from: { nodeId: 'start', port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } }],
  })
  for (const id of ['start', 'second', 'legacy']) await fs.writeFile(scene(id), JSON.stringify(legacy(id)))
  await fs.writeFile(graph('legacy'), JSON.stringify(legacy('legacy')))
  const original = await fs.readFile(scene('start'), 'utf8')
  const before = (await request('GET', '/scenegraphs/start')).data.data
  const preview = await request('GET', '/project/scenes/second/references')
  assert.deepEqual(preview.data.references.sort(), ['legacy', 'second', 'start'])
  assert.equal(await fs.readFile(scene('start'), 'utf8'), original)
  assert.equal((await rename(request)).status, 200)
  await assert.rejects(fs.stat(scene('second')), { code: 'ENOENT' })
  assert.equal((await read(scene('ep2'))).id, 'ep2')
  assert.deepEqual((await read(scene('ep2'))).metadata, { scene_id: 'ep2', note: 'second' })
  assert.match(await fs.readFile(project, 'utf8'), /<entryScene>ep2<\/entryScene>/)
  for (const id of ['start', 'legacy', 'ep2']) {
    assert.equal(jump(await read(scene(id))), 'ep2')
    assert.equal(jump((await request('GET', '/scenegraphs/' + id)).data.data), 'ep2')
  }
  assert.equal(jump(await read(graph('legacy'))), 'ep2')
  const preflight = await inspectNativeProject(root)
  assert.equal(preflight.entry, 'ep2')
  assert.deepEqual(preflight.graphs.map(jump), ['ep2', 'ep2', 'ep2'])
  const stale = await request('PUT', '/scenegraphs/start', before)
  assert.equal(stale.status, 409)
  assert.equal(stale.data.code, 'SCENE_CONFLICT')
  assert.equal(jump(await read(scene('start'))), 'ep2')
})

test('迁移中英文内嵌剧本的跳转时保留格式、注释、台词和摘要', async t => {
  const { request, scene } = await workspace(t)
  const sources = {
    start: '# scenejump second\r\nNarrator: second\r\n\tSceneJump   second  \r\n',
    localized: '#lang zh-CN\n旁白: second\n跳转场景 second\n',
  }
  for (const [id, content] of Object.entries(sources)) {
    const graph = compileVns(content, { sceneId: id }).graph
    const response = await request('PUT', '/scenegraphs/' + id + '/vns', { content, graph, revision: null })
    assert.equal(response.status, 200, response.data.error)
  }
  const result = await rename(request)
  assert.equal(result.status, 200, result.data.error)
  for (const [id, content] of Object.entries(sources)) {
    const changed = (await request('GET', '/scenegraphs/' + id + '/vns')).data.data
    assert.equal(changed.content, content.replace(/second(\s*)$/, 'ep2$1'))
    assert.equal(changed.sourceOutOfDate, false)
    assert.equal(jump(changed.graph), 'ep2')
    assert.equal(jump(await read(scene(id))), 'ep2')
  }
})

test('无法安全改写的引用与目标重名均阻止重命名，保持所有原文件', async t => {
  const { request, scene, graph } = await workspace(t)
  const original = await fs.readFile(scene('second'), 'utf8')
  const bad = scene('broken')
  await fs.writeFile(bad, '{')
  let result = await rename(request)
  assert.equal(result.status, 409)
  assert.match(result.data.error, /broken\.lor/)
  await fs.unlink(bad)
  await fs.writeFile(graph('ep2'), '{}')
  assert.equal((await rename(request)).status, 409)
  await fs.unlink(graph('ep2'))
  const source = compileVns('scenejump second\n', { sceneId: 'start' }).graph
  assert.equal((await request('PUT', '/scenegraphs/start/vns-export', { scriptPath: 'Assets/Scripts/opening.vns', graph: source })).status, 200)
  result = await rename(request)
  assert.equal(result.status, 409)
  assert.match(result.data.error, /opening\.vns/)
  assert.equal(await fs.readFile(scene('second'), 'utf8'), original)
  await assert.rejects(fs.stat(scene('ep2')), { code: 'ENOENT' })
})

test('入口文件无法更新时回滚已迁移的所有场景及原始名称', async t => {
  const { request, project, scene } = await workspace(t)
  const content = 'scenejump second\n'
  const graph = compileVns(content, { sceneId: 'start' }).graph
  assert.equal((await request('PUT', '/scenegraphs/start/vns', { content, graph, revision: null })).status, 200)
  const original = await fs.readFile(scene('start'), 'utf8')
  await fs.unlink(project)
  await fs.mkdir(project)
  assert.equal((await rename(request)).status, 409)
  assert.equal(await fs.readFile(scene('start'), 'utf8'), original)
  assert.equal((await read(scene('second'))).id, 'second')
  await assert.rejects(fs.stat(scene('ep2')), { code: 'ENOENT' })
  assert.equal(jump((await request('GET', '/scenegraphs/start')).data.data), 'second')
})

test('资源浏览器的场景和 Resona 配置可解析，拒绝空场景、错项目与覆盖', async t => {
  const { request, scene, root } = await workspace(t)
  const create = (parentPath, fileName) => request('POST', '/FileBrowser/create-text-file', { parentPath, fileName })
  assert.equal((await request('POST', '/project/scenes', { sceneId: 'NewScene.lor', projectPath: root })).status, 200)
  const document = await read(scene('NewScene'))
  assert.equal(document.sceneGraphAuthority, 'lor')
  assert.equal(document.nodes[0].type, 'StartNode')
  assert.equal((await request('POST', '/project/scenes', { sceneId: 'NewScene' })).status, 409)
  assert.equal((await request('POST', '/project/scenes', { sceneId: 'wrong', projectPath: root + '-old' })).status, 409)
  assert.equal((await create(root, 'empty.LOR')).status, 400)
  for (const [directory, expected] of [['Assets', {}], ['Assets/Characters', { characters: [] }], ['Assets/Emoji', { expressions: [] }]]) {
    const folder = path.join(root, directory)
    await fs.mkdir(folder, { recursive: true })
    const file = path.join(folder, 'Manifest.resona')
    assert.equal((await create(folder, 'Manifest.resona')).status, 200)
    assert.deepEqual(await read(file), expected)
    await fs.writeFile(file, '{"kept":true}')
    assert.equal((await create(folder, 'Manifest.resona')).status, 409)
    assert.deepEqual(await read(file), { kept: true })
  }
})
