'use strict'

function stripJsComments(source) {
  const out = []
  const len = source.length
  let i = 0
  let state = 'code' // code | single | double | template | lineComment | blockComment | regex
  let templateDepth = 0
  const braceStack = []
  let lastNonWs = ''
  let lastWord = ''

  const canPrecedeRegex = () => {
    if (!lastNonWs) return true
    if ('([{:;,=!?&|+-*~%^<>'.includes(lastNonWs)) return true
    if (['return', 'case', 'throw', 'typeof', 'void', 'delete', 'in', 'instanceof', 'of', 'new', 'yield', 'await', 'else', 'do'].includes(lastWord)) {
      return true
    }
    return false
  }

  while (i < len) {
    const ch = source[i]
    const next = i + 1 < len ? source[i + 1] : ''

    if (state === 'lineComment') {
      if (ch === '\n') {
        out.push('\n')
        state = 'code'
      }
      i += 1
      continue
    }
    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        out.push(' ')
        i += 2
        state = 'code'
      } else {
        if (ch === '\n') out.push('\n')
        i += 1
      }
      continue
    }
    if (state === 'single' || state === 'double') {
      out.push(ch)
      if (ch === '\\' && i + 1 < len) {
        out.push(next)
        i += 2
        continue
      }
      if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"')) {
        state = 'code'
        lastNonWs = ch
        lastWord = ''
      }
      i += 1
      continue
    }
    if (state === 'regex') {
      out.push(ch)
      if (ch === '\\' && i + 1 < len) {
        out.push(next)
        i += 2
        continue
      }
      if (ch === '[') {
        i += 1
        while (i < len) {
          const c2 = source[i]
          out.push(c2)
          if (c2 === '\\' && i + 1 < len) {
            out.push(source[i + 1])
            i += 2
            continue
          }
          i += 1
          if (c2 === ']') break
        }
        continue
      }
      if (ch === '/') {
        state = 'code'
        lastNonWs = '/'
        lastWord = ''
      }
      i += 1
      continue
    }
    if (state === 'template') {
      out.push(ch)
      if (ch === '\\' && i + 1 < len) {
        out.push(next)
        i += 2
        continue
      }
      if (ch === '$' && next === '{') {
        out.push('{')
        i += 2
        templateDepth += 1
        braceStack.push('template')
        state = 'code'
        lastNonWs = '{'
        lastWord = ''
        continue
      }
      if (ch === '`') {
        state = 'code'
        lastNonWs = '`'
        lastWord = ''
      }
      i += 1
      continue
    }

    // state === 'code'
    if (ch === '/' && next === '/') {
      state = 'lineComment'
      i += 2
      continue
    }
    if (ch === '/' && next === '*') {
      state = 'blockComment'
      i += 2
      continue
    }
    if (ch === "'") {
      out.push(ch)
      state = 'single'
      i += 1
      continue
    }
    if (ch === '"') {
      out.push(ch)
      state = 'double'
      i += 1
      continue
    }
    if (ch === '`') {
      out.push(ch)
      state = 'template'
      i += 1
      continue
    }
    if (ch === '/' && canPrecedeRegex()) {
      out.push(ch)
      state = 'regex'
      i += 1
      continue
    }
    if (ch === '{') {
      if (templateDepth > 0) braceStack.push('code')
    } else if (ch === '}') {
      if (braceStack.length > 0) {
        const kind = braceStack.pop()
        if (kind === 'template') {
          templateDepth -= 1
          out.push(ch)
          state = 'template'
          i += 1
          continue
        }
      }
    }

    out.push(ch)
    if (!/\s/.test(ch)) {
      if (/[A-Za-z0-9_$]/.test(ch)) {
        lastWord = /[A-Za-z0-9_$]/.test(lastNonWs) ? lastWord + ch : ch
      } else {
        lastWord = ''
      }
      lastNonWs = ch
    }
    i += 1
  }

  return out.join('')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
}

module.exports = { stripJsComments }
