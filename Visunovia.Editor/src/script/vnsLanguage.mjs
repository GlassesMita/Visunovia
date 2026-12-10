/**
 * VNS（Visunovia Script）— 轻量剧本语言的词法/语法层。
 *
 * 设计目标（对应需求）：
 *  1. **轻量**：一行一条指令，没有花括号、没有分号、没有缩进语义，写错只影响那一行。
 *  2. **可读**：默认英文语法，文件第一条非空行写 `#lang zh-CN` 可启用中文关键词。
 *  3. **与蓝图互不干扰**：本层只解析文本，产出「指令流」，完全不接触节点图/场景 JSON。
 *
 * 纯函数、零依赖：编辑器面板直接 import，`node --test` 直接 require。
 *
 * 语法速查（完整文档见 docs/剧本脚本语言.md）：
 *   #lang zh-CN
 *   # 注释
 *   背景 教室/雨后.png 淡入 0.5
 *   音乐 主题曲.mp3 循环 0.8
 *   立绘 爱丽丝 左 淡入 300
 *   爱丽丝(微笑): 早上好。
 *   旁白: 窗外在下雨。
 *   变量 好感 = 3
 *   如果 好感 >= 3
 *     爱丽丝: 你记得我？
 *   否则
 *     爱丽丝: …你是谁？
 *   结束如果
 *   选择 限时 8 默认 1
 *     - 打招呼 -> 打招呼
 *     - 沉默 -> 沉默
 *   结束选择
 *   标记 打招呼
 *   跳转 收尾
 *   结束游戏
 */

/** 行内可用的命令词；aliases 也接受（不区分大小写） */
export const VNS_KEYWORDS = [
  { name: '背景', aliases: ['bg', 'background'], kind: 'background', usage: '背景 <图片> [瞬切|淡入|滑动] [秒]', summary: '切换背景（也可填视频文件，按循环视频播放）' },
  { name: '音乐', aliases: ['bgm'], kind: 'bgm', usage: '音乐 <音频> [循环|单次] [音量0-1]', summary: '播放背景音乐' },
  { name: '停止音乐', aliases: ['stopbgm'], kind: 'stopBgm', usage: '停止音乐 [淡出秒]', summary: '停止背景音乐' },
  { name: '音效', aliases: ['sfx'], kind: 'sfx', usage: '音效 <音频> [音量0-1]', summary: '播放一次性音效' },
  { name: '语音', aliases: ['voice'], kind: 'voice', usage: '语音 <音频>', summary: '播放语音（通常跟在台词前）' },
  { name: '立绘', aliases: ['show'], kind: 'showCharacter', usage: '立绘 <角色> [左|中|右] [瞬切|淡入|滑动|缩放] [毫秒]', summary: '显示角色立绘' },
  { name: '退场', aliases: ['hide'], kind: 'hideCharacter', usage: '退场 <角色>', summary: '让角色立绘退场' },
  { name: '震动', aliases: ['shake'], kind: 'shake', usage: '震动 [秒]', summary: '画面震动' },
  { name: '黑场', aliases: ['fadeout'], kind: 'fadeOut', usage: '黑场 [秒] [颜色]', summary: '画面淡出到指定颜色' },
  { name: '亮场', aliases: ['fadein'], kind: 'fadeIn', usage: '亮场 [秒]', summary: '从黑场淡入' },
  { name: '视频', aliases: ['movie'], kind: 'movie', usage: '视频 <视频文件> [循环]', summary: '播放视频（OP/ED/过场）' },
  { name: '变量', aliases: ['set'], kind: 'setVariable', usage: '变量 <名字> = <值>（也支持 += -=）', summary: '设置/修改本周目变量' },
  { name: '持久', aliases: ['persist'], kind: 'setPersistent', usage: '持久 <名字> = <值>（也支持 += -=）', summary: '设置跨周目持久值（读档不回滚）' },
  { name: '等待', aliases: ['wait'], kind: 'wait', usage: '等待 <秒>', summary: '暂停指定秒数' },
  { name: '如果', aliases: ['if'], kind: 'if', usage: '如果 <条件表达式>', summary: '条件成立时执行到「否则如果/否则/结束如果」' },
  { name: '否则如果', aliases: ['elif', 'elseif'], kind: 'elif', usage: '否则如果 <条件表达式>', summary: '上一条件不成立时再判断' },
  { name: '否则', aliases: ['else'], kind: 'else', usage: '否则', summary: '所有条件都不成立时执行' },
  { name: '结束如果', aliases: ['endif'], kind: 'endif', usage: '结束如果', summary: '结束条件块' },
  { name: '选择', aliases: ['choice'], kind: 'choice', usage: '选择 [限时 秒] [默认 序号] [隐藏不可选]', summary: '开始一组选项' },
  { name: '结束选择', aliases: ['endchoice'], kind: 'endchoice', usage: '结束选择', summary: '结束选项组' },
  { name: '标记', aliases: ['label'], kind: 'label', usage: '标记 <名字>', summary: '跳转锚点' },
  { name: '跳转', aliases: ['jump'], kind: 'jump', usage: '跳转 <标记名>', summary: '无条件跳转到标记' },
  { name: '调用', aliases: ['call'], kind: 'call', usage: '调用 <标记名>', summary: '进入子流程，然后从下一条指令继续' },
  { name: '返回', aliases: ['return'], kind: 'return', usage: '返回', summary: '回到最近一次调用之后' },
  { name: '结束游戏', aliases: ['end'], kind: 'endGame', usage: '结束游戏', summary: '结束本局游戏' },
  { name: '返回标题', aliases: ['title'], kind: 'returnToTitle', usage: '返回标题', summary: '回到标题画面' },
  { name: '跳转场景', aliases: ['scenejump'], kind: 'jumpScene', usage: '跳转场景 <场景ID>', summary: '跳到另一个场景' },
  { name: '输入', aliases: ['input'], kind: 'waitInput', usage: '输入 [提示文字] [需要确认|自动继续] [限时 秒]', summary: '暂停并等待玩家输入' },
  { name: '地点', aliases: ['place', 'location'], kind: 'setLocation', usage: '地点 <地点名>（留空则收起地点牌）', summary: '设置舞台左上角的地点牌' },
  { name: '自定义事件', aliases: ['custom'], kind: 'customEvent', usage: '自定义事件 [脚本 <代码>] [引用 <资源路径>]', summary: '执行自定义事件脚本或外部脚本引用' },
]

