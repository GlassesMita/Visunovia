<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ExternalLink, Palette } from 'lucide-vue-next'
import { useLocalization } from '@/composables/useLocalization'
import { useUIStore } from '@/stores/useUIStore'
import { getCurrentProject, getProjectTheme, saveProjectTheme, updateProjectSettings } from '@/api/projectApi'
import { buildStageThemeCss, useThemePacks } from '@/theme'
import { resolveAppRoute } from '@/utils/appRoutes'

const { t } = useLocalization()
const uiStore = useUIStore()
const themePackState = useThemePacks()

const projectName = ref('')
const companyName = ref('')
const version = ref('')
const versionCode = ref('')
const ratingSystem = ref<RatingSystem>('CADPA')
const ratingValue = ref('12+')
const projectPath = ref('')
const subDirectories = ref<string[]>([])
const isLoading = ref(false)
const isSaving = ref(false)
const error = ref<string | null>(null)
const success = ref<string | null>(null)
const hasProject = ref(false)

// 舞台主题包选择与当前项目主题缓存
const stagePackOptions = computed(() => themePackState.stagePacks.value)
const selectedStagePackId = ref('')
const initialStagePackId = ref('')
const stageThemeIsCustom = ref(false)
const existingThemeJs = ref('')
const existingThemeLayout = ref<any>(undefined)

type RatingSystem = 'CADPA' | 'GSRR' | 'CERO' | 'PEGI'

interface RatingOption {
  value: string
  label: string
  image: string
}

const ratingSystems: Array<{ value: RatingSystem; label: string }> = [
  { value: 'CADPA', label: 'CADPA' },
  { value: 'GSRR', label: 'GSRR' },
  { value: 'CERO', label: 'CERO' },
  { value: 'PEGI', label: 'PEGI' },
]

const ratingOptions: Record<RatingSystem, RatingOption[]> = {
  CADPA: [
    { value: '8+', label: '8+', image: '/images/Rating_Labels/CADPA_8+.svg' },
    { value: '12+', label: '12+', image: '/images/Rating_Labels/CADPA_12+.svg' },
    { value: '16+', label: '16+', image: '/images/Rating_Labels/CADPA_16+.svg' },
  ],
  GSRR: [
    { value: 'G', label: '普遍级', image: '/images/Rating_Labels/GSRR_G_0_logo.svg' },
    { value: 'P', label: '保护级', image: '/images/Rating_Labels/GSRR_P_6_logo.svg' },
    { value: 'PG12', label: '辅12级', image: '/images/Rating_Labels/GSRR_PG_12_logo.svg' },
    { value: 'PG15', label: '辅15级', image: '/images/Rating_Labels/GSRR_PG_15_logo.svg' },
    { value: 'R18', label: '限制级', image: '/images/Rating_Labels/GSRR_R_18_logo.svg' },
  ],
  CERO: [
    { value: 'A', label: 'A', image: '/images/Rating_Labels/CERO_A.svg' },
    { value: 'B', label: 'B', image: '/images/Rating_Labels/CERO_B.svg' },
    { value: 'C', label: 'C', image: '/images/Rating_Labels/CERO_C.svg' },
    { value: 'D', label: 'D', image: '/images/Rating_Labels/CERO_D.svg' },
    { value: 'Z', label: 'Z', image: '/images/Rating_Labels/CERO_Z.svg' },
  ],
  PEGI: [
    { value: '3', label: '3', image: '/images/Rating_Labels/PEGI_3.svg' },
    { value: '4', label: '4', image: '/images/Rating_Labels/PEGI_4.svg' },
    { value: '6', label: '6', image: '/images/Rating_Labels/PEGI_6.svg' },
    { value: '7', label: '7', image: '/images/Rating_Labels/PEGI_7.svg' },
    { value: '12', label: '12', image: '/images/Rating_Labels/PEGI_12.svg' },
    { value: '16', label: '16', image: '/images/Rating_Labels/PEGI_16.svg' },
    { value: '18', label: '18', image: '/images/Rating_Labels/PEGI_18.svg' },
  ],
}

const currentRatingOptions = computed(() => ratingOptions[ratingSystem.value])
const selectedRatingOption = computed(() => currentRatingOptions.value.find(option => option.value === ratingValue.value) ?? currentRatingOptions.value[0])

