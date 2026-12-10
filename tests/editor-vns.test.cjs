// VNS 剧本语言：解析 / 编译 / 补全，以及「编译结果能被真实场景执行器跑通」的端到端验证
const test = require('node:test')
const assert = require('node:assert')

const { parseVns, tokenizeArgs, VNS_TEMPLATE, lookupKeyword, getVnsLanguage, getVnsLanguageEdit } = require('../Visunovia.Editor/src/script/vnsLanguage.mjs')
const { compileVns, compileVnsItems } = require('../Visunovia.Editor/src/script/vnsCompile.mjs')
const { getCompletionContext, buildCompletions, filterCompletions } = require('../Visunovia.Editor/src/script/vnsComplete.mjs')
const {
  normalizeSceneGraph,
  validateSceneGraph,
  GameRuntime,
  SceneRunner,
} = require('../Visunovia.Core/src/index.mjs')

const chinese = (text) => '#lang zh-CN\n' + text
const codes = (diagnostics) => diagnostics.map((item) => item.code)
const nodesOf = (graph, type) => graph.nodes.filter((node) => node.type === type)
const portOf = (graph, nodeId, port) => graph.connections.filter((edge) => edge.from.nodeId === nodeId && edge.from.port === port)

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

test('解析：台词、旁白与表情', () => {
  const { items, diagnostics } = parseVns([
    '爱丽丝(微笑): 早上好。',
    'Narrator: 窗外在下雨。',
    ': 没有名字的旁白。',
    '说明：冒号在文案里也算。',
  ].join('\n'))
  assert.deepStrictEqual(diagnostics, [])
  assert.deepStrictEqual(items[0], { kind: 'dialogue', line: 1, speaker: '爱丽丝', emotion: '微笑', text: '早上好。' })
  assert.strictEqual(items[1].speaker, '') // 「旁白」是叙事写法，不当作角色名
  assert.strictEqual(items[1].text, '窗外在下雨。')
  assert.strictEqual(items[2].speaker, '')
  assert.strictEqual(items[2].text, '没有名字的旁白。')
  assert.strictEqual(items[3].speaker, '说明')
  assert.strictEqual(items[3].text, '冒号在文案里也算。')
})

test('解析：命令参数（背景/立绘/音乐）', () => {
  const { items, diagnostics } = parseVns([
    '#lang zh-CN',
    '背景 教室/雨后.png 淡入 0.5',
    '立绘 爱丽丝 左 滑动 450',
    '音乐 主题曲.mp3 单次 0.3',
    '等待 1.5',
  ].join('\n'))
  assert.deepStrictEqual(diagnostics, [])
  assert.strictEqual(items[0].kind, 'background')
  assert.strictEqual(items[0].path, '教室/雨后.png')
  assert.strictEqual(items[0].transition, 'fade')
  assert.strictEqual(items[0].duration, 0.5)
  assert.strictEqual(items[1].position, 'left')
  assert.strictEqual(items[1].transition, 'slide')
  assert.strictEqual(items[1].duration, 450)
  assert.strictEqual(items[2].loop, false)
  assert.strictEqual(items[2].volume, 0.3)
  assert.strictEqual(items[3].seconds, 1.5)
})

test('解析：关键词后接冒号按台词处理，不抢角色名', () => {
  const { items, diagnostics } = parseVns('场景: 这是什么地方？')
  assert.deepStrictEqual(diagnostics, [])
  assert.strictEqual(items.length, 1)
  assert.strictEqual(items[0].kind, 'dialogue')
  assert.strictEqual(items[0].speaker, '场景')
  assert.strictEqual(items[0].text, '这是什么地方？')
})

test('解析：带引号的路径可以含空格', () => {
  assert.deepStrictEqual(tokenizeArgs('"my bg.png" 淡入 1'), ['my bg.png', '淡入', '1'])
  const { items } = parseVns('background "my bg.png" instant')
  assert.strictEqual(items[0].path, 'my bg.png')
  assert.strictEqual(items[0].transition, 'instant')
})

