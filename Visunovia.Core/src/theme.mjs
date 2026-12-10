// 主题包（Theme Pack）内核。
//
// 设计目标
//  1. 一套「语义 token 契约」，编辑器 UI 与 VN 舞台各自独立取数：
//       - 编辑器 UI 主题（editor scope）  → --vn-*
//       - VN 场景舞台主题（stage scope）  → --vn-stage-*
//     两个 scope 互不影响：换编辑器皮肤不会改变游戏画面，换舞台主题也不会改
//     编辑器面板颜色。这是本模块存在的首要理由。
//  2. 主题包是**纯数据**（JSON 可序列化），可内置、可从项目里加载、可由用户
//     导入导出；渲染只需要 `tokensToCssText()`，不需要 DOM。
//  3. 解析结果可预测：`extends` 链自底向上合并，子包覆盖父包；未知 token 名
//     直接报错（拼错 token 是主题作者最常见的错误，静默忽略最难排查）。
//
// 本文件保持纯 ESM、零依赖、零宿主 API（不碰 document），因此 Core 可以在
// Node 测试、编辑器、播放器三处共用。

/* ---------------------------------------------------------------------------
 * 1. Token 契约
 * ------------------------------------------------------------------------- */

// 每个 token：key（包内写法，kebab-case）、目标 CSS 变量名、用途说明。
// 变量名由 key 自动派生，前缀区分 scope，避免两个 scope 抢同一个变量。

/** 编辑器 UI 主题的 token 白名单。 */
export const EDITOR_TOKENS = Object.freeze({
  // 表面（由暗到亮的一整套层级）
  'bg': '--vn-bg',
  'bg-elevated': '--vn-bg-elevated',
  'surface': '--vn-surface',
  'surface-muted': '--vn-surface-muted',
  'surface-sunken': '--vn-surface-sunken',
  'panel-header': '--vn-panel-header',
  'toolbar': '--vn-toolbar',
  'canvas-bg': '--vn-canvas-bg',
  'canvas-grid': '--vn-canvas-grid',
  // 文本
  'text': '--vn-text',
  'text-soft': '--vn-text-soft',
  'text-muted': '--vn-text-muted',
  'text-disabled': '--vn-text-disabled',
  'text-inverse': '--vn-text-inverse',
  // 描边
  'border': '--vn-border',
  'border-strong': '--vn-border-strong',
  'divider': '--vn-divider',
  // 交互
  'accent': '--vn-accent',
  'accent-hover': '--vn-accent-hover',
  'accent-pressed': '--vn-accent-pressed',
  'accent-text': '--vn-accent-text',
  'accent-soft': '--vn-accent-soft',
  'hover': '--vn-hover',
  'hover-strong': '--vn-hover-strong',
  'selection': '--vn-selection',
  'selection-text': '--vn-selection-text',
  'focus-ring': '--vn-focus-ring',
  // 语义色
  'danger': '--vn-danger',
  'danger-text': '--vn-danger-text',
  'danger-soft': '--vn-danger-soft',
  'warning': '--vn-warning',
  'warning-text': '--vn-warning-text',
  'warning-soft': '--vn-warning-soft',
  'success': '--vn-success',
  'success-text': '--vn-success-text',
  'success-soft': '--vn-success-soft',
  'info': '--vn-info',
  // 效果
  'shadow-1': '--vn-shadow-1',
  'shadow-2': '--vn-shadow-2',
  'scrim': '--vn-scrim',
  // 几何 / 排版（主题包也能改密度，不只是配色）
  'radius-sm': '--vn-radius-sm',
  'radius-md': '--vn-radius-md',
  'radius-lg': '--vn-radius-lg',
  'border-width': '--vn-border-width',
  'control-height': '--vn-control-height',
  'font-ui': '--vn-font-ui',
  'font-mono': '--vn-font-mono',
  'font-size': '--vn-font-size',
  'font-size-sm': '--vn-font-size-sm',
  'letter-spacing': '--vn-letter-spacing',
  'scrollbar-thumb': '--vn-scrollbar-thumb',
  'scrollbar-track': '--vn-scrollbar-track',
})

