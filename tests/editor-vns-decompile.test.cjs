// 场景图 → 剧本脚本（反编译）：往返一致性与降级行为
const test = require('node:test')
const assert = require('node:assert')

const { parseVns } = require('../Visunovia.Editor/src/script/vnsLanguage.mjs')
const { compileVns } = require('../Visunovia.Editor/src/script/vnsCompile.mjs')
const { decompileSceneGraph } = require('../Visunovia.Editor/src/script/vnsDecompile.mjs')
const {
  normalizeSceneGraph,
  validateSceneGraph,
  GameRuntime,
  SceneRunner,
} = require('../Visunovia.Core/src/index.mjs')

const codes = (diagnostics) => diagnostics.map((item) => item.code)

/** 把脚本编译后真正跑一遍，返回台词/事件流水（用于「往返后行为相同」的判据） */
async function runSource(source, choices = [1]) {
  const compiled = compileVns(source, { sceneId: 'rt' })
  assert.deepStrictEqual(
    compiled.diagnostics.filter((item) => item.severity === 'error'),
    [],
    `脚本有错误：${JSON.stringify(compiled.diagnostics)}`,
  )
  const graph = normalizeSceneGraph(compiled.graph, 'rt')
  assert.deepStrictEqual(validateSceneGraph(graph), [])
  const runtime = new GameRuntime()
  const log = []
  let choiceIndex = 0
  const driver = {
    showDialogue: async (entry) => { log.push(`say:${entry.speaker || ''}:${entry.text}`) },
    applyEvent: async (payload) => {
      const detail = payload.imagePath || payload.bgmPath || payload.sfxPath || payload.voicePath
        || payload.characterId || payload.moviePath || ''
      log.push(`event:${payload.subType}:${detail}`)
    },
    showChoices: async (options) => {
      log.push(`choice:${options.map((option) => option.text).join('|')}`)
      const picked = choices[choiceIndex] ?? 1
      choiceIndex += 1
      const available = options.filter((option) => option.available)
      return available.find((option) => option.index === picked)?.index ?? available[0]?.index ?? 1
    },
    delay: async (seconds) => { log.push(`delay:${seconds}`) },
    setPersistent: (name, value) => { runtime.persistent[name] = value },
    waitInput: async () => {},
  }
  const outcome = await new SceneRunner({ graph, runtime, driver }).run()
  return { log, outcome, runtime, graph: compiled.graph }
}

/** 源码 → 图 → 脚本，返回反编译结果 */
function roundTrip(source, options) {
  const compiled = compileVns(source, { sceneId: 'rt' })
  assert.deepStrictEqual(compiled.diagnostics.filter((item) => item.severity === 'error'), [])
  const result = decompileSceneGraph(compiled.graph, options)
  return { compiled, ...result }
}

test('反编译：将声明中文的顺序流程还原为英语指令', () => {
  const source = [
    '#lang zh-CN',
    '背景 教室.png 淡入 0.5',
    '音乐 主题.mp3 循环 0.6',
    '立绘 主角 左 淡入 300',
    '主角: 你好。',
    '变量 好感 = 2',
    '等待 1.5',
    '结束游戏',
  ].join('\n')
  const { source: text, diagnostics } = roundTrip(source)
  assert.deepStrictEqual(diagnostics, [])
  const lines = text.trim().split('\n')
  assert.deepStrictEqual(lines, [
    'bg 教室.png fade 0.5',
    'bgm 主题.mp3 loop 0.6',
    'show 主角 left fade 300',
    '主角: 你好。',
    'set 好感 = 2',
    'wait 1.5',
    'end',
  ])
  // 反编译结果本身必须能被解析，且不再有诊断
  const reparsed = parseVns(text)
  assert.deepStrictEqual(reparsed.diagnostics, [])
})

test('反编译：显式选择中文时，把声明写在首行', () => {
  const { source, diagnostics } = roundTrip('bg start.png instant\nNarrator: 第一幕。\nend', { language: 'zh-CN' })
  assert.deepStrictEqual(diagnostics, [])
  assert.deepStrictEqual(source.trim().split('\n'), [
    '#lang zh-CN', '背景 start.png 瞬切 0.5', '旁白: 第一幕。', '结束游戏',
  ])
  assert.deepStrictEqual(parseVns(source).diagnostics, [])
})

