<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue'
import { useLocalization } from '@/composables/useLocalization'
import { useUIStore } from '@/stores/useUIStore'
import { createProject } from '@/api/projectApi'
import { settingsApi } from '@/api'
import type { FolderNode } from '@/api/projectApi'
import FolderTreeNode from '@/components/FolderTreeNode.vue'
import { openNativeDialog } from '@/utils/nativeDialog'

const { t } = useLocalization()
const uiStore = useUIStore()

const projectName = ref('')
const projectPath = ref('')
const companyName = ref('')
const version = ref('1.0')
const versionCode = ref('1')
const isCreating = ref(false)
const error = ref<string | null>(null)
const success = ref<string | null>(null)
const projectNameInputRef = ref<HTMLInputElement | null>(null)
const createdFolderTree = ref<FolderNode | null>(null)
const showStructurePreview = ref(false)
const defaultCompanyName = 'Abydos Highschool'
const defaultProductName = 'Anubis'
const projectNamePlaceholder = ref('e.g. ' + defaultProductName)
const companyNamePlaceholder = ref('e.g. ' + defaultCompanyName)

const canCreate = computed(() => {
  return projectName.value.trim().length > 0 && projectPath.value.trim().length > 0 && !isCreating.value
})

const fullProjectPath = computed(() => {
  if (!projectPath.value || !projectName.value.trim()) return ''
  return `${projectPath.value}\\${projectName.value.trim()}`
})

async function openFolderBrowser() {
  try {
    const selectedPath = await openNativeDialog({
      kind: 'directory',
      title: t('Project.SelectFolder', '选择项目文件夹'),
      defaultPath: projectPath.value || undefined,
    })
    if (selectedPath) projectPath.value = selectedPath
  } catch (dialogError) {
    error.value = dialogError instanceof Error ? dialogError.message : '无法打开系统文件选择器'
  }
}

async function handleCreate() {
  if (!canCreate.value) return

  error.value = null
  success.value = null
  isCreating.value = true
  createdFolderTree.value = null
  showStructurePreview.value = false

  try {
    const result = await createProject(
      projectName.value.trim(),
      projectPath.value.trim(),
      companyName.value.trim(),
      version.value.trim(),
      versionCode.value.trim()
    )
    success.value = t('Project.CreateSuccess', `项目 "${result.name}" 创建成功！`)
    createdFolderTree.value = result.folderTree
    showStructurePreview.value = true

    uiStore.closeNewProjectModal()
    if (result.projectPath) uiStore.openFileByPath('start')
  } catch (e: any) {
    error.value = e?.response?.data?.error ?? e?.message ?? t('Project.CreateFailed', '创建项目失败')
  } finally {
    isCreating.value = false
  }
}

function handleCancel() {
  uiStore.closeNewProjectModal()
  projectName.value = ''
  projectPath.value = ''
  companyName.value = ''
  version.value = '1.0'
  versionCode.value = '1'
  error.value = null
  success.value = null
  createdFolderTree.value = null
  showStructurePreview.value = false
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    handleCancel()
  } else if (event.key === 'Enter' && canCreate.value) {
    handleCreate()
  }
}

// Load Placeholder config from settings and pre-fill companyName
async function loadPlaceholderFromConfig() {
  try {
    const response = await settingsApi.get()
    const settings = response?.data?.data?.settings
    if (settings && typeof settings === 'object') {
      // Pre-fill company name
      const savedCompanyName = settings['PlaceholderCompanyName']
      if (savedCompanyName && typeof savedCompanyName === 'string' && savedCompanyName.trim()) {
        companyName.value = savedCompanyName.trim()
      }
      // Set dynamic placeholder hints
      const company = (typeof savedCompanyName === 'string' && savedCompanyName.trim()) ? savedCompanyName.trim() : defaultCompanyName
      const product = (typeof settings['PlaceholderProductName'] === 'string' && settings['PlaceholderProductName'].trim()) ? settings['PlaceholderProductName'].trim() : defaultProductName
      projectNamePlaceholder.value = 'e.g. ' + product
      companyNamePlaceholder.value = 'e.g. ' + company
    }
  } catch (e) {
    // Silently ignore — placeholder is optional
  }
}