/** VN 场景舞台（游戏画面）的 token 白名单，与编辑器主题完全隔离。 */
export const STAGE_TOKENS = Object.freeze({
  'background': '--vn-stage-background',
  'backdrop': '--vn-stage-backdrop',
  'text': '--vn-stage-text',
  'text-muted': '--vn-stage-text-muted',
  'name': '--vn-stage-name',
  'name-text': '--vn-stage-name-text',
  'dialogue-bg': '--vn-stage-dialogue-bg',
  'dialogue-border': '--vn-stage-dialogue-border',
  'dialogue-radius': '--vn-stage-dialogue-radius',
  'dialogue-opacity': '--vn-stage-dialogue-opacity',
  'dialogue-accent': '--vn-stage-dialogue-accent',
  'choice-bg': '--vn-stage-choice-bg',
  'choice-hover': '--vn-stage-choice-hover',
  'choice-border': '--vn-stage-choice-border',
  'choice-text': '--vn-stage-choice-text',
  'hud-bg': '--vn-stage-hud-bg',
  'hud-text': '--vn-stage-hud-text',
  'shadow': '--vn-stage-shadow',
  'font': '--vn-stage-font',
  'font-size': '--vn-stage-font-size',
  'history-bg': '--vn-stage-history-bg',
  'advance-icon': '--vn-stage-advance-icon',
})

const ALL_TOKENS = { editor: EDITOR_TOKENS, stage: STAGE_TOKENS }

/** 主题皮肤（几何形态）——配色之外的第二层，决定「像不像 Unity」。 */
export const SKINS = Object.freeze(['default', 'unity', 'compact', 'studio'])

export const PLAYER_TITLE_ACTIONS = Object.freeze(['start', 'load', 'settings', 'gallery', 'about', 'quit'])

export function normalizePlayerUiLayout(raw) {
  if (!isPlainObject(raw)) return null
  const { title, ending, palette, buttons } = raw
  const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : ''
  const hex = (value, fallback) => /^#[0-9a-f]{6}$/i.test(String(value ?? '')) ? String(value) : fallback
  return {
    title: {
      heading: text(title?.heading, 120),
      subtitle: text(title?.subtitle, 180),
      align: title?.align === 'left' || title?.align === 'right' ? title.align : 'center',
      position: title?.position === 'top' || title?.position === 'bottom' ? title.position : 'center',
    },
    ending: {
      heading: text(ending?.heading, 120),
      returnLabel: text(ending?.returnLabel, 80),
      quitLabel: text(ending?.quitLabel, 80),
      showQuit: ending?.showQuit !== false,
    },
    palette: {
      background: hex(palette?.background, '#191922'),
      text: hex(palette?.text, '#f5f4ff'),
      accent: hex(palette?.accent, '#c9a3f2'),
    },
    buttons: Object.fromEntries(PLAYER_TITLE_ACTIONS.map((action) => [action, {
      visible: action === 'start' || buttons?.[action]?.visible !== false,
      label: text(buttons?.[action]?.label, 80),
    }])),
  }
}

/* ---------------------------------------------------------------------------
 * 2. 校验
 * ------------------------------------------------------------------------- */

const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
// 会提前结束声明或开启规则的字符。
const FORBIDDEN_VALUE = /[;{}]|\/\*|\*\//
// token 值必须是纯样式值，不能变成「取资源」的入口：
//   - url()/image-set() 会让编辑器/播放器在加载第三方主题时发起外部请求；
//   - @import 会拉取整张外部样式表；
//   - expression()/javascript: 是旧浏览器里的脚本执行面。
// 检查前先还原 CSS 转义、压掉所有空白并转小写，`u r l (`、`URL (`、
// `@ import`、`u\72l(` 之类的变体同样会被拦住；正常颜色/渐变/字体栈/阴影
// 不含这些子串，不受影响。
const FORBIDDEN_CSS_CONSTRUCTS = ['url(', 'image-set(', '@import', 'expression(', 'javascript:']

