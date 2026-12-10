<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useUIStore } from '@/stores/useUIStore'
import { useLocalization } from '@/composables/useLocalization'
import { useProjectImport } from '@/composables/useProjectImport'
import { getRecentProjects, type RecentProject } from '@/api/systemApi'
import { openNativeDialog } from '@/utils/nativeDialog'

const { t } = useLocalization()
const projectImport = useProjectImport()
const uiStore = useUIStore()

const props = withDefaults(defineProps<{
  standalone?: boolean
}>(), {
  standalone: false,
})

const emit = defineEmits<{
  projectOpened: [projectPath: string]
  projectOpenFailed: [message: string]
}>()

const recentProjects = ref<RecentProject[]>([])
const isLoadingRecents = ref(false)
const openingRecentPath = ref<string | null>(null)

onMounted(async () => {
  isLoadingRecents.value = true
  try {
    recentProjects.value = await getRecentProjects()
  } catch {
    recentProjects.value = []
  } finally {
    isLoadingRecents.value = false
  }
})

function handleNewProject() {
  if (props.standalone) {
    void window.visunoviaDesktop?.openEditorFromWelcome()
    return
  }
  uiStore.closeWelcomeModal()
  uiStore.openNewProjectModal()
}

function handlePreferences() {
  void window.visunoviaDesktop?.openPreferencesFromWelcome()
}

async function handleOpenProject() {
  try {
    const projectPath = await openNativeDialog({
      kind: 'file',
      title: t('Startup.OpenProject'),
      extensions: ['tlor'],
      filterName: 'Visunovia Project',
    })
    if (!projectPath) return
    await handleOpenRecent(projectPath)
  } catch (error) {
    emit('projectOpenFailed', error instanceof Error ? error.message : '无法打开系统文件选择器')
  }
}

