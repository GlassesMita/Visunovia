// 变量/条件语义修复的回归测试：
//   CORE-SET-1  set 把 "0" / "false" 存成字符串，导致 `如果 flag` 误走真分支
//   CORE-CMP-1  布尔参与比较时退化为字符串，且 `not` 关键字错误地绑定到一元运算
const test = require('node:test')
const assert = require('node:assert')

const {
  applyVariableOperation,
  compareValues,
  evaluateCondition,
  truthy,
  GameRuntime,
  SceneRunner,
  normalizeSceneGraph,
} = require('../Visunovia.Core/src/index.mjs')

// ---------------------------------------------------------------------------
// CORE-SET-1：set 的值归一
// ---------------------------------------------------------------------------

test('CORE-SET-1: set 的 "0" 归一为 number 0，truthy 为假', () => {
  const value = applyVariableOperation(undefined, 'set', '0')
  assert.strictEqual(value, 0)
  assert.strictEqual(typeof value, 'number')
  assert.strictEqual(truthy(value), false)
  // 已有旧值时 set 也必须是覆盖，而不是参与数值运算
  assert.strictEqual(applyVariableOperation(99, 'set', '0'), 0)
})

test('CORE-SET-1: 布尔/数字字面量与普通字符串的归一', () => {
  assert.strictEqual(applyVariableOperation(undefined, 'set', 'false'), false)
  assert.strictEqual(applyVariableOperation(undefined, 'set', 'true'), true)
  assert.strictEqual(truthy(applyVariableOperation(undefined, 'set', 'false')), false)
  assert.strictEqual(applyVariableOperation(undefined, 'set', 'abc'), 'abc')
  assert.strictEqual(applyVariableOperation(undefined, 'set', '1.5'), 1.5)
  assert.strictEqual(applyVariableOperation(undefined, 'set', '-2'), -2)
  assert.strictEqual(applyVariableOperation(undefined, 'set', 'null'), null)
  assert.strictEqual(applyVariableOperation(undefined, 'set', 'undefined'), null)
  assert.strictEqual(applyVariableOperation(undefined, 'set', ''), '')
  // 非字符串原始类型保持原样
  assert.strictEqual(applyVariableOperation(undefined, 'set', false), false)
  assert.strictEqual(applyVariableOperation(undefined, 'set', true), true)
  assert.strictEqual(applyVariableOperation(undefined, 'set', 0), 0)
  assert.strictEqual(applyVariableOperation(undefined, 'set', 1.5), 1.5)
  assert.strictEqual(applyVariableOperation(undefined, 'set', null), null)
  // 有意义的空格/大小写不能被 trim 掉
  assert.strictEqual(applyVariableOperation(undefined, 'set', ' 绫濑 '), ' 绫濑 ')
  // 前后空白不影响数字/布尔的识别
  assert.strictEqual(applyVariableOperation(undefined, 'set', ' 42 '), 42)
  assert.strictEqual(applyVariableOperation(undefined, 'set', ' false '), false)
  // 调用方（LogicNode setVariable）把缺失值兜底成 ''，这里保持一致
  assert.strictEqual(applyVariableOperation(undefined, 'set', undefined), '')
})

test('CORE-SET-1: add/subtract 保持既有数值语义', () => {
  assert.strictEqual(applyVariableOperation(2, 'add', '3'), 5)
  assert.strictEqual(applyVariableOperation('2', 'add', 3), 5)
  assert.strictEqual(applyVariableOperation(2, 'subtract', '3'), -1)
  assert.strictEqual(applyVariableOperation(true, 'add', '1'), 2)
  // 既有的「非数字按 0」语义不变（本次只修 set）
  assert.strictEqual(applyVariableOperation('abc', 'add', 'xyz'), 0)
})

test('CORE-SET-1: 场景里 set "0" 后，BranchNode 的条件走假分支', async () => {
  const nodes = [
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'set', type: 'LogicNode', data: { subType: 'setVariable', varName: 'flag', value: '0', operation: 'set' } },
    { id: 'br', type: 'BranchNode', data: { condition: 'flag' } },
    { id: 'yes', type: 'DialogueNode', data: { text: '真分支', voiceCount: '0' } },
    { id: 'no', type: 'DialogueNode', data: { text: '假分支', voiceCount: '0' } },
    { id: 'ed', type: 'EndNode', data: {} },
  ]
  const connections = [
    { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'set', port: 'execIn' } },
    { id: 'c2', from: { nodeId: 'set', port: 'execOut' }, to: { nodeId: 'br', port: 'execIn' } },
    { id: 'c3', from: { nodeId: 'br', port: 'execTrue' }, to: { nodeId: 'yes', port: 'execIn' } },
    { id: 'c4', from: { nodeId: 'br', port: 'execFalse' }, to: { nodeId: 'no', port: 'execIn' } },
    { id: 'c5', from: { nodeId: 'yes', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
    { id: 'c6', from: { nodeId: 'no', port: 'execOut' }, to: { nodeId: 'ed', port: 'execIn' } },
  ]
  const graph = normalizeSceneGraph({ id: 'set-zero', nodes, connections }, 'set-zero')
  const runtime = new GameRuntime()
  const spoken = []
  await new SceneRunner({ graph, runtime, driver: { showDialogue: async (entry) => { spoken.push(entry.text) } } }).run()

  assert.deepStrictEqual(spoken, ['假分支'])
  assert.strictEqual(runtime.variables.flag, 0)
})

