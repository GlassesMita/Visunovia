import { safeCssValue } from '../../../Visunovia.Shared/playerInterfaceRuntime'

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml'
const MAX_MARKUP_LENGTH = 262_144
const MAX_STYLES_LENGTH = 65_536
const MAX_NODES = 2_048
const MAX_DEPTH = 48

const safeTags = new Set([
  'a', 'article', 'aside', 'b', 'blockquote', 'br', 'button', 'caption', 'code', 'col', 'colgroup',
  'dd', 'details', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'header', 'hr', 'i', 'img', 'kbd', 'label', 'li', 'main', 'mark', 'menu', 'nav', 'ol',
  'p', 'pre', 'rp', 'rt', 'ruby', 's', 'samp', 'section', 'small', 'span', 'strong', 'sub', 'summary',
  'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul', 'wbr',
])
const discardedSubtrees = new Set([
  'applet', 'audio', 'base', 'canvas', 'embed', 'frame', 'frameset', 'head', 'iframe', 'link', 'meta',
  'noscript', 'object', 'script', 'select', 'slot', 'template', 'textarea', 'title', 'video',
])
const textAttributes = new Set([
  'class', 'title', 'lang', 'dir', 'role', 'alt', 'width', 'height', 'colspan', 'rowspan', 'scope', 'datetime',
])
const blockedIds = new Set(['app', 'visunoviaPlayer'])
const actions = [
  'startGame', 'returnToTitle', 'advance', 'history', 'prefs', 'save', 'load', 'gamemenu', 'closeOverlay',
] as const
export type LegacyThemeAction = (typeof actions)[number]

const actionNames = new Set<string>(actions)
const aliases: ReadonlyMap<string, LegacyThemeAction> = new Map([
  ['start', 'startGame'],
  ['start-game', 'startGame'],
  ['return-to-title', 'returnToTitle'],
  ['settings', 'prefs'],
  ['game-menu', 'gamemenu'],
  ['close-overlay', 'closeOverlay'],
])

export function isLegacyThemeAction(value: unknown): value is LegacyThemeAction {
  return typeof value === 'string' && actionNames.has(value)
}

