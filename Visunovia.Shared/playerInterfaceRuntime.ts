const SCOPE_ATTRIBUTE = 'data-vn-interface-scope'
const SANDBOX_PAGE = 'player-interface-sandbox.html'
const MAX_SOURCE_LENGTH = 65_536
const MAX_CSS_RULES = 512
const SAFE_KEYFRAMES = /^vn-ui-[a-z][a-z0-9-]{0,47}$/
const SAFE_VARIABLE = /^--vn-ui-[a-z][a-z0-9-]{0,47}$/

const CSS_FUNCTIONS = new Set([
  'var', 'calc', 'min', 'max', 'clamp', 'round', 'mod', 'rem', 'sign', 'abs', 'sin', 'cos', 'tan',
  'asin', 'acos', 'atan', 'atan2', 'exp', 'log', 'sqrt', 'hypot', 'pow', 'env',
  'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'light-dark',
  'linear-gradient', 'radial-gradient', 'conic-gradient', 'repeating-linear-gradient',
  'repeating-radial-gradient', 'repeating-conic-gradient',
  'translate', 'translatex', 'translatey', 'translatez', 'translate3d', 'scale', 'scalex', 'scaley',
  'scalez', 'scale3d', 'rotate', 'rotatex', 'rotatey', 'rotatez', 'rotate3d', 'skew', 'skewx', 'skewy',
  'matrix', 'matrix3d', 'perspective', 'blur', 'brightness', 'contrast', 'drop-shadow', 'grayscale',
  'hue-rotate', 'invert', 'opacity', 'saturate', 'sepia', 'inset', 'circle', 'ellipse', 'polygon', 'path', 'rect',
  'repeat', 'minmax', 'fit-content', 'cubic-bezier', 'linear', 'steps', 'scroll', 'view', 'counter', 'counters',
])

