// 极简 .po 解析（Player 本地化用），与编辑器语义保持一致：msgid/msgstr 块、\n \" \\ 转义
'use strict'

function unescapePo(value) {
  return String(value || '')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
}

function parsePoText(content) {
  const entries = []
  for (const block of String(content || '').split(/\r?\n\s*\r?\n/g)) {
    const entry = { msgid: '', msgstr: '' }
    let current = null
    for (const rawLine of block.split(/\r?\n/g)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const pair = line.match(/^(msgid|msgstr)\s+"(.*)"$/)
      if (pair) {
        current = pair[1]
        entry[current] += unescapePo(pair[2])
        continue
      }
      const continuation = line.match(/^"(.*)"$/)
      if (continuation && current) entry[current] += unescapePo(continuation[1])
    }
    if (entry.msgid || entry.msgstr) entries.push(entry)
  }
  return entries
}

function translationsFromPo(content) {
  const map = {}
  for (const entry of parsePoText(content)) {
    if (entry.msgid && entry.msgstr) map[entry.msgid.toLowerCase()] = entry.msgstr
  }
  return map
}

module.exports = { parsePoText, translationsFromPo }