// CSS 允许反斜杠转义（`u\72l(`、`\75 rl(`）。只在检查时还原，不改变原值；
// 否则第三方包可以用转义绕过上面的关键字检查。
function decodeCssEscapesForCheck(text) {
  return text
    .replace(/\\([0-9a-f]{1,6})[ \t\r\n\f]?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/\\([\s\S])/g, '$1')
}

function hasForbiddenCssValue(value) {
  if (FORBIDDEN_VALUE.test(value)) return true
  const squashed = decodeCssEscapesForCheck(String(value)).replace(/\s+/g, '').toLowerCase()
  return FORBIDDEN_CSS_CONSTRUCTS.some((construct) => squashed.includes(construct))
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function validateTokenMap(source, scope, errors, path) {
  if (source === undefined) return
  if (!isPlainObject(source)) {
    errors.push(`${path}.tokens must be an object`)
    return
  }
  const known = ALL_TOKENS[scope]
  for (const [key, value] of Object.entries(source)) {
    if (!Object.prototype.hasOwnProperty.call(known, key)) {
      const suggestion = Object.keys(known)
        .filter((candidate) => candidate.startsWith(key.split('-')[0]))
        .slice(0, 4)
      errors.push(`${path}.tokens: unknown token "${key}"${suggestion.length ? ` (did you mean ${suggestion.join(' / ')}?)` : ''}`)
      continue
    }
    if (typeof value !== 'string' || !value.trim()) {
      errors.push(`${path}.tokens["${key}"] must be a non-empty string`)
      continue
    }
    if (hasForbiddenCssValue(value)) {
      errors.push(
        `${path}.tokens["${key}"] must not contain ";", "{", "}", comments, url(), image-set(), @import, expression() or javascript: (CSS injection guard)`,
      )
    }
    if (value.length > 200) {
      errors.push(`${path}.tokens["${key}"] is unreasonably long (max 200 chars)`)
    }
  }
}

/**
 * 校验一个主题包定义。返回 { ok, errors }，不抛异常，便于 UI 直接展示。
 */
export function validateThemePack(raw, path = 'pack') {
  const errors = []
  if (!isPlainObject(raw)) {
    return { ok: false, errors: [`${path} must be an object`] }
  }
  if (typeof raw.id !== 'string' || !PACK_ID_PATTERN.test(raw.id)) {
    errors.push(`${path}.id must match ${PACK_ID_PATTERN}`)
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    errors.push(`${path}.name must be a non-empty string`)
  }
  if (raw.mode !== undefined && raw.mode !== 'dark' && raw.mode !== 'light') {
    errors.push(`${path}.mode must be "dark" or "light"`)
  }
  if (raw.skin !== undefined && !SKINS.includes(raw.skin)) {
    errors.push(`${path}.skin must be one of ${SKINS.join(', ')}`)
  }
  if (raw.extends !== undefined && (typeof raw.extends !== 'string' || !PACK_ID_PATTERN.test(raw.extends))) {
    errors.push(`${path}.extends must be a pack id`)
  }
  if (raw.editor !== undefined && !isPlainObject(raw.editor)) {
    errors.push(`${path}.editor must be an object`)
  }
  if (raw.stage !== undefined && !isPlainObject(raw.stage)) {
    errors.push(`${path}.stage must be an object`)
  }
  validateTokenMap(raw.editor?.tokens, 'editor', errors, `${path}.editor`)
  validateTokenMap(raw.stage?.tokens, 'stage', errors, `${path}.stage`)
  if (raw.editor?.skin !== undefined && !SKINS.includes(raw.editor.skin)) {
    errors.push(`${path}.editor.skin must be one of ${SKINS.join(', ')}`)
  }
  if (!raw.editor?.tokens && !raw.stage?.tokens && !raw.extends) {
    errors.push(`${path} defines neither editor tokens, stage tokens, nor an extends chain`)
  }
  return { ok: errors.length === 0, errors }
}

/**
 * 规范化：只保留契约内的字段，token 名/值原样保留（已校验）。
 * 校验失败时抛错——调用方要么先 validateThemePack，要么接受异常。
 */
export function normalizeThemePack(raw) {
  const result = validateThemePack(raw)
  if (!result.ok) throw new Error(`invalid theme pack: ${result.errors.join('; ')}`)
  const extendsId = raw.extends || ''
  const normalized = {
    id: raw.id,
    name: raw.name.trim(),
    version: Number.isFinite(raw.version) ? raw.version : 1,
    author: typeof raw.author === 'string' ? raw.author : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    skin: raw.skin || 'default',
    extends: extendsId,
    editor: {
      skin: raw.editor?.skin || raw.skin || 'default',
      tokens: { ...(raw.editor?.tokens || {}) },
    },
    stage: {
      tokens: { ...(raw.stage?.tokens || {}) },
    },
  }
  // 根包才补默认 mode；派生包不写 mode 表示「继承父包」，这样浅色父包
  // 派生的子包不会在规范化阶段被悄悄钉成 dark（显式 mode 仍然优先）。
  if (raw.mode) normalized.mode = raw.mode
  else if (!extendsId) normalized.mode = 'dark'
  return normalized
}

/* ---------------------------------------------------------------------------
 * 3. 解析（extends 链 + 默认值）
 * ------------------------------------------------------------------------- */

/**
 * 沿 extends 链解析出最终 token 表。
 * @param {Map<string, object>|Record<string, object>} packs 已规范化的包集合
 * @param {string} id 要解析的包 id
 * @returns {{ id: string, name: string, mode: string, skin: string, editor: Record<string,string>, stage: Record<string,string>, chain: string[] }}
 */
export function resolveThemePack(packs, id) {
  const lookup = packs instanceof Map ? packs : new Map(Object.entries(packs || {}))
  const chain = []
  const visiting = new Set()
  let cursor = id
  let editor = {}
  let stage = {}
  let mode = ''
  let skin = 'default'
  let name = id

  while (cursor) {
    if (visiting.has(cursor)) throw new Error(`theme pack extends cycle: ${[...chain, cursor].join(' -> ')}`)
    visiting.add(cursor)
    const pack = lookup.get(cursor)
    if (!pack) throw new Error(`unknown theme pack: ${cursor}`)
    chain.unshift(cursor)
    // 自底向上：先父后子，子包覆盖父包
    editor = { ...pack.editor?.tokens, ...editor }
    stage = { ...pack.stage?.tokens, ...stage }
    // mode 沿继承链取「最近的显式值」：链从子包往父包走，第一次遇到的
    // 声明就是子包优先；整条链都没写才回落到 dark。
    if (!mode && (pack.mode === 'dark' || pack.mode === 'light')) mode = pack.mode
    if (chain.length === 1) {
      skin = pack.skin || skin
    }
    if (pack.id === id) {
      name = pack.name || id
      skin = pack.editor?.skin || pack.skin || skin
    }
    cursor = pack.extends || ''
  }

  return { id, name, mode: mode || 'dark', skin, editor, stage, chain }
}

/* ---------------------------------------------------------------------------
 * 4. 渲染
 * ------------------------------------------------------------------------- */

/**
 * token 值里允许引用其它变量（例如 "var(--vn-bg)"），但禁止注入声明或引用
 * 外部资源。即使调用方跳过了 validateThemePack，渲染层也会再挡一次。
 */
function safeValue(value) {
  const text = String(value ?? '').trim()
  if (!text || hasForbiddenCssValue(text)) return ''
  return text
}

/**
 * 把一个 scope 的 token 表渲染成 CSS 声明块（不含选择器）。
 * @param {'editor'|'stage'} scope
 */
export function tokensToCssDeclarations(tokens, scope = 'editor') {
  const map = ALL_TOKENS[scope]
  if (!map) throw new Error(`unknown theme scope: ${scope}`)
  const lines = []
  for (const [key, value] of Object.entries(tokens || {})) {
    const variable = map[key]
    const safe = safeValue(value)
    if (!variable || !safe) continue
    lines.push(`  ${variable}: ${safe};`)
  }
  return lines.join('\n')
}

/**
 * 渲染成完整规则：`selector {\n  --vn-…: …;\n}`。
 * selector 由调用方给（编辑器用 `:root`，舞台用 `[data-vn-scope="stage"]`）。
 */
export function themeToCssText({ tokens, scope = 'editor', selector }) {
  const body = tokensToCssDeclarations(tokens, scope)
  if (!body) return ''
  return `${selector} {\n${body}\n}`
}

/** 把解析后的包拆成「编辑器 / 舞台」两段 CSS，供一次性注入。 */
export function resolvedPackToCss(resolved, { editorSelector = ':root', stageSelector = '[data-vn-scope="stage"]' } = {}) {
  return {
    editorCss: themeToCssText({ tokens: resolved.editor, scope: 'editor', selector: editorSelector }),
    stageCss: themeToCssText({ tokens: resolved.stage, scope: 'stage', selector: stageSelector }),
  }
}

/* ---------------------------------------------------------------------------
 * 5. 无障碍校验（主题作者最容易搞砸的地方）
 * ------------------------------------------------------------------------- */

function parseHex(value) {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value || '').trim())
  if (!match) return null
  const hex = match[1].length === 3 ? match[1].split('').map((c) => c + c).join('') : match[1]
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  }
}