test('反编译：英语媒体指令保持路径、瞬切和单次播放', () => {
  const { source, diagnostics } = roundTrip([
    `bg "Assets/Art/Writer's room.png" instant 0`,
    'show "Liu An" right instant 0',
    'hide "Liu An"',
    'bgm theme.ogg once 0.75',
    'movie intro.webm once',
    'end',
  ].join('\n'))
  assert.deepStrictEqual(diagnostics, [])
  const reparsed = parseVns(source)
  assert.deepStrictEqual(reparsed.diagnostics, [])
  assert.deepStrictEqual(reparsed.items.map(item => [item.kind, item.path ?? item.character, item.transition ?? item.loop]), [
    ['background', "Assets/Art/Writer's room.png", 'instant'],
    ['showCharacter', 'Liu An', 'instant'],
    ['hideCharacter', 'Liu An', undefined],
    ['bgm', 'theme.ogg', false],
    ['movie', 'intro.webm', false],
    ['endGame', undefined, undefined],
  ])
})

test('反编译保留对白语音、台词文本键和选项文本键', () => {
  const source = [
    '#lang zh-CN',
    '# @vns {"textKey":"chapter.line","voices":["Voices/first clip.ogg","","Voices/third.ogg"]}',
    '旁白: 原文。',
    '选择',
    '  # @vns {"textKey":"chapter.first"}',
    '  - 继续',
    '  - 留下',
    '结束选择',
    '结束游戏',
  ].join('\n')
  const roundTripText = roundTrip(source)
  assert.deepStrictEqual(roundTripText.diagnostics, [])
  const recompiled = compileVns(roundTripText.source)
  assert.strictEqual(recompiled.errorCount, 0)
  const dialogue = recompiled.graph.nodes.find(node => node.type === 'DialogueNode').data
  const choice = recompiled.graph.nodes.find(node => node.type === 'ChoiceNode').data
  assert.deepStrictEqual([dialogue.textKey, dialogue.voiceCount, dialogue.voice1, dialogue.voice2, dialogue.voice3],
    ['chapter.line', 3, 'Voices/first clip.ogg', '', 'Voices/third.ogg'])
  assert.strictEqual(choice.choiceText_1Key, 'chapter.first')
  assert.strictEqual(choice.choiceText_2Key, undefined)
})

test('调用和返回往返后，子流程执行一次并回到调用后的对白', async () => {
  const source = ['#lang zh-CN', '调用 开门', '旁白: 我进来了。', '结束游戏', '标记 开门', '旁白: 门开了。', '返回'].join('\n')
  const compiled = roundTrip(source)
  assert.deepStrictEqual(compiled.diagnostics, [])
  assert.match(compiled.source, /^call 开门$/m)
  assert.match(compiled.source, /^return$/m)
  const result = await runSource(compiled.source)
  assert.deepStrictEqual(result.log, ['say::门开了。', 'say::我进来了。'])
  assert.strictEqual(result.outcome.action, 'endGame')
})

test('反编译：如果/否则如果/否则 还原成链式结构（不嵌套）', () => {
  const source = [
    '#lang zh-CN',
    '变量 好感 = 5',
    '如果 好感 >= 3',
    '  旁白: A',
    '否则如果 好感 >= 1',
    '  旁白: B',
    '否则',
    '  旁白: C',
    '结束如果',
    '结束游戏',
  ].join('\n')
  const { source: text, diagnostics } = roundTrip(source)
  assert.deepStrictEqual(diagnostics, [])
  const lines = text.trim().split('\n').map((line) => line.trim())
  assert.deepStrictEqual(lines.filter((line) => /^(if|elif|else|endif)\b/.test(line)), [
    'if 好感 >= 3',
    'elif 好感 >= 1',
    'else',
    'endif',
  ])
  const items = parseVns(text).items
  assert.deepStrictEqual(
    items.filter((item) => ['if', 'elif', 'else', 'endif'].includes(item.kind)).map((item) => item.kind),
    ['if', 'elif', 'else', 'endif'],
  )
})