export function safeCssValue(value: string): boolean {
  if (value.length > 2048 || /[\\{};\u0000-\u0008\u000b\u000e-\u001f]|\/\*|\*\//.test(value)) return false
  // Remove complete strings first. URL-capable syntaxes that take strings, for
  // example image-set(), still need an allowlisted outer function.
  const tokens = value.replace(/"[^"\r\n]*"|'[^'\r\n]*'/g, ' ')
  if (/["']/.test(tokens)) return false
  for (const match of tokens.matchAll(/([\w-]+)\(/g)) {
    const name = match[1].toLowerCase()
    if (!CSS_FUNCTIONS.has(name)) return false
    if (name === 'var') {
      const variable = /^\s*(--[\w-]+)[\t\n\r\f ]*[,)]/.exec(tokens.slice(match.index! + match[0].length))?.[1]
      if (!variable || !SAFE_VARIABLE.test(variable)) return false
    }
  }
  return true
}

type CssGlobals = Window & typeof globalThis

function filterCss(rules: CSSRuleList, view: CssGlobals, result: { count: number; rejected: number }, depth = 0): string {
  if (depth >= 8) {
    result.rejected += rules.length
    return ''
  }
  let output = ''
  for (const rule of rules) {
    if (++result.count > MAX_CSS_RULES) {
      result.rejected += 1
      break
    }

    if (rule instanceof view.CSSStyleRule) {
      const selector = rule.selectorText
      if (selector.length > 1024 || /\\|:host\b|::(?:part|slotted)\(/i.test(selector)) {
        result.rejected += 1
        continue
      }
      const declarations = filterDeclarations(rule.style, result)
      const nested = rule.cssRules ? filterCss(rule.cssRules, view, result, depth + 1) : ''
      if (declarations || nested) output += `${selector}{${declarations}${nested}}\n`
    } else if (rule instanceof view.CSSMediaRule || rule instanceof view.CSSSupportsRule || (
      typeof view.CSSContainerRule === 'function' && rule instanceof view.CSSContainerRule
    )) {
      const keyword = rule instanceof view.CSSMediaRule ? '@media' : rule instanceof view.CSSSupportsRule ? '@supports' : '@container'
      const condition = rule.conditionText
      const body = filterCss(rule.cssRules, view, result, depth + 1)
      if (!body) continue
      if (condition.length > 512 || /[\\{};]|\/\*/.test(condition)) result.rejected += 1
      else output += `${keyword} ${condition}{${body}}\n`
    } else if (rule instanceof view.CSSKeyframesRule && SAFE_KEYFRAMES.test(rule.name)) {
      const frames = Array.from(rule.cssRules)
        .filter((frame): frame is CSSKeyframeRule => frame instanceof view.CSSKeyframeRule)
        .map((frame) => `${frame.keyText}{${filterDeclarations(frame.style, result)}}`)
        .join('')
      output += `@keyframes ${rule.name}{${frames}}\n`
    } else {
      result.rejected += 1
    }
  }
  return output
}

function filterDeclarations(style: CSSStyleDeclaration, result: { rejected: number }): string {
  let declarations = ''
  for (const property of style) {
    const value = style.getPropertyValue(property)
    if ((property.startsWith('--') && !SAFE_VARIABLE.test(property)) || !safeCssValue(value)) {
      result.rejected += 1
      continue
    }
    declarations += `${property}:${value}${style.getPropertyPriority(property) === 'important' ? ' !important' : ''};`
  }
  return declarations
}

export interface PlayerInterfaceCssHandle {
  rejected: number
  supported: boolean
  dispose(): void
}

let scopeCounter = 0

export function mountPlayerInterfaceStyles(root: HTMLElement, css: string): PlayerInterfaceCssHandle {
  const empty = { rejected: 0, supported: true, dispose() {} }
  if (!css.trim()) return empty
  if (css.length > MAX_SOURCE_LENGTH) return { ...empty, rejected: 1 }
  const view = root.ownerDocument.defaultView
  const container = root.getRootNode()
  if (!view?.CSSStyleSheet || !('CSSScopeRule' in view) || container === root || !('adoptedStyleSheets' in container)) {
    return { ...empty, supported: false }
  }

  try {
    const sheet = new view.CSSStyleSheet()
    // Constructed sheets ignore @import without loading it. The source sheet is
    // never adopted, even temporarily. Only filtered CSS gets attached below.
    const imports = css.match(/@import\b/gi)?.length ?? 0
    sheet.replaceSync(css)
    const result = { count: 0, rejected: imports }
    const body = filterCss(sheet.cssRules, view, result)
    if (!body) return { ...empty, rejected: result.rejected }

    const scope = `p${++scopeCounter}`
    sheet.replaceSync(`@scope ([${SCOPE_ATTRIBUTE}="${scope}"]) { ${body} }`)
    const host = container as Document | ShadowRoot
    host.adoptedStyleSheets = [...host.adoptedStyleSheets, sheet]
    root.setAttribute(SCOPE_ATTRIBUTE, scope)
    return {
      rejected: result.rejected,
      supported: true,
      dispose() {
        host.adoptedStyleSheets = host.adoptedStyleSheets.filter((item) => item !== sheet)
        if (root.getAttribute(SCOPE_ATTRIBUTE) === scope) root.removeAttribute(SCOPE_ATTRIBUTE)
      },
    }
  } catch {
    return { ...empty, supported: false }
  }
}

export interface PlayerInterfaceScriptState {
  screen: string
  overlay?: string | null
  [key: string]: string | boolean | null | undefined
}

export interface PlayerInterfaceScriptResult {
  className: string
  styles: { id: string; styles: unknown }[]
}

export type PlayerInterfaceScriptError = 'unavailable' | 'runtime' | 'timeout'

export interface PlayerInterfaceScriptHandle {
  update(state: PlayerInterfaceScriptState): void
  dispose(): void
}

export type LegacyPlayerThemeAction = 'startGame' | 'returnToTitle'

export interface LegacyPlayerThemeResult {
  className: string
  action?: LegacyPlayerThemeAction
}

interface ScriptWorkerResult {
  className?: unknown
  styles?: unknown
  action?: unknown
}

function sanitizeScriptState(state: PlayerInterfaceScriptState, legacy: boolean): Record<string, string | boolean> {
  const clean: Record<string, string | boolean> = Object.create(null)
  clean.screen = typeof state.screen === 'string' ? state.screen.slice(0, 32) : ''
  clean.overlay = typeof state.overlay === 'string' ? state.overlay.slice(0, 32) : ''
  for (const [key, value] of Object.entries(state).slice(0, 16)) {
    if (typeof value === 'boolean' && key !== 'screen' && key !== 'overlay' && /^[a-z][a-zA-Z0-9]{0,31}$/.test(key)) {
      clean[key] = value
    }
  }
  if (legacy) {
    for (const key of ['language', 'title', 'version'] as const) {
      if (typeof state[key] === 'string') clean[key] = state[key].slice(0, 160)
    }
  }
  return clean
}

export function createPlayerInterfaceScript(
  code: string,
  onUpdate: (result: PlayerInterfaceScriptResult) => void,
  onError: (error: PlayerInterfaceScriptError) => void = () => {},
): PlayerInterfaceScriptHandle {
  return createScriptSession(code, false, (data) => {
    const className = typeof data.className === 'string' && /^(?:[a-zA-Z_][a-zA-Z0-9_-]{0,47})?$/.test(data.className) ? data.className : ''
    const styles = Array.isArray(data.styles) ? data.styles.slice(0, 48) : []
    onUpdate({ className, styles })
  }, onError)
}

export function createLegacyPlayerThemeScript(
  code: string,
  state: PlayerInterfaceScriptState,
  onUpdate: (result: LegacyPlayerThemeResult) => void,
  onError: (error: PlayerInterfaceScriptError) => void = () => {},
): Pick<PlayerInterfaceScriptHandle, 'dispose'> {
  const handle = createScriptSession(code, true, (data) => {
    handle.dispose()
    const className = typeof data.className === 'string' && data.className.length <= 256
      ? data.className.trim().split(/\s+/u).filter((name) => /^[\p{L}\p{M}\p{N}_-]{1,48}$/u.test(name)).slice(0, 8).join(' ')
      : ''
    const action = data.action === 'startGame' || data.action === 'returnToTitle' ? data.action : undefined
    onUpdate(action ? { className, action } : { className })
  }, onError)
  handle.update(state)
  return { dispose: handle.dispose }
}

function createScriptSession(
  code: string,
  legacy: boolean,
  onUpdate: (result: ScriptWorkerResult) => void,
  onError: (error: PlayerInterfaceScriptError) => void,
): PlayerInterfaceScriptHandle {
  let cancelled = false
  const empty = { update() {}, dispose() { cancelled = true } }
  if (!code.trim()) return empty
  if (code.length > MAX_SOURCE_LENGTH || typeof MessageChannel !== 'function' || typeof document === 'undefined') {
    queueMicrotask(() => { if (!cancelled) onError('unavailable') })
    return empty
  }

  const frame = document.createElement('iframe')
  const channel = new MessageChannel()
  let ready = false
  let busy = false
  let disposed = false
  let timer: ReturnType<typeof setTimeout>
  let latest: Record<string, string | boolean> | undefined
  let signature = ''

  function dispose() {
    disposed = true
    clearTimeout(timer)
    channel.port1.close()
    frame.remove()
  }

  function stop(error: PlayerInterfaceScriptError) {
    dispose()
    onError(error)
  }

  function submit() {
    if (!ready || !latest || busy || disposed) return
    const state = latest
    latest = undefined
    busy = true
    timer = setTimeout(() => stop('timeout'), 1_500)
    channel.port1.postMessage({ kind: 'run', code, state, legacy })
  }

  channel.port1.onmessage = ({ data }) => {
    if (data?.kind === 'ready' && !ready) {
      clearTimeout(timer)
      ready = true
      submit()
    } else if (busy && data?.kind === 'result') {
      clearTimeout(timer)
      busy = false
      if (!latest) onUpdate(data)
      submit()
    } else if (busy && data?.kind === 'error') {
      const reason = data.code === 'runtime' || data.code === 'timeout' ? data.code : 'unavailable'
      stop(reason)
    }
  }

  frame.hidden = true
  frame.title = 'Visunovia Player interface script'
  frame.sandbox.add('allow-scripts')
  frame.referrerPolicy = 'no-referrer'
  frame.addEventListener('load', () => {
    frame.contentWindow?.postMessage('visunovia-player-interface', '*', [channel.port2])
  }, { once: true })
  frame.src = new URL(SANDBOX_PAGE, document.baseURI).href
  timer = setTimeout(() => stop('unavailable'), 3_000)
  document.body.appendChild(frame)

  return {
    update(state) {
      if (disposed) return
      const clean = sanitizeScriptState(state, legacy)
      const nextSignature = JSON.stringify(clean)
      if (nextSignature === signature) return
      signature = nextSignature
      latest = clean
      submit()
    },
    dispose,
  }
}