const KEYWORD_INDEX = new Map()
for (const keyword of VNS_KEYWORDS) {
  KEYWORD_INDEX.set(keyword.name, keyword)
  for (const alias of keyword.aliases) KEYWORD_INDEX.set(alias.toLowerCase(), keyword)
}

export function lookupKeyword(word) {
  if (!word) return null
  return KEYWORD_INDEX.get(word) || KEYWORD_INDEX.get(String(word).toLowerCase()) || null
}

const LANGUAGE_DIRECTIVE = /^#lang(?:\s|$)/i

/** 中文语法只由第一条非空行的显式声明启用。 */
export function getVnsLanguage(source) {
  const firstLine = String(source ?? '').split(/\r?\n/).find((line) => line.trim())?.trim()
  return /^#lang\s+zh-CN$/i.test(firstLine ?? '') ? 'zh-CN' : 'en'
}

/** Edit the declaration in place and keep the script body untouched. */
export function getVnsLanguageEdit(source, language) {
  const bomLength = source.startsWith('\uFEFF') ? 1 : 0
  const [opening, firstLine, terminator] = /^(?:[^\S\n]*\n)*([^\n]*?)(\r?\n|$)/.exec(source.slice(bomLength))
  const declaration = '#lang zh-CN'

  if (LANGUAGE_DIRECTIVE.test(firstLine.trim())) {
    const end = bomLength + opening.length
    const start = end - firstLine.length - terminator.length
    if (language === 'en') return { start, end, text: '' }
    return firstLine === declaration ? null : { start, end: end - terminator.length, text: declaration }
  }

  if (language === 'en') return null
  const lineEnding = /\r?\n/.exec(source)?.[0] ?? '\n'
  return { start: bomLength, end: bomLength, text: declaration + lineEnding }
}

/** 新建脚本时写进编辑器的模板：能直接跑，也顺便当语法示例 */
export const VNS_TEMPLATE = `# Visunovia script (.vns). Write one instruction or dialogue line at a time.
# Ctrl+Space: suggestions, Ctrl+S: save, Ctrl+Enter: trial run.
background classroom.png fade 0.5
bgm theme.mp3 loop 0.8
show Alex left fade 300

Narrator: After class, rain was the only sound in the room.
Alex(smile): It's raining again today.

set trust = 0
if trust >= 3
  Alex: You really are kind.
else
  Alex: I don't think we know each other yet.
endif

choice timeout 10 default 1
  - Say hello -> greet
  - Look away -> look-away
endchoice

label greet
set trust += 1
Alex: Good morning!
jump finish

label look-away
Narrator: I looked away.

label finish
end
`

