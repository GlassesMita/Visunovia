// P2 语义 / 边界修复回归：
//   S-1  Choice 选项上限：编辑器/Core/播放器/VNS 统一为 8；超限不再静默截断
//   S-2  未定义变量：按「未定义」比较，不再等价于空串（missing == "" / missing < 1 为假）
//   S-3  VNS 字符串转义：引号内 \" \' \\ 还原，其他反斜杠（Windows 路径）原样保留
//   S-4  反编译：分支合并点要沿 JumpNode 的标签跳转计算（后续剧情不再被吸进 else）
//   S-5  「选择」块内嵌「如果」：compileVns 产出 error 级 orphan-block，不再静默孤立
//   S-6  跨场景槽位：本场景无登场记录时 warning + lossy，不阻断脚本编辑
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const {
  CHOICE_OPTION_LIMITS,
  EXEC_PORT_NAMES,
  expectedOutputPorts,
  compareValues,
  evaluateCondition,
  GameRuntime,
  SceneRunner,
  normalizeSceneGraph,
  validateSceneGraph,
} = require('../Visunovia.Core/src/index.mjs')
const { tokenizeArgs, parseVns } = require('../Visunovia.Editor/src/script/vnsLanguage.mjs')
const { compileVns } = require('../Visunovia.Editor/src/script/vnsCompile.mjs')
const { decompileSceneGraph } = require('../Visunovia.Editor/src/script/vnsDecompile.mjs')

const errors = (diagnostics) => diagnostics.filter((item) => item.severity === 'error')

function makeGraph(id, nodes, connections) {
  return normalizeSceneGraph({ id, nodes, connections }, id)
}

function edge(id, fromId, fromPort, toId) {
  return { id, from: { nodeId: fromId, port: fromPort }, to: { nodeId: toId, port: 'execIn' } }
}

/** 运行一张图，返回 { outcome, log, runtime } */
async function runGraph(graph, { variables = {}, choices = [] } = {}) {
  const runtime = new GameRuntime({ variables: { ...variables } })
  const log = []
  let choiceCursor = 0
  const driver = {
    showDialogue: async (entry) => { log.push(`say:${entry.speaker || ''}:${entry.text}`) },
    applyEvent: async (payload) => { log.push(`event:${payload.subType}`) },
    showChoices: async (options) => {
      log.push(`choice:${options.map((option) => option.text).join('|')}`)
      const picked = choices[choiceCursor] ?? 1
      choiceCursor += 1
      return picked
    },
    delay: async () => {},
    setPersistent: (name, value) => { runtime.persistent[name] = value },
    waitInput: async () => {},
  }
  const outcome = await new SceneRunner({ graph, runtime, driver }).run()
  return { outcome, log, runtime }
}

// ---------------------------------------------------------------------------
// S-1：Choice 选项上限
// ---------------------------------------------------------------------------

/** 生成一个带 N 个选项、每个选项各自走一段台词的测试图 */
function choiceGraph(optionCount) {
  const count = Math.max(1, Number(optionCount) || 1)
  const nodes = [
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'choice', type: 'ChoiceNode', data: { optionCount } },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ]
  const connections = [edge('c0', 'start', 'execOut', 'choice')]
  for (let index = 1; index <= Math.max(count, 9); index += 1) {
    const id = `d${index}`
    nodes.push({ id, type: 'DialogueNode', data: { text: `O${index}`, voiceCount: '0' } })
    nodes.find((node) => node.id === 'choice').data[`choiceText_${index}`] = `选项${index}`
    if (index <= Math.max(count, 9)) connections.push(edge(`out${index}`, 'choice', `execOut_${index}`, id))
    connections.push(edge(`to-end${index}`, id, 'execOut', 'end'))
  }
  return makeGraph('choice-limit', nodes, connections)
}