async function handleOpenRecent(projectPath: string) {
  if (openingRecentPath.value) return

  openingRecentPath.value = projectPath
  if (props.standalone && window.visunoviaDesktop?.openProjectFromWelcome) {
    try {
      await window.visunoviaDesktop.openProjectFromWelcome(projectPath)
      emit('projectOpened', projectPath)
    } catch (error) {
      emit('projectOpenFailed', error instanceof Error ? error.message : '项目打开失败')
    } finally {
      openingRecentPath.value = null
    }
    return
  }

  const success = await projectImport.importProjectPath(projectPath)
  openingRecentPath.value = null

  if (success) {
    uiStore.closeWelcomeModal()
    emit('projectOpened', projectPath)
    return
  }

  emit('projectOpenFailed', projectImport.error.value || '项目打开失败，请检查 Project.tlor 和 Scripts/Main 目录。')
  recentProjects.value = await getRecentProjects()
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    // Do not allow closing the welcome modal without action
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="wm-overlay" :class="{ 'wm-overlay-standalone': standalone }" @keydown="handleKeydown" tabindex="-1">
      <div class="wm-window">
        <!-- Left: Actions -->
        <div class="wm-left">
          <div class="wm-logo">
            <svg width="48" height="48" viewBox="0 0 48 48" fill="none">
              <rect x="4" y="8" width="40" height="32" fill="var(--vn-surface-sunken)" stroke="var(--vn-focus-ring)" stroke-width="2"/>
              <path d="M14 20L20 26L34 12" stroke="var(--vn-focus-ring)" stroke-width="3" stroke-linejoin="miter"/>
            </svg>
            <span class="wm-app-name">Visunovia</span>
          </div>

          <div class="wm-actions">
            <button class="wm-action-btn wm-btn-primary" @click="handleNewProject">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                <polyline points="14 2 14 8 20 8"/>
                <line x1="12" y1="18" x2="12" y2="12"/>
                <line x1="9" y1="15" x2="15" y2="15"/>
              </svg>
              <span>{{ t('Startup.NewProject') }}</span>
            </button>

            <button class="wm-action-btn wm-btn-secondary" @click="handleOpenProject">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                <line x1="12" y1="11" x2="12" y2="17"/>
                <line x1="9" y1="14" x2="15" y2="14"/>
              </svg>
              <span>{{ t('Startup.OpenProject') }}</span>
            </button>

            <button class="wm-action-btn wm-btn-secondary" @click="handlePreferences">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 2a3 3 0 0 0-3 3v1.1a7 7 0 0 0-2.9 1.7l-1-.6a3 3 0 1 0-3 5.2l1 .6a7.3 7.3 0 0 0 0 3.4l-1 .6a3 3 0 1 0 3 5.2l1-.6A7 7 0 0 0 9 22.9V24a3 3 0 1 0 6 0v-1.1a7 7 0 0 0 2.9-1.7l1 .6a3 3 0 1 0 3-5.2l-1-.6a7.3 7.3 0 0 0 0-3.4l1-.6a3 3 0 1 0-3-5.2l-1 .6A7 7 0 0 0 15 6.1V5a3 3 0 0 0-3-3Z"/>
                <circle cx="12" cy="14" r="2.5"/>
              </svg>
              <span>设置</span>
            </button>
          </div>
        </div>

        <!-- Divider -->
        <div class="wm-divider"></div>

        <!-- Right: Recent Projects -->
        <div class="wm-right">
          <h3 class="wm-recent-title">{{ t('Startup.RecentProjects') }}</h3>

          <div v-if="isLoadingRecents" class="wm-loading">
            <div class="wm-spinner"></div>
            <span>{{ t('Startup.Loading') }}</span>
          </div>

          <div v-else-if="recentProjects.length === 0" class="wm-empty">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.3;">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
            </svg>
            <span>{{ t('Startup.NoRecentProjects') }}</span>
          </div>

          <div v-else class="wm-recent-list">
            <button
              v-for="project in recentProjects"
              :key="project.path"
              class="wm-recent-item"
              :disabled="openingRecentPath !== null"
              @click="handleOpenRecent(project.path)"
            >
              <div class="wm-recent-icon">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                </svg>
              </div>
              <div class="wm-recent-info">
                <span class="wm-recent-name">{{ project.name }}</span>
                <span class="wm-recent-path">{{ project.path }}</span>
              </div>
              <span v-if="project.lastOpened" class="wm-recent-date">
                {{ openingRecentPath === project.path ? t('Startup.Loading') : new Date(project.lastOpened).toLocaleDateString() }}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* ========== Overlay ========== */
.wm-overlay {
  position: fixed;
  top: 72px;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 10000;
  background: var(--vn-scrim);
  display: flex;
  align-items: center;
  justify-content: center;
}

.wm-overlay-standalone {
  top: 0;
  background: var(--vn-bg);
}

/* ========== Window ========== */
.wm-window {
  display: flex;
  width: min(740px, 100% - 32px);
  min-height: min(410px, 100% - 24px);
  background: var(--vn-bg-elevated);
  border: 1px solid var(--vn-border-strong);
  border-radius: 0;
  box-shadow: var(--vn-shadow-2);
  overflow: hidden;
}

/* ========== Left Panel ========== */
.wm-left {
  flex: 0 0 clamp(184px, 32%, 236px);
  background: var(--vn-panel-header);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 36px 22px 28px;
  gap: 24px;
}

.wm-logo {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.wm-app-name {
  font-size: 16px;
  font-weight: 700;
  color: var(--vn-text);
  letter-spacing: 0.04em;
}

.wm-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.wm-action-btn {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 0;
  font-size: 12.5px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.wm-action-btn span {
  flex: 1;
  text-align: left;
}

.wm-btn-primary {
  background: var(--vn-accent);
  border-color: color-mix(in oklab, var(--vn-focus-ring, var(--vn-accent)) 55%, var(--vn-divider, #0b0c0e));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
  color: var(--vn-accent-text, #ffffff);
}

.wm-btn-primary:hover {
  background: var(--vn-accent-hover);
  border-color: var(--vn-focus-ring, var(--vn-accent));
}

.wm-btn-primary:active {
  background: var(--vn-accent-pressed);
}

.wm-btn-secondary {
  background: var(--vn-surface);
  color: var(--vn-text-soft);
  border: 1px solid var(--vn-border);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
}

.wm-btn-secondary:hover {
  background: var(--vn-surface-muted);
  border-color: var(--vn-border-strong);
  color: var(--vn-text);
}

/* ========== Divider ========== */
.wm-divider {
  width: 1px;
  background: var(--vn-divider, var(--vn-border));
}

/* ========== Right Panel ========== */
.wm-right {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 28px 24px 20px;
  min-width: 0;
  background: var(--vn-bg-elevated);
}

.wm-recent-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--vn-text-muted);
  margin: 0 0 12px 0;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--vn-border);
}

.wm-loading {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--md-sys-color-on-surface-variant);
  font-size: 13px;
  padding: 20px 0;
}

.wm-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid var(--md-sys-color-outline-variant);
  border-top-color: var(--md-sys-color-primary);
  border-radius: 50%;
  animation: wm-spin 0.6s linear infinite;
}

@keyframes wm-spin {
  to { transform: rotate(360deg); }
}

.wm-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: var(--md-sys-color-on-surface-variant);
  font-size: 13px;
  padding: 40px 0;
}

.wm-recent-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
  max-height: 300px;
}

.wm-recent-list::-webkit-scrollbar {
  width: 5px;
}

.wm-recent-list::-webkit-scrollbar-track {
  background: transparent;
}

.wm-recent-list::-webkit-scrollbar-thumb {
  background: var(--vn-border);
  border-radius: 0;
}

.wm-recent-item {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 7px 10px;
  background: transparent;
  border: none;
  border-radius: 0;
  cursor: pointer;
  transition: background 0.12s;
  text-align: left;
  font-family: inherit;
}

.wm-recent-item:hover {
  background: var(--vn-hover);
}

.wm-recent-icon {
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--vn-accent-soft);
  border-radius: 0;
  color: var(--vn-focus-ring);
}

.wm-recent-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wm-recent-name {
  font-size: 13px;
  color: var(--vn-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wm-recent-path {
  font-size: 11px;
  color: var(--vn-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wm-recent-date {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--vn-text-muted);
}
</style>
