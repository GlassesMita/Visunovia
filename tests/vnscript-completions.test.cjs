// VNScript 补全：上下文判定 + 成员提取。纯函数，不需要 Monaco 与宿主。
const test = require('node:test')
const assert = require('node:assert')
const {
  collectVnScriptCompletions,
  extractVnScriptMembers,
  VNSCRIPT_ASSET_KINDS,
} = require('../Visunovia.Editor/src/script/vnscriptCompletions.mjs')

const SAMPLE = `
using System;
using Visunovia;

[Script("weather")]
public class Weather
{
    [SerializeField] private double _chance = 0.3;
    public string Ambience = "Assets/Audio/rain.ogg";

    public void Awake()
    {
        Debug.Log("awake");
    }

    public double Describe() => _chance;
}
`.trim()

test('在 [ 之后只给特性', () => {
  const text = '[Ran'
  const { context, items } = collectVnScriptCompletions({ text, offset: text.length })
  assert.strictEqual(context, 'attribute')
  const labels = items.map((item) => item.label)
  assert.ok(labels.includes('Range'))
  assert.ok(labels.includes('SerializeField'))
  assert.ok(!labels.includes('Awake'))
})

test('[Asset(" 里只给资产种类', () => {
  const text = '[Asset("au'
  const { context, items } = collectVnScriptCompletions({ text, offset: text.length })
  assert.strictEqual(context, 'asset')
  assert.deepStrictEqual(items.map((item) => item.label), VNSCRIPT_ASSET_KINDS)
})

test('成员声明处给类型与钩子', () => {
  const text = 'public class A\n{\n    public '
  const { context, items } = collectVnScriptCompletions({ text, offset: text.length })
  assert.strictEqual(context, 'member')
  const labels = items.map((item) => item.label)
  assert.ok(labels.includes('double'))
  assert.ok(labels.includes('Awake'))
})

test('默认上下文带自家成员与 API', () => {
  const text = 'public class A\n{\n    void X()\n    {\n        \n'
  const { context, items } = collectVnScriptCompletions({ text, offset: text.length })
  assert.strictEqual(context, 'default')
  const labels = items.map((item) => item.label)
  assert.ok(labels.includes('Debug.Log'))
  assert.ok(labels.includes('Vector2'))
})

test('从文档里抠出字段与方法', () => {
  const { fields, methods } = extractVnScriptMembers(SAMPLE)
  assert.ok(fields.includes('_chance'), fields.join(','))
  assert.ok(fields.includes('Ambience'), fields.join(','))
  assert.ok(methods.includes('Awake'), methods.join(','))
  assert.ok(methods.includes('Describe'), methods.join(','))
})

test('自家方法与字段出现在补全里', () => {
  const text = `${SAMPLE}\n\n    void Next()\n    {\n        \n`
  const { items } = collectVnScriptCompletions({ text, offset: text.length })
  const labels = items.map((item) => item.label)
  assert.ok(labels.includes('_chance'), labels.join(','))
  assert.ok(labels.includes('Describe'), labels.join(','))
})

test('脚本模板可直接编译（含 Script 特性与钩子）', () => {
  const text = '[Scr'
  const { items } = collectVnScriptCompletions({ text, offset: text.length })
  const script = items.find((item) => item.label === 'Script')
  assert.ok(script)
  assert.strictEqual(script.snippet, true)
  assert.ok(script.insertText.startsWith('Script("'))
})