test('S-1: 上限常量、端口表与静态端口声明都来自同一个 8', () => {
  assert.strictEqual(CHOICE_OPTION_LIMITS.max, 8)
  assert.strictEqual(CHOICE_OPTION_LIMITS.min, 1)
  assert.strictEqual(CHOICE_OPTION_LIMITS.fallback, 2)
  assert.deepStrictEqual(
    EXEC_PORT_NAMES.filter((port) => /^execOut_\d+$/.test(port)),
    Array.from({ length: 8 }, (_, index) => `execOut_${index + 1}`),
  )
  assert.ok(!EXEC_PORT_NAMES.includes('execOut_9'), '端口表不应再出现 9 号以上的分支口')
  assert.deepStrictEqual(
    expectedOutputPorts({ type: 'ChoiceNode', data: { optionCount: '8' } }),
    Array.from({ length: 8 }, (_, index) => `execOut_${index + 1}`),
  )
  assert.deepStrictEqual(
    expectedOutputPorts({ type: 'ChoiceNode', data: { optionCount: '1' } }),
    ['execOut_1'],
  )
})

test('S-1: 编辑器 ChoiceNode 复用 Core 的上限（防止再次各写一份）', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '../Visunovia.Editor/src/components/baklava-nodes/ChoiceNode.ts'),
    'utf8',
  )
  assert.match(source, /from '@core'/, 'ChoiceNode 必须从 @core 取共享常量')
  assert.match(source, /CHOICE_OPTION_LIMITS/, 'ChoiceNode 必须使用 CHOICE_OPTION_LIMITS')
  assert.doesNotMatch(
    source,
    /Math\.max\(1,\s*Math\.floor\(Number\(rawValue\)\s*\|\|\s*2\)\)/,
    '不能再保留旧的无上限解析',
  )
})

test('S-1: 8 个选项全部可执行（第 7/8 个不再被静默忽略）', async () => {
  const graph = choiceGraph(8)
  for (const picked of [7, 8]) {
    const { outcome, log } = await runGraph(graph, { choices: [picked] })
    assert.strictEqual(outcome.kind, 'terminal')
    assert.deepStrictEqual(log, [`choice:${Array.from({ length: 8 }, (_, i) => `选项${i + 1}`).join('|')}`, `say::O${picked}`], `第 ${picked} 个选项应真正执行`)
  }
})

test('S-1: 声明 9 个选项时运行时明确报错，不截断、不部分执行', async () => {
  const graph = choiceGraph(9)
  const { outcome, log } = await runGraph(graph, { choices: [9] })
  assert.strictEqual(outcome.kind, 'error')
  assert.match(String(outcome.error?.message || outcome.error), /9 个选项/)
  assert.match(String(outcome.error?.message || outcome.error), /上限 8/)
  assert.deepStrictEqual(log, [], '超限图不能先执行一部分再报错')
})

test('S-1: optionCount 0/1/2 的运行时边界明确（0 回退 2，1 只显示 1 项）', async () => {
  const zero = await runGraph(choiceGraph(0), { choices: [1] })
  assert.strictEqual(zero.log[0], 'choice:选项1|选项2', '0 视为无效值，按 fallback=2 处理')

  const one = await runGraph(choiceGraph(1), { choices: [1] })
  assert.strictEqual(one.log[0], 'choice:选项1')
  assert.strictEqual(one.log[1], 'say::O1')

  const two = await runGraph(choiceGraph(2), { choices: [2] })
  assert.strictEqual(two.log[0], 'choice:选项1|选项2')
  assert.strictEqual(two.log[1], 'say::O2')
})

test('S-1: VNS 编译接受 8 个选项、9 个选项报 too-many-options', () => {
  const eight = compileVns([
    'choice',
    ...Array.from({ length: 8 }, (_, index) => `  - 选项${index + 1}`),
    'endchoice',
    'end',
  ].join('\n'))
  assert.deepStrictEqual(errors(eight.diagnostics), [])
  assert.strictEqual(eight.graph.nodes.find((node) => node.type === 'ChoiceNode').data.optionCount, 8)

  const nine = compileVns([
    'choice',
    ...Array.from({ length: 9 }, (_, index) => `  - 选项${index + 1}`),
    'endchoice',
    'end',
  ].join('\n'))
  assert.ok(nine.diagnostics.some((item) => item.code === 'too-many-options' && item.severity === 'error'))
})