function themeAction(element: HTMLElement): LegacyThemeAction | undefined {
  const action = element.getAttribute('data-vn-action')?.trim()
  if (isLegacyThemeAction(action)) return action
  if (action && aliases.has(action)) return aliases.get(action)

  // Recognize expressions that only call one known method. The attribute itself
  // is never copied to the mounted element.
  const handler = element.getAttribute('onclick')
  if (!handler || handler.length > 200) return
  const method = /^\s*(?:return\s+)?(?:(?:window\.)?visunovia\.(?:client\.)?)?(startGame|returnToTitle|advance|closeOverlay)\s*\(\s*\)\s*;?\s*$/.exec(handler)?.[1]
  if (isLegacyThemeAction(method)) return method
  const overlay = /^\s*(?:return\s+)?(?:(?:window\.)?visunovia\.(?:client\.)?)?openOverlay\s*\(\s*(['"])(history|prefs|save|load|gamemenu)\1\s*\)\s*;?\s*$/.exec(handler)?.[2]
  if (isLegacyThemeAction(overlay)) return overlay
}

function themeImagePath(value: string): string | undefined {
  if (!value || value.length > 768) return
  let decoded: string
  try {
    decoded = decodeURIComponent(value.trim()).replace(/\\/g, '/')
  } catch {
    return
  }
  if (/[#?%:\u0000-\u001f\u007f]|\/\//.test(decoded)) return
  const apiPrefix = '/api/player/asset/'
  const candidate = decoded.startsWith(apiPrefix) ? decoded.slice(apiPrefix.length) : decoded.replace(/^(?:\.\/)+/, '')
  const relative = candidate.replace(/^\//, '')
  const projectRooted = /^(Assets|UI)\//i.test(relative)
  if (candidate.startsWith('/') && !projectRooted) return

  const parts = projectRooted ? [] : ['UI', 'Theme']
  for (const current of relative.split('/')) {
    if (!current || current === '.') continue
    if (current === '..') {
      if (!parts.length) return
      parts.pop()
    } else {
      parts.push(current)
    }
  }
  if (parts.length < 2 || !/^(Assets|UI)$/i.test(parts[0])) return
  if (!/\.(?:apng|avif|bmp|gif|ico|jpe?g|png|webp)$/i.test(parts.at(-1) || '')) return
  parts[0] = /^Assets$/i.test(parts[0]) ? 'Assets' : 'UI'
  return parts.join('/')
}

function copyAppearance(original: HTMLElement, output: HTMLElement) {
  for (const { name, value } of original.attributes) {
    if (value.length > 1_024 || name === 'data-vn-action') continue
    const normalId = name === 'id' && /^\S{1,128}$/.test(value) && !blockedIds.has(value)
    if (normalId || textAttributes.has(name) || /^(?:aria|data)-[a-z0-9_-]{1,48}$/.test(name)) {
      output.setAttribute(name, value)
    }
  }
  if (original.hidden) output.hidden = true
  if (original.localName === 'details' && original.hasAttribute('open')) output.setAttribute('open', '')

  for (const property of original.style) {
    const value = original.style.getPropertyValue(property)
    if (property.startsWith('--') && !/^--vn-ui-[a-z][a-z0-9-]{0,47}$/.test(property)) continue
    if (safeCssValue(value)) output.style.setProperty(property, value, original.style.getPropertyPriority(property))
  }
}

export interface LegacyThemeMarkup {
  fragment: DocumentFragment
  css: string
}

export function parseLegacyThemeMarkup(
  html: string,
  resolveAssetUrl: (relativePath: string) => string,
): LegacyThemeMarkup | null {
  if (!html || html.length > MAX_MARKUP_LENGTH || typeof document === 'undefined') return null

  // Template contents have no browsing context. They are only input to the
  // allowlist below and are never inserted into the Player's live document.
  const template = document.createElement('template')
  template.innerHTML = html
  const fragment = document.createDocumentFragment()
  let css = ''
  let remaining = MAX_NODES
  let hasContent = false

  function copy(node: Node, parent: Node, depth: number) {
    if (remaining-- <= 0 || depth >= MAX_DEPTH) return
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent || ''
      parent.appendChild(document.createTextNode(value))
      if (value.trim()) hasContent = true
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE || (node as Element).namespaceURI !== HTML_NAMESPACE) return

    const original = node as HTMLElement
    const tag = original.localName
    if (discardedSubtrees.has(tag)) return
    if (tag === 'style') {
      const value = original.textContent || ''
      if (css.length + value.length + 1 <= MAX_STYLES_LENGTH) css += value + '\n'
      return
    }
    if (!safeTags.has(tag)) {
      for (const child of original.childNodes) copy(child, parent, depth + 1)
      return
    }

    const output = document.createElement(tag)
    copyAppearance(original, output)
    const action = themeAction(original)
    if (tag === 'button') {
      const button = output as HTMLButtonElement
      button.type = 'button'
      button.disabled = original.hasAttribute('disabled')
    }
    if (action) {
      output.dataset.vnAction = action
      if (tag !== 'button') {
        output.setAttribute('role', 'button')
        output.tabIndex = 0
      }
    }
    if (tag === 'img') {
      const asset = themeImagePath(original.getAttribute('src') || '')
      if (!asset) return
      const image = output as HTMLImageElement
      image.src = resolveAssetUrl(asset)
    }
    if (output.attributes.length > 0 || tag === 'br' || tag === 'hr') hasContent = true
    parent.appendChild(output)
    for (const child of original.childNodes) copy(child, output, depth + 1)
  }

  for (const node of template.content.childNodes) copy(node, fragment, 0)
  return hasContent ? { fragment, css } : null
}
