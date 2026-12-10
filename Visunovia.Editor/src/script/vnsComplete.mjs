/**
 * VNS 补全逻辑 — 只算「光标处该补什么」，与 Monaco 解耦，便于单测。
 *
 * 补全分两类：
 *  1. 上下文型：命令名、角色、标记、变量、资源路径、位置/转场词、表情。
 *  2. 片段型：整条命令模板（`选择 ... 结束选择` 这种成对结构）。
 */

import { getVnsLanguage, VNS_KEYWORDS, lookupKeyword, tokenizeArgs } from './vnsLanguage.mjs'

const POSITION_WORDS = [
  { en: 'left', zh: '左', detail: '立绘位置：左侧' },
  { en: 'center', zh: '中', detail: '立绘位置：居中' },
  { en: 'right', zh: '右', detail: '立绘位置：右侧' },
]

const TRANSITION_WORDS = [
  { en: 'instant', zh: '瞬切', detail: '无过渡，立即切换' },
  { en: 'fade', zh: '淡入', detail: '淡入过渡' },
  { en: 'slide', zh: '滑动', detail: '滑动过渡（立绘用）' },
  { en: 'zoom', zh: '缩放', detail: '缩放过渡（立绘用）' },
]

const LOOP_WORDS = [
  { en: 'loop', zh: '循环', detail: '循环播放' },
  { en: 'once', zh: '单次', detail: '播放一次' },
]

const ENGLISH_ARGUMENTS = {
  background: '<image> [instant|fade|slide] [seconds]',
  bgm: '<audio> [loop|once] [volume 0–1]',
  stopBgm: '[fadeSeconds]',
  sfx: '<audio> [volume 0–1]',
  voice: '<audio>',
  showCharacter: '<character> [left|center|right] [instant|fade|slide|zoom] [milliseconds]',
  hideCharacter: '<character>',
  shake: '[seconds]',
  fadeOut: '[seconds] [color]',
  fadeIn: '[seconds]',
  movie: '<video> [loop|once]',
  setVariable: '<name> = <value>',
  setPersistent: '<name> = <value>',
  wait: '<seconds>',
  if: '<condition>',
  elif: '<condition>',
  choice: '[timeout seconds] [default index] [hideunavailable]',
  label: '<name>',
  jump: '<label>',
  call: '<label>',
  jumpScene: '<sceneId>',
}

export function describeVnsKeyword(keyword, language) {
  if (language === 'zh-CN') return { name: keyword.name, usage: keyword.usage }
  const name = keyword.aliases[0]
  const args = ENGLISH_ARGUMENTS[keyword.kind]
  return { name, usage: args ? `${name} ${args}` : name }
}

/** 参数位 → 需要哪类符号 */
const ARGUMENT_KINDS = {
  background: ['asset:backgrounds', 'transition', 'number'],
  movie: ['asset:backgrounds', 'loop'],
  bgm: ['asset:bgm', 'loop', 'number'],
  sfx: ['asset:sfx', 'number'],
  voice: ['asset:voices'],
  showCharacter: ['character', 'position', 'transition', 'number'],
  hideCharacter: ['character'],
  setVariable: ['variable', 'operator', 'value'],
  setPersistent: ['variable', 'operator', 'value'],
  label: [],
  jump: ['label'],
  call: ['label'],
  'if': ['variable'],
  'elif': ['variable'],
  wait: ['number'],
  shake: ['number'],
  fadeOut: ['number', 'color'],
  fadeIn: ['number'],
  stopBgm: ['number'],
  jumpScene: ['scene'],
}

const CHINESE_SNIPPETS = [
  {
    label: '选择块',
    detail: '一组带跳转的选项',
    insertText: '选择 限时 10 默认 1\n  - 选项一 -> 标记A\n  - 选项二 -> 标记B\n结束选择',
  },
  {
    label: '条件块',
    detail: '如果 / 否则 / 结束如果',
    insertText: '如果 好感 >= 3\n  \n否则\n  \n结束如果',
  },
  {
    label: '立绘出场',
    detail: '显示角色并说第一句话',
    insertText: '立绘 角色名 中 淡入 300\n角色名(微笑): ',
  },
]

const ENGLISH_SNIPPETS = [
  {
    label: 'choice block',
    detail: '一组带跳转的选项',
    insertText: 'choice timeout 10 default 1\n  - Option A -> labelA\n  - Option B -> labelB\nendchoice',
  },
  {
    label: 'if block',
    detail: 'if / else / endif',
    insertText: 'if affinity >= 3\n  \nelse\n  \nendif',
  },
  {
    label: 'show character',
    detail: '显示角色并说第一句话',
    insertText: 'show Character center fade 300\nCharacter(smile): ',
  },
]