// ---------------------------------------------------------------------------
// CORE-CMP-1：布尔比较
// ---------------------------------------------------------------------------

test('CORE-CMP-1: 布尔与 0/1 的关系比较按数值语义', () => {
  assert.strictEqual(compareValues(false, '>', 0), false)
  assert.strictEqual(compareValues(true, '>', 0), true)
  assert.strictEqual(compareValues(false, '>=', 0), true)
  assert.strictEqual(compareValues(false, '<', 1), true)
  assert.strictEqual(compareValues(true, '>=', 1), true)
})

test('CORE-CMP-1: 布尔相等按布尔语义，且 "true"/"false"/0/1 都识别', () => {
  assert.strictEqual(compareValues(false, '==', 0), true)
  assert.strictEqual(compareValues(false, '==', 'false'), true)
  assert.strictEqual(compareValues(true, '==', 'true'), true)
  assert.strictEqual(compareValues(true, '==', 1), true)
  assert.strictEqual(compareValues(false, '!=', 0), false)
  assert.strictEqual(compareValues(true, '!=', 'false'), true)
  // 非空字符串按「真」处理
  assert.strictEqual(compareValues(true, '==', 'yes'), true)
  assert.strictEqual(compareValues(false, '==', ''), true)
})

test('CORE-CMP-1: 非布尔值仍保持既有数字/字符串比较行为', () => {
  assert.strictEqual(compareValues(2, '>=', 1), true)
  assert.strictEqual(compareValues('chapter-1', '==', 'chapter-1'), true)
  assert.strictEqual(compareValues('chapter-1', '!=', 'chapter-2'), true)
  assert.strictEqual(compareValues(null, '==', null), true)
  assert.strictEqual(compareValues('0', '==', 0), true)
  assert.strictEqual(compareValues('abc', 'contains', 'b'), true)
  assert.strictEqual(compareValues('abc', 'startsWith', 'ab'), true)
  assert.strictEqual(compareValues('   ', 'isEmpty', ''), true)
  assert.throws(() => compareValues(1, 'bogus', 2), /未知比较运算符/)
})

// ---------------------------------------------------------------------------
// CORE-CMP-1：not 优先级
// ---------------------------------------------------------------------------

test('CORE-CMP-1: `not` 是低于比较的低优先级关键字', () => {
  assert.strictEqual(evaluateCondition('not 信任 >= 3', { 信任: 5 }), false)
  assert.strictEqual(evaluateCondition('not 信任 >= 3', { 信任: 1 }), true)
  assert.strictEqual(evaluateCondition('not (trust >= 3)', { trust: 5 }), false)
  assert.strictEqual(evaluateCondition('not trust >= 3 or trust >= 1', { trust: 5 }), true)
})

test('CORE-CMP-1: `!flag` 与 `not flag` 对布尔值语义一致', () => {
  assert.strictEqual(evaluateCondition('!flag', { flag: true }), false)
  assert.strictEqual(evaluateCondition('!flag', { flag: false }), true)
  assert.strictEqual(evaluateCondition('not flag', { flag: true }), false)
  assert.strictEqual(evaluateCondition('not flag', { flag: false }), true)
  assert.strictEqual(evaluateCondition('not not flag', { flag: true }), true)
  assert.strictEqual(evaluateCondition('not flag and flag', { flag: true }), false)
  assert.strictEqual(evaluateCondition('!flag or flag', { flag: true }), true)
})

test('CORE-CMP-1: 表达式里的布尔变量不再退化成字符串比较', () => {
  assert.strictEqual(evaluateCondition('flag == false', { flag: false }), true)
  assert.strictEqual(evaluateCondition('flag == "false"', { flag: false }), true)
  assert.strictEqual(evaluateCondition('flag > 0', { flag: false }), false)
  // 现有条件语义不回归
  assert.strictEqual(evaluateCondition('trust >= 1', { trust: 2 }), true)
  assert.strictEqual(evaluateCondition('missing == null', {}), true)
  assert.strictEqual(evaluateCondition('route == "chapter-1"', { route: 'chapter-1' }), true)
  assert.throws(() => evaluateCondition('trust ;= 1', { trust: 2 }))
})
