// 编辑器主题运行时。
//
// 职责边界：
//   - Core（Visunovia.Core/src/theme*.mjs）负责「主题包是什么」：契约、校验、继承、
//     渲染成 CSS 文本；纯数据，没有 DOM。
//   - 本文件负责「主题包怎么落到界面上」：两套 scope 的注入、持久化、导入导出。
//
// 两个 scope：
//   * editor —— 编辑器 UI（面板、菜单、工具栏、属性面板…），变量 --vn-*，作用在 :root
//   * stage  —— VN 场景舞台（对话框、选项、HUD…），变量 --vn-stage-*，
//               作用在 [data-vn-scope="stage"]，因此舞台窗口/预览弹窗之外的
//               编辑器界面完全不受影响
//
// 另有一条兼容桥：老组件大量使用 --md-sys-* 变量，这里由 pack token 派生出来，
// 这样换主题包不需要逐个改组件。

import { computed, ref } from 'vue'
import {
  BUILTIN_PACKS,
  BUILTIN_PACK_MAP,
  DEFAULT_EDITOR_PACK_ID,
  EDITOR_TOKENS,
  STAGE_TOKENS,
  DEFAULT_STAGE_PACK_ID,
  listEditorPacks,
  listStagePacks,
  normalizeThemePack,
  resolveThemePack,
  validateThemePack,
  type ResolvedThemePack,
  type ThemePackDefinition,
} from '@core'
import stagePresetCss from './stage-preset.css?raw'
import limbusStageCss from './stage-limbus.css?raw'
import vermilionStageCss from './stage-vermilion.css?raw'
import oswaldBoldFont from './assets/Oswald-Bold.ttf?inline'
import oswaldLicense from './assets/Oswald-OFL.txt?raw'
import limbusDialogueBg from './assets/stage-archive-dialogue.png?inline'
import limbusVignette from './assets/stage-archive-vignette.png?inline'
import limbusNameTag from './assets/stage-archive-nameplate.png?inline'
import limbusAttributeTag from './assets/stage-archive-attribute.png?inline'
import limbusDeco from './assets/stage-archive-deco.png?inline'
import limbusDecoLeft from './assets/stage-archive-deco-left.png?inline'
import limbusAttrDecoLeft from './assets/stage-archive-attr-deco-left.png?inline'
import limbusLocationBg from './assets/stage-archive-location.png?inline'
import limbusEndIcon from './assets/stage-archive-end-icon.png?inline'
import limbusMenuBar from './assets/stage-archive-menu-bar.png?inline'
import limbusMenuDeco from './assets/stage-archive-menu-deco.png?inline'
import limbusBtnSkip from './assets/stage-archive-btn-skip.png?inline'
import limbusBtnSkipOn from './assets/stage-archive-btn-skip-on.png?inline'
import limbusBtnAuto from './assets/stage-archive-btn-auto.png?inline'
import limbusBtnAutoOn from './assets/stage-archive-btn-auto-on.png?inline'
import limbusBtnLog from './assets/stage-archive-btn-log.png?inline'
import limbusBtnLogOn from './assets/stage-archive-btn-log-on.png?inline'
import limbusBtnHide from './assets/stage-archive-btn-hide.png?inline'
import limbusBtnSettings from './assets/stage-archive-btn-settings.png?inline'
import limbusBtnSettingsOn from './assets/stage-archive-btn-settings-on.png?inline'
import limbusBtnMenu from './assets/stage-archive-btn-menu.png?inline'
import limbusBtnMenuOn from './assets/stage-archive-btn-menu-on.png?inline'
import limbusPopupPanel from './assets/stage-archive-popup-panel.png?inline'
import limbusPopupBtn from './assets/stage-archive-popup-btn.png?inline'
import limbusPopupHover from './assets/stage-archive-popup-hover.png?inline'
import limbusLogo from './assets/stage-archive-logo.png?inline'
import limbusLogFrame from './assets/stage-archive-log-frame.png?inline'
import limbusLogPaper from './assets/stage-archive-log-paper.png?inline'
import limbusLogTitle from './assets/stage-archive-log-title.png?inline'
import limbusLogChain from './assets/stage-archive-log-chain.png?inline'
import limbusLogBtn from './assets/stage-archive-log-btn.png?inline'
import limbusLogPortrait from './assets/stage-archive-log-portrait.png?inline'

