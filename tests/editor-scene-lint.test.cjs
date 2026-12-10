// A-2 / A-3：场景结构检查 + 变量清单。
// 检查器是纯函数，这里用构造出来的图逐条验证「该报的报、不该报的不报」。
const test = require('node:test')
const assert = require('node:assert')
const {
  extractIdentifiers,
  expectedOutputPorts,
  lintScene,
  collectVariables,
  lintVariables,
  lintProject,
  collectAssetReferences,
  lintAssets,
} = require('../Visunovia.Editor/src/graph/sceneLint.mjs')

function scene(nodes, connections, id = 's1') {
  return { id, nodes, connections }
}

function codes(issues) {
  return issues.map((issue) => issue.code).sort()
}

function conn(id, fromNode, fromPort, toNode, toPort = 'execIn') {
  return { id, from: { nodeId: fromNode, port: fromPort }, to: { nodeId: toNode, port: toPort } }
}

test('A-3: 干净的线性场景不报任何问题', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'd1', type: 'DialogueNode', data: { text: '你好' } },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ], [
    conn('c1', 'start', 'execOut', 'd1'),
    conn('c2', 'd1', 'execOut', 'end'),
  ]))
  assert.deepStrictEqual(codes(result), [])
})

test('A-3: 没有起点节点报 no-start', () => {
  const result = lintScene(scene([
    { id: 'd1', type: 'DialogueNode', data: { text: '孤儿' } },
  ], []))
  assert.ok(codes(result).includes('no-start'))
})

test('A-3: 走不到的节点报 unreachable', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'end', type: 'EndNode', data: {} },
    { id: 'lost', type: 'DialogueNode', data: { text: '没人能到这里' } },
  ], [
    conn('c1', 'start', 'execOut', 'end'),
  ]))
  const unreachable = result.filter((issue) => issue.code === 'unreachable')
  assert.strictEqual(unreachable.length, 1, JSON.stringify(result))
  assert.deepStrictEqual(unreachable.map((i) => i.nodeId), ['lost'])
})

test('A-3: 对话后面没接线报 dead-end', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'd1', type: 'DialogueNode', data: { text: '然后呢' } },
  ], [
    conn('c1', 'start', 'execOut', 'd1'),
  ]))
  assert.deepStrictEqual(codes(result), ['dead-end'])
  assert.strictEqual(result[0].nodeId, 'd1')
})

test('A-3: 结束节点之后还有连线报 after-terminal', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
    { id: 'ghost', type: 'DialogueNode', data: { text: '永远播不到' } },
  ], [
    conn('c1', 'start', 'execOut', 'end'),
    conn('c2', 'end', 'execOut', 'ghost'),
  ]))
  const after = result.filter((issue) => issue.code === 'after-terminal')
  assert.strictEqual(after.length, 1)
  assert.strictEqual(after[0].nodeId, 'end')
})

test('A-3: 条件分支只接了一边报 missing-branch', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'br', type: 'BranchNode', data: { condition: 'trust >= 3' } },
    { id: 'yes', type: 'EndNode', data: {} },
  ], [
    conn('c1', 'start', 'execOut', 'br'),
    conn('c2', 'br', 'execTrue', 'yes'),
  ]))
  const missing = result.filter((issue) => issue.code === 'missing-branch')
  assert.strictEqual(missing.length, 1)
  assert.strictEqual(missing[0].detail.port, 'execFalse')
})

test('A-3: 选择节点有选项没接线报 missing-branch（每个缺失端口一条）', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'ch', type: 'ChoiceNode', data: { optionCount: '3' } },
    { id: 'e1', type: 'EndNode', data: {} },
  ], [
    conn('c1', 'start', 'execOut', 'ch'),
    conn('c2', 'ch', 'execOut_1', 'e1'),
  ]))
  const missing = result.filter((issue) => issue.code === 'missing-branch').map((i) => i.detail.port).sort()
  assert.deepStrictEqual(missing, ['execOut_2', 'execOut_3'])
})

test('A-3: 连接指向不存在的节点报 dangling-connection', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
  ], [
    conn('c1', 'start', 'execOut', 'ghost-node'),
  ]))
  assert.ok(codes(result).includes('dangling-connection'))
})

test('A-3: 跳转标签不存在报 missing-label，重名报 duplicate-label', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'j1', type: 'JumpNode', data: { targetLabel: '不存在的标签' } },
    { id: 'l1', type: 'LabelNode', data: { label: '重名' } },
    { id: 'l2', type: 'LabelNode', data: { label: '重名' } },
  ], [
    conn('c1', 'start', 'execOut', 'j1'),
  ]))
  assert.ok(codes(result).includes('missing-label'))
  assert.ok(codes(result).includes('duplicate-label'))
})