const TRANSITIONS = new Map([
  ['瞬切', 'instant'], ['instant', 'instant'], ['直切', 'instant'],
  ['淡入', 'fade'], ['fade', 'fade'],
  ['滑动', 'slide'], ['slide', 'slide'],
  ['缩放', 'zoom'], ['zoom', 'zoom'],
])

const POSITIONS = new Map([
  ['左', 'left'], ['left', 'left'],
  ['中', 'center'], ['center', 'center'], ['居中', 'center'],
  ['右', 'right'], ['right', 'right'],
])

const LOCAL_TRANSITIONS = new Set(['瞬切', '直切', '淡入', '滑动', '缩放'])
const LOCAL_OPTION_ALIASES = new Map([
  ...[...LOCAL_TRANSITIONS].map((token) => [token, TRANSITIONS.get(token)]),
  ...['左', '中', '居中', '右'].map((token) => [token, POSITIONS.get(token)]),
  ['循环', 'loop'],
  ['单次', 'once'],
  ['限时', 'timeout'],
  ['默认', 'default'],
  ['隐藏不可选', 'hideunavailable'],
])
const LOCAL_OPTION_SLOTS = {
  background: LOCAL_TRANSITIONS,
  showCharacter: new Set([...LOCAL_TRANSITIONS, '左', '中', '居中', '右']),
  bgm: new Set(['循环', '单次']),
  movie: new Set(['循环', '单次']),
  choice: new Set(['限时', '默认', '隐藏不可选']),
}

function isNumberToken(value) {
  return /^-?\d+(\.\d+)?$/.test(String(value))
}

/** 还原 `b64:` 前缀的内联代码；普通文本原样返回。 */
function decodeInlineCode(token) {
  const text = stripQuotes(token)
  if (!text.startsWith('b64:')) return text
  const payload = text.slice(4)
  try {
    if (typeof Buffer !== 'undefined') return Buffer.from(payload, 'base64').toString('utf8')
    const binary = atob(payload)
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return ''
  }
}

/**
 * 按空白切分参数，支持 "带 空格 的路径" 与 '单引号'。
 *
 * S-3：引号内支持保守转义——`\"`、`\'`、`\\` 还原成对应字符；其他反斜杠
 * （例如 Windows 路径 `Assets\bg.png` 里的 `\b`）原样保留，避免把路径改坏。
 * 这只在引号内生效：引号外的反斜杠本来就按字面处理。
 */
export function tokenizeArgs(text) {
  const tokens = []
  let current = ''
  let quote = ''
  let hasToken = false
  const input = String(text ?? '')
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (quote) {
      if (char === '\\') {
        const next = input[index + 1]
        if (next === '"' || next === "'" || next === '\\') {
          current += next
          index += 1
        } else {
          current += char
        }
        continue
      }
      if (char === quote) {
        quote = ''
      } else {
        current += char
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      hasToken = true
      continue
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += char
    hasToken = true
  }
  if (hasToken) tokens.push(current)
  return tokens
}

function stripQuotes(value) {
  const text = String(value ?? '').trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return text.slice(1, -1)
  }
  return text
}

function createDiagnostics() {
  const list = []
  const add = (line, column, length, severity, code, message) => {
    list.push({ line, column, length: Math.max(1, length), severity, code, message })
  }
  return { list, add }
}

/** 找到行内第一个未被引号包裹的冒号（中英文都算） */
function findDialogueColon(text) {
  let quote = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === ':' || char === '：') return index
  }
  return -1
}

function parseSpeakerAndEmotion(raw) {
  const text = String(raw ?? '').trim()
  const match = /^(.*?)\s*[（(]([^）)]*)[）)]\s*$/.exec(text)
  if (match) return { speaker: match[1].trim(), emotion: match[2].trim() }
  return { speaker: text, emotion: '' }
}

function splitCommandLine(line) {
  const match = /^([^\s:：]+)\s+([\s\S]*)$/.exec(line)
  if (!match) return { word: line, rest: '' }
  return { word: match[1], rest: match[2] }
}