const SETTINGS_STORAGE_KEY = 'visunovia-settings'
const STAGE_SCOPES = '[data-vn-scope="stage"]'
const THEME_SYNC_CHANNEL_NAME = 'visunovia:theme-sync'

interface ThemeSyncPayload {
  editorThemePack?: string
  stageThemePack?: string
  customThemePacks?: ThemePackDefinition[]
  theme?: string
}

let themeSyncInstalled = false
let themeSyncChannel: BroadcastChannel | null = null

/** 当前文档是不是「纯舞台」窗口（舞台窗口/预览窗口整页都是舞台）。 */
function detectStageShell(): boolean {
  if (typeof window === 'undefined') return false
  const search = new URLSearchParams(window.location.search)
  if (search.has('stageWindow') || search.has('stage')) return true
  const hash = window.location.hash || ''
  return /(^#\/?stage\b)|(\/stage$)/.test(hash)
}

const customPacks = ref<ThemePackDefinition[]>([])
const editorPackId = ref<string>(DEFAULT_EDITOR_PACK_ID)
const stagePackId = ref<string>(DEFAULT_STAGE_PACK_ID)
const errors = ref<string[]>([])
const loaded = ref(false)

const registry = computed<Map<string, ThemePackDefinition>>(() => {
  const map = new Map<string, ThemePackDefinition>(Object.entries(BUILTIN_PACK_MAP))
  for (const pack of customPacks.value) map.set(pack.id, pack)
  return map
})

export const editorPacks = computed(() => listEditorPacks([...BUILTIN_PACKS, ...customPacks.value]))
export const stagePacks = computed(() => listStagePacks([...BUILTIN_PACKS, ...customPacks.value]))

export const currentEditorPack = computed<ResolvedThemePack>(() => {
  try {
    return resolveThemePack(registry.value, editorPackId.value)
  } catch {
    return resolveThemePack(BUILTIN_PACK_MAP, DEFAULT_EDITOR_PACK_ID)
  }
})

export const currentStagePack = computed<ResolvedThemePack>(() => {
  try {
    return resolveThemePack(registry.value, stagePackId.value)
  } catch {
    return resolveThemePack(BUILTIN_PACK_MAP, DEFAULT_STAGE_PACK_ID)
  }
})

/* ------------------------------------------------------------------ 兼容桥 */

/**
 * 由主题包 token 派生 --md-sys-* 变量。
 * 老组件（以及 monaco/第三方封装）仍然读这套命名，迁移期间必须继续喂值。
 */
function legacyBridge(tokens: Record<string, string>): Record<string, string> {
  const pick = (key: string, fallback = '') => tokens[key] || fallback
  return {
    '--md-sys-color-primary': pick('accent'),
    '--md-sys-color-on-primary': pick('accent-text'),
    '--md-sys-color-primary-container': pick('accent-soft'),
    '--md-sys-color-on-primary-container': pick('accent-text'),
    '--md-sys-color-secondary': pick('text-muted'),
    '--md-sys-color-on-secondary': pick('bg'),
    '--md-sys-color-secondary-container': pick('surface-muted'),
    '--md-sys-color-tertiary': pick('success'),
    '--md-sys-color-on-tertiary': pick('bg'),
    '--md-sys-color-background': pick('bg'),
    '--md-sys-color-on-background': pick('text'),
    '--md-sys-color-surface': pick('surface'),
    '--md-sys-color-surface-dim': pick('surface-sunken'),
    '--md-sys-color-surface-bright': pick('bg-elevated'),
    '--md-sys-color-surface-container-lowest': pick('surface-sunken'),
    '--md-sys-color-surface-container-low': pick('bg'),
    '--md-sys-color-surface-container': pick('surface'),
    '--md-sys-color-surface-container-high': pick('surface-muted'),
    '--md-sys-color-surface-container-highest': pick('toolbar'),
    '--md-sys-color-on-surface': pick('text'),
    '--md-sys-color-on-surface-variant': pick('text-muted'),
    '--md-sys-color-outline': pick('border-strong'),
    '--md-sys-color-outline-variant': pick('border'),
    '--md-sys-color-error': pick('danger'),
    '--md-sys-color-on-error': pick('danger-text'),
    '--md-sys-color-error-container': pick('danger-soft'),
    '--md-sys-color-on-error-container': pick('danger-text'),
    '--md-sys-shape-corner-small': pick('radius-sm', '0'),
    '--md-sys-shape-corner-medium': pick('radius-md', '0'),
    '--md-sys-shape-corner-large': pick('radius-lg', '0'),
    '--md-sys-shape-corner-extra-large': pick('radius-lg', '0'),
    '--md-sys-elevation-1': pick('shadow-1', 'none'),
    '--md-sys-elevation-2': pick('shadow-2', 'none'),
    // 旧组件沿用的别名：主题包接管后必须一起喂，否则会残留上一套硬编码色
    '--vn-text-dim': pick('text-muted'),
    '--vn-control-bg': pick('surface-sunken'),
    '--vn-code-bg': pick('surface-sunken'),
    '--vn-header-bg': pick('panel-header'),
    '--vn-shadow-color': pick('scrim'),
    '--vn-frame': pick('surface'),
    '--vn-frame-soft': pick('bg-elevated'),
    '--edge': pick('border-strong'),
    '--panel': pick('bg-elevated'),
    '--panel-bg': pick('bg-elevated'),
    '--surface': pick('surface'),
    '--text': pick('text'),
    '--text-primary': pick('text'),
    '--text-secondary': pick('text-muted'),
    '--muted': pick('text-muted'),
    '--border-color': pick('border'),
    '--input-bg': pick('surface-sunken'),
    '--button-bg': pick('surface-muted'),
    '--accent': pick('accent'),
    '--blue': pick('focus-ring', pick('accent')),
  }
}

/**
 * 舞台 scope 的历史别名。
 * 项目里的舞台主题 CSS（UI/Theme/theme.css）与预览组件用的是 `--vn-dialogue-*`，
 * 主题包用的是 `--vn-stage-*`；这里做一次单向映射，老工程不用改一行 CSS
 * 就能被舞台包换肤。
 */
function stageLegacyAliases(tokens: Record<string, string>): Record<string, string> {
  const pick = (key: string, fallback = '') => tokens[key] || fallback
  return {
    '--vn-dialogue-background': pick('dialogue-bg'),
    '--vn-dialogue-text': pick('text'),
    '--vn-dialogue-accent': pick('dialogue-accent'),
    '--vn-dialogue-radius': pick('dialogue-radius'),
    '--vn-dialogue-opacity': pick('dialogue-opacity', '100%'),
    '--vn-stage-bg': pick('background'),
  }
}

function stageVariables(tokens: Record<string, string>): Record<string, string> {
  const stage = { ...tokens }
  const opacity = stage['dialogue-opacity']
  const fraction = Number(opacity)
  if (opacity?.trim() && fraction >= 0 && fraction <= 1) {
    stage['dialogue-opacity'] = `${Math.round(fraction * 10000) / 100}%`
  }

  const variables: Record<string, string> = stageLegacyAliases(stage)
  for (const [key, value] of Object.entries(stage)) {
    const variable = STAGE_TOKENS[key]
    if (variable) variables[variable] = value
  }
  return variables
}

/**
 * 生成可独立使用的 UI/Theme/theme.css，供舞台预览和播放器加载。
 */
export function buildStageThemeCss(packId: string, selector = ':root'): string {
  const resolved = resolveThemePack(registry.value, packId)
  const palette = scopeDeclarationText({ ...stageVariables(resolved.stage), 'color-scheme': resolved.mode }, selector)
  const rules = [
    `/* Visunovia stage preset: ${packId} */`,
    palette,
    stagePresetCss.trim(),
  ]
  if (resolved.chain.includes('vn-limbus')) rules.push(limbusAssetDeclarations(), limbusStageCss.trim())
  if (resolved.chain.includes('vn-vermilion')) {
    rules.push(`/*\n${oswaldLicense.trim()}\n*/\n@font-face {
  font-family: 'Visunovia Vermilion Display';
  src: url('${oswaldBoldFont}') format('truetype');
  font-weight: 700;
  font-display: swap;
}`, vermilionStageCss.trim())
  }
  return `${rules.join('\n\n')}\n`
}

/**
 * 舞台主题用到的贴图，以内联 data URL 提供给生成的项目主题 CSS。
 * 这样项目主题不依赖额外资源目录，导出/迁移后外观仍然一致。
 */
function limbusAssetDeclarations(): string {
  return `/* Limbus 舞台贴图（内联，取自原版 StoryScene） */
:root {
  --vn-stage-skin-dialogue: url('${limbusDialogueBg}');
  --vn-stage-skin-vignette: url('${limbusVignette}');
  --vn-stage-skin-name-tag: url('${limbusNameTag}');
  --vn-stage-skin-attribute-tag: url('${limbusAttributeTag}');
  --vn-stage-skin-deco: url('${limbusDeco}');
  --vn-stage-skin-deco-left: url('${limbusDecoLeft}');
  --vn-stage-skin-attr-deco-left: url('${limbusAttrDecoLeft}');
  --vn-stage-skin-location: url('${limbusLocationBg}');
  --vn-stage-skin-end-icon: url('${limbusEndIcon}');
  --vn-stage-skin-menu-bar: url('${limbusMenuBar}');
  --vn-stage-skin-menu-deco: url('${limbusMenuDeco}');
  --vn-stage-skin-btn-skip: url('${limbusBtnSkip}');
  --vn-stage-skin-btn-skip-on: url('${limbusBtnSkipOn}');
  --vn-stage-skin-btn-auto: url('${limbusBtnAuto}');
  --vn-stage-skin-btn-auto-on: url('${limbusBtnAutoOn}');
  --vn-stage-skin-btn-log: url('${limbusBtnLog}');
  --vn-stage-skin-btn-log-on: url('${limbusBtnLogOn}');
  --vn-stage-skin-btn-hide: url('${limbusBtnHide}');
  --vn-stage-skin-btn-settings: url('${limbusBtnSettings}');
  --vn-stage-skin-btn-settings-on: url('${limbusBtnSettingsOn}');
  --vn-stage-skin-btn-menu: url('${limbusBtnMenu}');
  --vn-stage-skin-btn-menu-on: url('${limbusBtnMenuOn}');
  --vn-stage-skin-popup-panel: url('${limbusPopupPanel}');
  --vn-stage-skin-popup-btn: url('${limbusPopupBtn}');
  --vn-stage-skin-popup-hover: url('${limbusPopupHover}');
  --vn-stage-skin-logo: url('${limbusLogo}');
  --vn-stage-skin-log-frame: url('${limbusLogFrame}');
  --vn-stage-skin-log-paper: url('${limbusLogPaper}');
  --vn-stage-skin-log-title: url('${limbusLogTitle}');
  --vn-stage-skin-log-chain: url('${limbusLogChain}');
  --vn-stage-skin-log-btn: url('${limbusLogBtn}');
  --vn-stage-skin-log-portrait: url('${limbusLogPortrait}');
}`
}

/* ------------------------------------------------------------------ 注入 */
function scopeDeclarationText(vars: Record<string, string>, selector: string): string {
  const body = Object.entries(vars)
    .filter(([, value]) => typeof value === 'string' && value.trim() && !/[;{}]/.test(value))
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n')
  return body ? `${selector} {\n${body}\n}` : ''
}

function setInlineVars(root: HTMLElement, vars: Record<string, string>) {
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value === 'string' && value && !/[;{}]/.test(value)) root.style.setProperty(key, value)
  }
}