test('反编译：选择块带目标走「-> 标记」，无目标走续接', () => {
  const source = [
    '#lang zh-CN',
    '选择 限时 8 默认 2 隐藏不可选',
    '  - 打招呼 当 好感 >= 1 -> 打招呼',
    '  - 沉默',
    '结束选择',
    '旁白: 之后',
    '结束游戏',
    '标记 打招呼',
    '旁白: 打招呼分支',
    '结束游戏',
  ].join('\n')
  const { source: text, diagnostics } = roundTrip(source)
  assert.deepStrictEqual(diagnostics, [])
  assert.match(text, /^choice timeout 8 default 2 hideunavailable$/m)
  assert.match(text, /^\s+- 打招呼 when 好感 >= 1 -> 打招呼$/m)
  assert.match(text, /^\s+- 沉默$/m)
  assert.match(text, /^label 打招呼$/m)
  const choice = parseVns(text).items.find(item => item.kind === 'choice')
  assert.deepStrictEqual([choice.timeoutSeconds, choice.defaultOption, choice.hideUnavailable], [8, 2, true])
  assert.deepStrictEqual(choice.options.map(option => [option.text, option.condition, option.target]), [
    ['打招呼', '好感 >= 1', '打招呼'], ['沉默', '', ''],
  ])
})

test('反编译：选项文案中的语法词、箭头和引号保持为文本', () => {
  const { compiled } = roundTrip(['set ready = 1', 'choice', '  - Go when ready == 1', '  - Stay', 'endchoice', 'end'].join('\n'))
  const choice = compiled.graph.nodes.find(node => node.type === 'ChoiceNode')
  const optionText = `Say "I'm here" when ready -> then wait at C:\\Home`
  choice.data.choiceText_1 = optionText
  const result = decompileSceneGraph(compiled.graph)
  assert.deepStrictEqual(result.diagnostics, [])
  const reparsed = parseVns(result.source)
  assert.deepStrictEqual(reparsed.diagnostics, [])
  const [option] = reparsed.items.find(item => item.kind === 'choice').options
  assert.deepStrictEqual([option.text, option.condition, option.target], [optionText, 'ready == 1', ''])
})