// When modal opens, reset fields then load placeholder
watch(() => uiStore.showNewProjectModal, async (visible) => {
  if (visible) {
    projectName.value = ''
    projectPath.value = ''
    companyName.value = ''
    version.value = '1.0'
    versionCode.value = '1'
    error.value = null
    success.value = null
    createdFolderTree.value = null
    showStructurePreview.value = false
    await loadPlaceholderFromConfig()
    nextTick(() => {
      projectNameInputRef.value?.focus()
    })
  }
})
</script>

<template>
  <Teleport to="body">
    <Transition name="npm-modal">
      <div v-if="uiStore.showNewProjectModal" class="npm-overlay" data-modal-overlay @click.self="handleCancel">
        <div class="npm-window" role="dialog" aria-modal="true" aria-labelledby="npm-title" @keydown="handleKeydown" tabindex="-1">
        <!-- Title Bar -->
        <div class="npm-titlebar">
          <div class="npm-titlebar-icon">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M1 3.5C1 2.67 1.67 2 2.5 2H6L7.5 3.5H13.5C14.33 3.5 15 4.17 15 5V12.5C15 13.33 14.33 14 13.5 14H2.5C1.67 14 1 13.33 1 12.5V3.5Z" fill="#FFC107" stroke="#E0A800" stroke-width="0.5"/>
              <path d="M1 6H15V12.5C15 13.33 14.33 14 13.5 14H2.5C1.67 14 1 13.33 1 12.5V6Z" fill="#FFD54F" stroke="#E0A800" stroke-width="0.5"/>
            </svg>
          </div>
          <span class="npm-titlebar-text" id="npm-title">{{ t('Project.NewProject', '新建项目') }}</span>
          <div class="npm-titlebar-buttons">
            <button class="npm-titlebar-btn npm-titlebar-close" @click="handleCancel" title="关闭">
              <svg width="10" height="10" viewBox="0 0 10 10">
                <path d="M1 1L9 9M9 1L1 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
              </svg>
            </button>
          </div>
        </div>

        <!-- Content -->
        <div class="npm-content">
          <!-- Project Name -->
          <div class="npm-field">
            <label class="npm-label" for="npm-project-name">{{ t('Project.ProjectName', '项目名称') }}</label>
            <input
              id="npm-project-name"
              ref="projectNameInputRef"
              v-model="projectName"
              type="text"
              class="npm-input"
              :placeholder="projectNamePlaceholder"
              autocomplete="off"
              :disabled="isCreating"
            />
          </div>

          <!-- Company Name -->
          <div class="npm-field">
            <label class="npm-label" for="npm-company-name">{{ t('Project.CompanyName', '公司名称') }}</label>
            <input
              id="npm-company-name"
              v-model="companyName"
              type="text"
              class="npm-input"
              :placeholder="companyNamePlaceholder"
              autocomplete="off"
              :disabled="isCreating"
            />
          </div>

          <!-- Version & VersionCode Row -->
          <div class="npm-field-row">
            <div class="npm-field npm-field-half">
              <label class="npm-label" for="npm-version">{{ t('Project.Version', '版本') }}</label>
              <input
                id="npm-version"
                v-model="version"
                type="text"
                class="npm-input"
                placeholder="1.0"
                autocomplete="off"
                :disabled="isCreating"
              />
            </div>
            <div class="npm-field npm-field-half">
              <label class="npm-label" for="npm-version-code">{{ t('Project.VersionCode', '版本号') }}</label>
              <input
                id="npm-version-code"
                v-model="versionCode"
                type="text"
                class="npm-input"
                placeholder="1"
                autocomplete="off"
                :disabled="isCreating"
              />
            </div>
          </div>

          <!-- Project Location -->
          <div class="npm-field">
            <label class="npm-label">{{ t('Project.ProjectLocation', '项目位置') }}</label>
            <div class="npm-path-row">
              <input
                v-model="projectPath"
                type="text"
                class="npm-input npm-path-input"
                placeholder="Click the button on the right to select a folder"
                readonly
                :disabled="isCreating"
                @click="openFolderBrowser"
              />
              <button
                class="npm-browse-btn"
                @click="openFolderBrowser"
                :disabled="isCreating"
                :title="t('Project.BrowseFolder', '浏览文件夹')"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path d="M1 4.5C1 3.67 1.67 3 2.5 3H6L7.5 4.5H13.5C14.33 4.5 15 5.17 15 6V12.5C15 13.33 14.33 14 13.5 14H2.5C1.67 14 1 13.33 1 12.5V4.5Z" stroke="currentColor" stroke-width="1.2"/>
                  <path d="M9 9L12 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
                </svg>
                {{ t('Project.Browse', '浏览...') }}
              </button>
            </div>
          </div>

          <!-- Full Path Preview -->
          <div v-if="fullProjectPath" class="npm-field">
            <label class="npm-label">{{ t('Project.FullPath', '完整路径') }}</label>
            <div class="npm-full-path">{{ fullProjectPath }}</div>
          </div>

          <!-- Error Message -->
          <div v-if="error" class="npm-error">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="7" stroke="#f44336" stroke-width="1.5"/>
              <path d="M8 4V9M8 11V12" stroke="#f44336" stroke-width="1.5" stroke-linecap="round"/>
            </svg>
            <span>{{ error }}</span>
          </div>

          <!-- Success Message -->
          <div v-if="success" class="npm-success">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="7" stroke="#4caf50" stroke-width="1.5"/>
              <path d="M5 8L7 10L11 6" stroke="#4caf50" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span>{{ success }}</span>
          </div>

          <!-- Folder Structure Preview -->
          <div v-if="showStructurePreview && createdFolderTree" class="npm-field">
            <label class="npm-label">{{ t('Project.ProjectStructure', '项目结构') }}</label>
            <div class="npm-tree">
              <FolderTreeNode :node="createdFolderTree" :depth="0" />
            </div>
          </div>
        </div>

        <!-- Footer -->
        <div class="npm-footer">
          <button class="npm-btn-cancel" @click="handleCancel" :disabled="isCreating">{{ t('Common.Cancel', '取消') }}</button>
          <button class="npm-btn-create" @click="handleCreate" :disabled="!canCreate">
            <span v-if="isCreating" class="npm-spinner"></span>
            <span v-else>{{ t('Project.Create', '创建项目') }}</span>
          </button>
        </div>
        </div>
      </div>
    </Transition>

  </Teleport>