/**
 * 把当前两个包应用到文档。
 * - 编辑器 token 用 `:root` —— 整页生效
 * - 舞台 token 用 `[data-vn-scope="stage"]`；纯舞台窗口另外给 `:root` 一份
 *   （舞台窗口里整页都是舞台，没有编辑器 chrome）
 */
export function applyThemePacks() {
  if (typeof document === 'undefined') return
  const editor = currentEditorPack.value
  const stage = currentStagePack.value
  const root = document.documentElement

  // 1) 编辑器 scope：CSS 变量表 + 兼容桥
  const editorVars: Record<string, string> = {}
  for (const [key, value] of Object.entries(editor.editor)) {
    const variable = EDITOR_TOKENS[key]
    if (variable) editorVars[variable] = value
  }
  Object.assign(editorVars, legacyBridge(editor.editor))
  setInlineVars(root, editorVars)

  // 2) 舞台 scope：作用域限定在舞台容器上，绝不外溢到编辑器 UI
  const stageVars = stageVariables(stage.stage)
  const stageCss = scopeDeclarationText(stageVars, STAGE_SCOPES)
  const stageRootCss = detectStageShell() ? scopeDeclarationText(stageVars, ':root') : ''
  injectStyle('vn-theme-stage', `${stageRootCss}\n${stageCss}`.trim())

  // 3) 皮肤与模式（几何形态由 skins/*.css 消费这些属性）
  const resolvedMode = editor.mode === 'light' ? 'light' : 'dark'
  root.dataset.vnSkin = editor.skin
  root.dataset.vnThemeMode = resolvedMode
  root.dataset.theme = resolvedMode
  root.dataset.vnEditorPack = editor.id
  root.dataset.vnStagePack = stage.id
  root.style.colorScheme = resolvedMode

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('visunovia:theme-applied', {
      detail: {
        editorPackId: editor.id,
        stagePackId: stage.id,
        mode: resolvedMode,
        skin: editor.skin,
      },
    }))
  }
}

