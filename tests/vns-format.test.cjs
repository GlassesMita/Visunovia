const { test } = require('node:test')
const assert = require('node:assert/strict')

test('VNS format aligns blocks, preserving script contents and line endings', async () => {
  const { formatVns } = await import('../Visunovia.Editor/src/script/vnsFormat.mjs')
  const { parseVns } = await import('../Visunovia.Editor/src/script/vnsLanguage.mjs')
  const lines = [
    '\uFEFF  #lang zh-CN',
    '# Opening',
    '\t如果 好感 >= 3',
    '选择 限时 8',
    '# @vns {"textKey":"greeting"}  ',
    '    - "好  久不见" 当 好感 >= 4 -> 打招呼',
    '\t结束选择',
    ' 否则如果 好感 >= 2',
    '# @vns {"voices":["speech.ogg"]}',
    '旁白：保留  正文空格  ',
    '   否则',
    '如果 好感 = 0',
    '    # Comment  ',
    '    旁白: 你好。',
    '  结束如果',
    '\t结束如果',
    '标记 打招呼',
    '',
  ]
  const original = lines.join('\r\n')
  const formatted = formatVns(original)
  assert.deepEqual(formatted.split('\r\n'), [
    '\uFEFF#lang zh-CN',
    '# Opening',
    '如果 好感 >= 3',
    '  选择 限时 8',
    '    # @vns {"textKey":"greeting"}  ',
    '    - "好  久不见" 当 好感 >= 4 -> 打招呼',
    '  结束选择',
    '否则如果 好感 >= 2',
    '  # @vns {"voices":["speech.ogg"]}',
    '  旁白：保留  正文空格  ',
    '否则',
    '  如果 好感 = 0',
    '    # Comment  ',
    '    旁白: 你好。',
    '  结束如果',
    '结束如果',
    '标记 打招呼',
    '',
  ])
  assert.deepEqual(parseVns(formatted), parseVns(original))
  assert.equal(formatVns(formatted), formatted)
})

test('VNS format declines unterminated or invalid structures', async () => {
  const { formatVns } = await import('../Visunovia.Editor/src/script/vnsFormat.mjs')
  assert.equal(formatVns('  if x\nNarrator: 未结束'), null)
  assert.equal(formatVns('  else\n  endif'), null)
  assert.equal(formatVns('choice\n  - 继续\nif x\nendchoice\nendif'), null)
  assert.equal(formatVns('# @vns {"voices":42}\nNarrator: 文本'), null)
  assert.equal(formatVns('如果 x\n主角：你好\n结束如果'), null)
})

test('VNS format defaults to English syntax', async () => {
  const { formatVns } = await import('../Visunovia.Editor/src/script/vnsFormat.mjs')
  assert.equal(formatVns('  if x\n主角：你好\n   endif'), 'if x\n  主角：你好\nendif')
})
