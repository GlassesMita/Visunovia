<template>
  <div class="preferences-root">
    <!-- 左侧分类导航 -->
    <nav class="prefs-sidebar">
      <div class="sidebar-header">
        <Settings2 :size="20" />
        <span>{{ t('settings.title') || 'Preferences' }}</span>
      </div>
      <button
        v-for="cat in categories"
        :key="cat.key"
        type="button"
        class="sidebar-item"
        :class="{ active: activeCategory === cat.key }"
        :aria-label="cat.label"
        :aria-pressed="activeCategory === cat.key"
        @click="activeCategory = cat.key"
      >
        <component :is="cat.icon" :size="18" />
        <span>{{ cat.label }}</span>
      </button>
    </nav>

    <!-- 右侧内容区 -->
    <main class="prefs-content">
      <!-- General -->
      <div v-show="activeCategory === 'general'" class="category-panel">
        <h2 class="category-title">{{ t('settings.general') || 'General' }}</h2>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.language') || 'Language' }}</label>
            <p class="setting-desc">{{ t('settings.language.desc') }}</p>
          </div>
          <div class="setting-control">
            <select v-model="settings.language" @change="onLanguageChange">
              <option
                v-for="lang in availableLanguages"
                :key="lang.code"
                :value="lang.code"
              >
                {{ lang.displayName }}
              </option>
            </select>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.theme') || 'Theme' }}</label>
            <p class="setting-desc">{{ t('settings.theme.desc') || 'Choose the appearance used by the entire app.' }}</p>
          </div>
          <div class="setting-control">
            <select v-model="settings.theme" @change="onThemeChange">
              <option value="light">{{ t('settings.light') || 'Light' }}</option>
              <option value="dark">{{ t('settings.dark') || 'Dark' }}</option>
              <option value="system">{{ t('settings.system') || 'System' }}</option>
            </select>
          </div>
        </div>

        <div class="setting-row theme-pack-row">
          <div class="setting-label">
            <h3 id="editor-theme-pack-label">{{ t('settings.uiThemePack') }}</h3>
            <p class="setting-desc">{{ t('settings.uiThemePack.desc') }}</p>
          </div>
          <div class="setting-control theme-pack-control">
            <div class="theme-pack-grid" role="radiogroup" aria-labelledby="editor-theme-pack-label">
              <button
                v-for="pack in editorPackOptions"
                :key="pack.id"
                type="button"
                role="radio"
                class="theme-pack-card"
                :class="{ active: pack.id === themePackState.editorPackId.value }"
                :aria-checked="pack.id === themePackState.editorPackId.value"
                @click="selectEditorPack(pack.id)"
              >
                <span class="theme-pack-swatch" :style="swatchStyle(pack)"></span>
                <span class="theme-pack-meta">
                  <strong>{{ pack.name }}</strong>
                  <small>{{ pack.description }}</small>
                </span>
              </button>
            </div>
            <div class="theme-pack-actions">
              <button type="button" class="ghost" @click="pickPackFile">{{ t('settings.importThemePack') }}</button>
              <button type="button" class="ghost" @click="exportCurrentPack">{{ t('settings.exportThemePack') }}</button>
              <button
                v-if="isCustomPack(themePackState.editorPackId.value)"
                type="button"
                class="ghost danger"
                @click="deletePack(themePackState.editorPackId.value)"
              >
                {{ t('settings.deleteThemePack') }}
              </button>
              <input ref="packFileInput" type="file" accept=".json,application/json" hidden @change="onPackFileSelected" />
            </div>
            <p v-if="themePackMessage" class="theme-pack-message" :class="{ error: themePackError }">{{ themePackMessage }}</p>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.placeholderCompany') || 'Company Name' }}</label>
            <p class="setting-desc">{{ t('settings.placeholderCompany.desc') }}</p>
          </div>
          <div class="setting-control">
            <input type="text" v-model="settings.placeholderCompanyName" placeholder="Abydos Highschool" />
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.placeholderProduct') || 'Product Name' }}</label>
            <p class="setting-desc">{{ t('settings.placeholderProduct.desc') }}</p>
          </div>
          <div class="setting-control">
            <input type="text" v-model="settings.placeholderProductName" placeholder="Anubis" />
          </div>
        </div>
      </div>

      <!-- Editor -->
      <div v-show="activeCategory === 'editor'" class="category-panel">
        <h2 class="category-title">{{ t('settings.editor') || 'Editor' }}</h2>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.autoSave') || 'Auto Save' }}</label>
            <p class="setting-desc">{{ t('settings.autoSave.desc') }}</p>
          </div>
          <div class="setting-control">
            <label class="toggle-switch">
              <input type="checkbox" v-model="settings.autoSave" />
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>

        <div class="setting-row" v-if="settings.autoSave">
          <div class="setting-label">
            <label>{{ t('settings.autoSaveInterval') || 'Auto Save Interval' }}</label>
            <p class="setting-desc">{{ t('settings.autoSaveInterval.desc') }}</p>
          </div>
          <div class="setting-control">
            <input type="number" v-model.number="settings.autoSaveInterval" min="10" max="300" step="10" />
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.showGrid') || 'Show Grid' }}</label>
            <p class="setting-desc">{{ t('settings.showGrid.desc') }}</p>
          </div>
          <div class="setting-control">
            <label class="toggle-switch">
              <input type="checkbox" v-model="settings.showGrid" />
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.gridSize') || 'Grid Size' }}</label>
            <p class="setting-desc">{{ t('settings.gridSize.desc') }}</p>
          </div>
          <div class="setting-control">
            <input type="number" v-model.number="settings.gridSize" min="10" max="50" step="5" />
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.snapEnabled') || 'Snap to Grid' }}</label>
            <p class="setting-desc">{{ t('settings.snapEnabled.desc') }}</p>
          </div>
          <div class="setting-control">
            <label class="toggle-switch">
              <input type="checkbox" v-model="settings.snapToGrid" />
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.defaultZoom') || 'Default Zoom' }}</label>
            <p class="setting-desc">{{ t('settings.defaultZoom.desc') }}</p>
          </div>
          <div class="setting-control">
            <select v-model="settings.defaultZoom">
              <option value="0.5">50%</option>
              <option value="0.75">75%</option>
              <option value="1">100%</option>
              <option value="1.25">125%</option>
              <option value="1.5">150%</option>
            </select>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.defaultNodeSize') || 'Default Node Size' }}</label>
            <p class="setting-desc">{{ t('settings.defaultNodeSize.desc') }}</p>
          </div>
          <div class="setting-control">
            <input type="number" v-model.number="settings.defaultNodeSize" min="100" max="400" step="50" />
          </div>
        </div>
      </div>

      <!-- Preview -->
      <div v-show="activeCategory === 'preview'" class="category-panel">
        <h2 class="category-title">{{ t('settings.preview') || 'Preview' }}</h2>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.previewWidth') || 'Preview Width' }}</label>
            <p class="setting-desc">{{ t('settings.previewWidth.desc') }}</p>
          </div>
          <div class="setting-control">
            <input type="number" v-model.number="settings.previewWidth" min="640" max="3840" step="320" />
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.previewHeight') || 'Preview Height' }}</label>
            <p class="setting-desc">{{ t('settings.previewHeight.desc') }}</p>
          </div>
          <div class="setting-control">
            <input type="number" v-model.number="settings.previewHeight" min="360" max="2160" step="180" />
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.fullscreenPreview') || 'Fullscreen Preview' }}</label>
            <p class="setting-desc">{{ t('settings.fullscreenPreview.desc') }}</p>
          </div>
          <div class="setting-control">
            <label class="toggle-switch">
              <input type="checkbox" v-model="settings.fullscreenPreview" />
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>
      </div>

      <!-- Network -->
      <div v-show="activeCategory === 'network'" class="category-panel">
        <h2 class="category-title">{{ t('settings.network') || 'Network' }}</h2>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.apiBaseUrl') || 'API Base URL' }}</label>
            <p class="setting-desc">{{ t('settings.apiBaseUrl.desc') }}</p>
          </div>
          <div class="setting-control">
            <input type="text" v-model="settings.apiBaseUrl" placeholder="/api" />
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <label>{{ t('settings.requestTimeout') || 'Request Timeout' }}</label>
            <p class="setting-desc">{{ t('settings.requestTimeout.desc') }}</p>
          </div>
          <div class="setting-control">
            <input type="number" v-model.number="settings.requestTimeout" min="5000" max="120000" step="5000" />
          </div>
        </div>
      </div>

      <!-- MCP -->
      <div v-show="activeCategory === 'mcp'" class="category-panel">
        <h2 class="category-title">MCP</h2>

        <div class="setting-row">
          <div class="setting-label">
            <label>启用 MCP 服务</label>
            <p class="setting-desc">关闭后端点仍在本机监听，但会拒绝所有 MCP 请求。</p>
          </div>
          <div class="setting-control">
            <label class="toggle-switch">
              <input type="checkbox" v-model="settings.mcpEnabled" @change="saveMcpSettings" />
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>

        <section class="mcp-panel">
          <div class="mcp-panel-header">
            <div>
              <label>服务地址</label>
              <p class="setting-desc">Streamable HTTP 端点，仅监听本机回环地址。</p>
            </div>
            <button type="button" class="icon-button" title="复制服务地址" @click="copyText(mcpEndpoint)"><Copy :size="15" /></button>
          </div>
          <code class="mcp-selectable" @contextmenu.prevent="copyText(mcpEndpoint)">{{ mcpEndpoint }}</code>
        </section>

        <section v-if="canCopyMcpToken" class="mcp-panel">
          <div class="mcp-panel-header">
            <div>
              <label>MCP 访问令牌</label>
              <p class="setting-desc">启用服务后可复制令牌。客户端的 Authorization 请求头需包含此令牌。</p>
            </div>
            <button type="button" class="mcp-test-button" :disabled="!settings.mcpEnabled" @click="copyMcpToken">
              复制访问令牌
            </button>
          </div>
        </section>

        <section class="mcp-panel">
          <div class="mcp-panel-header">
            <div>
              <label>服务能力</label>
              <p class="setting-desc">MCP 协议版本、已注册能力与当前活动会话。</p>
            </div>
            <button type="button" class="icon-button" title="刷新状态" @click="loadMcpStatus"><RefreshCw :size="15" /></button>
          </div>
          <div class="mcp-stats">
            <div class="mcp-stat">
              <span class="mcp-stat-label">协议版本</span>
              <span class="mcp-stat-value">{{ mcpRuntime?.latestProtocolVersion || '—' }}</span>
            </div>
            <div class="mcp-stat">
              <span class="mcp-stat-label">工具</span>
              <span class="mcp-stat-value">{{ mcpRuntime?.counts?.tools ?? '—' }}</span>
            </div>
            <div class="mcp-stat">
              <span class="mcp-stat-label">资源</span>
              <span class="mcp-stat-value">{{ mcpRuntime?.counts?.resources ?? '—' }}</span>
            </div>
            <div class="mcp-stat">
              <span class="mcp-stat-label">提示</span>
              <span class="mcp-stat-value">{{ mcpRuntime?.counts?.prompts ?? '—' }}</span>
            </div>
            <div class="mcp-stat">
              <span class="mcp-stat-label">活动会话</span>
              <span class="mcp-stat-value">{{ mcpRuntime?.sessions ?? '—' }}</span>
            </div>
            <div class="mcp-stat">
              <span class="mcp-stat-label">请求总数</span>
              <span class="mcp-stat-value">{{ mcpRuntime?.requests ?? '—' }}</span>
            </div>
            <div class="mcp-stat">
              <span class="mcp-stat-label">最近请求</span>
              <span class="mcp-stat-value">{{ formatMcpTime(mcpRuntime?.lastRequestAt) }}</span>
            </div>
          </div>
          <p v-if="mcpRuntime?.protocolVersions?.length" class="mcp-versions">
            兼容协议：{{ mcpRuntime.protocolVersions.join(' · ') }}
          </p>
        </section>

        <section class="mcp-panel">
          <div class="mcp-panel-header">
            <div>
              <label>握手命令（PowerShell 7）</label>
              <p class="setting-desc">在 PowerShell 中设置 VISUNOVIA_MCP_TOKEN 后可执行命令。界面自检会自动使用当前令牌。</p>
            </div>
            <div class="mcp-header-actions">
              <button type="button" class="icon-button" title="复制握手命令" @click="copyText(mcpCurlCommand)"><Copy :size="15" /></button>
              <button type="button" class="mcp-test-button" @click="runMcpCurlTest">测试握手</button>
            </div>
          </div>
          <pre class="mcp-selectable" @contextmenu.prevent="copyText(mcpCurlCommand)">{{ mcpCurlCommand }}</pre>
        </section>

        <section class="mcp-panel">
          <div class="mcp-panel-header">
            <div>
              <label>客户端 JSON 配置</label>
              <p class="setting-desc">在客户端配置中将 YOUR_VISUNOVIA_MCP_TOKEN 替换为当前令牌。</p>
            </div>
            <button type="button" class="icon-button" title="复制 JSON 配置" @click="copyText(mcpConfigText)"><Copy :size="15" /></button>
          </div>
          <pre class="mcp-selectable" @contextmenu.prevent="copyText(mcpConfigText)">{{ mcpConfigText }}</pre>
        </section>

        <section class="mcp-panel">
          <div class="mcp-panel-header">
            <div>
              <label>MCP 日志</label>
              <p class="setting-desc">显示本次编辑器运行期间的 MCP 请求和 cURL 测试结果。</p>
            </div>
            <button type="button" class="icon-button" title="刷新日志" @click="loadMcpStatus"><RefreshCw :size="15" /></button>
          </div>
          <pre class="mcp-log mcp-selectable" @contextmenu.prevent="copyText(mcpLogText)">{{ mcpLogText }}</pre>
        </section>
      </div>

      <!-- 底部操作栏 -->
      <div class="prefs-footer">
        <div v-if="saveMessage" class="save-toast" :class="{ error: saveError }">
          {{ saveMessage }}
        </div>
        <div class="footer-actions">
          <button class="btn-reset" @click="resetSettings">
            {{ t('common.cancel') || 'Reset' }}
          </button>
          <button class="btn-save" @click="saveSettings">
            {{ t('common.save') || 'Save' }}
          </button>
        </div>
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref, onMounted, markRaw, computed } from 'vue'
import { useLocalization } from '@/composables/useLocalization'
import { useLocalizationStore } from '@/stores/useLocalizationStore'
import {
  useTheme,
  type ThemeMode,
  type ThemeStyle,
  type MaterialYouPalette,
} from '@/composables/useTheme'
import { settingsApi } from '@/api'
import type { McpRuntimeSummary } from '@/api'
import { useThemePacks } from '@/theme'
import {
  Settings2,
  Palette,
  Eye,
  Wifi,
  Bot,
  Copy,
  RefreshCw,
} from 'lucide-vue-next'
import type { Component } from 'vue'