function injectStyle(id: string, css: string) {
  let element = document.getElementById(id) as HTMLStyleElement | null
  if (!element) {
    element = document.createElement('style')
    element.id = id
    document.head.appendChild(element)
  }
  if (element.textContent !== css) element.textContent = css
}

/** 供「舞台预览」这类局部容器使用：把某个包临时应用到一个元素上。 */
export function applyPackToElement(element: HTMLElement, packId: string, scope: 'editor' | 'stage' = 'stage') {
  if (!element) return
  const resolved = resolveThemePack(registry.value, packId)
  if (scope === 'stage') {
    setInlineVars(element, stageVariables(resolved.stage))
    return
  }
  const vars: Record<string, string> = {}
  for (const [key, value] of Object.entries(resolved.editor)) {
    const variable = EDITOR_TOKENS[key]
    if (variable) vars[variable] = value
  }
  setInlineVars(element, vars)
}

/* ------------------------------------------------------------------ 持久化 */

function readSettings(): Record<string, any> {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}') as Record<string, any>
  } catch {
    return {}
  }
}

function writeSettings(patch: Record<string, unknown>) {
  try {
    const current = readSettings()
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...current, ...patch }))
  } catch {
    // localStorage 不可用时主题仍生效，只是不记忆
  }
}

function normalizePackId(value: unknown, fallback: string): string {
  const text = String(value || '').trim()
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(text) ? text : fallback
}

