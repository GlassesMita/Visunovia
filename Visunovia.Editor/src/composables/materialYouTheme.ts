import { computed, ref } from 'vue'
import { settingsApi } from '@/api'
import { applyThemePacks, syncEditorPackForMode } from '@/theme'

export type ThemeMode = 'light' | 'dark' | 'system'
export type ResolvedThemeMode = 'light' | 'dark'
export type ThemeStyle = 'material-you' | 'windows-11' | 'windows-10'
export type MaterialYouPalette = 'blue' | 'purple' | 'green' | 'orange' | 'pink' | 'teal'

export interface MaterialYouThemeSettings {
  theme: ThemeMode
  themeStyle: ThemeStyle
  seedColor: string
  palette: MaterialYouPalette
}

type PersistedSettings = Record<string, any> & {
  theme?: ThemeMode
  Theme?: ThemeMode
  themeStyle?: ThemeStyle
  ThemeStyle?: ThemeStyle
  seedColor?: string
  SeedColor?: string
  palette?: MaterialYouPalette
  Palette?: MaterialYouPalette
}

export interface MaterialYouPaletteOption {
  value: MaterialYouPalette
  label: string
  seedColor: string
}

export interface ThemeStyleOption {
  value: ThemeStyle
  label: string
  description: string
}

const SETTINGS_STORAGE_KEY = 'visunovia-settings'
const DEFAULT_THEME: ThemeMode = 'dark'
const DEFAULT_THEME_STYLE: ThemeStyle = 'material-you'
const DEFAULT_PALETTE: MaterialYouPalette = 'blue'
const DEFAULT_SEED_COLOR = '#2b5b84'

export const themeStyleOptions: ThemeStyleOption[] = [
  { value: 'material-you', label: 'Material You 3', description: 'Dynamic color, large rounded surfaces, soft elevation.' },
  { value: 'windows-11', label: 'Windows 11', description: 'Mica-like surfaces, Fluent rounded corners, subtle shadows.' },
  { value: 'windows-10', label: 'Windows 10', description: 'Sharper Fluent panels, compact controls, flatter elevation.' },
]

export const materialYouPaletteOptions: MaterialYouPaletteOption[] = [
  { value: 'blue', label: 'Blue', seedColor: '#006a6a' },
  { value: 'purple', label: 'Purple', seedColor: '#6750a4' },
  { value: 'green', label: 'Green', seedColor: '#386a20' },
  { value: 'orange', label: 'Orange', seedColor: '#8b5000' },
  { value: 'pink', label: 'Pink', seedColor: '#984061' },
  { value: 'teal', label: 'Teal', seedColor: '#006874' },
]

const mediaQuery = typeof window !== 'undefined'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null

const currentTheme = ref<ThemeMode>(readLocalTheme())
const currentThemeStyle = ref<ThemeStyle>(readLocalThemeStyle())
const currentSeedColor = ref<string>(readLocalSeedColor())
const currentPalette = ref<MaterialYouPalette>(readLocalPalette())
const systemTheme = ref<ResolvedThemeMode>(mediaQuery?.matches ? 'dark' : 'light')

export const resolvedTheme = computed<ResolvedThemeMode>(() => (
  currentTheme.value === 'system' ? systemTheme.value : currentTheme.value
))

function normalizeTheme(value: unknown): ThemeMode | null {
  const theme = String(value || '').toLowerCase()
  return theme === 'light' || theme === 'dark' || theme === 'system' ? theme : null
}

function normalizeThemeStyle(value: unknown): ThemeStyle | null {
  const style = String(value || '').toLowerCase() as ThemeStyle
  return themeStyleOptions.some((option) => option.value === style) ? style : null
}

function normalizePalette(value: unknown): MaterialYouPalette | null {
  const palette = String(value || '').toLowerCase() as MaterialYouPalette
  return materialYouPaletteOptions.some((option) => option.value === palette) ? palette : null
}

function normalizeColor(value: unknown): string | null {
  const color = String(value || '').trim()
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : null
}

function readLocalSettings(): PersistedSettings {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}') as PersistedSettings
  } catch {
    return {}
  }
}

function writeLocalTheme(settings: MaterialYouThemeSettings) {
  const saved = readLocalSettings()
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({
    ...saved,
    theme: settings.theme,
    Theme: settings.theme,
    themeStyle: settings.themeStyle,
    ThemeStyle: settings.themeStyle,
    seedColor: settings.seedColor,
    SeedColor: settings.seedColor,
    palette: settings.palette,
    Palette: settings.palette,
  }))
}