test('A-3: 被跳转的标签算入口，不误报 unreachable', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'j1', type: 'JumpNode', data: { targetLabel: '第二幕' } },
    { id: 'l1', type: 'LabelNode', data: { label: '第二幕' } },
    { id: 'd1', type: 'DialogueNode', data: { text: '第二幕开始' } },
    { id: 'end', type: 'EndNode', data: {} },
  ], [
    conn('c1', 'start', 'execOut', 'j1'),
    conn('c2', 'l1', 'execOut', 'd1'),
    conn('c3', 'd1', 'execOut', 'end'),
  ]))
  assert.deepStrictEqual(codes(result), [])
})

test('A-3: 跨场景跳转指向不存在的场景报 missing-scene', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'end', type: 'EndNode', data: { eventType: 'jump_to_scene', sceneId: 'scene-999' } },
  ], [
    conn('c1', 'start', 'execOut', 'end'),
  ]), { sceneIds: ['s1', 's2'] })
  const issue = result.find((item) => item.code === 'missing-scene')
  assert.ok(issue, JSON.stringify(result))
  assert.strictEqual(issue.detail.sceneId, 'scene-999')
})

test('A-3: 立绘用了不存在的角色报 unknown-character', () => {
  const result = lintScene(scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'ev', type: 'EventNode', data: { subType: 'showCharacter', characterId: 'ghost' } },
    { id: 'end', type: 'EndNode', data: {} },
  ], [
    conn('c1', 'start', 'execOut', 'ev'),
    conn('c2', 'ev', 'execOut', 'end'),
  ]), { characters: ['alice'] })
  const issue = result.find((item) => item.code === 'unknown-character')
  assert.ok(issue, JSON.stringify(result))
  assert.strictEqual(issue.detail.characterId, 'ghost')
})

test('A-2: 变量清单区分写入/读取/持久化', () => {
  const scenes = [scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'set', type: 'LogicNode', data: { subType: 'setVariable', varName: 'trust', value: '3', operation: 'set' } },
    { id: 'p', type: 'LogicNode', data: { subType: 'setPersistent', varName: 'unlocked_cg', value: '1' } },
    { id: 'br', type: 'BranchNode', data: { condition: 'trust >= 3 && unlocked_cg > 0' } },
  ], [])]
  const variables = collectVariables(scenes)
  const byName = Object.fromEntries(variables.map((item) => [item.name, item]))
  assert.deepStrictEqual(Object.keys(byName).sort(), ['trust', 'unlocked_cg'])
  assert.strictEqual(byName.trust.writes.length, 1)
  assert.strictEqual(byName.trust.writes[0].operation, 'set')
  assert.strictEqual(byName.unlocked_cg.persistent, true, 'setPersistent 写的变量要标成持久')
  assert.strictEqual(byName.trust.reads.length, 1, '条件表达式里的 trust 记为读取')
  assert.strictEqual(byName.unlocked_cg.reads.length, 1)
})

test('A-2: 条件表达式解析忽略关键字与数字', () => {
  assert.deepStrictEqual(extractIdentifiers('trust >= 3 && flag == true'), ['trust', 'flag'])
  assert.deepStrictEqual(extractIdentifiers(''), [])
  assert.deepStrictEqual(extractIdentifiers('1 + 2'), [])
})

test('A-2: 读了没写 / 写了没用 各报一条 warning', () => {
  const scenes = [scene([
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'br', type: 'BranchNode', data: { condition: 'never_set > 0' } },
    { id: 'set', type: 'LogicNode', data: { subType: 'setVariable', varName: 'unused_flag', value: '1' } },
  ], [])]
  const issues = lintVariables(scenes)
  const byCode = Object.fromEntries(issues.map((item) => [item.code, item]))
  assert.ok(byCode['undeclared-variable'], JSON.stringify(issues))
  assert.strictEqual(byCode['undeclared-variable'].detail.variable, 'never_set')
  assert.ok(byCode['unused-variable'], JSON.stringify(issues))
  assert.strictEqual(byCode['unused-variable'].detail.variable, 'unused_flag')
  assert.strictEqual(byCode['unused-variable'].severity, 'warning')
})

test('A-3: lintProject 汇总多场景并按严重度排序', () => {
  const project = {
    scenes: [
      scene([{ id: 'd1', type: 'DialogueNode', data: {} }], [], 'broken'),
      scene([
        { id: 'start', type: 'StartNode', data: {} },
        { id: 'end', type: 'EndNode', data: {} },
      ], [conn('c1', 'start', 'execOut', 'end')], 'ok'),
    ],
  }
  const result = lintProject(project)
  assert.ok(result.errorCount >= 1, JSON.stringify(result.issues))
  assert.strictEqual(result.issues[0].severity, 'error', '错误排在警告前面')
  assert.ok(result.issues.every((issue) => issue.sceneId), '每条问题都定位到场景')
  assert.strictEqual(result.issues.filter((issue) => issue.sceneId === 'ok').length, 0, '干净场景不产生噪声')
})

