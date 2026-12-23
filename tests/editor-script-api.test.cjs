// 剧本脚本后端：路径收敛在 Assets/Scripts/*.vns，且完全不碰场景图
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const {
  handleBackendRequest,
  createBackendState,
  resolveScriptPathForProject,
} = require('../apps/editor-desktop/backend.cjs')
const { compileVns } = require('../Visunovia.Editor/src/script/vnsCompile.mjs')

async function withProject(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-script-'))
  const state = createBackendState()
  state.initialized = true
  state.currentProject = { projectPath: root }
  try {
    await run({ root, state })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

function request(state, method, url, { data, params } = {}) {
  return handleBackendRequest({ method, url, data, params: params || {} }, { quit() {} }, state)
}

test('脚本路径解析：接受相对名与 Assets/Scripts 前缀，拒绝越界与非 .vns', async () => {
  await withProject(async ({ root }) => {
    const shortName = resolveScriptPathForProject(root, '序章.vns')
    assert.strictEqual(shortName.relative, 'Assets/Scripts/序章.vns')
    assert.ok(shortName.absolute.endsWith(path.join('Assets', 'Scripts', '序章.vns')))

    const prefixed = resolveScriptPathForProject(root, 'Assets/Scripts/序章.vns')
    assert.strictEqual(prefixed.absolute, shortName.absolute)

    for (const bad of ['../evil.vns', 'sub/../../evil.vns', 'Assets/Scripts/../../evil.vns', 'C:/Windows/evil.vns', '']) {
      assert.throws(() => resolveScriptPathForProject(root, bad), /Assets\/Scripts|不能为空/, `应拒绝：${bad}`)
    }
    assert.throws(() => resolveScriptPathForProject(root, 'script.csx'), /只支持 \.vns/)
    assert.throws(() => resolveScriptPathForProject(root, 'script'), /只支持 \.vns/)
    assert.throws(() => resolveScriptPathForProject('', 'a.vns'), /没有打开的项目/)
  })
})

test('脚本 CRUD：创建 / 列表 / 读取 / 保存 / 删除', async () => {
  await withProject(async ({ state }) => {
    const empty = await request(state, 'GET', '/scripts')
    assert.strictEqual(empty.status, 200)
    assert.deepStrictEqual(empty.data.data.scripts, [])

    const created = await request(state, 'POST', '/scripts', { data: { name: '序章', content: 'Narrator: 开始。\n' } })
    assert.strictEqual(created.status, 200)
    assert.strictEqual(created.data.data.relative, 'Assets/Scripts/序章.vns')

    const listed = await request(state, 'GET', '/scripts')
    assert.deepStrictEqual(listed.data.data.scripts.map((item) => item.name), ['序章.vns'])
    assert.ok(listed.data.data.scripts[0].size > 0)

    // 同名再创建要被拒绝，不能静默覆盖作者的稿子
    const duplicated = await request(state, 'POST', '/scripts', { data: { name: '序章.vns', content: '' } })
    assert.strictEqual(duplicated.status, 409)

    const read = await request(state, 'GET', '/scripts/content', { params: { path: 'Assets/Scripts/序章.vns' } })
    assert.strictEqual(read.data.data.content, 'Narrator: 开始。\n')

    const saved = await request(state, 'PUT', '/scripts/content', {
      data: { path: 'Assets/Scripts/序章.vns', content: 'Narrator: 改过了。\n' },
    })
    assert.strictEqual(saved.status, 200)
    assert.ok(saved.data.data.size > 0)
    const reread = await request(state, 'GET', '/scripts/content', { params: { path: '序章.vns' } })
    assert.strictEqual(reread.data.data.content, 'Narrator: 改过了。\n')

    const removed = await request(state, 'DELETE', '/scripts', { params: { path: 'Assets/Scripts/序章.vns' } })
    assert.strictEqual(removed.status, 200)
    const afterDelete = await request(state, 'GET', '/scripts')
    assert.deepStrictEqual(afterDelete.data.data.scripts, [])
  })
})

test('脚本接口：越界路径与缺失文件都明确报错', async () => {
  await withProject(async ({ state }) => {
    const traversal = await request(state, 'GET', '/scripts/content', { params: { path: '../../secret.vns' } })
    assert.strictEqual(traversal.data.success, false)
    assert.match(String(traversal.data.error), /Assets\/Scripts/)

    const missing = await request(state, 'GET', '/scripts/content', { params: { path: 'nope.vns' } })
    assert.strictEqual(missing.status, 404)

    const badType = await request(state, 'PUT', '/scripts/content', { data: { path: 'evil.js', content: 'alert(1)' } })
    assert.strictEqual(badType.data.success, false)
    assert.match(String(badType.data.error), /只支持 \.vns/)
  })
})

test('脚本接口：保存不会创建缺失的中间目录以外的东西，也不会写场景图', async () => {
  await withProject(async ({ root, state }) => {
    const saved = await request(state, 'PUT', '/scripts/content', {
      data: { path: 'Assets/Scripts/第一幕/开场.vns', content: 'Narrator: 雨。\n' },
    })
    assert.strictEqual(saved.status, 200)
    const disk = await fs.readFile(path.join(root, 'Assets', 'Scripts', '第一幕', '开场.vns'), 'utf8')
    assert.strictEqual(disk, 'Narrator: 雨。\n')
    // 脚本保存不应往 state.sceneGraphs 里塞任何东西
    assert.strictEqual(state.sceneGraphs.size, 0)
  })
})

test('导出为场景：编译产物能落成真实场景，且不会覆盖同名场景', async () => {
  await withProject(async ({ root, state }) => {
    // 先把项目目录补齐成后端认为「已打开」的样子
    await fs.mkdir(path.join(root, 'Scripts', 'Main'), { recursive: true })
    await fs.mkdir(path.join(root, 'Settings', 'Editor'), { recursive: true })

    const compiled = compileVns(['bg 教室.png', '主角: 你好。', 'end'].join('\n'), { sceneId: 'script-demo' })
    assert.strictEqual(compiled.errorCount, 0)

    const created = await request(state, 'POST', '/project/scenes', { data: { sceneId: 'script-demo' } })
    assert.strictEqual(created.data.success, true)

    const saved = await request(state, 'PUT', '/scenegraphs/script-demo', { data: compiled.graph })
    assert.strictEqual(saved.status, 200)

    const lorPath = path.join(root, 'Scripts', 'Main', 'script-demo.lor')
    const stored = JSON.parse(await fs.readFile(lorPath, 'utf8'))
    assert.strictEqual(stored.nodes.length, compiled.graph.nodes.length)
    assert.ok(stored.nodes.some((node) => node.type === 'DialogueNode' && node.data.text === '你好。'))
    assert.strictEqual(stored.sceneGraphAuthority, 'lor')
    await assert.rejects(fs.stat(path.join(root, 'Settings', 'Editor', 'script-demo.scenegraph.json')), { code: 'ENOENT' })

    // 同名场景再导出必须被拒绝（脚本永远不能悄悄覆盖已有蓝图）
    const again = await request(state, 'POST', '/project/scenes', { data: { sceneId: 'script-demo' } })
    assert.strictEqual(again.status, 409)
  })
})

test('VNS 导出仅更新原脚本的未修改场景，保留未变节点 ID', async () => {
  await withProject(async ({ root, state }) => {
    const endpoint = '/scenegraphs/chapter/vns-export'
    const makeGraph = (lines) => compileVns(lines.join('\n'), { sceneId: 'chapter' }).graph
    const source = 'Assets/Scripts/chapter.vns'
    const initial = makeGraph(['Narrator: 你好。', 'end'])
    const created = await request(state, 'PUT', endpoint, { data: { scriptPath: source, graph: initial } })
    assert.strictEqual(created.status, 200)
    assert.strictEqual(created.data.action, 'created')
    const originalId = created.data.data.nodes.find(node => node.type === 'DialogueNode').id

    const newState = createBackendState()
    newState.initialized = true
    newState.currentProject = { projectPath: root }
    const updated = await request(newState, 'PUT', endpoint, {
      data: { scriptPath: source, graph: makeGraph(['Narrator: 插入句。', 'Narrator: 你好。', 'end']) },
    })
    assert.strictEqual(updated.status, 200)
    assert.strictEqual(updated.data.action, 'updated')
    assert.strictEqual(updated.data.data.nodes.find(node => node.data.text === '你好。').id, originalId)
    assert.notStrictEqual(updated.data.data.nodes.find(node => node.data.text === '插入句。').id, originalId)

    const lorPath = path.join(root, 'Scripts', 'Main', 'chapter.lor')
    const edited = (await fs.readFile(lorPath, 'utf8')).replace('插入句。', '手工更新。')
    await fs.writeFile(lorPath, edited)
    const blocked = await request(newState, 'PUT', endpoint, { data: { scriptPath: source, graph: initial } })
    assert.strictEqual(blocked.status, 409)
    assert.strictEqual(blocked.data.code, 'VNS_SCENE_CONFLICT')
    assert.strictEqual(await fs.readFile(lorPath, 'utf8'), edited)
  })
})

test('LOR 同时保存剧本文本和蓝图，保留布局并保护并发修改', async () => {
  await withProject(async ({ root, state }) => {
    const endpoint = '/scenegraphs/chapter/vns'
    const lorPath = path.join(root, 'Scripts', 'Main', 'chapter.lor')
    const sidecar = path.join(root, 'Settings', 'Editor', 'chapter.scenegraph.json')
    const source = '#lang zh-CN\r\n# 这条作者注释需要完整保留\r\n# @vns {"textKey":"opening"}\r\n旁白: 你好。\r\n结束游戏\r\n'
    const empty = (await request(state, 'GET', endpoint)).data.data
    assert.deepStrictEqual(empty, {
      sceneId: 'chapter', path: 'Scripts/Main/chapter.lor', content: null, graph: null,
      revision: null, embedded: false, sourceOutOfDate: false,
    })

    const initialGraph = compileVns(source, { sceneId: 'chapter' }).graph
    initialGraph.sceneConfig = { startAtNight: true }
    initialGraph.viewport = { x: 6, y: 20, zoom: 0.7 }
    const created = await request(state, 'PUT', endpoint, {
      data: { content: source, revision: null, graph: initialGraph },
    })
    assert.strictEqual(created.status, 200)
    const initial = created.data.data
    assert.strictEqual(initial.embedded, true)
    assert.strictEqual(initial.content, source)
    assert.strictEqual(initial.sourceOutOfDate, false)
    const initialNode = initial.graph.nodes.find(node => node.type === 'DialogueNode')
    let lor = JSON.parse(await fs.readFile(lorPath, 'utf8'))
    assert.strictEqual(lor.vns.source, source)
    assert.strictEqual(lor.nodes.find(node => node.id === initialNode.id).data.text, '你好。')
    await assert.rejects(fs.stat(sidecar), { code: 'ENOENT' })
    await fs.mkdir(path.dirname(sidecar), { recursive: true })
    await fs.writeFile(sidecar, '{"nodes":[]}')
    const authoritative = await request(state, 'GET', '/scenegraphs/chapter')
    assert.strictEqual(authoritative.data.linkedVns, true)
    assert.ok(authoritative.data.data.nodes.some(node => node.id === initialNode.id))

    const position = { x: 770, y: 390 }
    const move = () => request(state, 'PUT', endpoint, {
      data: { revision: initial.revision, content: source, positions: { [initialNode.id]: position } },
    })
    const requests = await Promise.all([move(), move()])
    assert.deepStrictEqual(requests.map(response => response.status).sort(), [200, 409])
    const moved = requests.find(response => response.status === 200).data.data
    assert.strictEqual(moved.sourceOutOfDate, false)
    assert.notStrictEqual(moved.revision, initial.revision)
    assert.deepStrictEqual(moved.graph.nodes.find(node => node.id === initialNode.id).position, position)
    const stale = await request(state, 'PUT', endpoint, {
      data: { revision: initial.revision, content: source, graph: initial.graph },
    })
    assert.strictEqual(stale.status, 409)
    assert.strictEqual(stale.data.code, 'VNS_SCENE_CONFLICT')

    const nextSource = source.replace('你好。', '还记得我吗？')
    const compiled = compileVns(nextSource, { sceneId: 'chapter' }).graph
    const updated = (await request(state, 'PUT', endpoint, {
      data: { revision: moved.revision, content: nextSource, graph: compiled },
    })).data.data
    assert.deepStrictEqual(updated.graph.nodes.find(node => node.id === initialNode.id).position, position)

    const externallyEdited = JSON.parse(await fs.readFile(lorPath, 'utf8'))
    externallyEdited.metadata = { description: '场景附注' }
    await fs.writeFile(lorPath, JSON.stringify(externallyEdited, null, 2))
    const externalConflict = await request(state, 'PUT', endpoint, {
      data: { revision: updated.revision, content: nextSource, graph: updated.graph },
    })
    assert.strictEqual(externalConflict.status, 409)

    const edited = structuredClone(updated.graph)
    edited.nodes.find(node => node.id === initialNode.id).data.text = '蓝图里改过的台词。'
    const graphSave = await request(state, 'PUT', '/scenegraphs/chapter', {
      data: { nodes: edited.nodes, connections: edited.connections },
    })
    assert.strictEqual(graphSave.status, 200)
    const sourceBehind = (await request(state, 'GET', endpoint)).data.data
    assert.strictEqual(sourceBehind.content, nextSource)
    assert.strictEqual(sourceBehind.sourceOutOfDate, true)
    const blocked = await request(state, 'PUT', endpoint, {
      data: { revision: sourceBehind.revision, content: nextSource, graph: compiled },
    })
    assert.strictEqual(blocked.status, 409)

    const movedAgain = (await request(state, 'PUT', endpoint, {
      data: {
        revision: sourceBehind.revision, content: nextSource,
        positions: { [initialNode.id]: { x: 160, y: 200 } },
      },
    })).data.data
    assert.strictEqual(movedAgain.sourceOutOfDate, true)
    assert.strictEqual(movedAgain.graph.nodes.find(node => node.id === initialNode.id).data.text, '蓝图里改过的台词。')
    const refreshed = await request(state, 'PUT', endpoint, {
      data: {
        revision: movedAgain.revision, content: nextSource.replace('还记得我吗？', '蓝图里改过的台词。'),
        refreshSource: true,
      },
    })
    assert.strictEqual(refreshed.status, 200)
    assert.strictEqual(refreshed.data.data.sourceOutOfDate, false)
    lor = JSON.parse(await fs.readFile(lorPath, 'utf8'))
    assert.deepStrictEqual(lor.metadata, { description: '场景附注' })
    assert.deepStrictEqual(lor.sceneConfig, initialGraph.sceneConfig)
    assert.deepStrictEqual(lor.viewport, initialGraph.viewport)
    assert.strictEqual(await fs.readFile(sidecar, 'utf8'), '{"nodes":[]}')

    const renamed = await request(state, 'PUT', '/project/scenes/chapter/rename', { data: { newSceneId: 'renamed' } })
    assert.strictEqual(renamed.status, 200)
    const reloaded = (await request(state, 'GET', '/scenegraphs/renamed/vns')).data.data
    assert.strictEqual(reloaded.content, refreshed.data.data.content)
    assert.strictEqual(reloaded.sourceOutOfDate, false)
    assert.ok(reloaded.graph.nodes.some(node => node.id === initialNode.id))
  })
})

test('旧剧本的原文可迁入同一个 LOR，旧文件继续保留', async () => {
  await withProject(async ({ root, state }) => {
    const source = '# author note\nNarrator: 序章。\nend\n'
    const scriptPath = 'Assets/Scripts/chapter.vns'
    await request(state, 'POST', '/scripts', { data: { name: 'chapter', content: source } })
    const exported = await request(state, 'PUT', '/scenegraphs/chapter/vns-export', {
      data: { scriptPath, graph: compileVns(source, { sceneId: 'chapter' }).graph },
    })
    assert.strictEqual(exported.status, 200)
    const endpoint = '/scenegraphs/chapter/vns'
    const before = (await request(state, 'GET', endpoint)).data.data
    assert.strictEqual(before.embedded, false)
    assert.strictEqual(before.content, source)
    const response = await request(state, 'PUT', endpoint, {
      data: { revision: before.revision, content: source },
    })
    assert.strictEqual(response.status, 200)
    assert.strictEqual(response.data.data.embedded, true)
    assert.deepStrictEqual(response.data.data.graph, before.graph)
    assert.strictEqual(await fs.readFile(path.join(root, scriptPath), 'utf8'), source)
    await fs.writeFile(path.join(root, scriptPath), 'Narrator: 旧文件后来编辑。\nend\n')
    assert.strictEqual((await request(state, 'GET', endpoint)).data.data.content, source)
  })
})

test('只有蓝图的 LOR 可以整理节点位置而保留既有内容', async () => {
  await withProject(async ({ root, state }) => {
    const endpoint = '/scenegraphs/chapter/vns'
    const graph = compileVns('Narrator: 保留。\nend', { sceneId: 'chapter' }).graph
    await request(state, 'PUT', '/scenegraphs/chapter', { data: graph })
    const initial = (await request(state, 'GET', endpoint)).data.data
    assert.strictEqual(initial.content, null)
    const position = { x: 150, y: 450 }
    const nodeId = graph.nodes.find(node => node.type === 'DialogueNode').id
    const result = await request(state, 'PUT', endpoint, {
      data: { content: null, revision: initial.revision, positions: { [nodeId]: position } },
    })
    assert.strictEqual(result.status, 200)
    assert.strictEqual(result.data.data.embedded, false)
    assert.strictEqual(result.data.data.content, null)
    const lor = JSON.parse(await fs.readFile(path.join(root, 'Scripts', 'Main', 'chapter.lor'), 'utf8'))
    assert.strictEqual(lor.vns, undefined)
    assert.deepStrictEqual(lor.nodes.find(node => node.id === nodeId).position, position)
    assert.strictEqual(lor.nodes.find(node => node.id === nodeId).data.text, '保留。')
  })
})

test('原子复制 LOR 时保留剧本和节点布局，并拒绝覆盖已有目标', async () => {
  await withProject(async ({ root, state }) => {
    const source = '# 原文\nNarrator: 开场。\nend\n'
    const graph = compileVns(source, { sceneId: 'chapter' }).graph
    const created = await request(state, 'PUT', '/scenegraphs/chapter/vns', {
      data: { content: source, revision: null, graph },
    })
    const originalPath = path.join(root, 'Scripts', 'Main', 'chapter.lor')
    const original = await fs.readFile(originalPath, 'utf8')
    const originalGraph = created.data.data.graph
    const changed = structuredClone(originalGraph)
    const changedNode = changed.nodes.find(node => node.type === 'DialogueNode')
    changedNode.position = { x: 250, y: 100 }
    changedNode.data.text = '蓝图上改过的开场。'
    const copied = await request(state, 'POST', '/scenegraphs/copy/copy', {
      data: { sourceSceneId: 'chapter', graph: changed },
    })
    assert.strictEqual(copied.status, 200)
    assert.strictEqual(copied.data.data.content, source)
    assert.strictEqual(copied.data.data.sourceOutOfDate, true)
    assert.strictEqual(copied.data.data.graph.id, 'copy')
    const copiedPath = path.join(root, 'Scripts', 'Main', 'copy.lor')
    const copy = JSON.parse(await fs.readFile(copiedPath, 'utf8'))
    assert.strictEqual(copy.vns.source, source)
    assert.deepStrictEqual(copy.nodes.find(node => node.id === changedNode.id).position, changedNode.position)
    assert.strictEqual((await request(state, 'POST', '/scenegraphs/copy/copy', { data: { sourceSceneId: 'chapter' } })).status, 409)
    assert.strictEqual(await fs.readFile(originalPath, 'utf8'), original)

    const unchanged = await request(state, 'POST', '/scenegraphs/second/copy', { data: { sourceSceneId: 'chapter' } })
    assert.strictEqual(unchanged.status, 200)
    assert.strictEqual(unchanged.data.data.content, source)
    assert.strictEqual(unchanged.data.data.sourceOutOfDate, false)
  })
})

test('重命名资源会更新共享 LOR 内的蓝图、剧本指令和语音注释', async () => {
  await withProject(async ({ root, state }) => {
    const backgrounds = path.join(root, 'Assets', 'Backgrounds', '旧文件夹')
    const voices = path.join(root, 'Assets', 'Voices', '旧文件夹')
    await fs.mkdir(backgrounds, { recursive: true })
    await fs.mkdir(voices, { recursive: true })
    await fs.writeFile(path.join(backgrounds, 'scene.png'), '')
    await fs.writeFile(path.join(voices, 'line.ogg'), '')
    const source = [
      'background Assets/Backgrounds/旧文件夹/scene.png fade 0.4',
      '# @vns {"voices":["Assets/Voices/旧文件夹/line.ogg"]}',
      'Narrator: 开场。',
      'end',
    ].join('\r\n')
    const endpoint = '/scenegraphs/chapter/vns'
    const created = await request(state, 'PUT', endpoint, {
      data: { content: source, revision: null, graph: compileVns(source, { sceneId: 'chapter' }).graph },
    })
    assert.strictEqual(created.status, 200)
    for (const folder of [backgrounds, voices]) {
      assert.strictEqual((await request(state, 'PUT', '/project/assets/rename', {
        data: { path: folder, newName: '新文件夹' },
      })).status, 200)
    }
    const updated = (await request(state, 'GET', endpoint)).data.data
    assert.strictEqual(updated.content, source.replaceAll('旧文件夹', '新文件夹'))
    assert.strictEqual(updated.sourceOutOfDate, false)
    assert.ok(updated.graph.nodes.some(node => node.data.imagePath === 'Assets/Backgrounds/新文件夹/scene.png'))
    assert.ok(updated.graph.nodes.some(node => node.data.voice1 === 'Assets/Voices/新文件夹/line.ogg'))
  })
})

test('往返：脚本 → 场景（落盘） → 脚本，行为保持一致', async () => {
  const { decompileSceneGraph } = require('../Visunovia.Editor/src/script/vnsDecompile.mjs')
  const { normalizeSceneGraph, validateSceneGraph, GameRuntime, SceneRunner } = require('../Visunovia.Core/src/index.mjs')

  const source = [
    '#lang zh-CN',
    '背景 教室.png 淡入 0.5',
    '立绘 主角 左',
    '主角: 早上好。',
    '变量 好感 = 2',
    '如果 好感 >= 3',
    '  主角: 你记得我。',
    '否则',
    '  主角: 你是谁？',
    '结束如果',
    '选择',
    '  - 问她 -> 追问',
    '  - 走开',
    '结束选择',
    '旁白: 我走开了。',
    '结束游戏',
    '标记 追问',
    '旁白: 我追问了一句。',
    '结束游戏',
  ].join('\n')

  async function transcript(text) {
    const compiled = compileVns(text, { sceneId: 'roundtrip' })
    assert.deepStrictEqual(compiled.diagnostics.filter((item) => item.severity === 'error'), [])
    const graph = normalizeSceneGraph(compiled.graph, 'roundtrip')
    assert.deepStrictEqual(validateSceneGraph(graph), [])
    const runtime = new GameRuntime()
    const log = []
    const driver = {
      showDialogue: async (entry) => { log.push(`${entry.speaker || ''}:${entry.text}`) },
      applyEvent: async (payload) => { log.push(`event:${payload.subType}`) },
      showChoices: async (options) => { log.push(`choice:${options.length}`); return 2 },
      setPersistent: () => {},
      waitInput: async () => {},
    }
    await new SceneRunner({ graph, runtime, driver }).run()
    return log
  }

  const before = await transcript(source)

  await withProject(async ({ state, root }) => {
    await fs.mkdir(path.join(root, 'Scripts', 'Main'), { recursive: true })
    await fs.mkdir(path.join(root, 'Settings', 'Editor'), { recursive: true })
    const compiled = compileVns(source, { sceneId: 'roundtrip' })
    await request(state, 'POST', '/project/scenes', { data: { sceneId: 'roundtrip' } })
    await request(state, 'PUT', '/scenegraphs/roundtrip', { data: compiled.graph })

    // 读回落盘后的场景图，再反编译成脚本
    const stored = await request(state, 'GET', '/scenegraphs/roundtrip')
    const storedGraph = stored.data.data
    assert.ok(Array.isArray(storedGraph.nodes) && storedGraph.nodes.length > 0)
    const { source: restored, diagnostics } = decompileSceneGraph(storedGraph)
    assert.deepStrictEqual(diagnostics, [], `落盘后的场景出现了无法还原的结构：${JSON.stringify(diagnostics)}`)
    assert.match(restored, /^bg 教室\.png fade 0\.5$/m)
    assert.doesNotMatch(restored, /^#lang\s/m)

    const after = await transcript(restored)
    assert.deepStrictEqual(after, before, `往返后行为不一致：\n原脚本：\n${source}\n还原：\n${restored}`)
  })
})

test('C# 自定义事件引用可随剧本保存、重新加载和反编译', async () => {
  const { decompileSceneGraph } = require('../Visunovia.Editor/src/script/vnsDecompile.mjs')
  const vnScript = 'VNScripts/Night Drive.vnscript'
  const source = `#lang zh-CN\n自定义事件 引用 "${vnScript}"\n返回标题\n`
  const compiled = compileVns(source, { sceneId: 'chapter' })
  assert.deepStrictEqual(compiled.diagnostics, [])

  await withProject(async ({ root, state }) => {
    await fs.mkdir(path.join(root, 'VNScripts'), { recursive: true })
    await fs.writeFile(path.join(root, vnScript), 'using Visunovia;')
    const endpoint = '/scenegraphs/chapter/vns'
    const saved = await request(state, 'PUT', endpoint, {
      data: { content: source, revision: null, graph: compiled.graph },
    })
    assert.strictEqual(saved.status, 200)

    const { graph, sourceOutOfDate } = (await request(state, 'GET', endpoint)).data.data
    assert.strictEqual(sourceOutOfDate, false)
    assert.deepStrictEqual(graph.nodes.find(node => node.type === 'CustomEventNode').data, { vnScript })

    const restored = decompileSceneGraph(graph)
    assert.deepStrictEqual(restored.diagnostics, [])
    const recompiled = compileVns(restored.source)
    assert.deepStrictEqual(recompiled.diagnostics, [])
    assert.deepStrictEqual(recompiled.graph.nodes.find(node => node.type === 'CustomEventNode').data, { vnScript })
  })
})

test('复制场景：源场景图原样落成新场景，id 不冲突', async () => {
  await withProject(async ({ root, state }) => {
    await fs.mkdir(path.join(root, 'Scripts', 'Main'), { recursive: true })
    await fs.mkdir(path.join(root, 'Settings', 'Editor'), { recursive: true })

    const compiled = compileVns(['Narrator: 第一章。', 'end'].join('\n'), { sceneId: 'chapter_01' })
    await request(state, 'POST', '/project/scenes', { data: { sceneId: 'chapter_01' } })
    await request(state, 'PUT', '/scenegraphs/chapter_01', { data: compiled.graph })

    // 面板里的「复制」：读源图 → 用新 id 新建并保存
    const source = await request(state, 'GET', '/scenegraphs/chapter_01')
    const copy = JSON.parse(JSON.stringify(source.data.data))
    copy.id = 'chapter_01_copy'
    copy.name = 'chapter_01_copy'
    // 复制到新场景时源 revision 不再适用；真实前端走 POST /copy，这里手工模拟
    // 读-改-写，必须显式去掉 revision，否则会被当作并发冲突 409。
    delete copy.revision
    await request(state, 'POST', '/project/scenes', { data: { sceneId: 'chapter_01_copy' } })
    const saved = await request(state, 'PUT', '/scenegraphs/chapter_01_copy', { data: copy })
    assert.strictEqual(saved.status, 200)

    const stored = JSON.parse(await fs.readFile(path.join(root, 'Scripts', 'Main', 'chapter_01_copy.lor'), 'utf8'))
    assert.strictEqual(stored.id, 'chapter_01_copy')
    assert.strictEqual(stored.sceneGraphAuthority, 'lor')
    assert.strictEqual(stored.nodes.length, compiled.graph.nodes.length)
    assert.ok(stored.nodes.some((node) => node.data?.text === '第一章。'))

    // 源场景没被改动
    const original = JSON.parse(await fs.readFile(path.join(root, 'Scripts', 'Main', 'chapter_01.lor'), 'utf8'))
    assert.strictEqual(original.id, 'chapter_01')
  })
})
