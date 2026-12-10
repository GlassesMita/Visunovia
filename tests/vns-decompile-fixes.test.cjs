// VNS 反编译 P0/P1 修复验收：
//  - LogicNode(conditional) 按 variable/operator/compareValue 还原条件（含否则如果链）
//  - 无法表达的节点/角色控制必须是 error（ScriptEditorPanel 只用 error 阻断重编译覆盖）
const test = require('node:test')
const assert = require('node:assert')

const { decompileSceneGraph } = require('../Visunovia.Editor/src/script/vnsDecompile.mjs')
const { compileVns } = require('../Visunovia.Editor/src/script/vnsCompile.mjs')
const { compareValues, evaluateCondition, truthy } = require('../Visunovia.Core/src/index.mjs')

const errors = (diagnostics) => diagnostics.filter((item) => item.severity === 'error')
const branchConditions = (compiled) => compiled.graph.nodes
  .filter((node) => node.type === 'BranchNode')
  .map((node) => node.data.condition)

/**
 * 一张最小可编译的图：Start → LogicNode(conditional) → 真分支台词 / 假分支 End → End。
 * 条件节点真实字段是 variable/operator/compareValue（没有 condition/expression）。
 */
function conditionalGraph(data) {
  return {
    id: 'fix-conditional',
    nodes: [
      { id: 'start', type: 'StartNode', data: {} },
      { id: 'cond', type: 'LogicNode', data: { subType: 'conditional', ...data } },
      { id: 'then', type: 'DialogueNode', data: { speakerSlot: 'all', text: '条件成立' } },
      { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
    ],
    connections: [
      { from: { nodeId: 'start', port: 'execOut' }, to: { nodeId: 'cond', port: 'execIn' } },
      { from: { nodeId: 'cond', port: 'execTrue' }, to: { nodeId: 'then', port: 'execIn' } },
      { from: { nodeId: 'cond', port: 'execFalse' }, to: { nodeId: 'end', port: 'execIn' } },
      { from: { nodeId: 'then', port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } },
    ],
  }
}

function characterControlGraph(controls) {
  return {
    id: 'fix-character-control',
    nodes: [
      { id: 'start', type: 'StartNode', data: {} },
      { id: 'ctrl', type: 'CharacterControlNode', data: { characterControlsJson: JSON.stringify(controls) } },
      { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
    ],
    connections: [
      { from: { nodeId: 'start', port: 'execOut' }, to: { nodeId: 'ctrl', port: 'execIn' } },
      { from: { nodeId: 'ctrl', port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } },
    ],
  }
}

test('修复：LogicNode(conditional) 数字比较还原为 `好感 >= 3`，无 error', () => {
  const { source, diagnostics } = decompileSceneGraph(
    conditionalGraph({ variable: '好感', operator: '>=', compareValue: 3 }),
  )
  assert.deepStrictEqual(diagnostics, [])
  assert.match(source, /^if 好感 >= 3$/m)
  assert.doesNotMatch(source, /^if true$/m)

  const compiled = compileVns(source, { sceneId: 'fix-conditional' })
  assert.deepStrictEqual(errors(compiled.diagnostics), [])
  assert.strictEqual(branchConditions(compiled)[0], '好感 >= 3')
})

test('修复：字符串比较生成 `route == "left"`，compileVns 后 BranchNode 条件等价', () => {
  const { source, diagnostics } = decompileSceneGraph(
    conditionalGraph({ variable: 'route', operator: '==', compareValue: 'left' }),
  )
  assert.deepStrictEqual(diagnostics, [])
  assert.match(source, /^if route == "left"$/m)

  const compiled = compileVns(source, { sceneId: 'fix-conditional' })
  assert.deepStrictEqual(errors(compiled.diagnostics), [])
  const condition = branchConditions(compiled)[0]
  assert.strictEqual(condition, 'route == "left"')
  // 与 LogicNode(conditional) 的运行时求值走的是同一个 compareValues：两边都成立/都不成立
  for (const value of ['left', 'right', '', 0, '0']) {
    assert.strictEqual(
      truthy(evaluateCondition(condition, { route: value })),
      compareValues(value, '==', 'left'),
      `route=${JSON.stringify(value)} 时条件语义不一致`,
    )
  }
})

test('修复：显式 condition/expression 优先，字段不再被忽略', () => {
  const explicit = decompileSceneGraph(
    conditionalGraph({ condition: 'hasKey', variable: 'ignored', operator: '>=', compareValue: 3 }),
  )
  assert.deepStrictEqual(explicit.diagnostics, [])
  assert.match(explicit.source, /^if hasKey$/m)

  const expression = decompileSceneGraph(
    conditionalGraph({ expression: 'flag == true', variable: '', operator: '~~', compareValue: null }),
  )
  assert.deepStrictEqual(expression.diagnostics, [])
  assert.match(expression.source, /^if flag == true$/m)
})

test('修复：变量名为空/运算符未知/缺 compareValue/换行值都报 error，且不写 `if true`', () => {
  const cases = [
    { variable: '', operator: '==', compareValue: 3, code: 'conditional-missing-field' },
    { variable: '好感', operator: '~~', compareValue: 3, code: 'conditional-unsupported-operator' },
    { variable: '好感', operator: 'contains', compareValue: '好', code: 'conditional-unsupported-operator' },
    { variable: '好感', operator: '>=', code: 'conditional-missing-field' },
    { variable: '好感', operator: '==', compareValue: '第一行\n第二行', code: 'conditional-bad-value' },
    { variable: 'bad name', operator: '==', compareValue: 1, code: 'conditional-bad-variable' },
    { variable: 'true', operator: '==', compareValue: 1, code: 'conditional-bad-variable' },
  ]
  for (const { code, ...data } of cases) {
    const { source, diagnostics } = decompileSceneGraph(conditionalGraph(data))
    const error = errors(diagnostics).find((item) => item.code === code)
    assert.ok(error, `${JSON.stringify(data)} 应报 ${code}：${JSON.stringify(diagnostics)}`)
    assert.strictEqual(error.lossy, true)
    assert.doesNotMatch(source, /^if true$/m, `不能静默生成 true：\n${source}`)
    // 占位条件仍能解析，避免预览编辑器整份报语法错
    assert.match(source, /^if false$/m)
    assert.deepStrictEqual(errors(compileVns(source).diagnostics), [])
  }
})

test('修复：显式空串比较合法（`== ""`），只有字段缺失才是 error', () => {
  const { source, diagnostics } = decompileSceneGraph(
    conditionalGraph({ variable: 'name', operator: '==', compareValue: '' }),
  )
  assert.deepStrictEqual(diagnostics, [])
  assert.match(source, /^if name == ""$/m)
  const compiled = compileVns(source)
  assert.deepStrictEqual(errors(compiled.diagnostics), [])
  assert.strictEqual(branchConditions(compiled)[0], 'name == ""')
})

test('修复：字符串值里的反斜杠按 VNS 求值器规则还原，编译后仍是同一个值', () => {
  const compareValue = 'C:\\temp\\file'
  const { source, diagnostics } = decompileSceneGraph(
    conditionalGraph({ variable: 'path', operator: '==', compareValue }),
  )
  assert.deepStrictEqual(diagnostics, [])
  const compiled = compileVns(source)
  assert.deepStrictEqual(errors(compiled.diagnostics), [])
  const condition = branchConditions(compiled)[0]
  assert.strictEqual(truthy(evaluateCondition(condition, { path: compareValue })), true)
  assert.strictEqual(truthy(evaluateCondition(condition, { path: 'C:\\other' })), false)
})

test('修复：多个 LogicNode(conditional) 串联的「否则如果」链', () => {
  const graph = {
    id: 'fix-chain',
    nodes: [
      { id: 'start', type: 'StartNode', data: {} },
      { id: 'c1', type: 'LogicNode', data: { subType: 'conditional', variable: 'a', operator: '>=', compareValue: 3 } },
      { id: 'c2', type: 'LogicNode', data: { subType: 'conditional', variable: 'route', operator: '==', compareValue: 'left' } },
      { id: 'd1', type: 'DialogueNode', data: { speakerSlot: 'all', text: 'A' } },
      { id: 'd2', type: 'DialogueNode', data: { speakerSlot: 'all', text: 'B' } },
      { id: 'd3', type: 'DialogueNode', data: { speakerSlot: 'all', text: 'C' } },
      { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
    ],
    connections: [
      { from: { nodeId: 'start', port: 'execOut' }, to: { nodeId: 'c1', port: 'execIn' } },
      { from: { nodeId: 'c1', port: 'execTrue' }, to: { nodeId: 'd1', port: 'execIn' } },
      { from: { nodeId: 'c1', port: 'execFalse' }, to: { nodeId: 'c2', port: 'execIn' } },
      { from: { nodeId: 'c2', port: 'execTrue' }, to: { nodeId: 'd2', port: 'execIn' } },
      { from: { nodeId: 'c2', port: 'execFalse' }, to: { nodeId: 'd3', port: 'execIn' } },
      { from: { nodeId: 'd1', port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } },
      { from: { nodeId: 'd2', port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } },
      { from: { nodeId: 'd3', port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } },
    ],
  }
  const { source, diagnostics } = decompileSceneGraph(graph)
  assert.deepStrictEqual(diagnostics, [])
  assert.deepStrictEqual(
    source.trim().split('\n').filter((line) => /^(if|elif|else|endif)\b/.test(line.trim())).map((line) => line.trim()),
    ['if a >= 3', 'elif route == "left"', 'else', 'endif'],
  )

  const compiled = compileVns(source)
  assert.deepStrictEqual(errors(compiled.diagnostics), [])
  assert.deepStrictEqual(branchConditions(compiled), ['a >= 3', 'route == "left"'])
  assert.strictEqual(truthy(evaluateCondition(branchConditions(compiled)[0], { a: 3 })), true)
  assert.strictEqual(truthy(evaluateCondition(branchConditions(compiled)[1], { route: 'left' })), true)
})

test('修复：BranchNode 空条件写 false（运行时语义）而不是 true', () => {
  const graph = {
    id: 'fix-empty-branch',
    nodes: [
      { id: 'start', type: 'StartNode', data: {} },
      { id: 'branch', type: 'BranchNode', data: { condition: '' } },
      { id: 'then', type: 'DialogueNode', data: { speakerSlot: 'all', text: '真分支' } },
      { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
    ],
    connections: [
      { from: { nodeId: 'start', port: 'execOut' }, to: { nodeId: 'branch', port: 'execIn' } },
      { from: { nodeId: 'branch', port: 'execTrue' }, to: { nodeId: 'then', port: 'execIn' } },
      { from: { nodeId: 'branch', port: 'execFalse' }, to: { nodeId: 'end', port: 'execIn' } },
      { from: { nodeId: 'then', port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } },
    ],
  }
  const { source, diagnostics } = decompileSceneGraph(graph)
  assert.deepStrictEqual(errors(diagnostics), [])
  assert.deepStrictEqual(diagnostics.map((item) => item.code), ['empty-condition'])
  assert.match(source, /^if false$/m)
  assert.doesNotMatch(source, /^if true$/m)
})

test('修复：CharacterControlNode 的 expression 模式不再退化成「立绘」', () => {
  const graph = characterControlGraph([
    { slot: '1', action: 'expression', character: '绫濑', expression: '微笑', expressionPreset: 'smile' },
  ])

  const chinese = decompileSceneGraph(graph, { language: 'zh-CN' })
  const chineseErrors = errors(chinese.diagnostics)
  assert.strictEqual(chineseErrors.length, 1)
  assert.strictEqual(chineseErrors[0].code, 'unsupported-character-control')
  assert.strictEqual(chineseErrors[0].lossy, true)
  assert.doesNotMatch(chinese.source, /立绘/, 'expression 不能输出「立绘 显示」')

  const english = decompileSceneGraph(graph)
  assert.deepStrictEqual(errors(english.diagnostics).map((item) => item.code), ['unsupported-character-control'])
  assert.doesNotMatch(english.source, /^show /m, 'expression 不能输出 show 指令')
})

test('修复：CharacterControlNode 的移动/更新等动作报 error，不偷偷变成显示', () => {
  for (const action of ['move', 'update', 'exitLeft', 'rotate180', 'shakeFallExit', 'unknown-action']) {
    const { source, diagnostics } = decompileSceneGraph(
      characterControlGraph([{ slot: '1', action, character: '绫濑', position: 'center' }]),
    )
    const error = errors(diagnostics).find((item) => item.code === 'unsupported-character-control')
    assert.ok(error, `${action} 应报 unsupported-character-control：${JSON.stringify(diagnostics)}`)
    assert.strictEqual(error.lossy, true)
    assert.doesNotMatch(source, /^show /m)
  }
})

test('修复：CharacterControlNode 的 show/hide 仍正常还原', () => {
  const { source, diagnostics } = decompileSceneGraph(characterControlGraph([
    { slot: '1', action: 'show', character: '绫濑', position: 'center', animation: 'fade', duration: 0.3 },
    { slot: '1', action: 'hide', character: '绫濑' },
  ]))
  assert.deepStrictEqual(diagnostics, [])
  assert.match(source, /^show 绫濑 center fade 300$/m)
  assert.match(source, /^hide 绫濑$/m)
})

test('修复：无法表达的事件/逻辑子类型同样是 error', () => {
  for (const node of [
    { id: 'evt', type: 'EventNode', data: { subType: 'playHologram' } },
    { id: 'logic', type: 'LogicNode', data: { subType: 'teleport' } },
  ]) {
    const graph = {
      id: 'fix-unsupported-subtype',
      nodes: [
        { id: 'start', type: 'StartNode', data: {} },
        node,
        { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
      ],
      connections: [
        { from: { nodeId: 'start', port: 'execOut' }, to: { nodeId: node.id, port: 'execIn' } },
        { from: { nodeId: node.id, port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } },
      ],
    }
    const { source, diagnostics } = decompileSceneGraph(graph)
    const error = errors(diagnostics).find((item) => item.code === 'unsupported-subtype')
    assert.ok(error, `${node.type}(${node.data.subType}) 应报 unsupported-subtype：${JSON.stringify(diagnostics)}`)
    assert.strictEqual(error.lossy, true)
    assert.match(source, /^# 无法表达的(事件|逻辑)：/m)
  }
})

test('修复：未知节点是 error + lossy（阻止保存时重编译覆盖整图）', () => {
  const graph = {
    id: 'fix-unsupported',
    nodes: [
      { id: 'start', type: 'StartNode', data: {} },
      { id: 'rand', type: 'RandomNode', data: {} },
      { id: 'say', type: 'DialogueNode', data: { speakerSlot: 'all', text: '之后。' } },
      { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
    ],
    connections: [
      { from: { nodeId: 'start', port: 'execOut' }, to: { nodeId: 'rand', port: 'execIn' } },
      { from: { nodeId: 'rand', port: 'execOut' }, to: { nodeId: 'say', port: 'execIn' } },
      { from: { nodeId: 'say', port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } },
    ],
  }
  const { source, diagnostics } = decompileSceneGraph(graph)
  const error = errors(diagnostics).find((item) => item.code === 'unsupported-node')
  assert.ok(error, `未知节点必须报 error：${JSON.stringify(diagnostics)}`)
  assert.strictEqual(error.lossy, true)
  assert.match(source, /^# 无法表达的节点：RandomNode \(rand\)$/m)
  // 后续剧情仍保留，error 只负责阻断「覆盖保存」
  assert.match(source, /^Narrator: 之后。$/m)
})