test('S-1: 反编译 8 个选项完整写出；9 个选项报 error+lossy 阻止覆盖保存', () => {
  const graph = choiceGraph(8)
  const eight = decompileSceneGraph(graph)
  assert.deepStrictEqual(eight.diagnostics, [])
  assert.strictEqual(eight.source.split('\n').filter((line) => /^\s+- /.test(line)).length, 8)

  const nine = choiceGraph(9)
  const result = decompileSceneGraph(nine)
  const error = errors(result.diagnostics).find((item) => item.code === 'too-many-options')
  assert.ok(error, `超限图反编译必须报 too-many-options：${JSON.stringify(result.diagnostics)}`)
  assert.strictEqual(error.lossy, true)
  assert.strictEqual(result.source.split('\n').filter((line) => /^\s+- /.test(line)).length, 8)
})

// ---------------------------------------------------------------------------
// S-2：未定义变量
// ---------------------------------------------------------------------------

test('S-2: 未定义变量与 null/undefined 相等，但与空串/数字不相等', () => {
  assert.strictEqual(evaluateCondition('missing == null', {}), true)
  assert.strictEqual(evaluateCondition('missing == undefined', {}), true)
  assert.strictEqual(evaluateCondition('missing == ""', {}), false)
  assert.strictEqual(evaluateCondition('missing != ""', {}), true)
  assert.strictEqual(evaluateCondition('missing < 1', {}), false)
  assert.strictEqual(evaluateCondition('missing > 0', {}), false)
  assert.strictEqual(evaluateCondition('missing <= 0', {}), false)
  assert.strictEqual(evaluateCondition('missing >= 0', {}), false)
  assert.strictEqual(evaluateCondition('missing == 0', {}), false)
})

test('S-2: 显式空串仍是空串（x == "" 为真）', () => {
  assert.strictEqual(evaluateCondition('x == ""', { x: '' }), true)
  assert.strictEqual(evaluateCondition('x != ""', { x: '' }), false)
  assert.strictEqual(evaluateCondition('x == null', { x: '' }), false)
  assert.strictEqual(evaluateCondition('x < 1', { x: 0 }), true)
})

test('S-2: compareValues 的空值分支与表达式一致', () => {
  assert.strictEqual(compareValues(undefined, '==', null), true)
  assert.strictEqual(compareValues(undefined, '==', ''), false)
  assert.strictEqual(compareValues(null, '==', ''), false)
  assert.strictEqual(compareValues(undefined, '<', 1), false)
  assert.strictEqual(compareValues(undefined, '>', 0), false)
  assert.strictEqual(compareValues('', '==', ''), true)
  // 既有语义保持：布尔参与比较时仍按布尔/0-1 语义
  assert.strictEqual(compareValues(false, '==', 0), true)
  assert.strictEqual(compareValues(false, '<', 1), true)
})

test('S-2: 运行时条件节点：缺省变量不再命中空串条件', async () => {
  const build = () => makeGraph('cond', [
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'cond', type: 'LogicNode', data: { subType: 'conditional', variable: 'route', operator: '==', compareValue: '' } },
    { id: 'yes', type: 'DialogueNode', data: { text: '是空串', voiceCount: '0' } },
    { id: 'no', type: 'DialogueNode', data: { text: '不是空串', voiceCount: '0' } },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ], [
    edge('c1', 'start', 'execOut', 'cond'),
    edge('c2', 'cond', 'execTrue', 'yes'),
    edge('c3', 'cond', 'execFalse', 'no'),
    edge('c4', 'yes', 'execOut', 'end'),
    edge('c5', 'no', 'execOut', 'end'),
  ])

  const missing = await runGraph(build())
  assert.deepStrictEqual(missing.log, ['say::不是空串'])
  const explicitEmpty = await runGraph(build(), { variables: { route: '' } })
  assert.deepStrictEqual(explicitEmpty.log, ['say::是空串'])
})

// ---------------------------------------------------------------------------
// S-3：VNS 字符串转义
// ---------------------------------------------------------------------------