function readLocalTheme(): ThemeMode {
  const settings = readLocalSettings()
  return normalizeTheme(settings.theme || settings.Theme) || DEFAULT_THEME
}

function readLocalThemeStyle(): ThemeStyle {
  const settings = readLocalSettings()
  return normalizeThemeStyle(settings.themeStyle || settings.ThemeStyle) || DEFAULT_THEME_STYLE
}

function readLocalSeedColor(): string {
  const settings = readLocalSettings()
  return normalizeColor(settings.seedColor || settings.SeedColor) || DEFAULT_SEED_COLOR
}

function readLocalPalette(): MaterialYouPalette {
  const settings = readLocalSettings()
  return normalizePalette(settings.palette || settings.Palette) || DEFAULT_PALETTE
}

function extractServerSettings(response: any): Partial<MaterialYouThemeSettings> {
  const settings = response?.data?.data?.settings || response?.data?.settings || response?.data
  return {
    theme: normalizeTheme(settings?.Theme || settings?.theme) || undefined,
    themeStyle: normalizeThemeStyle(settings?.ThemeStyle || settings?.themeStyle) || undefined,
    seedColor: normalizeColor(settings?.SeedColor || settings?.seedColor) || undefined,
    palette: normalizePalette(settings?.Palette || settings?.palette) || undefined,
  }
}

function hexToRgb(hex: string) {
  const normalized = normalizeColor(hex) || DEFAULT_SEED_COLOR
  return {
    r: parseInt(normalized.slice(1, 3), 16),
    g: parseInt(normalized.slice(3, 5), 16),
    b: parseInt(normalized.slice(5, 7), 16),
  }
}

