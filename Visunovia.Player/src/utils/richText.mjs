// 对白富文本渲染器（播放器侧）。
//
// 与编辑器 `Visunovia.Editor/src/utils/dialogueMarkdown.ts` 使用**同一套标记语义**：
//   **粗体**  *斜体*  ==荧光标记==  ++下划线++  ~~删除线~~
//   [Ann|正文|注音]         → <ruby>正文<rt>注音</rt></ruby>
//   [Inside|隐藏文字|提示]   → 悬停显形的隐藏文字
//   \n（以及真实换行）        → <br />
//   其余文本一律 HTML 转义。
//
// 不依赖 markdown-it：播放器只渲染单行对白，用不到表格/链接/代码块；
// 手写扫描器能保证「可见字符计数」与打字机严格一致（visibleLimit）。
//
// 约定：标记字符本身不占可见字符；被标记包裹的正文按码点逐个计数。

const RUBY_PREFIX = '[Ann|'
const INSIDE_PREFIX = '[Inside|'
const DEFAULT_INSIDE_TITLE = '你知道的太多了'
const SAFE_LIMIT = Number.MAX_SAFE_INTEGER

// 顺序重要：双字符标记必须先于单字符（** 先于 *）
const SIMPLE_MARKERS = [
  ['**', 'strong'],
  ['==', 'mark'],
  ['++', 'u'],
  ['~~', 'del'],
  ['*', 'em'],
]

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 把 `\n` / `\t` / `\r` / `\\` 转义还原为真实字符（`\n` 统一成换行符） */
export function normalizeRichTextEscapes(value) {
  return String(value ?? '').replace(/\\([nrt\\])/g, (_match, escaped) => {
    if (escaped === 'n') return '\n'
    if (escaped === 'r') return ''
    if (escaped === 't') return '\u2003'
    return '\\'
  })
}

function readCodePoint(value, start) {
  const codePoint = value.codePointAt(start)
  const char = codePoint === undefined ? '' : String.fromCodePoint(codePoint)
  return { value: char, end: start + char.length }
}

function findClosingMarker(value, start, marker) {
  let index = start
  while (index < value.length) {
    if (value.startsWith(marker, index)) return index
    const char = readCodePoint(value, index)
    if (!char.value) break
    index = char.end
  }
  return -1
}

function findClosingBracket(value, start) {
  let depth = 0
  let index = start
  while (index < value.length) {
    if (value.startsWith(RUBY_PREFIX, index) || value.startsWith(INSIDE_PREFIX, index)) {
      depth += 1
      index += value.startsWith(RUBY_PREFIX, index) ? RUBY_PREFIX.length : INSIDE_PREFIX.length
      continue
    }
    if (value[index] === ']') {
      if (depth === 0) return index
      depth -= 1
    }
    index += 1
  }
  return -1
}

function splitTopLevelPipes(value) {
  const parts = []
  let depth = 0
  let start = 0
  let index = 0
  while (index < value.length) {
    if (value.startsWith(RUBY_PREFIX, index) || value.startsWith(INSIDE_PREFIX, index)) {
      depth += 1
      index += value.startsWith(RUBY_PREFIX, index) ? RUBY_PREFIX.length : INSIDE_PREFIX.length
      continue
    }
    if (value[index] === ']' && depth > 0) depth -= 1
    if (value[index] === '|' && depth === 0) {
      parts.push(value.slice(start, index))
      start = index + 1
    }
    index += 1
  }
  parts.push(value.slice(start))
  return parts
}

function renderSegment(value, state) {
  let html = ''
  let index = 0

  while (index < value.length && state.remaining > 0) {
    const simple = parseSimpleMarkup(value, index, state)
    if (simple) {
      html += simple.html
      index = simple.end
      continue
    }

    const annotation = parseAnnotationMarkup(value, index, state)
    if (annotation) {
      html += annotation.html
      index = annotation.end
      continue
    }

    const char = readCodePoint(value, index)
    if (!char.value) break
    state.remaining -= 1
    html += char.value === '\n' ? '<br />' : escapeHtml(char.value)
    index = char.end
  }

  return html
}

function parseSimpleMarkup(value, start, state) {
  const matched = SIMPLE_MARKERS.find(([marker]) => value.startsWith(marker, start))
  if (!matched) return null

  const [marker, tag] = matched
  const contentStart = start + marker.length
  const end = findClosingMarker(value, contentStart, marker)
  if (end < 0) return null

  const inner = renderSegment(value.slice(contentStart, end), state)
  return {
    html: inner ? `<${tag}>${inner}</${tag}>` : '',
    end: end + marker.length,
  }
}

function parseAnnotationMarkup(value, start, state) {
  const type = value.startsWith(RUBY_PREFIX, start)
    ? 'ruby'
    : value.startsWith(INSIDE_PREFIX, start)
      ? 'inside'
      : ''
  if (!type) return null

  const contentStart = start + (type === 'ruby' ? RUBY_PREFIX.length : INSIDE_PREFIX.length)
  const end = findClosingBracket(value, contentStart)
  if (end < 0) return null

  const parts = splitTopLevelPipes(value.slice(contentStart, end))

  if (type === 'ruby') {
    if (parts.length < 2 || !parts[0] || !parts[1]) return null
    const before = state.remaining
    const mainHtml = renderSegment(parts[0], state)
    // 打字机把正文全部截掉时，注音也不该单独冒出来
    if (!mainHtml && before === state.remaining) return { html: '', end: end + 1 }
    const annotationHtml = renderSegment(parts.slice(1).join('|'), { remaining: SAFE_LIMIT })
    return {
      html: `<ruby>${mainHtml}<rp>(</rp><rt>${annotationHtml}</rt><rp>)</rp></ruby>`,
      end: end + 1,
    }
  }

  if (!parts[0]) return null
  const before = state.remaining
  const hiddenHtml = renderSegment(parts[0], state)
  if (!hiddenHtml && before === state.remaining) return { html: '', end: end + 1 }
  const rawTitle = parts.slice(1).join('|') || DEFAULT_INSIDE_TITLE
  const title = rawTitle.replace(/<[^>]*>/g, '')
  return {
    html: `<span class="dialog-inside" title="${escapeHtml(title)}">${hiddenHtml}</span>`,
    end: end + 1,
  }
}

/**
 * 渲染对白为 HTML。
 * @param {string} value 原始对白（含标记）
 * @param {number} [visibleLimit] 只显示前 N 个可见字符（打字机用），Infinity 表示全部
 * @returns {{ html: string, consumed: number }} consumed = 实际显示的可见字符数
 */
export function renderRichText(value, visibleLimit = Number.POSITIVE_INFINITY) {
  const initial = Number.isFinite(visibleLimit)
    ? Math.max(0, Math.floor(visibleLimit))
    : SAFE_LIMIT
  const state = { remaining: initial }
  const html = renderSegment(normalizeRichTextEscapes(value), state)
  return { html, consumed: initial - state.remaining }
}

/** 对白的可见字符数（不含标记字符），打字机与「跳过」用它判断结束 */
export function countVisibleChars(value) {
  return renderRichText(value, Number.POSITIVE_INFINITY).consumed
}

/** 去掉标记后的纯文本（历史记录检索、日志用） */
export function toPlainText(value) {
  return renderRichText(value, Number.POSITIVE_INFINITY)
    .html
    // <rp> 是给不支持 ruby 的旧浏览器兜底的括号，<rt> 是注音读音；
    // 两者视觉上都不是正文，纯文本里一并去掉
    .replace(/<rp>[\s\S]*?<\/rp>/gi, '')
    .replace(/<rt>[\s\S]*?<\/rt>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}