/** 多语句块片段：整段插入，省掉手写配对 */
export function getVnsSnippets(language) {
  return language === 'zh-CN' ? CHINESE_SNIPPETS : ENGLISH_SNIPPETS
}

function lineStart(text, offset) {
  return offset > 0 ? text.lastIndexOf('\n', offset - 1) + 1 : 0
}

function currentLine(text, offset) {
  const start = lineStart(text, offset)
  const end = text.indexOf('\n', offset)
  return { start, end: end < 0 ? text.length : end, text: text.slice(start, end < 0 ? text.length : end), offsetInLine: offset - start }
}

/**
 * 判断光标处应该补什么。
 * @param {string} text 全文
 * @param {number} offset 光标位置（0 基）
 */
export function getCompletionContext(text, offset) {
  const source = String(text ?? '')
  const language = getVnsLanguage(source)
  const position = Math.max(0, Math.min(source.length, offset ?? 0))
  const line = currentLine(source, position)
  const beforeCursor = line.text.slice(0, line.offsetInLine)
  const trimmedStart = beforeCursor.replace(/^\s+/, '')
  const leadingSpaces = beforeCursor.length - trimmedStart.length

  if (!source.slice(0, line.start).trim()
    && /^#(?:l|la|lan|lang(?:\s[^\r\n]*)?)?$/i.test(trimmedStart)) {
    return {
      kind: 'directive',
      prefix: trimmedStart,
      replaceStart: line.start + leadingSpaces,
      replaceEnd: position,
    }
  }

  // 普通注释行不补全
  if (trimmedStart.startsWith('#')) return { kind: 'none', prefix: '' }

  // 选项行：`- 文案 -> 标记`
  if (/^[-－—]/.test(trimmedStart)) {
    const body = trimmedStart.replace(/^[-－—]\s*/, '')
    const arrow = /(?:->|→)\s*([^\s]*)$/.exec(body)
    if (arrow) {
      const prefix = arrow[1]
      return {
        kind: 'label',
        prefix,
        replaceStart: position - prefix.length,
        replaceEnd: position,
        insideOption: true,
      }
    }
    const conditionPattern = language === 'zh-CN' ? /(?:^|\s)(?:when|当)\s+([^\s]*)$/i : /(?:^|\s)when\s+([^\s]*)$/i
    const conditionWord = conditionPattern.exec(body)
    if (conditionWord) {
      const prefix = conditionWord[1]
      return {
        kind: 'variable',
        prefix,
        replaceStart: position - prefix.length,
        replaceEnd: position,
        insideOption: true,
        insideExpression: true,
      }
    }
    return { kind: 'none', prefix: '' }
  }

  // 表情补全：`角色(` 之后，在台词行与裸写法里都成立
  const emotionMatch = /^([^:：（(]*)[（(]([^）)]*)$/.exec(trimmedStart)
  if (emotionMatch) {
    const prefix = emotionMatch[2]
    return { kind: 'emotion', prefix, replaceStart: position - prefix.length, replaceEnd: position }
  }

  // 台词行：`角色(表情): 台词`，正文里不补全
  const colon = /^([^:：]*)[:：]/.exec(trimmedStart)
  if (colon) {
    return { kind: 'none', prefix: '' }
  }

  // 命令参数
  const spaceIndex = trimmedStart.search(/\s/)
  if (spaceIndex < 0) {
    return {
      kind: 'command',
      language,
      prefix: trimmedStart,
      replaceStart: line.start + leadingSpaces,
      replaceEnd: position,
    }
  }

  const word = trimmedStart.slice(0, spaceIndex)
  const keyword = lookupKeyword(word)
  if (!keyword || (language === 'en' && word === keyword.name)) return { kind: 'none', prefix: '' }

  const argsText = trimmedStart.slice(spaceIndex + 1)
  // 正在输入的这个词（可能为空）
  const tail = /[^\s]*$/.exec(argsText)?.[0] ?? ''
  const tokenCount = tokenizeArgs(argsText.slice(0, argsText.length - tail.length)).length
  const kinds = ARGUMENT_KINDS[keyword.kind] || []
  const kind = tail === '' && tokenCount > 0 && kinds[tokenCount - 1] === 'operator'
    ? 'operator'
    : kinds[Math.min(tokenCount, kinds.length - 1)] || 'none'

  const base = {
    prefix: tail,
    language,
    replaceStart: position - tail.length,
    replaceEnd: position,
    keyword: keyword.name,
    commandKind: keyword.kind,
    wordIndex: tokenCount,
  }

  if (!kind || kind === 'none') return { ...base, kind: 'none' }
  if (kind.startsWith('asset:')) return { ...base, kind: 'asset', category: kind.slice('asset:'.length) }
  if (kind === 'number' || kind === 'color') return { ...base, kind: 'none' }
  if (kind === 'operator') return { ...base, kind: 'operator' }
  return { ...base, kind }
}

function assetItems(paths) {
  return (Array.isArray(paths) ? paths : []).map((path) => {
    const value = String(path)
    const name = value.split(/[\\/]/).pop() || value
    return { label: name, insertText: value, detail: value, kind: 'file' }
  })
}

/**
 * 生成补全项。
 * @param {ReturnType<typeof getCompletionContext>} context
 * @param {{ characters?: Array<{id:string, name?:string}>, labels?: string[], variables?: string[], expressions?: string[], assets?: Record<string, string[]>, scenes?: Array<{id:string,name?:string}> }} symbols
 */
export function buildCompletions(context, symbols = {}) {
  const kind = context?.kind || 'none'
  if (kind === 'none') return []

  const language = context.language ?? 'en'
  if (kind === 'directive') {
    return [
      { label: '#lang zh-CN', detail: '允许在本文件中使用中文关键字', kind: 'keyword' },
      { label: '#lang en', detail: '使用英文关键字（默认）', kind: 'keyword' },
    ]
  }

  if (kind === 'command') {
    const commands = VNS_KEYWORDS.map((keyword) => {
      const { name, usage } = describeVnsKeyword(keyword, language)
      return {
        label: name,
        detail: usage,
        documentation: keyword.summary,
        insertText: usage === name ? name : `${name} `,
        kind: 'keyword',
        sortText: `0-${name}`,
      }
    })
    const narrator = language === 'zh-CN' ? '旁白' : 'Narrator'
    commands.push({
      label: narrator,
      detail: `${narrator}: <text>`,
      documentation: '显示一段旁白',
      insertText: `${narrator}: `,
      kind: 'keyword',
      sortText: `0-${narrator}`,
    })
    return commands
  }

  if (kind === 'emotion') {
    return (symbols.expressions || []).map((expression) => ({
      label: String(expression),
      insertText: String(expression),
      detail: '表情',
      kind: 'enumMember',
    }))
  }

  if (kind === 'character') {
    return (symbols.characters || []).map((character) => ({
      label: String(character.name || character.id),
      insertText: String(character.id),
      detail: `角色 ID：${character.id}`,
      kind: 'value',
    }))
  }

  if (kind === 'label') {
    return (symbols.labels || []).map((label) => ({
      label: String(label),
      insertText: String(label),
      detail: '标记',
      kind: 'reference',
    }))
  }

  if (kind === 'variable') {
    return [
      ...(symbols.variables || []).map((variable) => ({
        label: String(variable),
        insertText: String(variable),
        detail: '变量',
        kind: 'variable',
      })),
      { label: '好感', insertText: '好感', detail: '常用变量名（新）', kind: 'variable' },
    ]
  }

  if (kind === 'operator') {
    return [
      { label: '=', insertText: '= ', detail: '赋值', kind: 'operator' },
      { label: '+=', insertText: '+= ', detail: '加等于', kind: 'operator' },
      { label: '-=', insertText: '-= ', detail: '减等于', kind: 'operator' },
    ]
  }

  if (kind === 'position') {
    return enumCompletions(POSITION_WORDS, language)
  }

  if (kind === 'transition') {
    return enumCompletions(TRANSITION_WORDS, language)
  }

  if (kind === 'loop') {
    return enumCompletions(LOOP_WORDS, language)
  }

  if (kind === 'asset') {
    const assets = symbols.assets || {}
    return assetItems(assets[context.category] || [])
  }

  if (kind === 'scene') {
    return (symbols.scenes || []).map((scene) => ({
      label: String(scene.name || scene.id),
      insertText: String(scene.id),
      detail: `场景 ID：${scene.id}`,
      kind: 'module',
    }))
  }

  return []
}

function enumCompletions(words, language) {
  return words.map(({ en, zh, detail }) => {
    const label = language === 'zh-CN' ? zh : en
    return { label, insertText: label, detail, kind: 'enum' }
  })
}

/** 用前缀过滤（大小写不敏感，中文原样匹配） */
export function filterCompletions(items, prefix) {
  const needle = String(prefix ?? '').toLowerCase()
  if (!needle) return items
  return items.filter((item) => String(item.label).toLowerCase().includes(needle))
}