function loadCustomPacks(settings: Record<string, any>) {
  const raw = settings.customThemePacks
  const result: ThemePackDefinition[] = []
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const validation = validateThemePack(entry)
      if (!validation.ok) {
        errors.value.push(...validation.errors.map((error) => `自定义主题包被忽略: ${error}`))
        continue
      }
      try {
        result.push(normalizeThemePack(entry))
      } catch (error) {
        errors.value.push(`自定义主题包被忽略: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  customPacks.value = result
}

function broadcastThemeSync(payload: ThemeSyncPayload) {
  const safePayload: ThemeSyncPayload = {
    editorThemePack: payload.editorThemePack ?? editorPackId.value,
    stageThemePack: payload.stageThemePack ?? stagePackId.value,
    customThemePacks: payload.customThemePacks ?? JSON.parse(JSON.stringify(customPacks.value)),
    theme: payload.theme,
  }
  try {
    themeSyncChannel?.postMessage(safePayload)
  } catch {
    // BroadcastChannel 不可用时忽略
  }
  try {
    void window.visunoviaDesktop?.broadcastThemeState?.(safePayload)
  } catch {
    // Electron IPC 不可用时忽略
  }
}

export function applyExternalThemeSync(payload: ThemeSyncPayload | null | undefined) {
  if (!payload || typeof payload !== 'object') return
  let changed = false
  if (Array.isArray(payload.customThemePacks)) {
    loadCustomPacks({ customThemePacks: payload.customThemePacks })
    changed = true
  }
  if (payload.editorThemePack) {
    const nextEditor = normalizePackId(payload.editorThemePack, DEFAULT_EDITOR_PACK_ID)
    if (registry.value.has(nextEditor) && editorPackId.value !== nextEditor) {
      editorPackId.value = nextEditor
      changed = true
    }
  }
  if (payload.stageThemePack) {
    const nextStage = normalizePackId(payload.stageThemePack, DEFAULT_STAGE_PACK_ID)
    if (registry.value.has(nextStage) && stagePackId.value !== nextStage) {
      stagePackId.value = nextStage
      changed = true
    }
  }
  if (changed) {
    applyThemePacks()
  }
}

export function installThemeSyncListeners() {
  if (themeSyncInstalled || typeof window === 'undefined') return
  themeSyncInstalled = true

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      themeSyncChannel = new BroadcastChannel(THEME_SYNC_CHANNEL_NAME)
      themeSyncChannel.addEventListener('message', (event: MessageEvent<ThemeSyncPayload>) => {
        applyExternalThemeSync(event.data)
      })
    } catch {
      themeSyncChannel = null
    }
  }

  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== SETTINGS_STORAGE_KEY || !event.newValue) return
    try {
      const parsed = JSON.parse(event.newValue) as Record<string, unknown>
      applyExternalThemeSync({
        editorThemePack: typeof parsed.editorThemePack === 'string' ? parsed.editorThemePack : undefined,
        stageThemePack: typeof parsed.stageThemePack === 'string' ? parsed.stageThemePack : undefined,
        customThemePacks: Array.isArray(parsed.customThemePacks) ? (parsed.customThemePacks as ThemePackDefinition[]) : undefined,
      })
    } catch {
      // ignore malformed storage JSON
    }
  })

  window.visunoviaDesktop?.onThemeUpdated?.((payload) => {
    applyExternalThemeSync(payload as ThemeSyncPayload)
  })
}

installThemeSyncListeners()

/** 从本地缓存 + 后端设置恢复主题，并立即应用。 */
export async function loadThemePacks() {
  installThemeSyncListeners()
  const settings = readSettings()
  loadCustomPacks(settings)
  editorPackId.value = normalizePackId(settings.editorThemePack, DEFAULT_EDITOR_PACK_ID)
  stagePackId.value = normalizePackId(settings.stageThemePack, DEFAULT_STAGE_PACK_ID)
  // 包可能来自别的版本：解析失败就回退默认，不阻塞启动
  if (!registry.value.has(editorPackId.value)) editorPackId.value = DEFAULT_EDITOR_PACK_ID
  if (!registry.value.has(stagePackId.value)) stagePackId.value = DEFAULT_STAGE_PACK_ID
  loaded.value = true
  applyThemePacks()

  try {
    const { settingsApi } = await import('@/api')
    const response = (await settingsApi.get()) as any
    const data = response?.data?.data?.settings || response?.data?.settings || response?.data
    const serverEditor = data?.EditorThemePack || data?.editorThemePack
    const serverStage = data?.StageThemePack || data?.stageThemePack
    if (serverEditor && registry.value.has(String(serverEditor))) editorPackId.value = String(serverEditor)
    if (serverStage && registry.value.has(String(serverStage))) stagePackId.value = String(serverStage)
    applyThemePacks()
  } catch {
    // 离线：本地缓存已经生效
  }
}

async function persist(patch: { editorThemePack?: string; stageThemePack?: string; customThemePacks?: ThemePackDefinition[] }, toServer: boolean) {
  writeSettings(patch)
  broadcastThemeSync(patch)
  if (!toServer) return
  try {
    const { settingsApi } = await import('@/api')
    const payload: Record<string, unknown> = {}
    if (patch.editorThemePack) {
      payload.editorThemePack = patch.editorThemePack
      payload.EditorThemePack = patch.editorThemePack
    }
    if (patch.stageThemePack) {
      payload.stageThemePack = patch.stageThemePack
      payload.StageThemePack = patch.stageThemePack
    }
    if (patch.customThemePacks) payload.customThemePacks = patch.customThemePacks
    if (Object.keys(payload).length) await settingsApi.saveSettings(payload as any)
  } catch {
    // 后端不可用时保留本地
  }
}

let lastDarkEditorPackId = DEFAULT_EDITOR_PACK_ID

export async function setEditorPack(id: string) {
  if (!registry.value.has(id)) throw new Error(`未知的编辑器主题包: ${id}`)
  editorPackId.value = id
  const resolved = resolveThemePack(registry.value, id)
  if (resolved.mode === 'dark') lastDarkEditorPackId = id
  applyThemePacks()
  await persist({ editorThemePack: id }, true)
}

/** 当用户切换浅色/深色/跟随系统时，若当前编辑器主题包明暗不匹配则自动切换到同模式包并立即同步到所有窗口。 */
export async function syncEditorPackForMode(mode: 'light' | 'dark', persistChange = true) {
  const current = currentEditorPack.value
  if (current.mode === mode) {
    applyThemePacks()
    broadcastThemeSync({ editorThemePack: current.id, theme: mode })
    return
  }
  const targetId = mode === 'light'
    ? (editorPacks.value.find((pack) => pack.mode === 'light')?.id || 'visunovia-light')
    : (registry.value.has(lastDarkEditorPackId) && resolveThemePack(registry.value, lastDarkEditorPackId).mode === 'dark'
        ? lastDarkEditorPackId
        : DEFAULT_EDITOR_PACK_ID)
  editorPackId.value = targetId
  applyThemePacks()
  if (persistChange) {
    await persist({ editorThemePack: targetId }, true)
  } else {
    broadcastThemeSync({ editorThemePack: targetId, theme: mode })
  }
}

export async function setStagePack(id: string) {
  if (!registry.value.has(id)) throw new Error(`未知的舞台主题包: ${id}`)
  stagePackId.value = id
  applyThemePacks()
  await persist({ stageThemePack: id }, true)
}

/* ------------------------------------------------------------------ 导入导出 */

export interface ImportResult {
  ok: boolean
  id?: string
  errors: string[]
}

/** 从 JSON 文本导入一个自定义主题包（写入本地，生效需再选中）。 */
export function importThemePack(json: string): ImportResult {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch (error) {
    return { ok: false, errors: [`JSON 解析失败: ${error instanceof Error ? error.message : String(error)}`] }
  }
  const validation = validateThemePack(raw, 'imported')
  if (!validation.ok) return { ok: false, errors: validation.errors }
  const normalized = normalizeThemePack(raw)
  if (BUILTIN_PACK_MAP[normalized.id]) {
    return { ok: false, errors: [`内置主题包 id 不能覆盖: ${normalized.id}`] }
  }
  const next = customPacks.value.filter((pack) => pack.id !== normalized.id)
  next.push(normalized)
  customPacks.value = next
  void persist({ customThemePacks: next }, true)
  return { ok: true, id: normalized.id, errors: [] }
}

export function exportThemePack(id: string): string {
  const pack = registry.value.get(id)
  if (!pack) throw new Error(`未知的主题包: ${id}`)
  return JSON.stringify(pack, null, 2)
}

export function removeThemePack(id: string) {
  if (BUILTIN_PACK_MAP[id]) throw new Error('内置主题包不能删除')
  customPacks.value = customPacks.value.filter((pack) => pack.id !== id)
  if (editorPackId.value === id) {
    editorPackId.value = DEFAULT_EDITOR_PACK_ID
    void setEditorPack(DEFAULT_EDITOR_PACK_ID)
  }
  if (stagePackId.value === id) {
    stagePackId.value = DEFAULT_STAGE_PACK_ID
    void setStagePack(DEFAULT_STAGE_PACK_ID)
  }
  void persist({ customThemePacks: customPacks.value }, true)
}

export function useThemePacks() {
  return {
    editorPacks,
    stagePacks,
    customPacks,
    editorPackId,
    stagePackId,
    currentEditorPack,
    currentStagePack,
    errors,
    loaded,
    loadThemePacks,
    applyThemePacks,
    setEditorPack,
    setStagePack,
    importThemePack,
    exportThemePack,
    removeThemePack,
    applyPackToElement,
  }
}