test('S-3: tokenizeArgs 只在引号内还原 \\" \\\' \\\\，其他反斜杠保留', () => {
  assert.deepStrictEqual(tokenizeArgs('"他说\\"你好\\"" 后面'), ['他说"你好"', '后面'])
  assert.deepStrictEqual(tokenizeArgs("'it\\'s ok'"), ["it's ok"])
  assert.deepStrictEqual(tokenizeArgs('"a\\\\b"'), ['a\\b'])
  // Windows 路径不能因为转义处理被吃掉反斜杠
  assert.deepStrictEqual(tokenizeArgs('"Assets\\bg.png"'), ['Assets\\bg.png'])
  assert.deepStrictEqual(tokenizeArgs('Assets\\bg.png'), ['Assets\\bg.png'])
  assert.deepStrictEqual(tokenizeArgs('"C:\\Games\\save"'), ['C:\\Games\\save'])
})

test('S-3: 解析带转义的引号参数（背景路径）', () => {
  const { items, diagnostics } = parseVns('bg "Assets\\My BG\\rain.png" fade 0.5')
  assert.deepStrictEqual(diagnostics, [])
  assert.strictEqual(items[0].kind, 'background')
  assert.strictEqual(items[0].path, 'Assets\\My BG\\rain.png')
  assert.strictEqual(items[0].transition, 'fade')
})

test('S-3: 编译 → 反编译 → 编译，含引号/反斜杠的变量值逐字一致', () => {
  const source = [
    'set line = "他说\\"你好\\" 然后去了 C:\\\\Home"',
    'set empty = ""',
    'set title = "It\'s fine"',
    'end',
  ].join('\n')
  const first = compileVns(source)
  assert.deepStrictEqual(errors(first.diagnostics), [])
  const values = first.graph.nodes.filter((node) => node.type === 'LogicNode').map((node) => node.data.value)
  assert.deepStrictEqual(values, ['他说"你好" 然后去了 C:\\Home', '', "It's fine"])

  const decompiled = decompileSceneGraph(first.graph, { language: 'zh-CN' })
  assert.deepStrictEqual(decompiled.diagnostics, [])
  const second = compileVns(decompiled.source)
  assert.deepStrictEqual(errors(second.diagnostics), [])
  assert.deepStrictEqual(
    second.graph.nodes.filter((node) => node.type === 'LogicNode').map((node) => node.data.value),
    values,
  )
})

test('S-3: 条件里的含引号字符串与选项文案也能往返', () => {
  const source = [
    'set name = "say \\"hi\\""',
    'if name == "say \\"hi\\""',
    '  choice',
    '    - "Say \\"hi\\" -> now"',
    '    - It\'s fine',
    '  endchoice',
    'endif',
    'end',
  ].join('\n')
  const first = compileVns(source)
  assert.deepStrictEqual(errors(first.diagnostics), [])
  const condition = first.graph.nodes.find((node) => node.type === 'BranchNode').data.condition
  assert.strictEqual(condition, 'name == "say \\"hi\\""')

  const decompiled = decompileSceneGraph(first.graph, { language: 'zh-CN' })
  assert.deepStrictEqual(decompiled.diagnostics, [])
  const second = compileVns(decompiled.source)
  assert.deepStrictEqual(errors(second.diagnostics), [])
  const choice = second.graph.nodes.find((node) => node.type === 'ChoiceNode').data
  assert.strictEqual(choice.choiceText_1, 'Say "hi" -> now')
  assert.strictEqual(choice.choiceText_2, "It's fine")
  assert.strictEqual(
    second.graph.nodes.find((node) => node.type === 'BranchNode').data.condition,
    'name == "say \\"hi\\""',
  )
})

// ---------------------------------------------------------------------------
// S-4：反编译分支合并要跟随 JumpNode 的标签
// ---------------------------------------------------------------------------