function stageSwatchStyle(pack: { stage?: { tokens?: Record<string, string> } }) {
  const tokens = pack.stage?.tokens || {}
  return {
    '--swatch-bg': tokens.background || '#0a0a0c',
    '--swatch-surface': tokens['dialogue-bg'] || '#18181b',
    '--swatch-border': tokens['dialogue-border'] || '#3f3f46',
    '--swatch-accent': tokens['dialogue-accent'] || tokens.name || '#4c94f0',
    '--swatch-text': tokens.text || '#ffffff',
  }
}

function selectStagePack(id: string) {
  if (isSaving.value) return
  selectedStagePackId.value = id
  stageThemeIsCustom.value = false
  // 立即更新编辑器内的舞台预览 scope 并同步到其它窗口
  void themePackState.setStagePack(id).catch(() => {})
}

function openStageThemeEditor() {
  const opened = window.open(resolveAppRoute('/Stage'), 'VisunoviaStageEditor', 'width=1440,height=900,scrollbars=no,resizable=yes')
  if (!opened) {
    error.value = '无法打开舞台主题编辑器窗口，请检查弹窗策略。'
  }
}

async function loadProjectInfo() {
  isLoading.value = true
  error.value = null
  try {
    const [result, projectTheme] = await Promise.all([
      getCurrentProject(),
      getProjectTheme().catch(() => null),
    ])
    if (result.data) {
      hasProject.value = true
      projectName.value = result.data.projectName
      companyName.value = result.data.companyName
      version.value = result.data.version
      versionCode.value = result.data.versionCode
      ratingSystem.value = result.data.ratingSystem || 'CADPA'
      ratingValue.value = normalizeRatingValue(ratingSystem.value, result.data.ratingValue)
      projectPath.value = result.data.projectPath
      subDirectories.value = result.data.subDirectories

      const cssText = projectTheme?.css?.content || ''
      existingThemeJs.value = projectTheme?.js?.content || ''
      existingThemeLayout.value = projectTheme?.layout ?? undefined
      const presetMatch = cssText.match(/^\/\* Visunovia stage preset: ([a-z0-9-]+) \*\//)
      if (presetMatch?.[1] && stagePackOptions.value.some((pack) => pack.id === presetMatch[1])) {
        selectedStagePackId.value = presetMatch[1]
        initialStagePackId.value = presetMatch[1]
        stageThemeIsCustom.value = false
      } else if (cssText.trim()) {
        selectedStagePackId.value = ''
        initialStagePackId.value = ''
        stageThemeIsCustom.value = true
      } else {
        const fallback = themePackState.stagePackId.value || 'vn-classic'
        selectedStagePackId.value = fallback
        initialStagePackId.value = fallback
        stageThemeIsCustom.value = false
      }
    } else {
      hasProject.value = false
    }
  } catch (e: any) {
    error.value = e?.message ?? t('Project.LoadFailed', '加载项目信息失败')
    hasProject.value = false
  } finally {
    isLoading.value = false
  }
}

async function handleSave() {
  if (!hasProject.value) return
  isSaving.value = true
  error.value = null
  success.value = null
  try {
    await updateProjectSettings({
      projectName: projectName.value.trim(),
      companyName: companyName.value.trim(),
      version: version.value.trim(),
      versionCode: versionCode.value.trim(),
      ratingSystem: ratingSystem.value,
      ratingValue: ratingValue.value,
    })

    if (selectedStagePackId.value && selectedStagePackId.value !== initialStagePackId.value) {
      const stageCss = buildStageThemeCss(selectedStagePackId.value)
      await saveProjectTheme(
        stageCss,
        existingThemeJs.value,
        existingThemeLayout.value !== undefined ? { layout: existingThemeLayout.value } : {},
      )
      await themePackState.setStagePack(selectedStagePackId.value)
      initialStagePackId.value = selectedStagePackId.value
      stageThemeIsCustom.value = false
    }

    window.dispatchEvent(new CustomEvent('visunovia:project-changed'))
    success.value = t('Project.SettingsSaved', '项目设置与舞台主题已保存')
  } catch (e: any) {
    error.value = e?.response?.data?.error ?? e?.message ?? t('Project.SaveFailed', '保存失败')
  } finally {
    isSaving.value = false
  }
}

function normalizeRatingValue(system: RatingSystem, value?: string) {
  const options = ratingOptions[system]
  return options.some(option => option.value === value) ? value! : options[0].value
}

function handleClose() {
  uiStore.closeProjectPreferences()
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    handleClose()
  }
}

