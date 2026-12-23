'use strict'

// The native stage has a fixed 1280x720 logical viewport. Compile its supported
// selectors once at export, never send expressions or CSS to the AOT runtime.
const nativeSelectors = new Map(Object.entries({
  '.vn-character-layer': 'stage', '.vn-background': 'background',
  '.vn-character-layer::after': 'vignette', '.vn-character': 'actor',
  '.vn-character[data-speaking="dimmed"]': 'dimmed',
  '.vn-character[data-speaking="active"]': 'active',
  '.vn-dialogue::before': 'panel', '.vn-dialogue-window::before': 'panel',
  '.vn-dialogue-text': 'line', '.vn-dialogue-text::after': 'advance',
  '.vn-dialogue-text:not([data-typing="true"]):not(:empty)::after': 'advance',
  '.vn-dialogue .speaker': 'name', '.vn-namebox': 'name',
  '.vn-namebox[data-role]::before': 'role', '.vn-dialogue .speaker[data-role]::before': 'role',
  '.vn-location': 'location', '.vn-scene-title': 'location',
  '.vn-location::before': 'hanger', '.vn-scene-title::before': 'hanger',
  '.vn-quick-menu': 'menu', '.vn-quick-button': 'badge',
  '.vn-choices': 'choices', '.vn-choice': 'choice', '.vn-choice:hover': 'choiceHover',
  '.vn-history-screen': 'history', '.vn-history-screen h2': 'historyTitle',
  '.vn-history-screen .vn-history-entry': 'entry', '.vn-history-screen .vn-history-speaker': 'byline',
  '.vn-history-screen .vn-history-avatar': 'portrait',
  '.vn-title-name': 'title', '.vn-title-meta': 'meta', '.vn-title-background': 'cover',
  '.vn-slot': 'slot', '.vn-screen': 'screen', '.vn-choice:hover:not(:disabled), .vn-choice:focus-visible:not(:disabled)': 'choiceHover',
}))
for (const pos of ['farleft', 'left', 'center', 'right', 'farright']) {
  nativeSelectors.set('.vn-pos-' + pos, pos)
  nativeSelectors.set('.vn-character.vn-pos-' + pos, pos)
}
const styleProperty = /^(?:left|right|top|bottom|width|height|min-height|min-width|max-width|margin-left|inset|border-width|gap|color|background(?:-color|-size)?|opacity|font-size|font-weight|line-height|letter-spacing|transform(?:-origin)?|filter)$/

// A small dimensional arithmetic grammar. Each term is either unitless or
// a length. Reject mixed sums, invalid divisions and unbounded recursion.
function scalar(source, basis, em = 16, unitless = false) {
  if (!source || source.length > 1024) return
  const token = /\s*(?:(\d+(?:\.\d+)?|\.\d+)(px|cqw|cqh|vw|vh|em|%)?|(calc|min|max|clamp)|([()+*/,\-]))/iy
  let at = 0, steps = 0, op, value
  function next() {
    token.lastIndex = at
    if (++steps > 160) throw Error()
    if (at === source.length) { op = ''; return }
    const m = token.exec(source)
    if (!m) throw Error()
    at = token.lastIndex
    op = (m[3] || m[4] || 'n').toLowerCase()
    if (op === 'n') {
      const unit = m[2]?.toLowerCase()
      const factor = unit === '%' ? basis / 100 : unit === 'em' ? em :
        unit === 'cqw' || unit === 'vw' ? 12.8 : unit === 'cqh' || unit === 'vh' ? 7.2 : 1
      value = { n: Number(m[1]) * factor, length: !!unit && !(unitless && unit === '%') }
    }
  }
  function atom(depth) {
    if (depth > 16) throw Error()
    const name = op, term = value
    next()
    if (name === 'n') return term
    if (name === '-' || name === '+') {
      const item = atom(depth + 1)
      return { ...item, n: name === '-' ? -item.n : item.n }
    }
    if (name !== '(') {
      if (!['calc', 'min', 'max', 'clamp'].includes(name) || op !== '(') throw Error()
      next()
    }
    const args = [sum(depth + 1)]
    while (op === ',') { next(); args.push(sum(depth + 1)) }
    if (op !== ')' || args.some(arg => arg.length !== args[0].length)) throw Error()
    next()
    const ns = args.map(arg => arg.n)
    let n
    if (name === 'min') n = Math.min(...ns)
    else if (name === 'max') n = Math.max(...ns)
    else if (name === 'clamp' && ns.length === 3) n = Math.max(ns[0], Math.min(ns[1], ns[2]))
    else if ((name === 'calc' || name === '(') && ns.length === 1) n = ns[0]
    else throw Error()
    return { n, length: args[0].length }
  }
  function product(depth) {
    let a = atom(depth)
    while (op === '*' || op === '/') {
      const divide = op === '/'
      next()
      const b = atom(depth)
      if ((b.length && (divide || a.length)) || (divide && !b.n)) throw Error()
      a = { n: divide ? a.n / b.n : a.n * b.n, length: a.length || b.length }
    }
    return a
  }
  function sum(depth) {
    const a = product(depth)
    while (op === '+' || op === '-') {
      const sign = op === '+' ? 1 : -1
      next()
      const b = product(depth)
      if (a.length !== b.length) throw Error()
      a.n += sign * b.n
    }
    return a
  }
  try {
    next()
    const a = atom(0)
    if (!op && Number.isFinite(a.n) && (a.n === 0 || a.length !== unitless))
      return Math.round(a.n * 1e5) / 1e5
  } catch { /* Omit unsupported or malformed values, retaining the native fallback. */ }
}