test('A-3: expectedOutputPorts 与引擎端口命名一致', () => {
  assert.deepStrictEqual(expectedOutputPorts({ type: 'ChoiceNode', data: { optionCount: '2' } }), ['execOut_1', 'execOut_2'])
  assert.deepStrictEqual(expectedOutputPorts({ type: 'BranchNode', data: {} }), ['execTrue', 'execFalse'])
  assert.deepStrictEqual(expectedOutputPorts({ type: 'DialogueNode', data: {} }), ['execOut'])
  assert.deepStrictEqual(expectedOutputPorts({ type: 'EndNode', data: {} }), [])
  assert.deepStrictEqual(expectedOutputPorts({ type: 'LogicNode', data: { subType: 'conditional' } }), ['execTrue', 'execFalse'])
  assert.deepStrictEqual(expectedOutputPorts({ type: 'LogicNode', data: { subType: 'setVariable' } }), ['execOut'])
})

test('资源检查：能找出项目里不存在的图片/音频，并跳过对得上号的引用', () => {
  const inventory = {
    backgrounds: ['Assets/Backgrounds/教室.png', 'Assets/Backgrounds/夜/雨.png'],
    bgm: ['Assets/Musics/主题.mp3'],
    sfx: ['Assets/Sfx/门.wav'],
    voice: [],
    sprites: ['Assets/Characters/主角.png'],
  }
  const graph = scene([
    { id: 'n1', type: 'EventNode', data: { subType: 'changeBackground', imagePath: 'Assets/Backgrounds/教室.png' } },
    { id: 'n2', type: 'EventNode', data: { subType: 'changeBackground', imagePath: 'Assets\\Backgrounds\\夜\\雨.png' } },
    { id: 'n3', type: 'EventNode', data: { subType: 'playBgm', bgmPath: '主题.mp3' } },
    { id: 'n4', type: 'EventNode', data: { subType: 'playSfx', sfxPath: 'Assets/Sfx/没有这个.wav' } },
    { id: 'n5', type: 'EventNode', data: { subType: 'playVoice', voicePath: 'Assets/Voices/缺.wav' } },
  ], [])

  const issues = lintAssets([graph], inventory)
  assert.deepStrictEqual(codes(issues), ['missing-asset', 'missing-asset'])
  assert.strictEqual(issues[0].nodeId, 'n4')
  assert.strictEqual(issues[1].nodeId, 'n5')
  assert.deepStrictEqual(issues[0].detail, { kind: 'sfx', path: 'Assets/Sfx/没有这个.wav', field: 'sfxPath' })
  // 反斜杠路径与「只有文件名」的写法都算命中
  assert.ok(!issues.some((issue) => issue.nodeId === 'n2'))
  assert.ok(!issues.some((issue) => issue.nodeId === 'n3'))
})

test('资源检查：清单为空时一律不报，避免没有项目时刷警告', () => {
  const graph = scene([
    { id: 'n1', type: 'EventNode', data: { subType: 'changeBackground', imagePath: '随便.png' } },
  ], [])
  assert.deepStrictEqual(lintAssets([graph], { backgrounds: [], bgm: [], sfx: [], voice: [], sprites: [] }), [])
  assert.deepStrictEqual(lintAssets([graph], null), [])
})

test('资源检查：collectAssetReferences 只收非空引用，字段与类别对应正确', () => {
  const graph = scene([
    { id: 'n1', type: 'EventNode', data: { subType: 'changeBackground', imagePath: 'a.png' } },
    { id: 'n2', type: 'EventNode', data: { subType: 'changeBackground', imagePath: '' } },
    { id: 'n3', type: 'EventNode', data: { subType: 'playMovie', moviePath: 'op.mp4' } },
    { id: 'n4', type: 'DialogueNode', data: { speakerSlot: 'all', text: '没有资源字段' } },
  ], [])
  const references = collectAssetReferences([graph])
  assert.deepStrictEqual(references.map((item) => [item.nodeId, item.kind, item.path]), [
    ['n1', 'image', 'a.png'],
    ['n3', 'movie', 'op.mp4'],
  ])
})

test('资源检查：接进 lintProject 后与结构问题一起汇总', () => {
  const graph = scene([
    { id: 'n0', type: 'StartNode', data: {} },
    { id: 'n1', type: 'EventNode', data: { subType: 'changeBackground', imagePath: '缺.png' } },
    { id: 'n2', type: 'EndNode', data: { eventType: 'end_game' } },
  ], [
    conn('c1', 'n0', 'execOut', 'n1'),
    conn('c2', 'n1', 'execOut', 'n2'),
  ])
  const withAssets = lintProject({ scenes: [graph], characters: [] }, { assets: { backgrounds: ['别的.png'] } })
  assert.ok(codes(withAssets.issues).includes('missing-asset'))
  assert.strictEqual(withAssets.warningCount, 1)

  // 不传 assets 时保持原样：只做结构检查
  const plain = lintProject({ scenes: [graph], characters: [] })
  assert.ok(!codes(plain.issues).includes('missing-asset'))
})