watch(() => uiStore.showProjectPreferences, (visible) => {
  if (visible) {
    projectName.value = ''
    companyName.value = ''
    version.value = ''
    versionCode.value = ''
    ratingSystem.value = 'CADPA'
    ratingValue.value = '12+'
    projectPath.value = ''
    subDirectories.value = []
    selectedStagePackId.value = ''
    initialStagePackId.value = ''
    stageThemeIsCustom.value = false
    existingThemeJs.value = ''
    existingThemeLayout.value = undefined
    error.value = null
    success.value = null
    hasProject.value = false
    loadProjectInfo()
  }
})

watch(ratingSystem, (system) => {
  ratingValue.value = normalizeRatingValue(system, ratingValue.value)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="ppm-modal">
      <div v-if="uiStore.showProjectPreferences" class="ppm-overlay" data-modal-overlay @click.self="handleClose">
        <div class="ppm-window" role="dialog" aria-modal="true" aria-labelledby="ppm-title" @keydown="handleKeydown" tabindex="-1">
          <!-- Title Bar -->
          <div class="ppm-titlebar">
            <div class="ppm-titlebar-icon">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path d="M8 1L10.5 5.5L15 6.5L11.5 10L12.5 15L8 12.5L3.5 15L4.5 10L1 6.5L5.5 5.5L8 1Z" fill="#FFC107" stroke="#E0A800" stroke-width="0.5"/>
              </svg>
            </div>
            <span class="ppm-titlebar-text" id="ppm-title">{{ t('Project.ProjectPreferences', '项目首选项') }}</span>
            <div class="ppm-titlebar-buttons">
              <button class="ppm-titlebar-btn ppm-titlebar-close" @click="handleClose" :title="t('Common.Close', '关闭')">
                <svg width="10" height="10" viewBox="0 0 10 10">
                  <path d="M1 1L9 9M9 1L1 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
                </svg>
              </button>
            </div>
          </div>

          <!-- Content -->
          <div class="ppm-content">
            <!-- Loading -->
            <div v-if="isLoading" class="ppm-loading">
              <span class="ppm-spinner"></span>
              <span>{{ t('Status.Loading', '加载中...') }}</span>
            </div>

            <!-- No Project -->
            <div v-else-if="!hasProject" class="ppm-no-project">
              <svg width="48" height="48" viewBox="0 0 16 16" fill="none">
                <path d="M1 3.5C1 2.67 1.67 2 2.5 2H6L7.5 3.5H13.5C14.33 3.5 15 4.17 15 5V12.5C15 13.33 14.33 14 13.5 14H2.5C1.67 14 1 13.33 1 12.5V3.5Z" stroke="currentColor" stroke-width="1" fill="none"/>
              </svg>
              <p>{{ t('Project.NoProjectOpen', '当前没有打开的项目') }}</p>
            </div>

            <!-- Project Info Form -->
            <template v-else>
              <!-- Project Name -->
              <div class="ppm-field">
                <label class="ppm-label" for="ppm-project-name">{{ t('Project.ProjectName', '项目名称') }}</label>
                <input
                  id="ppm-project-name"
                  v-model="projectName"
                  type="text"
                  class="ppm-input"
                  :placeholder="t('Project.ProjectNamePlaceholder', '输入项目名称')"
                  :disabled="isSaving"
                />
              </div>

              <!-- Company Name -->
              <div class="ppm-field">
                <label class="ppm-label" for="ppm-company-name">{{ t('Project.CompanyName', '公司名称') }}</label>
                <input
                  id="ppm-company-name"
                  v-model="companyName"
                  type="text"
                  class="ppm-input"
                  :placeholder="t('Project.CompanyNamePlaceholder', '输入公司名称')"
                  :disabled="isSaving"
                />
              </div>

              <!-- Version & VersionCode Row -->
              <div class="ppm-field-row">
                <div class="ppm-field ppm-field-half">
                  <label class="ppm-label" for="ppm-version">{{ t('Project.Version', '版本') }}</label>
                  <input
                    id="ppm-version"
                    v-model="version"
                    type="text"
                    class="ppm-input"
                    placeholder="1.0"
                    :disabled="isSaving"
                  />
                </div>
                <div class="ppm-field ppm-field-half">
                  <label class="ppm-label" for="ppm-version-code">{{ t('Project.VersionCode', '版本号') }}</label>
                  <input
                    id="ppm-version-code"
                    v-model="versionCode"
                    type="text"
                    class="ppm-input"
                    placeholder="1"
                    :disabled="isSaving"
                  />
                </div>
              </div>

              <!-- Rating System -->
              <div class="ppm-field">
                <label class="ppm-label">{{ t('Project.RatingSystem', '分级制度') }}</label>
                <div class="ppm-rating-select-row">
                  <select v-model="ratingSystem" class="ppm-input ppm-select" :disabled="isSaving">
                    <option v-for="system in ratingSystems" :key="system.value" :value="system.value">
                      {{ system.label }}
                    </option>
                  </select>
                  <select v-model="ratingValue" class="ppm-input ppm-select" :disabled="isSaving">
                    <option v-for="option in currentRatingOptions" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </select>
                  <div class="ppm-rating-preview">
                    <img class="ppm-rating-label" :src="selectedRatingOption.image" :alt="selectedRatingOption.label" />
                  </div>
                </div>
              </div>

              <!-- Stage Theme Section -->
              <div class="ppm-stage-section">
                <div class="ppm-stage-header">
                  <div class="ppm-stage-heading">
                    <Palette :size="14" aria-hidden="true" />
                    <span class="ppm-stage-title">{{ t('Project.StageTheme', '舞台主题（游戏演出样式）') }}</span>
                    <span v-if="stageThemeIsCustom" class="ppm-stage-badge">自定义 CSS</span>
                  </div>
                  <button
                    type="button"
                    class="ppm-stage-editor-btn"
                    :disabled="isSaving"
                    @click="openStageThemeEditor"
                  >
                    <ExternalLink :size="12" aria-hidden="true" />
                    <span>{{ t('Project.OpenStageThemeEditor', '打开舞台主题编辑器…') }}</span>
                  </button>
                </div>
                <p class="ppm-stage-desc">
                  {{ t('Project.StageThemeDesc', '控制视觉小说对话框、角色名条与选项按钮的演出风格，不影响编辑器自身界面。') }}
                </p>
                <div class="ppm-stage-grid" role="radiogroup" :aria-label="t('Project.StageTheme', '舞台主题')">
                  <button
                    v-for="pack in stagePackOptions"
                    :key="pack.id"
                    type="button"
                    role="radio"
                    class="ppm-stage-card"
                    :class="{ active: selectedStagePackId === pack.id }"
                    :aria-checked="selectedStagePackId === pack.id"
                    :disabled="isSaving"
                    @click="selectStagePack(pack.id)"
                  >
                    <span class="ppm-stage-swatch" :style="stageSwatchStyle(pack)" aria-hidden="true"></span>
                    <span class="ppm-stage-meta">
                      <strong>{{ pack.name }}</strong>
                      <small>{{ pack.description }}</small>
                    </span>
                  </button>
                </div>
              </div>

              <!-- Project Path (Read-only) -->
              <div class="ppm-field">
                <label class="ppm-label">{{ t('Project.ProjectPath', '项目路径') }}</label>
                <div class="ppm-readonly-path">{{ projectPath }}</div>
              </div>

              <!-- Sub Directories -->
              <div v-if="subDirectories.length > 0" class="ppm-field">
                <label class="ppm-label">{{ t('Project.SubDirectories', '子目录') }}</label>
                <div class="ppm-subdirs">
                  <span v-for="dir in subDirectories" :key="dir" class="ppm-subdir-tag">{{ dir }}</span>
                </div>
              </div>
            </template>

            <!-- Error Message -->
            <div v-if="error" class="ppm-error">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.5"/>
                <path d="M8 4V9M8 11V12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
              </svg>
              <span>{{ error }}</span>
            </div>

            <!-- Success Message -->
            <div v-if="success" class="ppm-success">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.5"/>
                <path d="M5 8L7 10L11 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
              <span>{{ success }}</span>
            </div>
          </div>

          <!-- Footer -->
          <div class="ppm-footer">
            <button class="ppm-btn-cancel" @click="handleClose" :disabled="isSaving">{{ t('Common.Close', '关闭') }}</button>
            <button v-if="hasProject" class="ppm-btn-save" @click="handleSave" :disabled="isSaving">
              <span v-if="isSaving" class="ppm-spinner"></span>
              <span v-else>{{ t('Common.Save', '保存') }}</span>
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.ppm-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: var(--vn-scrim);
  z-index: 9998;
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 20px;
}

.ppm-window {
  width: min(640px, 100%);
  max-height: min(86vh, 780px);
  min-height: 200px;
  background: var(--vn-bg-elevated);
  border: 1px solid var(--vn-border-strong);
  border-radius: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  box-shadow: var(--vn-shadow-2);
  font-family: var(--vn-font-ui, Inter, 'Segoe UI', 'Microsoft YaHei UI', system-ui, sans-serif);
  font-size: 12px;
  color: var(--vn-text);
  outline: none;
  user-select: none;
  -webkit-user-select: none;
}

.ppm-titlebar {
  height: 30px;
  background: var(--vn-panel-header);
  border-bottom: 1px solid var(--vn-divider, var(--vn-border));
  display: flex;
  align-items: center;
  padding: 0 0 0 10px;
  flex-shrink: 0;
}

.ppm-titlebar-icon {
  width: 15px;
  height: 15px;
  margin-right: 8px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.ppm-titlebar-text {
  flex: 1;
  font-size: 12px;
  font-weight: 600;
  color: var(--vn-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ppm-titlebar-buttons {
  display: flex;
  flex-shrink: 0;
}

.ppm-titlebar-btn {
  width: 36px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  color: var(--vn-text-muted);
  cursor: pointer;
  transition: background-color 0.1s ease, color 0.1s ease;
}

.ppm-titlebar-btn:hover {
  background: var(--vn-hover-strong);
  color: var(--vn-text);
}

.ppm-titlebar-close:hover {
  background: var(--vn-danger);
  color: #ffffff;
}

.ppm-content {
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
  overflow-y: auto;
}

.ppm-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ppm-field-row {
  display: flex;
  gap: 12px;
}

.ppm-field-half {
  flex: 1;
}

.ppm-label {
  font-size: 11.5px;
  color: var(--vn-text-muted);
  font-weight: 500;
}

.ppm-input {
  height: 28px;
  padding: 0 8px;
  background: var(--vn-control-bg);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  color: var(--vn-text);
  font-size: 12px;
  font-family: inherit;
  outline: none;
  transition: border-color 0.12s ease;
  box-sizing: border-box;
}

.ppm-input:focus {
  border-color: var(--vn-focus-ring, var(--vn-accent));
}

.ppm-input:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ppm-input::placeholder {
  color: var(--vn-text-muted);
}

.ppm-select {
  flex: 1;
}

.ppm-rating-select-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ppm-rating-label {
  width: 56px;
  height: auto;
  object-fit: contain;
  display: block;
  flex-shrink: 0;
}

.ppm-rating-preview {
  width: 74px;
  min-height: 40px;
  padding: 5px 8px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}

/* Stage Theme Section */
.ppm-stage-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
}

.ppm-stage-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.ppm-stage-heading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--vn-text);
}

.ppm-stage-title {
  font-size: 12px;
  font-weight: 600;
}

.ppm-stage-badge {
  padding: 1px 6px;
  font-size: 10px;
  color: var(--vn-warning);
  background: var(--vn-warning-soft, rgba(230, 180, 76, 0.14));
  border: 1px solid var(--vn-border);
}

.ppm-stage-editor-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  background: var(--vn-surface-muted);
  border: 1px solid var(--vn-border-strong);
  color: var(--vn-text);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.1s ease, border-color 0.1s ease;
}