test('解析：变量赋值三种写法', () => {
  const { items } = parseVns(['set 好感 = 3', 'set 好感 += 1', 'set 好感 -= 2', 'persist 已通关 = 1'].join('\n'))
  assert.deepStrictEqual(
    items.map((item) => [item.kind, item.name, item.operator, item.value]),
    [
      ['setVariable', '好感', 'set', '3'],
      ['setVariable', '好感', 'add', '1'],
      ['setVariable', '好感', 'subtract', '2'],
      ['setPersistent', '已通关', 'set', '1'],
    ],
  )
})

test('解析：选择块带条件、限时与默认项', () => {
  const source = [
    '#lang zh-CN',
    '选择 限时 8 默认 2 隐藏不可选',
    '  - 打招呼 -> 打招呼',
    '  - 说实话 当 好感 >= 3',
    '结束选择',
  ].join('\n')
  const { items, diagnostics } = parseVns(source)
  assert.deepStrictEqual(diagnostics, [])
  const choice = items.find((item) => item.kind === 'choice')
  assert.strictEqual(choice.timeoutSeconds, 8)
  assert.strictEqual(choice.defaultOption, 2)
  assert.strictEqual(choice.hideUnavailable, true)
  assert.strictEqual(choice.options.length, 2)
  assert.strictEqual(choice.options[0].target, '打招呼')
  assert.strictEqual(choice.options[1].condition, '好感 >= 3')
  assert.strictEqual(choice.options[1].target, '')
})

test('解析：选项同时写条件和目标', () => {
  const { items, diagnostics } = parseVns(['choice', '  - 说实话 when 好感 >= 3 -> 坦白', 'endchoice'].join('\n'))
  assert.deepStrictEqual(diagnostics, [])
  const option = items.find((item) => item.kind === 'option')
  assert.strictEqual(option.text, '说实话')
  assert.strictEqual(option.condition, '好感 >= 3')
  assert.strictEqual(option.target, '坦白')
})

test('解析：错误行、选项越界与未闭合块都报错', () => {
  const unknown = parseVns('这一行既不是命令也不是台词')
  assert.deepStrictEqual(codes(unknown.diagnostics), ['unknown-line'])

  const orphanOption = parseVns('- 孤立选项')
  assert.deepStrictEqual(codes(orphanOption.diagnostics), ['option-outside-choice'])

  const unclosedIf = parseVns('if 好感 >= 1\n  爱丽丝: 你好')
  assert.ok(codes(unclosedIf.diagnostics).includes('unclosed-if'))

  const unclosedChoice = parseVns('choice\n  - 一\n  - 二')
  assert.ok(codes(unclosedChoice.diagnostics).includes('unclosed-choice'))
  // 未闭合的选择也要把选项吐出来，避免后续解析丢掉内容
  assert.strictEqual(unclosedChoice.items.filter((item) => item.kind === 'option').length, 2)

  const badElse = parseVns('else\n爱丽丝: 你好')
  assert.deepStrictEqual(codes(badElse.diagnostics), ['else-without-if'])

  const emptyDialogue = parseVns('爱丽丝:')
  assert.ok(codes(emptyDialogue.diagnostics).includes('empty-dialogue'))

  const missingArg = parseVns('background')
  assert.ok(codes(missingArg.diagnostics).includes('missing-argument'))
})

test('解析：命令别名与大小写', () => {
  assert.strictEqual(lookupKeyword('bg').kind, 'background')
  assert.strictEqual(lookupKeyword('BGM').kind, 'bgm')
  const { items } = parseVns('bg 教室.png\nendif'.replace('endif', 'end'))
  assert.strictEqual(items[0].kind, 'background')
  assert.strictEqual(items[1].kind, 'endGame')
})

test('VNS uses English syntax unless the first non-empty line declares zh-CN', () => {
  assert.strictEqual(getVnsLanguage(''), 'en')
  assert.strictEqual(getVnsLanguage('#lang en\nend'), 'en')
  assert.strictEqual(getVnsLanguage('\uFEFF\r\n \t#lang zh-CN\r\n结束游戏'), 'zh-CN')
  assert.strictEqual(getVnsLanguage('# a comment\n#lang zh-CN\n结束游戏'), 'en')
  assert.deepStrictEqual(codes(parseVns('#lang fr\nend').diagnostics), ['unsupported-language'])
  assert.deepStrictEqual(codes(parseVns('end\n#lang zh-CN').diagnostics), ['misplaced-language-directive'])
  assert.deepStrictEqual(parseVns(chinese('背景 雨.png 淡入\nbgm 歌曲.mp3 loop\n旁白: 雨停了。\nend')).diagnostics, [])
})

