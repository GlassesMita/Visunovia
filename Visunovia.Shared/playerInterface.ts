const titleElements = [
  { id: 'title-background', label: '标题背景' },
  { id: 'title-name', label: '作品标题' },
  { id: 'title-version', label: '版本号' },
  { id: 'title-menu', label: '主菜单' },
  { id: 'title-start', label: '开始按钮' },
  { id: 'title-load', label: '读取按钮' },
  { id: 'title-settings', label: '设置按钮' },
  { id: 'title-gallery', label: '鉴赏按钮' },
  { id: 'title-about', label: '关于按钮' },
  { id: 'title-quit', label: '退出按钮' },
] as const

const stageElements = [
  { id: 'stage-background', label: '舞台背景' },
  { id: 'characters', label: '立绘层' },
  { id: 'dialogue', label: '对话框' },
  { id: 'speaker', label: '说话人' },
  { id: 'dialogue-text', label: '对白' },
  { id: 'quick-menu', label: '快捷菜单' },
  { id: 'quick-rollback', label: '回退按钮' },
  { id: 'quick-history', label: '历史按钮' },
  { id: 'quick-skip', label: '快进按钮' },
  { id: 'quick-auto', label: '自动按钮' },
  { id: 'quick-save', label: '存档按钮' },
  { id: 'quick-load', label: '读档按钮' },
  { id: 'quick-settings', label: '设置按钮' },
  { id: 'quick-hide', label: '隐藏界面按钮' },
  { id: 'quick-game-menu', label: '游戏菜单按钮' },
  { id: 'choices', label: '选项层' },
  { id: 'choice-button', label: '选项按钮' },
  { id: 'choice-timer', label: '选项倒计时' },
  { id: 'input-prompt', label: '输入提示' },
] as const

const saveLoadElements = [
  { id: 'overlay-title', label: '面板标题' },
  { id: 'autosave-slot', label: '自动存档' },
  { id: 'save-grid', label: '存档网格' },
  { id: 'overlay-close', label: '返回按钮' },
] as const

export const playerInterfaceElements = {
  title: titleElements,
  stage: stageElements,
  end: [
    { id: 'end-heading', label: '结束标题' },
    { id: 'end-title', label: '作品标题' },
    { id: 'end-actions', label: '操作按钮' },
  ],
  save: saveLoadElements,
  load: saveLoadElements,
  history: [
    { id: 'overlay-title', label: '面板标题' },
    { id: 'history-list', label: '历史列表' },
    { id: 'overlay-close', label: '返回按钮' },
  ],
  prefs: [
    { id: 'overlay-title', label: '面板标题' },
    { id: 'prefs-fields', label: '设置选项' },
    { id: 'prefs-footer', label: '底部操作' },
    { id: 'overlay-close', label: '返回按钮' },
  ],
  gamemenu: [
    { id: 'overlay-title', label: '面板标题' },
    { id: 'game-menu', label: '菜单选项' },
    { id: 'overlay-close', label: '返回按钮' },
  ],
  gallery: [
    { id: 'overlay-title', label: '面板标题' },
    { id: 'gallery-list', label: '鉴赏列表' },
    { id: 'overlay-close', label: '返回按钮' },
  ],
} as const

export type PlayerInterfaceScreen = keyof typeof playerInterfaceElements
export type PlayerInterfaceElement = (typeof playerInterfaceElements)[PlayerInterfaceScreen][number]['id']

export interface PlayerInterfaceElementStyle {
  x?: number
  y?: number
  width?: number
  height?: number
  color?: string
  background?: string
  fontSize?: number
  borderRadius?: number
  opacity?: number
  hidden?: boolean
}

export interface PlayerInterfaceDocument {
  version: 1
  elements: Partial<Record<PlayerInterfaceElement, PlayerInterfaceElementStyle>>
  css: string
  script: string
}