.ppm-stage-editor-btn:hover:not(:disabled) {
  background: var(--vn-selection);
  border-color: var(--vn-focus-ring, var(--vn-accent));
  color: var(--vn-selection-text, var(--vn-text));
}

.ppm-stage-desc {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--vn-text-muted);
}

.ppm-stage-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.ppm-stage-card {
  display: flex;
  align-items: stretch;
  gap: 8px;
  padding: 7px 8px;
  text-align: left;
  background: var(--vn-bg-elevated);
  border: 1px solid var(--vn-border);
  color: var(--vn-text);
  cursor: pointer;
  transition: border-color 0.1s ease, background-color 0.1s ease;
}

.ppm-stage-card:hover:not(:disabled) {
  background: var(--vn-surface-muted);
  border-color: var(--vn-border-strong);
}

.ppm-stage-card.active {
  background: var(--vn-selection);
  border-color: var(--vn-focus-ring, var(--vn-accent));
  box-shadow: inset 0 0 0 1px var(--vn-focus-ring, var(--vn-accent));
}

.ppm-stage-swatch {
  position: relative;
  flex: 0 0 30px;
  min-height: 30px;
  border: 1px solid var(--swatch-border);
  background:
    linear-gradient(135deg, var(--swatch-accent) 0 28%, transparent 28%),
    linear-gradient(180deg, var(--swatch-bg) 0 48%, var(--swatch-surface) 48%);
}