const { t, changeLanguage, availableLanguages } = useLocalization()
const localizationStore = useLocalizationStore()
const { loadTheme, setTheme } = useTheme()

/* ---------------------------------------------------------------- 主题包 */
// 编辑器 UI 主题包：与 VN 舞台主题完全分离（舞台在 StageEditorPage 里选）
const themePackState = useThemePacks()
const editorPackOptions = themePackState.editorPacks
const packFileInput = ref<HTMLInputElement | null>(null)
const themePackMessage = ref('')
const themePackError = ref(false)

function isCustomPack(id: string): boolean {
  return themePackState.customPacks.value.some((pack) => pack.id === id)
}

/** 卡片上的四色预览：底色 / 表面 / 正文 / 强调色，直接取自包 token。 */
function swatchStyle(pack: { editor?: { tokens?: Record<string, string> } }) {
  const tokens = pack.editor?.tokens || {}
  return {
    '--swatch-bg': tokens.bg || '#1e1e1e',
    '--swatch-surface': tokens.surface || '#252526',
    '--swatch-text': tokens.text || '#d4d4d4',
    '--swatch-accent': tokens.accent || '#3794ff',
  }
}

async function selectEditorPack(id: string) {
  try {
    await themePackState.setEditorPack(id)
    const packMode = themePackState.currentEditorPack.value.mode === 'light' ? 'light' : 'dark'
    settings.theme = packMode
    await setTheme({ theme: packMode }, true)
    themePackMessage.value = ''
    themePackError.value = false
  } catch (error) {
    themePackError.value = true
    themePackMessage.value = error instanceof Error ? error.message : String(error)
  }
}