/** 匹配引号之外的分隔符，同时保留它在原文中的位置。 */
function findOptionDelimiter(text, pattern) {
  const masked = []
  let quote = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      masked.push('\u0000')
      if (char === '\\' && (text[index + 1] === quote || text[index + 1] === '\\')) {
        masked.push('\u0000')
        index += 1
      } else if (char === quote) {
        quote = ''
      }
    } else if ((char === '"' || char === "'") && (index === 0 || /[\s=(,]/.test(text[index - 1]))) {
      quote = char
      masked.push('\u0000')
    } else {
      masked.push(char)
    }
  }
  return pattern.exec(masked.join(''))
}

function stripOptionQuotes(text) {
  const unwrapped = stripQuotes(text)
  if (unwrapped === text) return text
  // 与 tokenizeArgs 的引号内规则保持一致：\ " ' 都还原，其余反斜杠原样保留。
  return unwrapped.replace(/\\(["'\\])/g, '$1')
}

/**
 * 解析剧本源码。
 * @param {string} source
 * @returns {{items: Array<object>, diagnostics: Array<{line:number,column:number,length:number,severity:'error'|'warning',code:string,message:string}>}}
 */
export function parseVns(source) {
  const items = []
  const { list: diagnostics, add: report } = createDiagnostics()
  const lines = String(source ?? '').split(/\r?\n/)
  const firstNonEmptyLine = lines.findIndex((line) => line.trim())
  const language = getVnsLanguage(source)

  // 块结构状态：if 栈 + choice 状态
  const blockStack = []
  let choice = null
  let choiceLine = 0
  let pendingChoiceItem = null
  let pendingMetadata = null

  const optionLineOf = () => choiceLine
  const reportLocalizedSyntax = (line, column, word, english) => {
    report(line, column, word.length, 'error', 'chinese-syntax-requires-language',
      `Use "${english}" or add "#lang zh-CN" on the first non-empty line to enable "${word}".`)
  }

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1
    const rawLine = lines[index]
    const line = rawLine.trim()
    if (!line) continue
    if (LANGUAGE_DIRECTIVE.test(line)) {
      if (index !== firstNonEmptyLine) {
        report(lineNumber, 1, line.length, 'error', 'misplaced-language-directive', 'Put #lang on the first non-empty line.')
      } else if (!/^#lang\s+(?:en|zh-CN)$/i.test(line)) {
        report(lineNumber, 1, line.length, 'error', 'unsupported-language', 'Use "#lang en" or "#lang zh-CN".')
      }
      continue
    }
    if (/^#\s*@vns(?:\s|$)/.test(line)) {
      if (pendingMetadata) report(pendingMetadata.line, 1, 1, 'error', 'orphan-metadata', '元数据必须紧邻对应的台词或选项')
      pendingMetadata = null
      try {
        const metadata = JSON.parse(line.replace(/^#\s*@vns\s*/, ''))
        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)
          || Object.keys(metadata).some((key) => key !== 'textKey' && key !== 'voices')
          || (Object.hasOwn(metadata, 'textKey') && typeof metadata.textKey !== 'string')
          || (Object.hasOwn(metadata, 'voices') && (!Array.isArray(metadata.voices)
            || metadata.voices.length > 5 || metadata.voices.some((voice) => typeof voice !== 'string')))) {
          throw new Error('invalid metadata')
        }
        pendingMetadata = { line: lineNumber, ...metadata }
      } catch {
        report(lineNumber, 1, line.length, 'error', 'bad-metadata', '台词/选项元数据应为包含 textKey 或 voices 的 JSON 对象')
      }
      continue
    }
    if (line.startsWith('#')) continue
    const metadata = pendingMetadata
    pendingMetadata = null

    // ---- 选项行 ----
    if (/^[-－—]/.test(line)) {
      const body = line.replace(/^[-－—]\s*/, '')
      if (!choice) {
        report(lineNumber, 1, line.length, 'error', 'option-outside-choice', '「- 选项」必须写在「选择」与「结束选择」之间')
        continue
      }
      if (!body.trim()) {
        report(lineNumber, 1, line.length, 'error', 'empty-option', '选项没有文案')
        continue
      }
      let text = body
      let target = ''
      let condition = ''
      const arrowMatch = findOptionDelimiter(body, /\s*(?:->|→)\s*/)
      if (arrowMatch) {
        text = body.slice(0, arrowMatch.index)
        target = body.slice(arrowMatch.index + arrowMatch[0].length).trim()
        if (!target) {
          report(lineNumber, arrowMatch.index + 1, 2, 'error', 'missing-argument', '「->」后面要写跳转的标记名')
        }
      }
      const conditionMatch = findOptionDelimiter(text, /\s+(当|when)(?:\s+|$)/i)
      if (conditionMatch) {
        const keyword = conditionMatch[1]
        if (language === 'en' && keyword === '当') {
          reportLocalizedSyntax(lineNumber, rawLine.indexOf(keyword, conditionMatch.index) + 1, keyword, 'when')
        }
        condition = text.slice(conditionMatch.index + conditionMatch[0].length).trim()
        if (!condition) report(lineNumber, 1, line.length, 'error', 'missing-argument', 'Write a condition after "when".')
        text = text.slice(0, conditionMatch.index)
      }
      const optionText = stripOptionQuotes(text.trim())
      if (!optionText) {
        report(lineNumber, 1, line.length, 'error', 'empty-option', '选项文案不能为空')
        continue
      }
      if (metadata?.voices) report(metadata.line, 1, 1, 'error', 'bad-metadata', '语音元数据只适用于台词')
      const option = { text: optionText, target, condition, line: lineNumber }
      if (metadata?.textKey !== undefined) option.textKey = metadata.textKey
      choice.options.push(option)
      continue
    }

    const firstWord = line.split(/\s+/)[0]
    const keyword = lookupKeyword(firstWord)

    // 命令词必须「后接空白或行尾」；`场景: xxx` 这类写法按台词处理，避免抢走角色名
    const isCommand = Boolean(keyword) && (line === firstWord || /^\s/.test(line.slice(firstWord.length)))
    if (isCommand) {
      if (metadata) report(metadata.line, 1, 1, 'error', 'orphan-metadata', '元数据只能用于随后的台词或选项')
      const { rest } = splitCommandLine(line)
      const args = tokenizeArgs(rest)
      const item = { kind: keyword.kind, line: lineNumber, column: 1, keyword: keyword.name, args }
      if (language === 'en') {
        if (firstWord === keyword.name) {
          reportLocalizedSyntax(lineNumber, rawLine.indexOf(firstWord) + 1, firstWord, keyword.aliases[0])
        }
        const localizedOptions = LOCAL_OPTION_SLOTS[keyword.kind]
        if (localizedOptions) {
          const firstOption = keyword.kind === 'choice' ? 0 : 1
          for (const token of args.slice(firstOption)) {
            if (localizedOptions.has(token)) {
              const column = rawLine.lastIndexOf(token) + 1
              reportLocalizedSyntax(lineNumber, column, token, LOCAL_OPTION_ALIASES.get(token))
            }
          }
        }
      }

      switch (keyword.kind) {
        case 'background': {
          const path = args[0] || ''
          if (!path) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', `${keyword.name} 需要图片路径`)
            break
          }
          let transition = 'fade'
          let duration = 0.5
          for (const token of args.slice(1)) {
            const mapped = TRANSITIONS.get(token.toLowerCase()) || TRANSITIONS.get(token)
            if (mapped) transition = mapped
            else if (isNumberToken(token)) duration = Number(token)
          }
          Object.assign(item, { path: stripQuotes(path), transition, duration })
          break
        }
        case 'bgm': {
          const path = args[0] || ''
          if (!path) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', '音乐 需要音频路径')
            break
          }
          let loop = true
          let volume = 0.8
          for (const token of args.slice(1)) {
            if (/^(循环|loop)$/i.test(token)) loop = true
            else if (/^(单次|once)$/i.test(token)) loop = false
            else if (isNumberToken(token)) volume = Math.min(1, Math.max(0, Number(token)))
          }
          Object.assign(item, { path: stripQuotes(path), loop, volume })
          break
        }
        case 'stopBgm': {
          const fade = args.length > 0 && isNumberToken(args[0]) ? Number(args[0]) : 0
          Object.assign(item, { fadeOut: Math.max(0, fade) })
          break
        }
        case 'sfx':
        case 'voice': {
          const path = args[0] || ''
          if (!path) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', `${keyword.name} 需要音频路径`)
            break
          }
          const volume = args[1] && isNumberToken(args[1]) ? Math.min(1, Math.max(0, Number(args[1]))) : 0.9
          Object.assign(item, { path: stripQuotes(path), volume })
          break
        }
        case 'showCharacter': {
          const character = args[0] || ''
          if (!character) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', '立绘 需要角色名')
            break
          }
          let position = 'center'
          let transition = 'fade'
          let duration = 300
          for (const token of args.slice(1)) {
            const mappedPosition = POSITIONS.get(token) || POSITIONS.get(token.toLowerCase())
            const mappedTransition = TRANSITIONS.get(token) || TRANSITIONS.get(token.toLowerCase())
            if (mappedPosition) position = mappedPosition
            else if (mappedTransition) transition = mappedTransition
            else if (isNumberToken(token)) duration = Math.max(0, Number(token))
          }
          Object.assign(item, { character: stripQuotes(character), position, transition, duration })
          break
        }
        case 'hideCharacter': {
          const character = args[0] || ''
          if (!character) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', '退场 需要角色名')
            break
          }
          Object.assign(item, { character: stripQuotes(character) })
          break
        }
        case 'shake': {
          const duration = args[0] && isNumberToken(args[0]) ? Number(args[0]) : 0.5
          Object.assign(item, { duration: Math.max(0, duration) })
          break
        }
        case 'fadeOut':
        case 'fadeIn': {
          const duration = args[0] && isNumberToken(args[0]) ? Number(args[0]) : 1
          const color = args[1] && /^#[0-9a-fA-F]{3,8}$/.test(args[1]) ? args[1] : '#000000'
          Object.assign(item, { duration: Math.max(0, duration), color })
          break
        }
        case 'movie': {
          const path = args[0] || ''
          if (!path) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', '视频 需要视频文件路径')
            break
          }
          let loop = false
          for (const token of args.slice(1)) {
            if (/^(循环|loop)$/i.test(token)) loop = true
            else if (/^(单次|once)$/i.test(token)) loop = false
          }
          Object.assign(item, { path: stripQuotes(path), loop })
          break
        }
        case 'setVariable':
        case 'setPersistent': {
          // 参数已由 tokenizeArgs 去掉引号并还原 `\"`/`\'`/`\\`：
          //   [变量名, 运算符, ...值]；值允许是空串（`set x = ""` 的 value token 为 ''）。
          const name = args[0] ?? ''
          const operatorToken = args[1] ?? ''
          if (!name || !/^(=|\+=|-=)$/.test(operatorToken)) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', `${keyword.name} 需要写成「名字 = 值」`)
            break
          }
          const operator = operatorToken === '+=' ? 'add' : operatorToken === '-=' ? 'subtract' : 'set'
          if (!/^[^\s=+\-*/><!&|()[\]]+$/.test(name)) {
            report(lineNumber, 1, line.length, 'error', 'bad-variable-name', `变量名「${name}」包含非法字符`)
            break
          }
          const value = args.length > 2 ? args.slice(2).join(' ') : ''
          // 不再 stripQuotes：tokenizeArgs 已去掉外层引号并还原转义，
          // 这里再 trim/剥引号会把作者刻意写的前后空格吃掉。
          Object.assign(item, { name, operator, value })
          break
        }
        case 'wait': {
          const seconds = args[0] && isNumberToken(args[0]) ? Number(args[0]) : NaN
          if (!Number.isFinite(seconds) || seconds < 0) {
            report(lineNumber, 1, line.length, 'error', 'bad-number', '等待 需要一个非负秒数')
            break
          }
          Object.assign(item, { seconds })
          break
        }
        case 'if':
        case 'elif': {
          const condition = rest.trim()
          if (!condition) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', `${keyword.name} 需要条件表达式`)
            break
          }
          Object.assign(item, { condition })
          break
        }
        case 'else':
        case 'endif': {
          // 无参数
          break
        }
        case 'choice': {
          if (choice) {
            report(lineNumber, 1, line.length, 'error', 'nested-choice', '「选择」不能嵌套，请先写「结束选择」')
            break
          }
          let timeoutSeconds = 0
          let defaultOption = 0
          let hideUnavailable = false
          for (let cursor = 0; cursor < args.length; cursor += 1) {
            const token = args[cursor]
            if (/^(限时|timeout)$/i.test(token)) {
              const value = args[cursor + 1]
              if (value && isNumberToken(value)) {
                timeoutSeconds = Math.max(0, Number(value))
                cursor += 1
              } else {
                report(lineNumber, 1, line.length, 'error', 'bad-number', '「限时」后面要写秒数')
              }
            } else if (/^(默认|default)$/i.test(token)) {
              const value = args[cursor + 1]
              if (value && isNumberToken(value)) {
                defaultOption = Math.max(1, Number.parseInt(value, 10))
                cursor += 1
              } else {
                report(lineNumber, 1, line.length, 'error', 'bad-number', '「默认」后面要写选项序号（从 1 开始）')
              }
            } else if (/^(隐藏不可选|hideunavailable)$/i.test(token)) {
              hideUnavailable = true
            } else {
              report(lineNumber, 1, line.length, 'warning', 'unknown-argument', `选择 不认识参数「${token}」，已忽略`)
            }
          }
          choice = { line: lineNumber, timeoutSeconds, defaultOption, hideUnavailable, options: [] }
          choiceLine = lineNumber
          // 复用本条指令对象承载选项，避免出现「两个选择指令」让编译器读到没有选项的那个
          item.options = []
          Object.assign(item, { timeoutSeconds, defaultOption, hideUnavailable })
          pendingChoiceItem = item
          blockStack.push({ kind: 'choice', line: lineNumber })
          break
        }
        case 'endchoice': {
          if (!choice) {
            report(lineNumber, 1, line.length, 'error', 'endchoice-without-choice', '「结束选择」没有对应的「选择」')
            break
          }
          if (choice.options.length === 0) {
            report(optionLineOf(), 1, 1, 'error', 'empty-choice', '选择块里没有「- 选项」')
          }
          const optionItems = choice.options.map((option) => ({ kind: 'option', ...option }))
          if (pendingChoiceItem) pendingChoiceItem.options = optionItems
          items.push(...optionItems)
          choice = null
          pendingChoiceItem = null
          blockStack.pop()
          break
        }
        case 'label': {
          const name = rest.trim()
          if (!name) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', '标记 需要一个名字')
            break
          }
          if (/\s/.test(name)) {
            report(lineNumber, 1, line.length, 'error', 'bad-label', `标记名「${name}」不能包含空格`)
            break
          }
          Object.assign(item, { name })
          break
        }
        case 'jump':
        case 'call': {
          const label = rest.trim()
          if (!label) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', `${keyword.name} 需要标记名`)
            break
          }
          Object.assign(item, { label })
          break
        }
        case 'return': {
          if (rest.trim()) report(lineNumber, 1, line.length, 'error', 'unknown-argument', '返回 不接参数')
          break
        }
        case 'endGame':
        case 'returnToTitle': {
          Object.assign(item, { eventType: keyword.kind === 'endGame' ? 'end_game' : 'return_to_menu' })
          break
        }
        case 'jumpScene': {
          const sceneId = rest.trim()
          if (!sceneId) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', '跳转场景 需要场景 ID')
            break
          }
          Object.assign(item, { eventType: 'jump_to_scene', sceneId })
          break
        }
        case 'setLocation': {
          // 地点 <地点名>；留空表示收起地点牌
          const mapName = stripQuotes(args.join(' ')).trim()
          Object.assign(item, { mapName })
          break
        }
        case 'waitInput': {
          // 输入 [提示文字] [需要确认|自动继续] [限时 秒]
          let prompt = ''
          let waitMode = 'any'
          let timeoutSeconds = 0
          for (let index = 0; index < args.length; index += 1) {
            const token = args[index]
            if (/^(需要确认|确认|confirm)$/i.test(token)) {
              waitMode = 'confirm'
              continue
            }
            if (/^(自动继续|自动|auto)$/i.test(token)) {
              waitMode = 'any'
              continue
            }
            if (/^(限时|timeout)$/i.test(token)) {
              const seconds = parseFloat(args[index + 1])
              if (Number.isFinite(seconds) && seconds > 0) timeoutSeconds = seconds
              index += 1
              continue
            }
            if (!prompt) prompt = stripQuotes(token)
          }
          Object.assign(item, { prompt, waitMode, timeoutSeconds })
          break
        }
        case 'customEvent': {
          // 自定义事件 [脚本 <代码>] [引用 <资源路径>]
          // 内联代码可能跨行、含引号，反编译端用 `b64:` 前缀承载，这里解码还原。
          let code = ''
          let scriptRef = ''
          for (let index = 0; index < args.length; index += 1) {
            const token = args[index]
            const next = args[index + 1] ?? ''
            if (/^(脚本|code|script)$/i.test(token)) {
              code = decodeInlineCode(next)
              index += 1
              continue
            }
            if (/^(引用|ref|reference)$/i.test(token)) {
              scriptRef = stripQuotes(next)
              index += 1
              continue
            }
            // 裸参数按引用路径处理，方便手写
            if (!scriptRef) scriptRef = stripQuotes(token)
          }
          if (!code && !scriptRef) {
            report(lineNumber, 1, line.length, 'error', 'missing-argument', '自定义事件 需要脚本内容或引用路径')
            break
          }
          Object.assign(item, { code, scriptRef })
          break
        }
        default:
          report(lineNumber, 1, line.length, 'error', 'unknown-command', `不支持的命令「${firstWord}」`)
      }

      // if 块入栈/出栈（放在 switch 之后统一处理，保证错误行不会打乱结构）
      if (keyword.kind === 'if') blockStack.push({ kind: 'if', line: lineNumber, hasElse: false })
      if (keyword.kind === 'endif') {
        const top = blockStack[blockStack.length - 1]
        if (!top || top.kind !== 'if') {
          report(lineNumber, 1, line.length, 'error', 'endif-without-if', '「结束如果」没有对应的「如果」')
        } else {
          blockStack.pop()
        }
      }
      if (keyword.kind === 'else') {
        const top = blockStack[blockStack.length - 1]
        if (!top || top.kind !== 'if') {
          report(lineNumber, 1, line.length, 'error', 'else-without-if', '「否则」没有对应的「如果」')
        } else if (top.hasElse) {
          report(lineNumber, 1, line.length, 'error', 'duplicate-else', '同一条件块里出现了两个「否则」')
        } else {
          top.hasElse = true
        }
      }
      if (keyword.kind === 'elif') {
        const top = blockStack[blockStack.length - 1]
        if (!top || top.kind !== 'if') {
          report(lineNumber, 1, line.length, 'error', 'elif-without-if', '「否则如果」没有对应的「如果」')
        } else if (top.hasElse) {
          report(lineNumber, 1, line.length, 'error', 'elif-after-else', '「否则」之后不能再写「否则如果」')
        }
      }

      items.push(item)
      continue
    }

    // ---- 台词 ----
    const colonIndex = findDialogueColon(line)
    if (colonIndex >= 0) {
      const leftRaw = line.slice(0, colonIndex).trim()
      const text = line.slice(colonIndex + 1).trim()
      const { speaker, emotion } = parseSpeakerAndEmotion(leftRaw)
      if (language === 'en' && /^(旁白|旁白君)$/.test(speaker)) {
        reportLocalizedSyntax(lineNumber, rawLine.indexOf(speaker) + 1, speaker, 'Narrator')
      }
      // 「旁白」是叙事写法而不是角色名：交给引擎走无说话人通道
      const normalizedSpeaker = /^(旁白|旁白君|narrator|narration)$/i.test(speaker) ? '' : speaker
      if (!text) {
        report(lineNumber, colonIndex + 2, 1, 'error', 'empty-dialogue', '台词内容为空')
      }
      const item = { kind: 'dialogue', line: lineNumber, speaker: normalizedSpeaker, emotion, text }
      if (metadata?.textKey !== undefined) item.textKey = metadata.textKey
      if (metadata?.voices) item.voices = metadata.voices
      items.push(item)
      continue
    }

    if (metadata) report(metadata.line, 1, 1, 'error', 'orphan-metadata', '元数据只能用于随后的台词或选项')
    report(lineNumber, 1, line.length, 'error', 'unknown-line', `无法识别的行：「${line}」。写台词请用「角色: 台词」，写指令请查命令表`)
  }
  if (pendingMetadata) report(pendingMetadata.line, 1, 1, 'error', 'orphan-metadata', '元数据后缺少对应的台词或选项')

  // 收尾：未闭合的块
  while (blockStack.length > 0) {
    const block = blockStack.pop()
    if (block.kind === 'choice') {
      report(block.line, 1, 1, 'error', 'unclosed-choice', '「选择」没有对应的「结束选择」')
      if (choice) {
        const optionItems = choice.options.map((option) => ({
          kind: 'option', ...option,
        }))
        if (pendingChoiceItem) pendingChoiceItem.options = optionItems
        items.push(...optionItems)
        items.push({ kind: 'endchoice', line: choice.line })
        choice = null
        pendingChoiceItem = null
      }
    } else {
      report(block.line, 1, 1, 'error', 'unclosed-if', '「如果」没有对应的「结束如果」')
      items.push({ kind: 'endif', line: block.line })
    }
  }

  diagnostics.sort((left, right) => left.line - right.line || left.column - right.column)
  return { items, diagnostics }
}