function jumpMergeGraph() {
  // Start → 如果 flag：
  //   true  → A → jump merge
  //   false → label merge → B → end
  return makeGraph('jump-merge', [
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'branch', type: 'BranchNode', data: { condition: 'flag' } },
    { id: 'a', type: 'DialogueNode', data: { speakerSlot: 'all', text: 'A' } },
    { id: 'jump', type: 'JumpNode', data: { targetLabel: 'merge' } },
    { id: 'label', type: 'LabelNode', data: { labelName: 'merge' } },
    { id: 'b', type: 'DialogueNode', data: { speakerSlot: 'all', text: 'B' } },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ], [
    edge('c1', 'start', 'execOut', 'branch'),
    edge('c2', 'branch', 'execTrue', 'a'),
    edge('c3', 'a', 'execOut', 'jump'),
    edge('c4', 'branch', 'execFalse', 'label'),
    edge('c5', 'label', 'execOut', 'b'),
    edge('c6', 'b', 'execOut', 'end'),
  ])
}

test('S-4: 跳转分支的合并点被识别，后续剧情不再被吸进 else', () => {
  const { source, diagnostics } = decompileSceneGraph(jumpMergeGraph())
  assert.deepStrictEqual(diagnostics, [])
  const lines = source.split('\n')
  // merge 标签必须和 if 同级（在 endif 之后），不能缩进成 else 的内容
  assert.ok(lines.includes('label merge'), `缺少 merge 标签：\n${source}`)
  assert.strictEqual(lines.find((line) => line.trim() === 'label merge'), 'label merge')
  const elseIndex = lines.findIndex((line) => line.trim() === 'else')
  const endifIndex = lines.findIndex((line) => line.trim() === 'endif')
  assert.ok(endifIndex >= 0, 'if 必须收口')
  if (elseIndex >= 0) {
    const inner = lines.slice(elseIndex + 1, endifIndex).join('\n')
    assert.doesNotMatch(inner, /label merge|Narrator: B/, `后续剧情不能被吸进 else：\n${source}`)
  }
  assert.match(source, /^\s*jump merge$/m)
})

test('S-4: 跳转合并前后的运行时行为一致（真/假分支都验证）', async () => {
  const original = jumpMergeGraph()
  const { source, diagnostics } = decompileSceneGraph(original)
  assert.deepStrictEqual(diagnostics, [])
  const recompiled = compileVns(source)
  assert.deepStrictEqual(errors(recompiled.diagnostics), [])
  const graph = normalizeSceneGraph(recompiled.graph, 'jump-merge-recompiled')
  assert.deepStrictEqual(validateSceneGraph(graph), [])

  for (const flag of [true, false]) {
    const before = await runGraph(original, { variables: { flag } })
    const after = await runGraph(graph, { variables: { flag } })
    assert.deepStrictEqual(after.log, before.log, `flag=${flag} 时行为不一致\n脚本：\n${source}`)
  }
})

test('S-4: 跳转目标与另一分支在下游汇合时，后续剧情不再被吸进 else', async () => {
  // true → jump L；false → D → C；label L → A → C：C 是两条分支的汇合点
  const original = makeGraph('jump-merge-deep', [
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'branch', type: 'BranchNode', data: { condition: 'flag' } },
    { id: 'jump', type: 'JumpNode', data: { targetLabel: 'L' } },
    { id: 'd', type: 'DialogueNode', data: { speakerSlot: 'all', text: 'D' } },
    { id: 'label', type: 'LabelNode', data: { labelName: 'L' } },
    { id: 'a', type: 'DialogueNode', data: { speakerSlot: 'all', text: 'A' } },
    { id: 'c', type: 'DialogueNode', data: { speakerSlot: 'all', text: 'C' } },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ], [
    edge('c1', 'start', 'execOut', 'branch'),
    edge('c2', 'branch', 'execTrue', 'jump'),
    edge('c3', 'branch', 'execFalse', 'd'),
    edge('c4', 'd', 'execOut', 'c'),
    edge('c5', 'label', 'execOut', 'a'),
    edge('c6', 'a', 'execOut', 'c'),
    edge('c7', 'c', 'execOut', 'end'),
  ])

  const { source, diagnostics } = decompileSceneGraph(original)
  assert.deepStrictEqual(diagnostics, [])
  const lines = source.split('\n')
  const elseIndex = lines.findIndex((line) => line.trim() === 'else')
  const endifIndex = lines.findIndex((line) => line.trim() === 'endif')
  assert.ok(elseIndex >= 0 && endifIndex > elseIndex)
  assert.doesNotMatch(lines.slice(elseIndex + 1, endifIndex).join('\n'), /Narrator: C/, `后续剧情被吸进 else：\n${source}`)

  const recompiled = compileVns(source)
  assert.deepStrictEqual(errors(recompiled.diagnostics), [])
  const graph = normalizeSceneGraph(recompiled.graph, 'jump-merge-deep')
  for (const flag of [true, false]) {
    const before = await runGraph(original, { variables: { flag } })
    const after = await runGraph(graph, { variables: { flag } })
    assert.deepStrictEqual(after.log, before.log, `flag=${flag} 时行为不一致\n脚本：\n${source}`)
  }
})

