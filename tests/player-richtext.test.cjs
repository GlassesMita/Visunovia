// 对白富文本渲染器（播放器侧）回归测试。
// 标记语义必须与编辑器 `Visunovia.Editor/src/utils/dialogueMarkdown.ts` 一致，
// 否则「编辑器预览好看、游戏里一堆裸标记」。
const test = require('node:test')
const assert = require('node:assert')

let rich
test.before(async () => {
  rich = await import('../Visunovia.Player/src/utils/richText.mjs')
})

test('富文本: 五种内联标记', async () => {
  const { renderRichText } = await import('../Visunovia.Player/src/utils/richText.mjs')
  assert.equal(renderRichText('**粗**').html, '<strong>粗</strong>')
  assert.equal(renderRichText('*斜*').html, '<em>斜</em>')
  assert.equal(renderRichText('==标记==').html, '<mark>标记</mark>')
  assert.equal(renderRichText('++下划线++').html, '<u>下划线</u>')
  assert.equal(renderRichText('~~删除~~').html, '<del>删除</del>')
})

test('富文本: 双字符标记优先于单字符（** 不被当成两次 *）', async () => {
  const { renderRichText } = await import('../Visunovia.Player/src/utils/richText.mjs')
  assert.equal(renderRichText('**粗**').html, '<strong>粗</strong>')
  assert.equal(renderRichText('*斜*').html, '<em>斜</em>')
  // 未闭合不吞字
  assert.equal(renderRichText('2 * 3 = 6').html, '2 * 3 = 6')
})

test('富文本: 注音 ([Ann|正文|注音]) 生成 <ruby>', async () => {
  const { renderRichText } = await import('../Visunovia.Player/src/utils/richText.mjs')
  assert.equal(
    renderRichText('[Ann|汉字|かんじ]').html,
    '<ruby>汉字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>',
  )
  // 注音里再嵌标记
  assert.equal(
    renderRichText('[Ann|**重要**|じゅうよう]').html,
    '<ruby><strong>重要</strong><rp>(</rp><rt>じゅうよう</rt><rp>)</rp></ruby>',
  )
  // 缺分隔符 → 原样输出（不能吞内容）
  assert.equal(renderRichText('[Ann|没有注音]').html, '[Ann|没有注音]')
})

test('富文本: 隐藏文字 ([Inside|隐藏|提示]) 带 title 且转义', async () => {
  const { renderRichText } = await import('../Visunovia.Player/src/utils/richText.mjs')
  assert.equal(
    renderRichText('[Inside|秘密|剧透]').html,
    '<span class="dialog-inside" title="剧透">秘密</span>',
  )
  // 无提示时用默认文案
  assert.equal(
    renderRichText('[Inside|秘密]').html,
    '<span class="dialog-inside" title="你知道的太多了">秘密</span>',
  )
  // 提示里的引号必须转义，不能打破属性
  const quoted = renderRichText('[Inside|秘密|他说"走"]').html
  assert.ok(quoted.includes('title="他说&quot;走&quot;"'), quoted)
})

test('富文本: HTML 一律转义（包内容不可注入标签）', async () => {
  const { renderRichText } = await import('../Visunovia.Player/src/utils/richText.mjs')
  assert.equal(renderRichText('<img src=x onerror=alert(1)>').html, '&lt;img src=x onerror=alert(1)&gt;')
  assert.equal(renderRichText('<script>alert(1)</script>').html, '&lt;script&gt;alert(1)&lt;/script&gt;')
  // 只有我们自己生成的标签出现在输出里
  const html = renderRichText('[Ann|<b>x</b>|y]').html
  assert.ok(!/<b>/.test(html), html)
})

test('富文本: 换行（\\n 转义与真实换行）都变成 <br />', async () => {
  const { renderRichText } = await import('../Visunovia.Player/src/utils/richText.mjs')
  assert.equal(renderRichText('第一行\\n第二行').html, '第一行<br />第二行')
  assert.equal(renderRichText('第一行\n第二行').html, '第一行<br />第二行')
})

test('富文本: 打字机按可见字符截断，标记字符不占位', async () => {
  const { renderRichText, countVisibleChars } = await import('../Visunovia.Player/src/utils/richText.mjs')
  // 「**abcd**」可见 4 个字符
  assert.equal(countVisibleChars('**abcd**'), 4)
  assert.equal(renderRichText('**abcd**', 2).html, '<strong>ab</strong>')
  assert.equal(renderRichText('**abcd**', 4).html, '<strong>abcd</strong>')
  // 截断时闭合标签仍在，不会出现半个标签
  const partial = renderRichText('[Ann|汉字|かんじ]', 1).html
  assert.equal(partial, '<ruby>汉<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>')
  // 0 个可见字符时注音不单独冒出
  assert.equal(renderRichText('[Ann|汉字|かんじ]', 0).html, '')
})

test('富文本: 多段混排（真实台词形态）', async () => {
  const { renderRichText } = await import('../Visunovia.Player/src/utils/richText.mjs')
  const html = renderRichText('她说：[Ann|月|つき]が**きれい**ですね。\\n[Inside|其实我骗了你|第二章揭示]')
  assert.equal(
    html.html,
    '她说：<ruby>月<rp>(</rp><rt>つき</rt><rp>)</rp></ruby>が<strong>きれい</strong>ですね。<br />' +
      '<span class="dialog-inside" title="第二章揭示">其实我骗了你</span>',
  )
})

test('富文本: toPlainText 去掉标记（历史检索用）', async () => {
  const { toPlainText } = await import('../Visunovia.Player/src/utils/richText.mjs')
  assert.equal(toPlainText('**粗** 与 [Ann|月|つき]'), '粗 与 月')
  assert.equal(toPlainText('a<b & c'), 'a<b & c')
})