function rgbToHex(r: number, g: number, b: number) {
  const toHex = (value: number) => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function mix(hex: string, target: string, amount: number) {
  const from = hexToRgb(hex)
  const to = hexToRgb(target)
  return rgbToHex(
    from.r + (to.r - from.r) * amount,
    from.g + (to.g - from.g) * amount,
    from.b + (to.b - from.b) * amount,
  )
}

function relativeLuminance(hex: string) {
  const { r, g, b } = hexToRgb(hex)
  const convert = (value: number) => {
    const channel = value / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * convert(r) + 0.7152 * convert(g) + 0.0722 * convert(b)
}

function onColor(hex: string) {
  return relativeLuminance(hex) > 0.45 ? '#111318' : '#ffffff'
}

function setCssVars(vars: Record<string, string | undefined>) {
  const root = document.documentElement
  Object.entries(vars).forEach(([key, value]) => { if (typeof value === 'string') root.style.setProperty(key, value) })
}

function createPalette(seedColor: string, mode: ResolvedThemeMode) {
  // 专业工程软件配色（VS Code / Unity 风格）：低饱和中性灰 + 明确的 1px 边框层级。
  // seedColor/palette 参数保留以兼容既有调用，但不再参与配色生成。
  void seedColor
  if (mode === 'light') {
    return {
      '--md-sys-color-primary': '#005a9e',
      '--md-sys-color-on-primary': '#ffffff',
      '--md-sys-color-primary-container': '#cfe4f7',
      '--md-sys-color-on-primary-container': '#0f2a3d',
      '--md-sys-color-secondary': '#4d4d4d',
      '--md-sys-color-on-secondary': '#ffffff',
      '--md-sys-color-secondary-container': '#e4e4e4',
      '--md-sys-color-tertiary': '#4d6550',
      '--md-sys-color-on-tertiary': '#ffffff',
      '--md-sys-color-background': '#f3f3f3',
      '--md-sys-color-on-background': '#1f1f1f',
      '--md-sys-color-surface': '#ffffff',
      '--md-sys-color-surface-dim': '#e0e0e0',
      '--md-sys-color-surface-bright': '#ffffff',
      '--md-sys-color-surface-container-lowest': '#ffffff',
      '--md-sys-color-surface-container-low': '#f8f8f8',
      '--md-sys-color-surface-container': '#f3f3f3',
      '--md-sys-color-surface-container-high': '#eaeaea',
      '--md-sys-color-surface-container-highest': '#e0e0e0',
      '--md-sys-color-on-surface': '#1f1f1f',
      '--md-sys-color-on-surface-variant': '#616161',
      '--md-sys-color-outline': '#909090',
      '--md-sys-color-outline-variant': '#d4d4d4',
      '--md-sys-color-error': '#e51400',
      '--md-sys-color-on-error': '#ffffff',
      '--md-sys-color-error-container': '#fde0dc',
      '--md-sys-color-on-error-container': '#5a0000',
    }
  }

  return {
    '--md-sys-color-primary': '#2b5b84',
    '--md-sys-color-on-primary': '#ffffff',
    '--md-sys-color-primary-container': '#1a2f44',
    '--md-sys-color-on-primary-container': '#f0f6fc',
    '--md-sys-color-secondary': '#4d4d4d',
    '--md-sys-color-on-secondary': '#e4e7ec',
    '--md-sys-color-secondary-container': '#282c33',
    '--md-sys-color-tertiary': '#5ec296',
    '--md-sys-color-on-tertiary': '#0e1f18',
    '--md-sys-color-background': '#111214',
    '--md-sys-color-on-background': '#e4e7ec',
    '--md-sys-color-surface': '#1f2227',
    '--md-sys-color-surface-dim': '#0d0e10',
    '--md-sys-color-surface-bright': '#282c33',
    '--md-sys-color-surface-container-lowest': '#0d0e10',
    '--md-sys-color-surface-container-low': '#16181c',
    '--md-sys-color-surface-container': '#1b1d21',
    '--md-sys-color-surface-container-high': '#1f2227',
    '--md-sys-color-surface-container-highest': '#282c33',
    '--md-sys-color-on-surface': '#e4e7ec',
    '--md-sys-color-on-surface-variant': '#969eaa',
    '--md-sys-color-outline': '#3d434e',
    '--md-sys-color-outline-variant': '#292d34',
    '--md-sys-color-error': '#e05d5d',
    '--md-sys-color-on-error': '#ffffff',
    '--md-sys-color-error-container': '#431e22',
    '--md-sys-color-on-error-container': '#ffe4e4',
  }
}

function createStyleVars(style: ThemeStyle, mode: ResolvedThemeMode, seedColor: string) {
  // 旧主题设置沿用直角和细描边，随后由编辑器主题包应用自己的变量。
  void style
  const accent = mode === 'light' ? '#005a9e' : '#3794ff'
  return {
    '--md-sys-color-primary': accent,
    '--md-sys-shape-corner-small': '0',
    '--md-sys-shape-corner-medium': '0',
    '--md-sys-shape-corner-large': '0',
    '--md-sys-shape-corner-extra-large': '0',
    '--md-sys-elevation-1': '0 1px 2px rgba(0, 0, 0, 0.18)',
    '--md-sys-elevation-2': '0 2px 8px rgba(0, 0, 0, 0.24)',
  }
}

function syncSystemThemeListener() {
  if (!mediaQuery) return
  const update = () => {
    systemTheme.value = mediaQuery.matches ? 'dark' : 'light'
    if (currentTheme.value === 'system') {
      applyTheme(currentTheme.value, currentSeedColor.value, currentPalette.value, currentThemeStyle.value)
      void syncEditorPackForMode(systemTheme.value, false)
    }
  }
  mediaQuery.removeEventListener?.('change', update)
  mediaQuery.addEventListener?.('change', update)
}

export function getPaletteSeedColor(palette: MaterialYouPalette) {
  return materialYouPaletteOptions.find((option) => option.value === palette)?.seedColor || DEFAULT_SEED_COLOR
}

export function applyTheme(
  theme: ThemeMode,
  seedColor = currentSeedColor.value,
  palette = currentPalette.value,
  themeStyle = currentThemeStyle.value,
) {
  const normalizedTheme = normalizeTheme(theme) || DEFAULT_THEME
  const normalizedThemeStyle = normalizeThemeStyle(themeStyle) || DEFAULT_THEME_STYLE
  const normalizedSeed = normalizeColor(seedColor) || getPaletteSeedColor(palette) || DEFAULT_SEED_COLOR
  const normalizedPalette = normalizePalette(palette) || DEFAULT_PALETTE
  currentTheme.value = normalizedTheme
  currentThemeStyle.value = normalizedThemeStyle
  currentSeedColor.value = normalizedSeed
  currentPalette.value = normalizedPalette

  const resolved = normalizedTheme === 'system' ? systemTheme.value : normalizedTheme
  // 暴露解析后的主题模式，供需要按亮/暗切换的组件样式（如端口配色）使用
  document.documentElement.dataset.vnThemeMode = resolved
  const vars = {
    ...createPalette(normalizedSeed, resolved),
    ...createStyleVars(normalizedThemeStyle, resolved, normalizedSeed),
  }
  setCssVars({
    ...vars,
    '--vn-bg': 'var(--md-sys-color-background)',
    '--vn-bg-elevated': 'var(--md-sys-color-surface-container)',
    '--vn-surface': 'var(--md-sys-color-surface-container-high)',
    '--vn-surface-muted': 'var(--md-sys-color-surface-container-highest)',
    '--vn-control-bg': 'var(--md-sys-color-surface-container-high)',
    '--vn-text': 'var(--md-sys-color-on-surface)',
    '--vn-text-soft': 'var(--md-sys-color-on-surface)',
    '--vn-text-muted': 'var(--md-sys-color-on-surface-variant)',
    '--vn-border': 'var(--md-sys-color-outline-variant)',
    '--vn-border-strong': 'var(--md-sys-color-outline)',
    '--vn-accent': 'var(--md-sys-color-primary)',
    '--vn-accent-hover': 'var(--md-sys-color-primary-container)',
  })

  document.documentElement.dataset.theme = resolved
  document.documentElement.dataset.themePreference = normalizedTheme
  document.documentElement.dataset.themeStyle = normalizedThemeStyle
  document.documentElement.dataset.materialYou = 'true'
  document.documentElement.style.colorScheme = resolved

  // 主题包是最终裁判：上面的兼容变量（--md-sys-* 与旧 --vn-* 别名）只是为了
  // 老组件不至于掉色，真正的配色以当前 UI 主题包为准，所以最后再应用一次。
  applyThemePacks()
}

export async function loadTheme() {
  const settings: MaterialYouThemeSettings = {
    theme: readLocalTheme(),
    themeStyle: readLocalThemeStyle(),
    seedColor: readLocalSeedColor(),
    palette: readLocalPalette(),
  }

  try {
    const serverSettings = extractServerSettings(await settingsApi.get())
    settings.theme = serverSettings.theme || settings.theme
    settings.themeStyle = serverSettings.themeStyle || settings.themeStyle
    settings.seedColor = serverSettings.seedColor || settings.seedColor
    settings.palette = serverSettings.palette || settings.palette
  } catch {
    // 使用本地缓存作为离线兜底
  }

  applyTheme(settings.theme, settings.seedColor, settings.palette, settings.themeStyle)
  writeLocalTheme(settings)
  return settings
}

export async function setTheme(settings: Partial<MaterialYouThemeSettings>, persist = true) {
  const nextSettings: MaterialYouThemeSettings = {
    theme: settings.theme || currentTheme.value,
    themeStyle: settings.themeStyle || currentThemeStyle.value,
    seedColor: settings.seedColor || currentSeedColor.value,
    palette: settings.palette || currentPalette.value,
  }

  applyTheme(nextSettings.theme, nextSettings.seedColor, nextSettings.palette, nextSettings.themeStyle)
  writeLocalTheme(nextSettings)

  if (settings.theme) {
    const targetMode = nextSettings.theme === 'system' ? systemTheme.value : nextSettings.theme
    await syncEditorPackForMode(targetMode, persist)
  }

  if (!persist) return

  try {
    await settingsApi.saveSettings({
      Theme: nextSettings.theme,
      theme: nextSettings.theme,
      ThemeStyle: nextSettings.themeStyle,
      themeStyle: nextSettings.themeStyle,
      SeedColor: nextSettings.seedColor,
      seedColor: nextSettings.seedColor,
      Palette: nextSettings.palette,
      palette: nextSettings.palette,
    })
  } catch {
    // 后端不可用时保留本地持久化
  }
}

syncSystemThemeListener()
applyTheme(currentTheme.value, currentSeedColor.value, currentPalette.value, currentThemeStyle.value)

export function useMaterialYouTheme() {
  return {
    currentTheme,
    currentThemeStyle,
    currentSeedColor,
    currentPalette,
    resolvedTheme,
    paletteOptions: materialYouPaletteOptions,
    themeStyleOptions,
    applyTheme,
    loadTheme,
    setTheme,
    getPaletteSeedColor,
  }
}