.ppm-stage-swatch::after {
  content: '';
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 4px;
  height: 3px;
  background: var(--swatch-text);
  opacity: 0.85;
}

.ppm-stage-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ppm-stage-meta strong {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--vn-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ppm-stage-card.active .ppm-stage-meta strong,
.ppm-stage-card.active .ppm-stage-meta small {
  color: var(--vn-selection-text, var(--vn-text));
}

.ppm-stage-meta small {
  font-size: 10.5px;
  line-height: 1.3;
  color: var(--vn-text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ppm-readonly-path {
  padding: 6px 8px;
  background: var(--vn-surface-sunken, var(--vn-surface));
  border: 1px solid var(--vn-border);
  border-radius: 0;
  color: var(--vn-text-muted);
  font-size: 11.5px;
  font-family: var(--vn-font-mono, Consolas, monospace);
  word-break: break-all;
  user-select: text;
}

.ppm-subdirs {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.ppm-subdir-tag {
  padding: 2px 8px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  color: var(--vn-text-soft);
  font-size: 11px;
}

.ppm-loading {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 20px;
  color: var(--vn-text-muted);
}

.ppm-no-project {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 30px 20px;
  color: var(--vn-text-muted);
}

.ppm-no-project p {
  margin: 0;
  font-size: 12.5px;
}

.ppm-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--vn-danger-soft);
  border: 1px solid var(--vn-danger);
  border-radius: 0;
  color: var(--vn-danger-text, var(--vn-danger));
  font-size: 12px;
}

.ppm-success {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--vn-success-soft, rgba(94, 194, 150, 0.14));
  border: 1px solid var(--vn-success);
  border-radius: 0;
  color: var(--vn-success);
  font-size: 12px;
}

.ppm-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  background: var(--vn-panel-header);
  border-top: 1px solid var(--vn-divider, var(--vn-border));
  flex-shrink: 0;
}