</template>

<style scoped>
/* ========== Overlay ========== */
.npm-overlay {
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
  backdrop-filter: blur(2px);
}

/* ========== Window ========== */
.npm-window {
  width: 520px;
  min-height: 200px;
  background: var(--vn-bg);
  border: 1px solid var(--vn-control-bg);
  border-radius: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.05);
  font-family: 'Segoe UI', 'Microsoft YaHei', system-ui, -apple-system, sans-serif;
  font-size: 13px;
  color: var(--vn-text-muted);
  outline: none;
  user-select: none;
  -webkit-user-select: none;
}

/* ========== Title Bar ========== */
.npm-titlebar {
  height: 32px;
  background: var(--vn-surface);
  display: flex;
  align-items: center;
  padding: 0 8px;
  flex-shrink: 0;
}

.npm-titlebar-icon {
  width: 16px;
  height: 16px;
  margin-right: 8px;
  flex-shrink: 0;
}

.npm-titlebar-text {
  flex: 1;
  font-size: 12px;
  color: var(--vn-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.npm-titlebar-buttons {
  display: flex;
  flex-shrink: 0;
}

.npm-titlebar-btn {
  width: 46px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  color: var(--vn-text-muted);
  cursor: pointer;
  transition: background 0.1s;
}

.npm-titlebar-btn:hover {
  background: var(--vn-hover-strong);
}

.npm-titlebar-close:hover {
  background: #e81123;
  color: #ffffff;
}

/* ========== Content ========== */
.npm-content {
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  flex: 1;
}

.npm-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.npm-field-row {
  display: flex;
  gap: 12px;
}

.npm-field-half {
  flex: 1;
}

.npm-label {
  font-size: 12px;
  color: var(--vn-text-muted);
  font-weight: 500;
}

.npm-input {
  height: 32px;
  padding: 0 10px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-control-bg);
  border-radius: 0;
  color: var(--vn-text-muted);
  font-size: 13px;
  font-family: inherit;
  outline: none;
  transition: border-color 0.15s;
  box-sizing: border-box;
}

.npm-input:focus {
  border-color: var(--vn-accent);
}

.npm-input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.npm-input::placeholder {
  color: var(--vn-text-muted);
}

.npm-path-row {
  display: flex;
  gap: 8px;
}

.npm-path-input {
  flex: 1;
  cursor: pointer;
}

.npm-path-input:hover {
  border-color: var(--vn-border);
}

.npm-browse-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-control-bg);
  border-radius: 0;
  color: var(--vn-text-muted);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s;
  flex-shrink: 0;
}