export const PLAYER_INTERFACE_SOURCE_LIMIT = 65_536
const elementIds = new Set(Object.values(playerInterfaceElements).flatMap(elements => elements.map(({ id }) => id)))

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function emptyPlayerInterface(): PlayerInterfaceDocument {
  return { version: 1, elements: {}, css: '', script: '' }
}

export function normalizePlayerInterfaceStyle(value: unknown): PlayerInterfaceElementStyle {
  const input = record(value)
  const normalized: PlayerInterfaceElementStyle = {}
  const limits = {
    x: [-100, 200], y: [-100, 200], width: [0, 200], height: [0, 200],
    fontSize: [1, 200], borderRadius: [0, 200], opacity: [0, 100],
  } as const
  for (const key of Object.keys(limits) as Array<keyof typeof limits>) {
    const amount = input[key]
    if (typeof amount !== 'number' || !Number.isFinite(amount)) continue
    const [minimum, maximum] = limits[key]
    normalized[key] = Math.round(Math.max(minimum, Math.min(maximum, amount)) * 100) / 100
  }
  for (const key of ['color', 'background'] as const) {
    const color = input[key]
    if (typeof color === 'string' && /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|transparent)$/i.test(color)) {
      normalized[key] = color
    }
  }
  if (typeof input.hidden === 'boolean') normalized.hidden = input.hidden
  return normalized
}

export function isPlayerInterfaceElement(value: string): value is PlayerInterfaceElement {
  return elementIds.has(value as PlayerInterfaceElement)
}

export function normalizePlayerInterface(value: unknown): PlayerInterfaceDocument {
  const input = record(value)
  const result = emptyPlayerInterface()
  if (input.version !== 1) return result
  const elements = record(input.elements)
  for (const id of elementIds) {
    const style = normalizePlayerInterfaceStyle(elements[id])
    if (Object.keys(style).length) result.elements[id] = style
  }
  if (typeof input.css === 'string' && input.css.length <= PLAYER_INTERFACE_SOURCE_LIMIT) result.css = input.css
  if (typeof input.script === 'string' && input.script.length <= PLAYER_INTERFACE_SOURCE_LIMIT) result.script = input.script
  return result
}

function ruleBody(style: PlayerInterfaceElementStyle): string {
  const declarations: string[] = []
  if (style.x !== undefined || style.y !== undefined) {
    declarations.push('position:absolute', 'inset:auto', 'margin:0', 'transform:none', 'translate:none')
    declarations.push(`left:${style.x ?? 0}%`, `top:${style.y ?? 0}%`)
  }
  if (style.width !== undefined) declarations.push(`width:${style.width}%`, 'box-sizing:border-box', 'min-width:0', 'max-width:none')
  if (style.height !== undefined) declarations.push(`height:${style.height}%`, 'box-sizing:border-box', 'min-height:0', 'max-height:none')
  if (style.color !== undefined) declarations.push(`color:${style.color}`)
  if (style.background !== undefined) declarations.push(`background:${style.background}`)
  if (style.fontSize !== undefined) declarations.push(`font-size:${style.fontSize}px`)
  if (style.borderRadius !== undefined) declarations.push(`border-radius:${style.borderRadius}px`)
  if (style.opacity !== undefined) declarations.push(`opacity:${style.opacity / 100}`)
  if (style.hidden) declarations.push('display:none')
  return declarations.join(';')
}

export function playerInterfaceLayoutCss(
  base: PlayerInterfaceDocument['elements'],
  patches: ReadonlyArray<{ id: string; styles: unknown }> = [],
): string {
  const elements = { ...base }
  for (const { id, styles } of patches) {
    if (isPlayerInterfaceElement(id)) elements[id] = { ...elements[id], ...normalizePlayerInterfaceStyle(styles) }
  }
  return [...elementIds].flatMap(id => {
    const style = normalizePlayerInterfaceStyle(elements[id])
    if (id === 'choice-button') {
      delete style.x
      delete style.y
    }
    const body = ruleBody(style)
    return body ? [`[data-vn-player-interface] [data-vn-element="${id}"]{${body}}`] : []
  }).join('\n')
}