.ppm-btn-cancel {
  height: 28px;
  padding: 0 16px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  color: var(--vn-text-soft);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.ppm-btn-cancel:hover:not(:disabled) {
  background: var(--vn-surface-muted);
  border-color: var(--vn-border-strong);
  color: var(--vn-text);
}

.ppm-btn-cancel:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ppm-btn-save {
  height: 28px;
  padding: 0 18px;
  background: var(--vn-accent);
  border: 1px solid color-mix(in oklab, var(--vn-focus-ring, var(--vn-accent)) 55%, var(--vn-divider, #0b0c0e));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
  border-radius: 0;
  color: var(--vn-accent-text, #ffffff);
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
  display: flex;
  align-items: center;
  gap: 6px;
}

.ppm-btn-save:hover:not(:disabled) {
  background: var(--vn-accent-hover);
  border-color: var(--vn-focus-ring, var(--vn-accent));
}

.ppm-btn-save:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ppm-spinner {
  display: inline-block;
  width: 14px;
  height: 14px;
  border: 2px solid var(--vn-border-strong);
  border-top-color: var(--vn-focus-ring, var(--vn-accent));
  border-radius: 50%;
  animation: ppm-spin 0.6s linear infinite;
}

@keyframes ppm-spin {
  to { transform: rotate(360deg); }
}

@media (max-width: 560px) {
  .ppm-stage-grid {
    grid-template-columns: 1fr;
  }
}

/* Transition */
.ppm-modal-enter-active,
.ppm-modal-leave-active {
  transition: opacity 0.16s ease;
}

.ppm-modal-enter-active .ppm-window,
.ppm-modal-leave-active .ppm-window {
  transition: transform 0.16s ease, opacity 0.16s ease;
}

.ppm-modal-enter-from,
.ppm-modal-leave-to {
  opacity: 0;
}

.ppm-modal-enter-from .ppm-window,
.ppm-modal-leave-to .ppm-window {
  transform: scale(0.97);
  opacity: 0;
}
</style>