test('Language switching edits only the VNS header and preserves BOM and line endings', () => {
  const apply = (source, mode) => {
    const edit = getVnsLanguageEdit(source, mode)
    return edit ? source.slice(0, edit.start) + edit.text + source.slice(edit.end) : source
  }
  const english = '\uFEFF\r\n# comment\r\n主角: 雨停了。\r\nend'
  const chinese = '\uFEFF#lang zh-CN\r\n\r\n# comment\r\n主角: 雨停了。\r\nend'
  assert.strictEqual(apply(english, 'zh-CN'), chinese)
  assert.strictEqual(apply(chinese, 'en'), english)
  assert.strictEqual(getVnsLanguageEdit(chinese, 'zh-CN'), null)
  assert.strictEqual(getVnsLanguageEdit(english, 'en'), null)
  assert.strictEqual(apply('', 'zh-CN'), '#lang zh-CN\n')
  assert.strictEqual(apply('  \n  #LANG en \nend\n', 'zh-CN'), '  \n#lang zh-CN\nend\n')
  assert.strictEqual(apply('#lang zh-CN', 'en'), '')
  assert.strictEqual(apply('#lang zh-CN\n结束游戏\n', 'en'), '结束游戏\n')
})

test('English allows Chinese names and text while rejecting localized syntax in reserved positions', () => {
  const natural = parseVns([
    '主角(微笑)：背景里有雨。',
    'NARRATION: 等雨停吧。',
    'background 淡入',
    'show 左',
    'set 如果 = 真',
    'label 结束游戏',
    'choice timeout 3 default 1',
    '  - "就 当 背景 -> 文字" when 如果 == 真 -> 结束游戏',
    'endchoice',
    'end',
  ].join('\n'))
  assert.deepStrictEqual(natural.diagnostics, [])
  assert.strictEqual(natural.items[1].speaker, '')
  assert.strictEqual(natural.items.find((item) => item.kind === 'option').text, '就 当 背景 -> 文字')

  const misplaced = parseVns([
    '背景 雨.png',
    '旁白: 字幕',
    '旁白君：字幕',
    'show 主角 左 淡入',
    'movie 影片.mp4 循环',
    'choice 限时 4 默认 1 隐藏不可选',
    '  - 继续 当 好感 > 0',
    'endchoice',
  ].join('\n'))
  assert.strictEqual(misplaced.diagnostics.length, 10)
  assert.ok(misplaced.diagnostics.every((item) => item.code === 'chinese-syntax-requires-language'))
  assert.ok(misplaced.diagnostics.every((item) => /#lang zh-CN/.test(item.message)))
})

test('Option delimiters ignore quoted text, escaped quotes and apostrophes in words', () => {
  const { items, diagnostics } = parseVns([
    'choice',
    '  - "Ask \\"when\\" or 当 -> safely" when score > 0 -> next',
    "  - Let's go -> next",
    'endchoice',
  ].join('\n'))
  assert.deepStrictEqual(diagnostics, [])
  assert.deepStrictEqual(
    items.filter((item) => item.kind === 'option').map(({ text, condition, target }) => [text, condition, target]),
    [['Ask "when" or 当 -> safely', 'score > 0', 'next'], ["Let's go", '', 'next']],
  )
})

// ---------------------------------------------------------------------------
// 编译
// ---------------------------------------------------------------------------

test('编译：顺序流程串成合法的场景图', () => {
  const result = compileVns(['background 教室.png', '爱丽丝: 你好', 'end'].join('\n'), { sceneId: 'demo' })
  assert.deepStrictEqual(result.diagnostics, [])
  const graph = normalizeSceneGraph(result.graph, 'demo')
  assert.deepStrictEqual(validateSceneGraph(graph), [])
  assert.strictEqual(nodesOf(result.graph, 'StartNode').length, 1)
  assert.strictEqual(nodesOf(result.graph, 'EndNode').length, 1)
  assert.strictEqual(nodesOf(result.graph, 'EventNode').length, 1)
  assert.strictEqual(nodesOf(result.graph, 'DialogueNode').length, 1)
  // 编译器不把调试用的行号写进节点数据
  assert.ok(result.graph.nodes.every((node) => !('__line' in node.data)))
})

test('编译：如果/否则如果/否则汇入同一条后续指令', () => {
  const source = [
    '#lang zh-CN',
    '如果 好感 >= 3',
    '  爱丽丝: A',
    '否则如果 好感 >= 1',
    '  爱丽丝: B',
    '否则',
    '  爱丽丝: C',
    '结束如果',
    '旁白: 之后',
    '结束游戏',
  ].join('\n')
  const { graph, diagnostics } = compileVns(source)
  assert.deepStrictEqual(diagnostics, [])
  const branches = nodesOf(graph, 'BranchNode')
  assert.strictEqual(branches.length, 2)
  const dialogues = nodesOf(graph, 'DialogueNode')
  assert.deepStrictEqual(dialogues.map((node) => node.data.text), ['A', 'B', 'C', '之后'])
  // 第一个分支 true→A，false→第二个分支
  assert.deepStrictEqual(portOf(graph, branches[0].id, 'execTrue').map((edge) => edge.to.nodeId), [dialogues[0].id])
  assert.deepStrictEqual(portOf(graph, branches[0].id, 'execFalse').map((edge) => edge.to.nodeId), [branches[1].id])
  assert.deepStrictEqual(portOf(graph, branches[1].id, 'execTrue').map((edge) => edge.to.nodeId), [dialogues[1].id])
  assert.deepStrictEqual(portOf(graph, branches[1].id, 'execFalse').map((edge) => edge.to.nodeId), [dialogues[2].id])
  // 三条分支 + 最后一句都汇到「旁白: 之后」
  const after = dialogues[3]
  const incoming = graph.connections.filter((edge) => edge.to.nodeId === after.id).map((edge) => edge.from.nodeId)
  assert.strictEqual(incoming.length, 3)
  assert.deepStrictEqual(validateSceneGraph(normalizeSceneGraph(graph, 'x')), [])
})

test('编译：选项各自走自己的端口，带目标接跳转、不带目标汇入后续', () => {
  const source = [
    '#lang zh-CN',
    '选择',
    '  - 走 A -> A',
    '  - 继续',
    '结束选择',
    '旁白: 之后',
    '标记 A',
    '旁白: A 里',
    '结束游戏',
  ].join('\n')
  const { graph, diagnostics } = compileVns(source)
  assert.deepStrictEqual(diagnostics, [])
  const choice = nodesOf(graph, 'ChoiceNode')[0]
  assert.strictEqual(choice.data.optionCount, 2)
  assert.strictEqual(choice.data.choiceText_1, '走 A')
  assert.strictEqual(choice.data.choiceText_2, '继续')
  const out1 = portOf(graph, choice.id, 'execOut_1')
  const out2 = portOf(graph, choice.id, 'execOut_2')
  assert.strictEqual(out1.length, 1)
  assert.strictEqual(graph.nodes.find((node) => node.id === out1[0].to.nodeId).type, 'JumpNode')
  assert.strictEqual(graph.nodes.find((node) => node.id === out1[0].to.nodeId).data.targetLabel, 'A')
  assert.strictEqual(out2.length, 1)
  assert.strictEqual(graph.nodes.find((node) => node.id === out2[0].to.nodeId).type, 'DialogueNode')
})

test('编译：跳转目标缺失报 missing-label，重复标记报 duplicate-label', () => {
  const missing = compileVns('jump 不存在的标记\nend')
  assert.ok(codes(missing.diagnostics).includes('missing-label'))

  const duplicated = compileVns('label A\nlabel A\nend')
  assert.ok(codes(duplicated.diagnostics).includes('duplicate-label'))
})

test('编译：立绘槽位与台词说话人对齐', () => {
  const source = [
    '#lang zh-CN',
    '立绘 爱丽丝 左',
    '立绘 鲍勃 右',
    '爱丽丝: 我在 1 号位。',
    '鲍勃: 我在 2 号位。',
    '路人: 我没有立绘。',
    '退场 鲍勃',
    '鲍勃: 退场后我走外部角色通道。',
    '结束游戏',
  ].join('\n')
  const { graph } = compileVns(source)
  const dialogues = nodesOf(graph, 'DialogueNode')
  assert.strictEqual(dialogues[0].data.speakerSlot, '1')
  assert.strictEqual(dialogues[1].data.speakerSlot, '2')
  assert.strictEqual(dialogues[2].data.speakerSlot, '6')
  assert.strictEqual(dialogues[2].data.unmanagedCharacter, '路人')
  // 退场后槽位释放，说话人不再指向已空的槽位
  assert.strictEqual(dialogues[3].data.speakerSlot, '6')
  assert.strictEqual(dialogues[3].data.unmanagedCharacter, '鲍勃')
  // 旁白不指定角色
  const narration = compileVns('Narrator: 只有雨声。\nend').graph
  assert.strictEqual(nodesOf(narration, 'DialogueNode')[0].data.speakerSlot, 'all')
})

test('编译：结尾未收尾自动补结束节点并给 warning', () => {
  const result = compileVns('爱丽丝: 只有这一句')
  assert.ok(codes(result.diagnostics).includes('unterminated-flow'))
  assert.strictEqual(nodesOf(result.graph, 'EndNode').length, 1)
  assert.deepStrictEqual(validateSceneGraph(normalizeSceneGraph(result.graph, 'x')), [])
})

test('编译：选项超过 8 个报错（与引擎上限一致）', () => {
  const source = ['选择', ...Array.from({ length: 9 }, (_, index) => `  - 选项${index + 1}`), '结束选择', '结束游戏'].join('\n')
  const result = compileVns(source)
  assert.ok(codes(result.diagnostics).includes('too-many-options'))
  assert.strictEqual(nodesOf(result.graph, 'ChoiceNode')[0].data.optionCount, 8)
})

test('编译：事件节点的子类型与播放器约定一致', () => {
  const source = [
    '#lang zh-CN',
    '背景 教室.png 淡入 0.5',
    '音乐 主题.mp3 循环 0.7',
    '音效 铃.wav 0.5',
    '语音 台词.ogg',
    '立绘 爱丽丝 中 淡入 300',
    '震动 0.4',
    '黑场 1.2 #102030',
    '视频 op.mp4 循环',
    '停止音乐 0.8',
    '结束游戏',
  ].join('\n')
  const { graph } = compileVns(source)
  const events = nodesOf(graph, 'EventNode')
  assert.deepStrictEqual(events.map((node) => node.data.subType), [
    'changeBackground', 'playBgm', 'playSfx', 'playVoice', 'showCharacter', 'cameraShake', 'fadeScreen', 'playMovie', 'stopBgm',
  ])
  assert.strictEqual(events[0].data.imagePath, '教室.png')
  assert.strictEqual(events[1].data.bgmPath, '主题.mp3')
  assert.strictEqual(events[1].data.loop, true)
  assert.strictEqual(events[3].data.voicePath, '台词.ogg')
  assert.strictEqual(events[4].data.characterId, '爱丽丝')
  assert.strictEqual(events[4].data.transition, 'fade')
  assert.strictEqual(events[6].data.fadeType, 'out')
  assert.strictEqual(events[6].data.color, '#102030')
  assert.strictEqual(events[7].data.loop, true)
  assert.strictEqual(events[8].data.fadeOutDuration, 0.8)
})

// ---------------------------------------------------------------------------
// 端到端：编译结果交给真实引擎执行
// ---------------------------------------------------------------------------

function runCompiled(source, { choose = 1 } = {}) {
  const { graph: raw, diagnostics } = compileVns(source, { sceneId: 'vns-e2e' })
  assert.deepStrictEqual(diagnostics.filter((item) => item.severity === 'error'), [])
  const graph = normalizeSceneGraph(raw, 'vns-e2e')
  assert.deepStrictEqual(validateSceneGraph(graph), [])
  const runtime = new GameRuntime()
  const log = []
  const driver = {
    showDialogue: async (entry) => { log.push(`say:${entry.speaker || '旁白'}:${entry.text}`) },
    applyEvent: async (payload) => { log.push(`event:${payload.subType}:${payload.imagePath || payload.bgmPath || payload.characterId || ''}`) },
    showChoices: async (options) => { log.push(`choice:${options.map((option) => option.text).join('|')}`); return choose },
    delay: async (seconds) => { log.push(`delay:${seconds}`) },
    setPersistent: (name, value) => { runtime.persistent[name] = value },
    log: () => {},
  }
  const runner = new SceneRunner({ graph, runtime, driver })
  return { runner, runtime, log, graph }
}

test('端到端：剧本按顺序台词/事件/变量在真实执行器里跑通', async () => {
  const { runner, runtime, log } = runCompiled([
    '#lang zh-CN',
    '背景 教室.png 淡入 0.5',
    '变量 好感 = 2',
    '爱丽丝: 早上好。',
    '变量 好感 += 1',
    '旁白: 好感变成 3。',
    '如果 好感 >= 3',
    '  爱丽丝: 你记得我。',
    '否则',
    '  爱丽丝: 你是谁？',
    '结束如果',
    '结束游戏',
  ].join('\n'))

  const outcome = await runner.run()
  assert.strictEqual(outcome.kind, 'terminal')
  assert.strictEqual(outcome.action, 'endGame')
  assert.deepStrictEqual(log, [
    'event:changeBackground:教室.png',
    'say:爱丽丝:早上好。',
    'say:旁白:好感变成 3。',
    'say:爱丽丝:你记得我。',
  ])
  assert.strictEqual(runtime.variables['好感'], 3)
})

test('端到端：选择走第二个选项进入对应标记', async () => {
  const source = [
    '#lang zh-CN',
    '选择',
    '  - 打招呼 -> 打招呼',
    '  - 装作没看见 -> 无视',
    '结束选择',
    '标记 打招呼',
    '旁白: 我打了招呼。',
    '结束游戏',
    '标记 无视',
    '旁白: 我移开了视线。',
    '结束游戏',
  ].join('\n')

  const second = runCompiled(source, { choose: 2 })
  assert.strictEqual((await second.runner.run()).kind, 'terminal')
  assert.deepStrictEqual(second.log, ['choice:打招呼|装作没看见', 'say:旁白:我移开了视线。'])

  const first = runCompiled(source, { choose: 1 })
  assert.strictEqual((await first.runner.run()).kind, 'terminal')
  assert.deepStrictEqual(first.log, ['choice:打招呼|装作没看见', 'say:旁白:我打了招呼。'])
})

test('端到端：选项条件与持久变量在真实执行器里生效', async () => {
  const source = [
    '#lang zh-CN',
    '持久 已解锁 = 1',
    '选择 默认 1',
    '  - 继续 当 已解锁 >= 1',
    '  - 隐藏项 当 已解锁 >= 99',
    '结束选择',
    '标记 x',
    '旁白: 通过。',
    '结束游戏',
  ].join('\n')
  const { graph: raw } = compileVns(source)
  const graph = normalizeSceneGraph(raw, 'p')
  const runtime = new GameRuntime()
  const seen = []
  const driver = {
    showDialogue: async () => {},
    applyEvent: async () => {},
    showChoices: async (options) => { seen.push(options.map((option) => [option.text, option.available])); return 1 },
    setPersistent: (name, value) => { runtime.persistent[name] = value },
    log: () => {},
  }
  const runner = new SceneRunner({ graph, runtime, driver })
  const outcome = await runner.run()
  assert.strictEqual(outcome.kind, 'terminal')
  assert.deepStrictEqual(seen[0], [['继续', true], ['隐藏项', false]])
})

test('端到端：字符串变量参与条件比较', async () => {
  const { runner, log } = runCompiled([
    '#lang zh-CN',
    '变量 路线 = "left"',
    '如果 路线 == "left"',
    '  旁白: 左边这条路。',
    '否则',
    '  旁白: 另一边。',
    '结束如果',
    '结束游戏',
  ].join('\n'))
  const outcome = await runner.run()
  assert.strictEqual(outcome.kind, 'terminal')
  assert.deepStrictEqual(log, ['say:旁白:左边这条路。'])
})

test('端到端：官方模板可以一键跑通（模板即文档，不能是坏例子）', async () => {
  const { graph: raw, diagnostics } = compileVns(VNS_TEMPLATE, { sceneId: 'template' })
  assert.deepStrictEqual(diagnostics.filter((item) => item.severity === 'error'), [])
  const graph = normalizeSceneGraph(raw, 'template')
  assert.deepStrictEqual(validateSceneGraph(graph), [])
  const runtime = new GameRuntime()
  const log = []
  const driver = {
    showDialogue: async (entry) => { log.push(entry.text) },
    applyEvent: async () => {},
    showChoices: async () => 1,
    delay: async () => {},
    setPersistent: () => {},
    log: () => {},
  }
  const outcome = await new SceneRunner({ graph, runtime, driver }).run()
  assert.strictEqual(outcome.kind, 'terminal')
  assert.ok(log.includes('After class, rain was the only sound in the room.'))
  assert.ok(log.includes('Good morning!'), 'The first option should enter the greet branch')
  assert.strictEqual(runtime.variables.trust, 1)
})

// ---------------------------------------------------------------------------
// 补全
// ---------------------------------------------------------------------------

const symbols = {
  characters: [{ id: 'alice', name: '爱丽丝' }, { id: 'bob', name: '鲍勃' }],
  labels: ['打招呼', '收尾'],
  variables: ['好感', '已通关'],
  expressions: ['微笑', '生气'],
  assets: {
    backgrounds: ['Assets/Backgrounds/教室.png', 'Assets/Backgrounds/走廊.png'],
    bgm: ['Assets/Musics/主题.mp3'],
    sfx: ['Assets/Sfx/铃.wav'],
    voices: ['Assets/Voices/a.ogg'],
  },
  scenes: [{ id: 'prologue', name: '序章' }],
}

const complete = (text, symbolsArg = symbols) => {
  const source = chinese(text)
  const context = getCompletionContext(source, source.length)
  return { context, items: buildCompletions(context, symbolsArg) }
}

test('补全：行首给出命令列表', () => {
  const { context, items } = complete('背')
  assert.strictEqual(context.kind, 'command')
  assert.strictEqual(context.prefix, '背')
  assert.ok(items.some((item) => item.label === '背景'))
  assert.ok(items.some((item) => item.label === '选择'))
  // 过滤后只剩以「背」开头的
  assert.deepStrictEqual(filterCompletions(items, '背').map((item) => item.label), ['背景'])
})

test('补全：默认使用英文，首条非空行可补全语言声明', () => {
  const start = getCompletionContext('\nend', 0)
  assert.strictEqual(start.replaceStart, 0)
  const commands = buildCompletions(start)
  assert.strictEqual(commands.find((item) => item.label === 'bg').insertText, 'bg ')
  assert.ok(!commands.some((item) => item.label === '背景'))

  const show = 'show 爱丽丝 '
  assert.deepStrictEqual(buildCompletions(getCompletionContext(show, show.length)).map((item) => item.label), [
    'left', 'center', 'right',
  ])
  const header = '\n#lang zh'
  const context = getCompletionContext(header, header.length)
  assert.deepStrictEqual(filterCompletions(buildCompletions(context), context.prefix).map((item) => item.label), ['#lang zh-CN'])
  const misplaced = '# comment\n#lang zh'
  assert.strictEqual(getCompletionContext(misplaced, misplaced.length).kind, 'none')
})

test('补全：立绘给角色，跳转给标记，变量给变量名与运算符', () => {
  assert.strictEqual(complete('立绘 ').context.kind, 'character')
  assert.deepStrictEqual(complete('立绘 ').items.map((item) => item.insertText), ['alice', 'bob'])
  assert.strictEqual(complete('跳转 ').context.kind, 'label')
  assert.deepStrictEqual(complete('跳转 ').items.map((item) => item.label), ['打招呼', '收尾'])
  assert.strictEqual(complete('变量 ').context.kind, 'variable')
  assert.ok(complete('变量 ').items.some((item) => item.label === '好感'))
  assert.strictEqual(complete('变量 好感 ').context.kind, 'operator')
  assert.deepStrictEqual(complete('变量 好感 ').items.map((item) => item.label), ['=', '+=', '-='])
})

test('补全：资源路径按类别给', () => {
  const background = complete('背景 ')
  assert.strictEqual(background.context.kind, 'asset')
  assert.strictEqual(background.context.category, 'backgrounds')
  assert.deepStrictEqual(background.items.map((item) => item.insertText), [
    'Assets/Backgrounds/教室.png',
    'Assets/Backgrounds/走廊.png',
  ])
  assert.strictEqual(complete('音乐 ').context.category, 'bgm')
  assert.strictEqual(complete('音效 ').context.category, 'sfx')
})

test('补全：立绘的位置/转场、选项后的标记与条件、表情', () => {
  assert.strictEqual(complete('立绘 爱丽丝 ').context.kind, 'position')
  assert.strictEqual(complete('立绘 爱丽丝 左 ').context.kind, 'transition')
  assert.strictEqual(complete('- 打招呼 -> ').context.kind, 'label')
  assert.strictEqual(complete('- 打招呼 当 ').context.kind, 'variable')
  assert.strictEqual(complete('爱丽丝(').context.kind, 'emotion')
})

test('补全：台词正文与注释行不打扰', () => {
  assert.strictEqual(complete('爱丽丝: 早').context.kind, 'none')
  assert.strictEqual(complete('# 这是注释 ').context.kind, 'none')
  assert.strictEqual(complete('').context.kind, 'command')
})

test('补全：光标在行中间时替换范围正确', () => {
  const text = chinese('跳转 招')
  const context = getCompletionContext(text, text.length)
  assert.strictEqual(context.kind, 'label')
  assert.strictEqual(context.replaceStart, text.length - 1)
  assert.strictEqual(context.replaceEnd, text.length)
  // 多行文本时行首偏移量要按当前行算，而不是绝对 0
  const multi = chinese('爱丽丝: 你好\n跳转 ')
  const multiContext = getCompletionContext(multi, multi.length)
  assert.strictEqual(multiContext.kind, 'label')
})

// ---------------------------------------------------------------------------
// 表情差分：台词里的表情名对不上角色表时给出警告
// ---------------------------------------------------------------------------
test('表情校验：角色没有该表情时给出 unknown-expression 警告', () => {
  const characters = [{ id: 'yuki', name: '雪', expressions: ['微笑', '生气'] }]
  const result = compileVns('雪(微笑): 早上好。\n雪(哭): 呜。\nend', { sceneId: 's', characters })
  const warnings = result.diagnostics.filter((item) => item.code === 'unknown-expression')
  assert.strictEqual(warnings.length, 1)
  assert.strictEqual(warnings[0].severity, 'warning')
  assert.match(warnings[0].message, /哭/)
  assert.strictEqual(warnings[0].line, 2)
})

test('表情校验：表情存在、角色不认识、没给角色表时都不报', () => {
  const characters = [{ id: 'yuki', name: '雪', expressions: ['微笑'] }]
  const ok = compileVns('雪(微笑): 早上好。\nend', { sceneId: 's', characters })
  assert.deepStrictEqual(ok.diagnostics.filter((item) => item.code === 'unknown-expression'), [])

  const unknownCharacter = compileVns('路人(微笑): 嗯。\nend', { sceneId: 's', characters })
  assert.deepStrictEqual(unknownCharacter.diagnostics.filter((item) => item.code === 'unknown-expression'), [])

  const noRoster = compileVns('雪(哭): 呜。\nend', { sceneId: 's' })
  assert.deepStrictEqual(noRoster.diagnostics.filter((item) => item.code === 'unknown-expression'), [])
})

test('表情校验：角色表里的表情为空的角色不参与校验（老项目不受影响）', () => {
  const characters = [{ id: 'yuki', name: '雪', expressions: [] }]
  const result = compileVns('雪(哭): 呜。\nend', { sceneId: 's', characters })
  assert.deepStrictEqual(result.diagnostics.filter((item) => item.code === 'unknown-expression'), [])
})