function channelLuminance(channel) {
  const value = channel / 255
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

/** WCAG 相对亮度；非 #hex 颜色（rgba()、var()）返回 null。 */
export function relativeLuminance(color) {
  const rgb = parseHex(color)
  if (!rgb) return null
  return 0.2126 * channelLuminance(rgb.r) + 0.7152 * channelLuminance(rgb.g) + 0.0722 * channelLuminance(rgb.b)
}

/** WCAG 对比度；任一颜色无法解析时返回 null（调用方跳过检查）。 */
export function contrastRatio(foreground, background) {
  const a = relativeLuminance(foreground)
  const b = relativeLuminance(background)
  if (a === null || b === null) return null
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

/**
 * 检查一个包（解析后）的关键对比度。
 * 只检查能解析成 #hex 的组合，rgba 背景会自动跳过。
 */
export function auditPackContrast(resolved) {
  const pairs = [
    ['editor text on bg', resolved.editor.text, resolved.editor.bg, 4.5],
    ['editor text on surface', resolved.editor.text, resolved.editor.surface, 4.5],
    ['editor text on surface-muted', resolved.editor.text, resolved.editor['surface-muted'], 4.5],
    ['editor muted on bg', resolved.editor['text-muted'], resolved.editor.bg, 3],
    ['editor accent-text on accent', resolved.editor['accent-text'], resolved.editor.accent, 3],
    ['editor selection-text on selection', resolved.editor['selection-text'], resolved.editor.selection, 3],
    ['stage text on dialogue-bg', resolved.stage.text, resolved.stage['dialogue-bg'], 3],
    ['stage choice-text on choice-bg', resolved.stage['choice-text'], resolved.stage['choice-bg'], 3],
    ['stage name-text on name', resolved.stage['name-text'], resolved.stage['name'], 3],
  ]
  const results = []
  for (const [label, fg, bg, minimum] of pairs) {
    const ratio = contrastRatio(fg, bg)
    if (ratio === null) continue
    results.push({ label, ratio: Math.round(ratio * 100) / 100, minimum, ok: ratio >= minimum })
  }
  return results
}