.npm-browse-btn:hover:not(:disabled) {
  background: var(--vn-control-bg);
  border-color: var(--vn-border);
}

.npm-browse-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.npm-full-path {
  padding: 8px 10px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-control-bg);
  border-radius: 0;
  color: var(--vn-text-muted);
  font-size: 12px;
  font-family: 'Consolas', 'Courier New', monospace;
  word-break: break-all;
}

/* ========== Error / Success ========== */
.npm-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: rgba(244, 67, 54, 0.1);
  border: 1px solid rgba(244, 67, 54, 0.3);
  border-radius: 0;
  color: var(--vn-danger);
  font-size: 12px;
}

.npm-success {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: rgba(76, 175, 80, 0.1);
  border: 1px solid rgba(76, 175, 80, 0.3);
  border-radius: 0;
  color: var(--vn-success);
  font-size: 12px;
}

/* ========== Footer ========== */
.npm-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 16px 24px;
  background: var(--vn-surface);
  border-top: 1px solid var(--vn-control-bg);
  flex-shrink: 0;
}

.npm-btn-cancel {
  height: 32px;
  padding: 0 20px;
  background: var(--vn-control-bg);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  color: var(--vn-text-muted);
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.15s;
}

.npm-btn-cancel:hover:not(:disabled) {
  background: var(--vn-border);
}

.npm-btn-cancel:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.npm-btn-create {
  height: 32px;
  padding: 0 20px;
  background: var(--vn-accent);
  border: 1px solid var(--vn-accent);
  border-radius: 0;
  color: var(--md-sys-color-on-primary);
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.15s;
  display: flex;
  align-items: center;
  gap: 6px;
}

.npm-btn-create:hover:not(:disabled) {
  background: var(--vn-accent);
  border-color: var(--vn-accent);
}

.npm-btn-create:active:not(:disabled) {
  background: #006abc;
}

.npm-btn-create:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ========== Spinner ========== */
.npm-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: var(--vn-text);
  border-radius: 50%;
  animation: npm-spin 0.6s linear infinite;
}

@keyframes npm-spin {
  to { transform: rotate(360deg); }
}

/* ========== Folder Tree Preview ========== */
.npm-tree {
  max-height: 240px;
  overflow-y: auto;
  padding: 8px 10px;
  background: var(--vn-bg);
  border: 1px solid var(--vn-control-bg);
  border-radius: 0;
  font-family: 'Consolas', 'Courier New', monospace;
  font-size: 12px;
}

.npm-tree-node {
  display: flex;
  flex-direction: column;
}

.npm-tree-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0;
  color: var(--vn-text-muted);
  white-space: nowrap;
}

.npm-tree-icon {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
}

.npm-tree-name {
  color: var(--vn-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
}

.npm-tree-size {
  color: var(--vn-text-muted);
  font-size: 10px;
  margin-left: auto;
  flex-shrink: 0;
  padding-left: 12px;
}

.npm-tree::-webkit-scrollbar {
  width: 6px;
}

.npm-tree::-webkit-scrollbar-track {
  background: transparent;
}

.npm-tree::-webkit-scrollbar-thumb {
  background: var(--vn-border);
  border-radius: 0;
}

/* ========== Modal Transition (fade + scale) ========== */
.npm-modal-enter-active,
.npm-modal-leave-active {
  transition: opacity 0.2s ease;
}
.npm-modal-enter-active .npm-window,
.npm-modal-leave-active .npm-window {
  transition: transform 0.2s ease;
}
.npm-modal-enter-from,
.npm-modal-leave-to {
  opacity: 0;
}
.npm-modal-enter-from .npm-window,
.npm-modal-leave-to .npm-window {
  transform: scale(0.92);
}
</style>