// ---------------------------------------------------------------------------
// S-5：选择块内嵌套如果
// ---------------------------------------------------------------------------

test('S-5: 「选择」块里嵌「如果」不再静默孤立，而是 error 级 orphan-block', () => {
  const source = [
    'choice',
    '  - A',
    '  if flag',
    '    Narrator: inside if',
    '  endif',
    '  - B',
    'endchoice',
    'Narrator: after',
    'end',
  ].join('\n')
  const result = compileVns(source)
  const orphan = result.diagnostics.find((item) => item.code === 'orphan-block')
  assert.ok(orphan, `缺少 orphan-block 诊断：${JSON.stringify(result.diagnostics)}`)
  assert.strictEqual(orphan.severity, 'error')
  assert.strictEqual(orphan.line, 3)
  // 图仍然可生成（方便编辑器显示与定位），但 error 会阻止覆盖保存
  assert.ok(result.graph.nodes.some((node) => node.type === 'BranchNode'))
})

test('S-5: 正常的条件块不会误报 orphan-block', () => {
  const result = compileVns(['set flag = 1', 'if flag == 1', '  Narrator: ok', 'endif', 'end'].join('\n'))
  assert.deepStrictEqual(errors(result.diagnostics), [])
})

// ---------------------------------------------------------------------------
// S-6：跨场景槽位
// ---------------------------------------------------------------------------

test('S-6: 本场景没有登场记录的槽位给 warning+lossy，不阻断编辑', () => {
  const graph = makeGraph('cross-scene-slot', [
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'd', type: 'DialogueNode', data: { speakerSlot: '2', text: '跨场景沿用槽位。' } },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ], [edge('c1', 'start', 'execOut', 'd'), edge('c2', 'd', 'execOut', 'end')])

  const { source, diagnostics } = decompileSceneGraph(graph)
  const warning = diagnostics.find((item) => item.code === 'cross-scene-slot')
  assert.ok(warning, `缺少跨场景槽位诊断：${JSON.stringify(diagnostics)}`)
  assert.strictEqual(warning.severity, 'warning')
  assert.strictEqual(warning.lossy, true)
  assert.match(source, /^角色2: 跨场景沿用槽位。$/m)
  // warning 不阻断：不能有 error（否则整份剧本会被锁成只读）
  assert.deepStrictEqual(errors(diagnostics), [])

  const recompiled = compileVns(source)
  assert.deepStrictEqual(errors(recompiled.diagnostics), [])
  const dialogue = recompiled.graph.nodes.find((node) => node.type === 'DialogueNode').data
  // 记录已知损失：槽位身份变成外部角色占位名
  assert.strictEqual(dialogue.speakerSlot, '6')
  assert.strictEqual(dialogue.unmanagedCharacter, '角色2')
})

test('S-6: 本场景有登场记录时仍按槽位还原角色名，不产生 warning', () => {
  const graph = makeGraph('known-slot', [
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'show', type: 'EventNode', data: { subType: 'showCharacter', characterId: '爱丽丝' } },
    { id: 'd', type: 'DialogueNode', data: { speakerSlot: '1', text: '你好。' } },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ], [
    edge('c1', 'start', 'execOut', 'show'),
    edge('c2', 'show', 'execOut', 'd'),
    edge('c3', 'd', 'execOut', 'end'),
  ])
  const { source, diagnostics } = decompileSceneGraph(graph, { language: 'zh-CN' })
  assert.deepStrictEqual(diagnostics, [])
  assert.match(source, /^爱丽丝: 你好。$/m)
})
