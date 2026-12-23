'use strict'

// Convert the static subset of the project UI into data. Never run a browser,
// fetch a URL, or copy the CSS, script or HTML into the native package.
const fs = require('node:fs/promises')
const { crc32 } = require('node:zlib')
const { nativeSelectors, styleProperty, compileStyles } = require('./nativeThemeStyles.cjs')

const MiB = 1024 * 1024
const skinNames = [
  'dialogue', 'vignette', 'name-tag', 'attribute-tag', 'deco', 'deco-left', 'attr-deco-left', 'location', 'end-icon',
  'menu-bar', 'menu-deco', 'btn-skip', 'btn-skip-on', 'btn-auto', 'btn-auto-on', 'btn-log', 'btn-log-on',
  'btn-hide', 'btn-settings', 'btn-settings-on', 'btn-menu', 'btn-menu-on',
  'popup-panel', 'popup-btn', 'popup-hover', 'logo',
  'log-frame', 'log-paper', 'log-title', 'log-chain', 'log-btn', 'log-portrait',
]

// Only top-level declarations apply unconditionally. Keep quoted delimiters
// and semicolons in url(data:...) together, even when the URL isn't quoted.
function declarations(css) {
  const vars = new Map(), faces = [], rules = new Map(), important = new WeakMap()
  let start = 0, depth = 0, parentheses = 0, target, prefix = ''
  const delimiter = /\/\*|["'(){};]/g
  for (let match; (match = delimiter.exec(css));) {
    const token = match[0]
    if (token === '/*') {
      const end = css.indexOf('*/', delimiter.lastIndex)
      if (end < 0) break
      prefix += css.slice(start, match.index)
      start = delimiter.lastIndex = end + 2
      continue
    }
    if (token === '"' || token === "'") {
      let end = delimiter.lastIndex
      while (end < css.length && css[end] !== token) end += css[end] === '\\' ? 2 : 1
      delimiter.lastIndex = end + 1
      continue
    }
    if (token === '(') { parentheses++; continue }
    if (token === ')') { parentheses = Math.max(0, parentheses - 1); continue }
    if (parentheses) continue
    const part = (prefix + css.slice(start, match.index)).trim()
    prefix = ''
    start = delimiter.lastIndex
    if (token === '{') {
      if (++depth !== 1) continue
      if (/^@font-face$/i.test(part) && faces.length < 128) {
        const face = new Map()
        target = [face]
        faces.push(face)
      } else {
        target = []
        if (part.length > 4096) continue
        // Never split a comma within :is(), :has(), :not(), etc. A nested
        // selector is not an unconditional rule for the stage.
        for (const selector of part.includes('(') ? [part] : part.split(',')) {
          const name = selector.trim().replaceAll("'", '"').replace(/\s+/g, ' ')
          if (/^(?:html|body|:root|\.vn-stage|\.player-stage)$/.test(name)) {
            if (!target.includes(vars)) target.push(vars)
          } else if (nativeSelectors.has(name)) {
            const group = nativeSelectors.get(name)
            if (!rules.has(group)) rules.set(group, new Map())
            const rule = rules.get(group)
            if (!target.includes(rule)) target.push(rule)
          }
        }
      }
      continue
    }
    if (depth === 1 && target?.length) {
      const colon = part.indexOf(':')
      const key = part.slice(0, colon).trim()
      if (colon > 0) {
        const raw = part.slice(colon + 1)
        const priority = /!important\s*$/i.test(raw)
        for (const map of target) {
          const scoped = map !== vars && !faces.includes(map)
          if (map.size >= 4096 || (scoped ? raw.length > 4096 || !styleProperty.test(key)
            : !/^(?:--[\w-]{1,128}|font-family|src)$/.test(key))) continue
          if (priority) {
            if (!important.has(map)) important.set(map, new Set())
            important.get(map).add(key)
          } else if (important.get(map)?.has(key)) continue
          map.set(key, raw.replace(/!important\s*$/i, '').trim())
        }
      }
    }
    if (token === '}') depth = Math.max(0, depth - 1)
  }
  return { vars, faces, rules }
}

function resolve(vars, key, value = vars.get(key)) {
  // Bound both cycles and exponential substitutions. Large inline images
  // can be referenced as a whole but never interpolated into longer values.
  for (let i = 0; value && i < 16; i++) {
    if (!value.includes('var(')) return value
    if (value.length > 4096) return
    const start = value.indexOf('var(')
    let end = start + 4, depth = 1
    for (; depth && end < value.length; end++) {
      if (value[end] === '(') depth++
      if (value[end] === ')') depth--
    }
    if (depth) return
    const ref = /^\s*(--[\w-]+)\s*(?:,([\s\S]*))?$/.exec(value.slice(start + 4, end - 1))
    const replacement = ref && (vars.get(ref[1]) ?? ref[2]?.trim())
    if (!replacement || (replacement.length > 4096 && (start || end !== value.length))) return
    value = value.slice(0, start) + replacement + value.slice(end)
  }
}

function number(value, scale = 1) {
  if (value.length > 32 || !/^[+-]?(?:\d+|\d*\.\d+)%?$/.test(value)) return NaN
  return value.endsWith('%') ? Number(value.slice(0, -1)) / 100 * scale : Number(value)
}

function pixels(value) {
  return value.length <= 32 && /^(?:\d+|\d*\.\d+)(?:px)?$/i.test(value) ? Number.parseFloat(value) : NaN
}

function color(value) {
  if (value.length > 128) return
  if (/^transparent$/i.test(value)) return '#00000000'
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) {
    const hex = value.length < 6 ? value.slice(1).replace(/./g, '$&$&') : value.slice(1)
    return '#' + hex.toLowerCase().padEnd(8, 'f')
  }
  const parts = /^rgba?\(([^()]+)\)$/i.exec(value)?.[1].trim().split(/[,\s/]+/)
  if (!parts || (parts.length !== 3 && parts.length !== 4)) return
  const rgba = [...parts.slice(0, 3).map(s => number(s, 255)), number(parts[3] ?? '1') * 255]
  if (rgba.every(Number.isFinite)) {
    return '#' + rgba.map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('')
  }
}

