// VNScript 检查器：schema → 表单模型、补丁校验、values 合并。
// 纯函数，用构造出来的 schema 逐条验证，不依赖宿主进程。
const test = require('node:test')
const assert = require('node:assert')
const {
  buildInspectorModel,
  applyInspectorPatch,
  mergeInspectorValues,
  collectInspectorValues,
  serializeInspectorValues,
  diffInspectorValues,
  humanizeFieldName,
  matchAssetKind,
} = require('../Visunovia.Editor/src/script/vnscriptInspector.mjs')

function schema(members) {
  return { script: 'weather', type: 'Weather', members }
}

const sample = schema([
  {
    name: 'current',
    kind: 'string',
    type: 'String',
    header: '天气',
    tooltip: '当前天气 id',
    readOnly: false,
    value: 'clear',
  },
  {
    name: 'Chance',
    kind: 'number',
    type: 'Double',
    header: '天气',
    tooltip: '每帧切换天气的概率',
    readOnly: false,
    value: 0.35,
    range: { min: 0, max: 1 },
  },
  {
    name: 'Ambience',
    kind: 'asset',
    type: 'String',
    header: '资源',
    tooltip: null,
    readOnly: false,
    value: 'Assets/Audio/rain.ogg',
    asset: 'audio',
  },
  {
    name: 'Mode',
    kind: 'enum',
    type: 'WeatherMode',
    header: '资源',
    readOnly: false,
    value: 'Auto',
    options: ['Auto', 'Manual', 'Disabled'],
  },
  {
    name: 'Note',
    kind: 'string',
    type: 'String',
    header: '资源',
    readOnly: false,
    value: '',
    lines: { min: 2, max: 4 },
  },
  {
    name: 'Diagnostics',
    kind: 'string',
    type: 'String',
    header: '资源',
    readOnly: true,
    value: 'ok',
  },
])

test('按 [Header] 分组，组内保持声明顺序', () => {
  const model = buildInspectorModel(sample)
  assert.deepStrictEqual(model.groups.map((group) => group.header), ['天气', '资源'])
  assert.deepStrictEqual(model.groups[0].fields.map((field) => field.name), ['current', 'Chance'])
  assert.deepStrictEqual(
    model.groups[1].fields.map((field) => field.name),
    ['Ambience', 'Mode', 'Note', 'Diagnostics'],
  )
  assert.strictEqual(model.fields.length, 6)
})

test('控件映射：滑杆 / 文本域 / 资产 / 枚举', () => {
  const model = buildInspectorModel(sample)
  assert.strictEqual(model.byName.get('Chance').control, 'slider')
  assert.strictEqual(model.byName.get('Note').control, 'textarea')
  assert.strictEqual(model.byName.get('Ambience').control, 'asset')
  assert.strictEqual(model.byName.get('Ambience').assetKind, 'audio')
  assert.strictEqual(model.byName.get('Mode').control, 'enum')
  assert.deepStrictEqual(model.byName.get('Mode').options, ['Auto', 'Manual', 'Disabled'])
  assert.strictEqual(model.byName.get('current').control, 'text')
})

test('未知 kind 的成员被跳过，不产生半残控件', () => {
  const model = buildInspectorModel(schema([
    { name: 'Blob', kind: 'object', value: {} },
    { name: 'Ok', kind: 'bool', value: true },
  ]))
  assert.deepStrictEqual(model.fields.map((field) => field.name), ['Ok'])
})

test('字段名可读化', () => {
  assert.strictEqual(humanizeFieldName('FadeSeconds'), 'Fade Seconds')
  assert.strictEqual(humanizeFieldName('_current'), 'Current')
  assert.strictEqual(humanizeFieldName('HP'), 'HP')
  assert.strictEqual(humanizeFieldName(''), '')
})

test('资产种类按扩展名匹配，空路径允许（用于清空）', () => {
  assert.strictEqual(matchAssetKind('Assets/Audio/rain.ogg', 'audio'), true)
  assert.strictEqual(matchAssetKind('Assets/Audio/rain.png', 'audio'), false)
  assert.strictEqual(matchAssetKind('', 'audio'), true)
  assert.strictEqual(matchAssetKind('Assets/Any.xyz', 'file'), true)
})

test('数值补丁超出 [Range] 时钳制，并标记 clamped', () => {
  const model = buildInspectorModel(sample)
  const result = applyInspectorPatch(model, { Chance: 9.5 })
  assert.strictEqual(result.values.Chance, 1)
  assert.deepStrictEqual(result.applied, ['Chance'])
  assert.deepStrictEqual(result.clamped, ['Chance'])
  assert.deepStrictEqual(result.errors, [])
})

test('只读、未知、类型不符、枚举越界、资产类型不符都进 errors', () => {
  const model = buildInspectorModel(sample)
  const result = applyInspectorPatch(model, {
    Diagnostics: 'tampered',
    Missing: 1,
    Chance: 'x',
    Mode: 'Sometimes',
    Ambience: 'Assets/Audio/rain.png',
  })
  assert.deepStrictEqual(result.applied, [])
  const codes = Object.fromEntries(result.errors.map((error) => [error.name, error.code]))
  assert.strictEqual(codes.Diagnostics, 'READ_ONLY')
  assert.strictEqual(codes.Missing, 'UNKNOWN_FIELD')
  assert.strictEqual(codes.Chance, 'TYPE')
  assert.strictEqual(codes.Mode, 'ENUM_VALUE')
  assert.strictEqual(codes.Ambience, 'ASSET_KIND')
})

test('向量与颜色按对象写入，颜色通道钳制到 0..1', () => {
  const model = buildInspectorModel(schema([
    { name: 'Anchor', kind: 'vector2', value: { X: 0.5, Y: 0.5 } },
    { name: 'Tint', kind: 'color', value: { R: 1, G: 1, B: 1, A: 1 } },
  ]))
  const result = applyInspectorPatch(model, {
    Anchor: { X: 0.25, Y: 0.75 },
    Tint: { R: 1.4, G: -0.2, B: 0.5, A: 1 },
  })
  assert.deepStrictEqual(result.values.Anchor, { X: 0.25, Y: 0.75 })
  assert.deepStrictEqual(result.values.Tint, { R: 1, G: 0, B: 0.5, A: 1 })
  assert.deepStrictEqual(result.errors, [])
})

test('合并 values 文件：缺失用默认值，多余进 unknown，类型不符进 invalid', () => {
  const model = buildInspectorModel(sample)
  const merged = mergeInspectorValues(model, {
    Chance: 0.8,
    Mode: 'Manual',
    Gone: 1,
    Diagnostics: 42,
  })
  assert.strictEqual(merged.values.Chance, 0.8)
  assert.strictEqual(merged.values.Mode, 'Manual')
  assert.strictEqual(merged.values.current, 'clear')
  assert.deepStrictEqual(merged.unknown, ['Gone'])
  assert.deepStrictEqual(merged.invalid, [{ name: 'Diagnostics', code: 'TYPE' }])
})

test('序列化与 diff：只写出改动过的字段', () => {
  const model = buildInspectorModel(sample)
  const before = collectInspectorValues(model)
  const file = serializeInspectorValues(model, { ...before, Chance: 0.9 })
  assert.strictEqual(file.version, 1)
  assert.strictEqual(file.script, 'weather')
  assert.strictEqual(file.values.Chance, 0.9)

  const changed = diffInspectorValues(before, { ...before, Chance: 0.9 })
  assert.deepStrictEqual(Object.keys(changed), ['Chance'])
})