function pickPackFile() {
  packFileInput.value?.click()
}

async function onPackFileSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const text = await file.text()
  const result = themePackState.importThemePack(text)
  if (!result.ok) {
    themePackError.value = true
    themePackMessage.value = result.errors.join('\n')
    return
  }
  themePackError.value = false
  themePackMessage.value = `已导入 ${result.id}，从列表中选择即可启用。`
}

function exportCurrentPack() {
  try {
    const json = themePackState.exportThemePack(themePackState.editorPackId.value)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${themePackState.editorPackId.value}.theme.json`
    anchor.click()
    URL.revokeObjectURL(url)
    themePackError.value = false
    themePackMessage.value = '已导出主题包 JSON。'
  } catch (error) {
    themePackError.value = true
    themePackMessage.value = error instanceof Error ? error.message : String(error)
  }
}

function deletePack(id: string) {
  try {
    themePackState.removeThemePack(id)
    themePackMessage.value = ''
    themePackError.value = false
  } catch (error) {
    themePackError.value = true
    themePackMessage.value = error instanceof Error ? error.message : String(error)
  }
}

const SETTINGS_STORAGE_KEY = 'visunovia-settings'

// 分类定义（Unity Preferences 风格）
interface Category {
  key: string
  label: string
  icon: Component
}

// 使用 computed 使分类标签在翻译加载后自动更新
const categories = computed<Category[]>(() => [
  { key: 'general', label: t('settings.general') || 'General', icon: markRaw(Settings2) },
  { key: 'editor', label: t('settings.editor') || 'Editor', icon: markRaw(Palette) },
  { key: 'preview', label: t('settings.preview') || 'Preview', icon: markRaw(Eye) },
  { key: 'network', label: t('settings.network') || 'Network', icon: markRaw(Wifi) },
  { key: 'mcp', label: 'MCP', icon: markRaw(Bot) },
])

const activeCategory = ref('general')

const settings = reactive({
  language: 'zh-CN',
  theme: 'dark' as ThemeMode,
  themeStyle: 'material-you' as ThemeStyle,
  seedColor: '#2b5b84',
  palette: 'purple' as MaterialYouPalette,
  placeholderCompanyName: '',
  placeholderProductName: '',
  autoSave: false,
  autoSaveInterval: 60,
  gridSize: 20,
  showGrid: true,
  snapToGrid: true,
  defaultZoom: '1',
  defaultNodeSize: 200,
  previewWidth: 1280,
  previewHeight: 720,
  fullscreenPreview: false,
  apiBaseUrl: '/api',
  requestTimeout: 30000,
  mcpEnabled: false,
})

const saveMessage = ref('')
const saveError = ref(false)
const mcpEndpoint = ref('http://127.0.0.1:32523/mcp')
const canCopyMcpToken = Boolean(window.visunoviaDesktop?.copyMcpToken)
const mcpCurlCommand = ref('')
const mcpConfigText = ref('')
const mcpLogText = ref('暂无 MCP 日志。')
const mcpRuntime = ref<McpRuntimeSummary | null>(null)

function formatMcpTime(value?: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString()
}

// 同步加载设置（无异步等待，立即渲染）
onMounted(async () => {
  await loadSettings()
  await loadMcpStatus()
  const themeSettings = await loadTheme()
  settings.theme = themeSettings.theme
})

async function loadSettings() {
  let loadedSettings: Record<string, any> | null = null
  try {
    const response = await settingsApi.get()
    if (response.data?.success && response.data?.data?.settings) {
      loadedSettings = response.data.data.settings
    }
  } catch {
    // Fall back to the local cache below.
  }

  const saved = localStorage.getItem(SETTINGS_STORAGE_KEY)
  if (!loadedSettings && !saved) return
  try {
    const parsed = loadedSettings || JSON.parse(saved || '{}')
    applyLoadedSettings(parsed)
  } catch (e) {
    console.error('[Preferences] Failed to parse settings:', e)
  }
}

function applyLoadedSettings(parsed: Record<string, any>) {
  Object.assign(settings, {
    language: parsed.language || parsed.Language || settings.language,
    theme: parsed.theme || parsed.Theme || settings.theme,
    themeStyle: parsed.themeStyle || parsed.ThemeStyle || settings.themeStyle,
    seedColor: parsed.seedColor || parsed.SeedColor || settings.seedColor,
    palette: parsed.palette || parsed.Palette || settings.palette,
    placeholderCompanyName: parsed.placeholderCompanyName ?? parsed.PlaceholderCompanyName ?? settings.placeholderCompanyName,
    placeholderProductName: parsed.placeholderProductName ?? parsed.PlaceholderProductName ?? settings.placeholderProductName,
    autoSave: parsed.autoSave ?? (Number(parsed.AutoSaveInterval) > 0 ? true : settings.autoSave),
    autoSaveInterval: parsed.autoSaveInterval ?? parsed.AutoSaveInterval ?? settings.autoSaveInterval,
    gridSize: parsed.gridSize ?? settings.gridSize,
    showGrid: parsed.showGrid ?? settings.showGrid,
    snapToGrid: parsed.snapToGrid ?? settings.snapToGrid,
    defaultZoom: parsed.defaultZoom || settings.defaultZoom,
    defaultNodeSize: parsed.defaultNodeSize ?? settings.defaultNodeSize,
    previewWidth: parsed.previewWidth ?? parsed.PreviewWidth ?? settings.previewWidth,
    previewHeight: parsed.previewHeight ?? parsed.PreviewHeight ?? settings.previewHeight,
    fullscreenPreview: parsed.fullscreenPreview ?? settings.fullscreenPreview,
    apiBaseUrl: parsed.apiBaseUrl || settings.apiBaseUrl,
    requestTimeout: parsed.requestTimeout ?? settings.requestTimeout,
    mcpEnabled: parsed.mcpEnabled ?? parsed.McpEnabled ?? settings.mcpEnabled,
  })
  const existing = (() => {
    try {
      return JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}') as Record<string, any>
    } catch {
      return {}
    }
  })()
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({
    ...existing,
    ...settings,
    editorThemePack: parsed.editorThemePack || parsed.EditorThemePack || existing.editorThemePack || themePackState.editorPackId.value,
    stageThemePack: parsed.stageThemePack || parsed.StageThemePack || existing.stageThemePack || themePackState.stagePackId.value,
  }))
}

async function loadMcpStatus() {
  try {
    const response = await settingsApi.getMcpStatus()
    const status = response.data?.data
    if (!response.data?.success || !status) throw new Error(response.data?.error || '无法读取 MCP 状态')
    settings.mcpEnabled = status.enabled
    mcpEndpoint.value = status.endpoint
    mcpCurlCommand.value = status.curlCommand
    mcpConfigText.value = JSON.stringify(status.config, null, 2)
    mcpRuntime.value = status.runtime ?? null
    mcpLogText.value = status.logs.length
      ? status.logs.map(entry => `[${entry.timestamp}] ${entry.level.toUpperCase()} ${entry.message}`).join('\n')
      : '暂无 MCP 日志。'
  } catch (error) {
    mcpLogText.value = `读取 MCP 状态失败: ${error instanceof Error ? error.message : String(error)}`
  }
}

async function copyMcpToken() {
  try {
    if (!await window.visunoviaDesktop?.copyMcpToken?.()) throw new Error('请先启用 MCP 服务。')
    saveMessage.value = 'MCP 令牌已复制到剪贴板。'
    saveError.value = false
  } catch (error) {
    saveMessage.value = error instanceof Error ? error.message : String(error)
    saveError.value = true
  }
}

async function saveMcpSettings() {
  try {
    await settingsApi.saveSettings({ McpEnabled: settings.mcpEnabled })
    await loadMcpStatus()
  } catch (error) {
    mcpLogText.value = `保存 MCP 设置失败: ${error instanceof Error ? error.message : String(error)}`
  }
}

async function runMcpCurlTest() {
  mcpLogText.value = '正在执行完整握手测试...'
  try {
    const response = await settingsApi.runMcpCurlTest()
    const result = response.data?.data
    if (!response.data?.success || !result) throw new Error(response.data?.error || '握手测试失败')
    mcpCurlCommand.value = result.command
    await loadMcpStatus()
    // loadMcpStatus 会用服务端日志覆盖文本；自检的分步结果更有价值，放在最后展示。
    mcpLogText.value = result.output
  } catch (error) {
    mcpLogText.value = `握手测试失败: ${error instanceof Error ? error.message : String(error)}`
  }
}

async function copyText(text: string) {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    saveMessage.value = '已复制到剪贴板。'
    saveError.value = false
  } catch {
    const textArea = document.createElement('textarea')
    textArea.value = text
    document.body.appendChild(textArea)
    textArea.select()
    document.execCommand('copy')
    textArea.remove()
    saveMessage.value = '已复制到剪贴板。'
  }
  setTimeout(() => { saveMessage.value = '' }, 2000)
}

async function onLanguageChange() {
  const lang = settings.language
  try {
    await changeLanguage(lang)
    if (localizationStore.currentLanguage !== lang) {
      await localizationStore.setLanguage(lang)
    }
  } catch {
    // ignore
  }
}

function onThemeChange() {
  setTheme({
    theme: settings.theme as ThemeMode,
  }).catch(() => {})
}

async function saveSettings() {
  const existing = (() => {
    try {
      return JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}') as Record<string, any>
    } catch {
      return {}
    }
  })()
  const savedSettings = {
    ...existing,
    ...settings,
    editorThemePack: themePackState.editorPackId.value,
    EditorThemePack: themePackState.editorPackId.value,
    stageThemePack: themePackState.stagePackId.value,
    StageThemePack: themePackState.stagePackId.value,
    customThemePacks: themePackState.customPacks.value,
  }
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(savedSettings))

  try {
    await settingsApi.saveSettings({
      ...savedSettings,
      Language: settings.language,
      Theme: settings.theme,
      PlaceholderCompanyName: settings.placeholderCompanyName,
      PlaceholderProductName: settings.placeholderProductName,
      PreviewWidth: settings.previewWidth,
      PreviewHeight: settings.previewHeight,
      AutoSaveInterval: settings.autoSave ? settings.autoSaveInterval : 0,
      McpEnabled: settings.mcpEnabled,
    })
    saveMessage.value = t('settings.savedSuccess') || 'Settings saved!'
    saveError.value = false
  } catch {
    saveMessage.value = t('settings.savedLocal') || 'Saved locally (server unavailable)'
    saveError.value = false
  }

  if (window.opener) {
    window.opener.postMessage({
      type: 'visunovia:settings-saved',
      settings: savedSettings,
    }, window.location.origin)
    window.close()
  }

  setTimeout(() => { saveMessage.value = '' }, 3000)
}

function resetSettings() {
  settings.language = 'zh-CN'
  settings.theme = 'dark'
  settings.themeStyle = 'material-you'
  settings.seedColor = '#2b5b84'
  settings.palette = 'purple'
  settings.placeholderCompanyName = ''
  settings.placeholderProductName = ''
  settings.autoSave = false
  settings.autoSaveInterval = 60
  settings.gridSize = 20
  settings.showGrid = true
  settings.snapToGrid = true
  settings.defaultZoom = '1'
  settings.defaultNodeSize = 200
  settings.previewWidth = 1280
  settings.previewHeight = 720
  settings.fullscreenPreview = false
  settings.apiBaseUrl = '/api'
  settings.requestTimeout = 30000
  settings.mcpEnabled = false

  void themePackState.setEditorPack('visunovia-studio').catch(() => {})
  setTheme({ theme: 'dark', themeStyle: settings.themeStyle, seedColor: settings.seedColor, palette: settings.palette }).catch(() => {})
  changeLanguage('zh-CN').catch(() => {})
  saveSettings()
}
</script>

<style scoped>
/* ========== Root Layout ========== */
.preferences-root {
  display: flex;
  height: 100vh;
  background: var(--vn-bg);
  color: var(--vn-text);
  overflow: hidden;
}

/* ========== Sidebar ========== */
.prefs-sidebar {
  width: 178px;
  min-width: 178px;
  background: var(--vn-panel-header);
  border-right: 1px solid var(--vn-divider, var(--vn-border));
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow-y: auto;
}

.sidebar-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 13px 14px 11px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--vn-text-soft);
  border-bottom: 1px solid var(--vn-divider, var(--vn-border));
  margin-bottom: 2px;
}

.sidebar-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 14px;
  font-size: 12px;
  color: var(--vn-text-muted);
  cursor: pointer;
  transition: background-color 0.1s ease, color 0.1s ease;
  border-radius: 0;
  user-select: none;
}

.sidebar-item:hover {
  background: var(--vn-hover-strong);
  color: var(--vn-text);
}

.sidebar-item.active {
  background: var(--vn-selection);
  color: var(--vn-selection-text, var(--vn-text));
}

.sidebar-item.active::before {
  content: '';
  position: absolute;
  inset-inline-start: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--vn-focus-ring, var(--vn-accent));
}

.mcp-panel {
  margin-bottom: 12px;
  padding: 16px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  background: var(--vn-surface);
}

.mcp-panel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.mcp-panel-header label {
  display: block;
  margin-bottom: 2px;
  color: var(--vn-text);
  font-size: 14px;
  font-weight: 500;
}

.mcp-header-actions {
  display: flex;
  gap: 8px;
}

.icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--vn-border-strong);
  border-radius: 0;
  background: var(--vn-control-bg);
  color: var(--vn-text);
  cursor: pointer;
}

.icon-button:hover {
  border-color: var(--vn-accent);
  color: var(--vn-accent);
}

.mcp-test-button {
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid var(--md-sys-color-primary);
  border-radius: 0;
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  cursor: pointer;
}

.mcp-selectable,
.mcp-log {
  display: block;
  margin: 12px 0 0;
  padding: 12px;
  overflow: auto;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  background: var(--vn-control-bg);
  color: var(--vn-text-soft);
  font: 12px/1.45 "Cascadia Code", monospace;
  user-select: text;
  white-space: pre-wrap;
  word-break: break-word;
}

.mcp-log {
  min-height: 96px;
  max-height: 220px;
}

.mcp-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: 8px;
  margin-top: 12px;
}

.mcp-stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  background: var(--vn-control-bg);
}

.mcp-stat-label {
  color: var(--vn-text-soft);
  font-size: 12px;
}

.mcp-stat-value {
  color: var(--vn-text);
  font: 600 14px/1.2 "Cascadia Code", monospace;
}

.mcp-versions {
  margin: 10px 0 0;
  color: var(--vn-text-soft);
  font-size: 12px;
}

/* ========== Content Area ========== */
.prefs-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.category-panel {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px;
}

.category-title {
  margin: 0 0 14px;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: var(--vn-text);
  padding-bottom: 10px;
  border-bottom: 1px solid var(--vn-border);
}

/* ========== Setting Row ========== */
.setting-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 10px 12px;
  margin-bottom: 6px;
  background: var(--vn-bg-elevated);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  gap: 20px;
}

.setting-row:last-child {
  margin-bottom: 0;
}

.setting-label {
  flex: 1;
  min-width: 0;
}

.setting-label :is(label, h3) {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--vn-text);
  margin-bottom: 2px;
}

.setting-desc {
  margin: 0;
  font-size: 12px;
  color: var(--vn-text-muted);
  line-height: 1.4;
}

.setting-control {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  min-width: 160px;
  justify-content: flex-end;
}

/* ========== Form Controls ========== */
.setting-control input[type="text"],
.setting-control input[type="number"],
.setting-control select {
  min-height: var(--vn-control-height);
  padding: 4px 8px;
  background-color: var(--vn-control-bg);
  border: 1px solid var(--vn-border-strong);
  border-radius: var(--md-sys-shape-corner-small);
  color: var(--vn-text-soft);
  font-size: 13px;
  width: 160px;
  transition: border-color 0.15s;
  box-sizing: border-box;
}

.setting-control input[type="text"]:focus,
.setting-control input[type="number"]:focus,
.setting-control select:focus {
  outline: none;
  border-color: var(--vn-accent);
}

.setting-control select {
  cursor: pointer;
  padding-inline-end: 28px;
}

.setting-control select option {
  background: var(--vn-surface);
  color: var(--vn-text-soft);
}

/* Toggle Switch */
.toggle-switch {
  position: relative;
  display: inline-block;
  width: 42px;
  height: 22px;
  cursor: pointer;
}

.toggle-switch input {
  opacity: 0;
  width: 0;
  height: 0;
  position: absolute;
}

.toggle-slider {
  position: absolute;
  inset: 0;
  background: var(--md-sys-color-surface-container-highest);
  border: 1px solid var(--vn-border-strong);
  border-radius: 0;
  transition: background 0.2s;
}

.toggle-slider::before {
  content: '';
  position: absolute;
  width: 12px;
  height: 12px;
  left: 4px;
  bottom: 4px;
  background: var(--vn-text-muted);
  border-radius: 0;
  transition: transform 0.2s;
}

.toggle-switch input:checked + .toggle-slider {
  background: var(--md-sys-color-primary);
  border-color: var(--md-sys-color-primary);
}

.toggle-switch input:checked + .toggle-slider::before {
  background: var(--md-sys-color-on-primary);
  transform: translateX(20px);
}

.toggle-switch input:focus-visible + .toggle-slider {
  outline: 1px solid var(--vn-focus-ring);
  outline-offset: 2px;
}

/* ========== Footer ========== */
.prefs-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 32px;
  background: var(--md-sys-color-surface-container);
  border-top: 1px solid var(--vn-border);
  flex-shrink: 0;
}

.footer-actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}

.btn-save,
.btn-reset {
  min-height: var(--vn-control-height);
  padding: 0 12px;
  border: none;
  border-radius: 0;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  transition: background 0.15s;
}

.btn-save {
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary) !important;
  -webkit-text-fill-color: var(--md-sys-color-on-primary) !important;
}

.btn-save:hover {
  box-shadow: var(--md-sys-elevation-1);
}

.btn-reset {
  background: var(--md-sys-color-secondary-container);
  color: var(--md-sys-color-on-surface);
}

.btn-reset:hover {
  background: var(--vn-surface-muted);
}

.save-toast {
  font-size: 13px;
  color: #89d185;
  padding: 4px 0;
}

.save-toast.error {
  color: var(--vn-danger);
}

/* ========== Responsive ========== */
@media (max-width: 640px) {
  .prefs-sidebar {
    width: 56px;
    min-width: 56px;
  }

  .sidebar-header span,
  .sidebar-item span {
    display: none;
  }

  .sidebar-item {
    justify-content: center;
    padding: 10px;
  }

  .sidebar-header {
    justify-content: center;
    padding: 12px 8px;
  }

  .category-panel {
    padding: 16px;
  }

  .setting-row {
    flex-direction: column;
    gap: 8px;
  }

  .setting-control {
    justify-content: flex-start;
    min-width: auto;
  }

  .prefs-footer {
    padding: 12px 16px;
  }
}

/* ---------------------------------------------------------------- 主题包 */
.theme-pack-row {
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
}

.theme-pack-control {
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  min-width: 0;
}

.theme-pack-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 182px), 1fr));
  gap: 8px;
}

.theme-pack-card {
  display: flex;
  align-items: stretch;
  gap: 10px;
  padding: 8px;
  text-align: left;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  background: var(--vn-surface);
  color: var(--vn-text);
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease;
}

.theme-pack-card:hover {
  border-color: var(--vn-border-strong);
  background: var(--vn-surface-muted);
}

.theme-pack-card.active {
  border-color: var(--vn-accent);
  box-shadow: inset 0 0 0 1px var(--vn-accent);
}

.theme-pack-swatch {
  flex: 0 0 auto;
  width: 34px;
  border-radius: 0;
  border: 1px solid var(--vn-border);
  background:
    linear-gradient(135deg, var(--swatch-accent) 0 26%, transparent 26%),
    linear-gradient(180deg, var(--swatch-surface) 0 50%, var(--swatch-bg) 50%);
  position: relative;
}

.theme-pack-swatch::after {
  content: '';
  position: absolute;
  left: 5px;
  right: 5px;
  bottom: 5px;
  height: 3px;
  background: var(--swatch-text);
  opacity: 0.75;
}

.theme-pack-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.theme-pack-meta strong {
  font-size: 12px;
  font-weight: 600;
  color: var(--vn-text);
}

.theme-pack-meta small {
  font-size: 11px;
  line-height: 1.35;
  color: var(--vn-text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.theme-pack-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.theme-pack-actions .ghost {
  padding: 4px 10px;
  font-size: 12px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  background: var(--vn-surface);
  color: var(--vn-text);
  cursor: pointer;
}

.theme-pack-actions .ghost:hover {
  background: var(--vn-surface-muted);
  border-color: var(--vn-border-strong);
}

.theme-pack-actions .ghost.danger {
  color: var(--vn-danger);
  border-color: var(--vn-danger);
}

.theme-pack-message {
  margin: 0;
  font-size: 11px;
  color: var(--vn-text-muted);
  white-space: pre-wrap;
}

.theme-pack-message.error {
  color: var(--vn-danger);
}</style>