function family(value) {
  if (!value || value.length > 128) return
  const name = value.trim().replace(/^(['"])(.*)\1$/, '$2')
  return name && /^[\p{L}\p{N}\p{M} ._-]{1,100}$/u.test(name) && !/^(sans-serif|serif|monospace|system-ui|inherit)$/i.test(name)
    ? name : undefined
}

function extractStyle(vars, tokens) {
  const theme = {}, colors = {}
  const aliases = {
    background: ['--vn-stage-background', '--vn-stage-bg'],
    text: ['--vn-dialogue-text', '--vn-stage-text', '--vn-text'],
    'dialogue-bg': ['--vn-dialogue-background', '--vn-stage-dialogue-bg', '--vn-frame'],
    'dialogue-border': ['--vn-dialogue-border', '--vn-stage-dialogue-border'],
    'dialogue-accent': ['--vn-dialogue-accent', '--vn-stage-dialogue-accent', '--vn-accent'],
    'choice-hover': ['--vn-stage-choice-hover', '--vn-accent-hover'],
  }
  for (const [key, token] of Object.entries(tokens)) {
    if (['dialogue-radius', 'dialogue-opacity', 'font', 'font-size', 'shadow'].includes(key)) continue
    for (const name of aliases[key] ?? [token]) {
      const parsed = color(resolve(vars, name) ?? '')
      if (parsed) { colors[key] = parsed; break }
    }
  }
  if (Object.keys(colors).length) theme.colors = colors
  const pick = (...keys) => keys.map(k => resolve(vars, k)).find(Boolean) ?? ''
  const radius = pixels(pick('--vn-dialogue-radius', tokens['dialogue-radius'], '--vn-radius'))
  const size = pixels(pick('--vn-dialogue-font-size', tokens['font-size']))
  const opacity = number(pick('--vn-dialogue-opacity', tokens['dialogue-opacity']))
  if (radius >= 0 && radius <= 512) theme.radius = radius
  if (size >= 6 && size <= 256) theme.fontSize = size
  if (opacity >= 0 && opacity <= 1) theme.opacity = opacity
  const fonts = pick('--vn-dialogue-font', tokens.font, '--vn-font')
  const families = fonts.length <= 2048 ? fonts.split(',').map(family).filter(Boolean).slice(0, 12) : []
  if (families.length) theme.families = families
  return theme
}

// The web player resolves asset URLs relative to UI/, stripping an optional UI/ prefix.
function resource(value, font = false) {
  if (!value || value.length > 512) return
  let name
  try { name = decodeURIComponent(value).replace(/^(?:\.\/)?(?:UI\/)?/i, '') }
  catch { return }
  if (/[\\:*?"<>|\x00-\x1f#%]/.test(name) || name.split('/').some(part => !part || /[. ]$/.test(part))) return
  if (font ? /^Fonts\/.+\.(?:ttf|otf)$/i.test(name) : /\.png$/i.test(name)) return 'UI/' + name
}

function localFont(src) {
  if (!src || src.length > 4096) return
  for (const match of src.matchAll(/\burl\(([^()]*)\)/gi)) {
    const relative = resource(match[1].trim().replace(/^(['"])(.*)\1$/, '$2'), true)
    if (relative) return relative
  }
}

function validFont(data, otf) {
  if (!data || data.length < 12 || data.readUInt32BE() !== (otf ? 0x4f54544f : 0x00010000)) return false
  const count = data.readUInt16BE(4)
  if (!count || count > 4096 || 12 + count * 16 > data.length) return false
  for (let pos = 12; pos < 12 + count * 16; pos += 16) {
    if (data.readUInt32BE(pos + 8) + data.readUInt32BE(pos + 12) > data.length) return false
  }
  return true
}

function pngPixels(data) {
  if (!data || data.length < 57 || data.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452') return 0
  const w = data.readUInt32BE(16), h = data.readUInt32BE(20)
  if (!w || !h || w > 8192 || h > 8192 || w * h > 16 * MiB) return 0
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
  if (!depths[data[25]]?.includes(data[24]) || data[26] || data[27] || data[28] > 1) return 0
  let image = false
  for (let pos = 8; pos + 12 <= data.length;) {
    const size = data.readUInt32BE(pos), type = data.toString('latin1', pos + 4, pos + 8)
    if ((pos > 8 && type === 'IHDR') || pos + size + 12 > data.length ||
        crc32(data.subarray(pos + 4, pos + size + 8)) !== data.readUInt32BE(pos + size + 8)) return 0
    pos += size + 12
    if (type === 'IDAT' && size) image = true
    if (type === 'IEND') return image && !size && pos === data.length ? w * h : 0
  }
  return 0
}

async function readNativeTheme(root, fileAt, warnings) {
  const entries = []
  for (const name of ['UI/index.html', 'UI/Theme/index.html', 'UI/Theme/dialogue.js']) {
    if (await fileAt(root, name, true)) {
      warnings.push('原生播放器仅导出静态主题，网页 UI 和 JavaScript 不会导出。')
      break
    }
  }
  async function read(relative, limit) {
    const file = await fileAt(root, relative, true)
    if (!file) return
    if ((await fs.stat(file)).size <= limit) {
      const data = await fs.readFile(file)
      if (data.length <= limit) return data
    }
    warnings.push('UI 主题文件过大，已跳过 ' + relative)
  }
  const css = await read('UI/Theme/theme.css', 8 * MiB)
  const layout = await read('UI/Theme/layout.json', MiB)
  if (!css && !layout) return { theme: undefined, entries }

  const { STAGE_TOKENS, normalizePlayerUiLayout } = await import('../../../Visunovia.Core/src/theme.mjs')
  const { vars, faces, rules } = declarations(css?.toString() ?? '')
  const theme = extractStyle(vars, STAGE_TOKENS)
  if (resolve(vars, '--vn-native-script') === 'enabled') theme.scriptBridge = true
  compileStyles(theme, rules, value => value && resolve(vars, null, value), color)
  for (const name of theme.families ?? []) {
    const face = faces.find(f => family(f.get('font-family'))?.toLowerCase() === name.toLowerCase())
    if (!face) continue
    const relative = localFont(face.get('src'))
    const otf = relative?.toLowerCase().endsWith('.otf')
    const data = relative && await read(relative, 64 * MiB)
    if (!validFont(data, otf)) {
      warnings.push('未找到可用的 UI/Fonts 字体 ' + name)
      continue
    }
    theme.fontFile = otf ? 'Theme/font.otf' : 'Theme/font.ttf'
    entries.push({ relative: theme.fontFile, data })
    break
  }

  let bytes = 0, pixels = 0
  for (const key of skinNames) {
    const value = resolve(vars, '--vn-stage-skin-' + key)
    if (!value || value === 'none') continue
    const url = /^url\(([^()]*)\)$/i.exec(value)?.[1].trim().replace(/^(['"])(.*)\1$/, '$2')
    const relative = resource(url)
    let data
    if (relative) data = await read(relative, 8 * MiB)
    else if (/^data:image\/png;base64,[\da-z+/]+={0,2}$/i.test(url)) data = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
    const count = pngPixels(data)
    if (!count || bytes + data.length > 32 * MiB || pixels + count > 32 * MiB) {
      warnings.push('原生 UI 皮肤缺失、无效或超限，已跳过 ' + key)
      continue
    }
    bytes += data.length
    pixels += count
    theme.skins ??= {}
    theme.skins[key] = 'Theme/' + key + '.png'
    entries.push({ relative: theme.skins[key], data })
  }
  if (layout) {
    let raw, normalized
    try {
      raw = JSON.parse(layout.toString().replace(/^\uFEFF/, ''))
      normalized = normalizePlayerUiLayout(raw)
    } catch { /* Optional, malformed layout. */ }
    if (normalized) {
      theme.layout = normalized
      // Match the native player's menu after validation, so a missing or
      // rejected image cannot silently opt a project into the extended UI.
      const extended = theme.skins?.dialogue && theme.skins.vignette && theme.skins['btn-log']
      const requested = id => raw.buttons?.[id] && normalized.buttons[id].visible
      if (!extended && ['settings', 'gallery', 'about'].some(requested))
        warnings.push('原生标题菜单暂不显示设置、画廊和关于按钮。')
      else if (requested('gallery')) warnings.push('原生标题菜单暂不显示画廊按钮。')
    } else warnings.push('UI/Theme/layout.json 无效，已忽略。')
  }
  if (css?.length && !Object.keys(theme).length && !warnings.some(w => w.includes('UI')))
    warnings.push('UI/Theme/theme.css 中未找到支持的静态主题设置，将使用默认主题。')
  return { theme: Object.keys(theme).length ? theme : undefined, entries }
}

module.exports = { readNativeTheme }