test('反编译：连续语句 + 事件 + 分支的往返行为一致（真实引擎跑）', async () => {
  const source = [
    '#lang zh-CN',
    '背景 教室.png 淡入 0.5',
    '立绘 主角 左',
    '立绘 对手 右',
    '主角: 早上好。',
    '对手(冷笑): 来得真早。',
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

  const first = await runSource(source, [1])
  const { source: text, diagnostics } = roundTrip(source)
  assert.deepStrictEqual(diagnostics, [])
  const second = await runSource(text, [1])
  assert.deepStrictEqual(second.log, first.log)
  assert.strictEqual(second.outcome.kind, first.outcome.kind)

  // 换一个选项，行为同样要一致
  const third = await runSource(source, [2])
  const fourth = await runSource(text, [2])
  assert.deepStrictEqual(fourth.log, third.log)
})

test('反编译：台词按立绘槽位还原角色名', () => {
  const source = [
    '#lang zh-CN',
    '立绘 爱丽丝 左',
    '立绘 鲍勃 右',
    '爱丽丝: 一号位。',
    '鲍勃: 二号位。',
    '退场 鲍勃',
    '鲍勃: 退场之后。',
    '路人: 没有立绘。',
    '结束游戏',
  ].join('\n')
  const { source: text, diagnostics } = roundTrip(source)
  assert.deepStrictEqual(diagnostics, [])
  assert.match(text, /^爱丽丝: 一号位。$/m)
  assert.match(text, /^鲍勃: 二号位。$/m)
  assert.match(text, /^鲍勃: 退场之后。$/m)
  assert.match(text, /^路人: 没有立绘。$/m)
})

test('反编译：变量算术与持久变量保持原样', () => {
  const source = [
    '#lang zh-CN',
    '变量 好感 = 0',
    '变量 好感 += 2',
    '变量 好感 -= 1',
    '持久 已通关 = 1',
    '结束游戏',
  ].join('\n')
  const { source: text } = roundTrip(source)
  const lines = text.trim().split('\n')
  assert.deepStrictEqual(lines.slice(0, 4), ['set 好感 = 0', 'set 好感 += 2', 'set 好感 -= 1', 'persist 已通关 = 1'])
})

test('反编译：跳转成环时给出诊断而不是死循环', () => {
  const graph = {
    id: 'loop',
    nodes: [
      { id: 's', type: 'StartNode', data: {} },
      { id: 'l1', type: 'LabelNode', data: { labelName: '开始' } },
      { id: 'd', type: 'DialogueNode', data: { speakerSlot: 'all', text: '再来一次。' } },
      { id: 'j', type: 'JumpNode', data: { targetLabel: '开始' } },
    ],
    connections: [
      { id: 'c1', from: { nodeId: 's', port: 'execOut' }, to: { nodeId: 'l1', port: 'execIn' } },
      { id: 'c2', from: { nodeId: 'l1', port: 'execOut' }, to: { nodeId: 'd', port: 'execIn' } },
      { id: 'c3', from: { nodeId: 'd', port: 'execOut' }, to: { nodeId: 'j', port: 'execIn' } },
    ],
  }
  const { source, diagnostics } = decompileSceneGraph(graph)
  assert.match(source, /^label 开始$/m)
  assert.match(source, /^jump 开始$/m)
  // 环由「标记 + 跳转」表达，不需要靠重复展开
  assert.strictEqual((source.match(/再来一次。/g) || []).length, 1)
  assert.deepStrictEqual(diagnostics, [])
})

test('反编译：无法表达的节点降级成注释并报诊断', () => {
  const graph = {
    id: 'unsupported',
    nodes: [
      { id: 's', type: 'StartNode', data: {} },
      { id: 'r', type: 'RandomNode', data: {} },
      { id: 'd', type: 'DialogueNode', data: { speakerSlot: 'all', text: '之后。' } },
      { id: 'e', type: 'EndNode', data: { eventType: 'end_game' } },
    ],
    connections: [
      { id: 'c1', from: { nodeId: 's', port: 'execOut' }, to: { nodeId: 'r', port: 'execIn' } },
      { id: 'c2', from: { nodeId: 'r', port: 'execOut' }, to: { nodeId: 'd', port: 'execIn' } },
      { id: 'c3', from: { nodeId: 'd', port: 'execOut' }, to: { nodeId: 'e', port: 'execIn' } },
    ],
  }
  const { source, diagnostics } = decompileSceneGraph(graph)
  assert.strictEqual(diagnostics[0].code, 'unsupported-node')
  // 新语义：无法表达的节点是 error（lossy），ScriptEditorPanel 只把 error 视为不可投影，
  // 这样才能阻止「保存剧本 → 重编译覆盖整张图」把节点删掉；注释仍保留后续剧情。
  assert.strictEqual(diagnostics[0].severity, 'error')
  assert.strictEqual(diagnostics[0].lossy, true)
  assert.match(source, /^# 无法表达的节点：RandomNode \(r\)$/m)
  // 后续流程仍然保留，不能因为一个未知节点丢整条剧情
  assert.match(source, /^Narrator: 之后。$/m)
})

test('反编译：空图与缺入口都明确报错', () => {
  const empty = decompileSceneGraph({ nodes: [], connections: [] })
  assert.deepStrictEqual(codes(empty.diagnostics), ['missing-start'])
  assert.strictEqual(empty.source, '')

  const noStart = decompileSceneGraph({
    nodes: [{ id: 'd', type: 'DialogueNode', data: { speakerSlot: 'all', text: 'x' } }],
    connections: [],
  })
  // 没有入口节点时直接返回，不再逐个节点报「不可达」（避免刷屏）
  assert.deepStrictEqual(codes(noStart.diagnostics), ['missing-start'])
  assert.strictEqual(noStart.source, '')
})

test('反编译：多行台词折成一行并给警告', () => {
  const graph = {
    id: 'multi',
    nodes: [
      { id: 's', type: 'StartNode', data: {} },
      { id: 'd', type: 'DialogueNode', data: { speakerSlot: 'all', text: '第一行\n第二行' } },
      { id: 'e', type: 'EndNode', data: { eventType: 'end_game' } },
    ],
    connections: [
      { id: 'c1', from: { nodeId: 's', port: 'execOut' }, to: { nodeId: 'd', port: 'execIn' } },
      { id: 'c2', from: { nodeId: 'd', port: 'execOut' }, to: { nodeId: 'e', port: 'execIn' } },
    ],
  }
  const { source, diagnostics } = decompileSceneGraph(graph)
  assert.deepStrictEqual(codes(diagnostics), ['multiline-dialogue'])
  assert.match(source, /^Narrator: 第一行 第二行$/m)
})

test('反编译：编辑器写出的 connections 与节点 data 都能读', () => {
  // 模拟编辑器 store 的序列化形态（data 里额外带 subType）
  const graph = {
    id: 'editor-shape',
    nodes: [
      { id: 'n0', type: 'StartNode', isInput: true, data: {} },
      { id: 'n1', type: 'EventNode', data: { subType: 'changeBackground', imagePath: 'bg/夜.png', transition: 'fade', duration: 0.8 } },
      { id: 'n2', type: 'DialogueNode', data: { subType: 'dialogue', speakerSlot: 'all', text: '夜深了。' } },
      { id: 'n3', type: 'EndNode', data: { eventType: 'return_to_menu' } },
    ],
    connections: [
      { id: 'e1', from: { nodeId: 'n0', port: 'execOut' }, to: { nodeId: 'n1', port: 'execIn' } },
      { id: 'e2', from: { nodeId: 'n1', port: 'execOut' }, to: { nodeId: 'n2', port: 'execIn' } },
      { id: 'e3', from: { nodeId: 'n2', port: 'execOut' }, to: { nodeId: 'n3', port: 'execIn' } },
    ],
  }
  const { source, diagnostics } = decompileSceneGraph(graph)
  assert.deepStrictEqual(diagnostics, [])
  assert.deepStrictEqual(source.trim().split('\n'), ['bg bg/夜.png fade 0.8', 'Narrator: 夜深了。', 'title'])
})

test('反编译：只提供 nodeType 的蓝图也能还原（不再误判为只读）', () => {
  // 后端规范化后类型字段可能只保留 nodeType；此前入口只读 type，
  // 会报 missing-start 并把整份剧本降级成只读预览。
  const graph = {
    id: 'node-type-shape',
    nodes: [
      { id: 'n0', nodeType: 'StartNode', data: {} },
      { id: 'n1', nodeType: 'DialogueNode', data: { subType: 'dialogue', text: '天亮之前离开。' } },
      { id: 'n2', nodeType: 'EndNode', data: { eventType: 'return_to_menu' } },
    ],
    connections: [
      { id: 'e1', from: { nodeId: 'n0', port: 'execOut' }, to: { nodeId: 'n1', port: 'execIn' } },
      { id: 'e2', from: { nodeId: 'n1', port: 'execOut' }, to: { nodeId: 'n2', port: 'execIn' } },
    ],
  }
  const { source, diagnostics } = decompileSceneGraph(graph)
  assert.deepStrictEqual(codes(diagnostics), [])
  assert.deepStrictEqual(source.trim().split('\n'), ['Narrator: 天亮之前离开。', 'title'])
})

test('反编译：空场景（只有 StartNode）不会产生错误诊断', () => {
  const graph = { id: 'empty', nodes: [{ id: 'n0', nodeType: 'StartNode' }], connections: [] }
  const { diagnostics } = decompileSceneGraph(graph)
  assert.deepStrictEqual(codes(diagnostics), [])
})

test('反编译：角色控制节点还原成立绘/退场指令', () => {
  const controls = JSON.stringify([
    { action: 'show', character: '绫濑', position: 'center', animation: 'fade', duration: 0.3 },
    { action: 'hide', character: '绫濑' },
  ])
  const graph = {
    id: 'char-control',
    nodes: [
      { id: 'n0', type: 'StartNode', data: {} },
      { id: 'n1', type: 'CharacterControlNode', data: { characterControlsJson: controls } },
      { id: 'n2', type: 'EndNode', data: { eventType: 'return_to_menu' } },
    ],
    connections: [
      { from: { nodeId: 'n0', port: 'execOut' }, to: { nodeId: 'n1', port: 'execIn' } },
      { from: { nodeId: 'n1', port: 'execOut' }, to: { nodeId: 'n2', port: 'execIn' } },
    ],
  }
  const { source, diagnostics } = decompileSceneGraph(graph)
  assert.deepStrictEqual(codes(diagnostics), [])
  const lines = source.trim().split('\n')
  assert.ok(lines.some((line) => line.includes('立绘') || line.startsWith('show ')), source)
  assert.ok(lines.some((line) => line.includes('退场') || line.startsWith('hide ')), source)
})

test('反编译：无法表达的节点报 error（旧语义是 warning，保存会覆盖整图）', () => {
  // 旧测试断言「未知节点只给 warning」，但 ScriptEditorPanel 只把 severity:'error'
  // 视为不可投影；warning 仍允许保存，保存时 compileVns 会用重编译结果覆盖整张图，
  // 未知节点及其连线会被永久删除。因此这里改为：无法表达的节点必须是 error。
  const graph = {
    id: 'unsupported-error',
    nodes: [
      { id: 'n0', type: 'StartNode', data: {} },
      { id: 'n1', type: 'RandomNode', data: {} },
      { id: 'n2', type: 'DialogueNode', data: { speakerSlot: 'all', text: '之后。' } },
      { id: 'n3', type: 'EndNode', data: { eventType: 'return_to_menu' } },
    ],
    connections: [
      { from: { nodeId: 'n0', port: 'execOut' }, to: { nodeId: 'n1', port: 'execIn' } },
      { from: { nodeId: 'n1', port: 'execOut' }, to: { nodeId: 'n2', port: 'execIn' } },
      { from: { nodeId: 'n2', port: 'execOut' }, to: { nodeId: 'n3', port: 'execIn' } },
    ],
  }
  const { diagnostics } = decompileSceneGraph(graph)
  const errors = diagnostics.filter((item) => item.severity === 'error')
  assert.deepStrictEqual(errors.map((item) => item.code), ['unsupported-node'])
  assert.strictEqual(errors[0].lossy, true)
})

test('反编译：输入与自定义事件节点完整往返', () => {
  const graph = {
    id: 'input-custom',
    nodes: [
      { id: 'n0', type: 'StartNode', data: {} },
      { id: 'n1', type: 'InputNode', data: { prompt: '（点击继续）', waitMode: 'confirm', timeoutSeconds: '5' } },
      { id: 'n2', type: 'CustomEventNode', data: { code: '', scriptRef: 'Assets/CustomScripts/ce_clock.actelia' } },
      { id: 'n3', type: 'EndNode', data: { eventType: 'return_to_menu' } },
    ],
    connections: [
      { from: { nodeId: 'n0', port: 'execOut' }, to: { nodeId: 'n1', port: 'execIn' } },
      { from: { nodeId: 'n1', port: 'execOut' }, to: { nodeId: 'n2', port: 'execIn' } },
      { from: { nodeId: 'n2', port: 'execOut' }, to: { nodeId: 'n3', port: 'execIn' } },
    ],
  }
  const first = decompileSceneGraph(graph, { language: 'zh-CN' })
  assert.deepStrictEqual(codes(first.diagnostics), [], '恢复时不应有诊断')

  const compiled = compileVns(first.source, { sceneId: 'input-custom' })
  assert.deepStrictEqual(
    compiled.diagnostics.filter((item) => item.severity === 'error'),
    [],
    `重新编译不应有错误：${JSON.stringify(compiled.diagnostics)}`,
  )
  const types = compiled.graph.nodes.map((node) => node.type)
  assert.ok(types.includes('InputNode'), `缺少 InputNode：${types}`)
  assert.ok(types.includes('CustomEventNode'), `缺少 CustomEventNode：${types}`)

  const input = compiled.graph.nodes.find((node) => node.type === 'InputNode')
  assert.strictEqual(input.data.prompt, '（点击继续）')
  assert.strictEqual(input.data.waitMode, 'confirm')
  assert.strictEqual(String(input.data.timeoutSeconds), '5')
  const custom = compiled.graph.nodes.find((node) => node.type === 'CustomEventNode')
  assert.strictEqual(custom.data.scriptRef, 'Assets/CustomScripts/ce_clock.actelia')

  const second = decompileSceneGraph(compiled.graph, { language: 'zh-CN' })
  assert.strictEqual(second.source.trim(), first.source.trim(), '往返后脚本应保持一致')
})

test('反编译：同一标记只声明一次（避免 duplicate-label）', () => {
  const graph = {
    id: 'dup-label',
    nodes: [
      { id: 'n0', type: 'StartNode', data: {} },
      { id: 'n1', type: 'DialogueNode', data: { text: '先说话。' } },
      { id: 'n2', type: 'LabelNode', data: { labelName: 'converge' } },
      { id: 'n3', type: 'DialogueNode', data: { text: '汇合之后。' } },
      { id: 'n4', type: 'EndNode', data: { eventType: 'return_to_menu' } },
    ],
    connections: [
      { from: { nodeId: 'n0', port: 'execOut' }, to: { nodeId: 'n1', port: 'execIn' } },
      { from: { nodeId: 'n1', port: 'execOut' }, to: { nodeId: 'n2', port: 'execIn' } },
      { from: { nodeId: 'n2', port: 'execOut' }, to: { nodeId: 'n3', port: 'execIn' } },
      { from: { nodeId: 'n3', port: 'execOut' }, to: { nodeId: 'n4', port: 'execIn' } },
    ],
  }
  const { source } = decompileSceneGraph(graph, { language: 'zh-CN' })
  const labelLines = source.split('\n').filter((line) => /^\s*标记\s+converge\s*$/.test(line))
  assert.strictEqual(labelLines.length, 1, `标记应只出现一次：${source}`)
  const compiled = compileVns(source, { sceneId: 'dup-label' })
  assert.deepStrictEqual(compiled.diagnostics.filter((item) => item.severity === 'error'), [])
})