function transform(text, style) {
  if (!text) return
  if (text === 'none') { style.angle = style.dx = style.dy = 0; return }
  const percent = '([+-]?(?:\\d+|\\d*\\.\\d+))%'
  const move = new RegExp('^translate([XY]?)\\(\\s*' + percent + '(?:\\s*,\\s*' + percent + ')?\\s*\\)\\s*', 'i').exec(text)
  const rest = move ? text.slice(move[0].length) : text
  const rotate = /^rotate\(\s*([+-]?(?:\d+|\d*\.\d+))deg\s*\)$/i.exec(rest)
  if (rest && !rotate) return
  if (rotate && Math.abs(+rotate[1]) <= 360) style.angle = +rotate[1]
  if (!move || Math.abs(+move[2]) > 300 || Math.abs(+(move[3] || 0)) > 300) return
  if (move[1].toLowerCase() === 'y') style.dy = +move[2] / 100
  else {
    style.dx = +move[2] / 100
    if (move[3]) style.dy = +move[3] / 100
  }
}

function pair(value) {
  let depth = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++
    else if (value[i] === ')') depth--
    else if (depth === 0 && /\s/.test(value[i])) return [value.slice(0, i), value.slice(i).trim()]
  }
  return []
}

function compileStyles(theme, rules, resolve, color) {
  const styles = {}
  const putColor = (key, css) => {
    const ink = color(css ?? '')
    if (ink) (theme.colors ??= {})[key] = ink
  }
  const palette = { line: 'text', name: 'name-text', role: 'role-text', location: 'location-color',
    choice: 'choice-text', choiceHover: 'choice-hot', entry: 'history-text', byline: 'history-speaker', historyTitle: 'history-title',
    title: 'title-text', meta: 'title-meta', slot: 'slot-text' }
  // Parent sizes must already be known for percentage lengths, irrespective of source order.
  for (const key of new Set(nativeSelectors.values())) {
    const rule = rules.get(key)
    if (!rule) continue
    const read = k => resolve(rule.get(k))
    const s = {}
    function put(k, v, min = -4096, max = 4096) { if (v >= min && v <= max) s[k] = v }
    const actor = ['actor','left','right','center','farleft','farright'].includes(key)
    const [w,h] = actor ? [styles.stage?.width ?? 1024, styles.stage?.height ?? 576] :
      key === 'role' ? [styles.name?.width ?? 157.867, styles.name?.height ?? 53.333] :
      key === 'hanger' ? [styles.location?.width ?? 259.413, styles.location?.height ?? 75.093] : [1280,720]
    const font = scalar(read('font-size'), 16)
    if (['line','location','role','name','entry','byline','historyTitle','choice','title','meta'].includes(key)) {
      put('font', font, 6, 120)
      const weight = read('font-weight')
      if (/^(?:[1-9]00|bold|normal)$/.test(weight)) s.bold = weight === 'bold' || +weight >= 600
      const tracking = read('letter-spacing')
      if (tracking?.endsWith('em')) put('tracking', scalar(tracking, 1, 1), -.3, 1)
      else put('spacing', scalar(tracking, 0), -20, 40)
      if (key === 'line') {
        const height = read('line-height')
        put('leading', scalar(height, 1, 1, true) ?? scalar(height, font, font) / font, .8, 4)
      }
    }
    if (palette[key]) putColor(palette[key], read('color'))
    if (['choices','history','background','slot','screen','cover'].includes(key))
      putColor(key + '-fill', read('background-color') ?? read('background'))
    if (key === 'entry') put('height', scalar(read('min-height'), h), 32, 320)
    if (key === 'portrait') {
      put('width', scalar(read('width'), w), 16, 112)
      put('height', scalar(read('height'), h), 16, 112)
    }
    if (['stage','background','location','hanger','panel','name','role','line','menu','badge','advance'].includes(key) || actor) {
      for (const p of ['left','top','right','bottom','width','height']) {
        const v = read(p) ?? (p === 'height' && key === 'line' ? read('min-height') : undefined)
        put(p, scalar(v, ['left','right','width'].includes(p) ? w : h), p === 'width' || p === 'height' ? 1 : -4096)
      }
      transform(read('transform'), s)
      const origin = read('transform-origin')
      if (origin) {
        const [x,y] = pair(origin)
        put('originX', scalar(x, s.width))
        put('originY', scalar(y, s.height))
      }
      if (read('background-size') === '100% 100%') s.stretch = true
      if (read('background-size') === 'contain') s.stretch = false
      put('opacity', scalar(read('opacity'), 1, 1, true), 0, 1)
    }
    if (key === 'dimmed' || key === 'active') {
      const brightness = /^brightness\(\s*([\d.]+%?)\s*\)/i.exec(read('filter'))?.[1]
      put('brightness', scalar(brightness, 1, 1, true), 0, 1)
    }
    if (key === 'choices' || key === 'menu') put('gap', scalar(read('gap'), w), 0, 128)
    if (key === 'choice') {
      put('min', scalar(read('min-width'), w), 48, 1240)
      put('max', scalar(read('max-width'), w), 48, 1240)
    }
    if (key === 'advance') put('margin', scalar(read('margin-left'), w), -128, 128)
    if (key === 'vignette') {
      put('inset', scalar(read('inset'), w), -128, 128)
      put('border', scalar(read('border-width'), w), 0, 256)
    }
    if (Object.keys(s).length) styles[key] = s
  }
  if (Object.keys(styles).length) theme.styles = styles
}

module.exports = { nativeSelectors, styleProperty, compileStyles }
