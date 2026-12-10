<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="modal-overlay"
      data-modal-overlay
      @click.self="handleCancel"
    >
      <div
        ref="dialogRef"
        class="resource-picker-modal"
        role="dialog"
        aria-modal="true"
        :aria-label="modalTitle"
        tabindex="-1"
      >
        <!-- 标题栏 -->
        <div class="modal-header">
          <span class="modal-title">{{ modalTitle }}</span>
          <button type="button" class="modal-close-btn" :aria-label="t('common.close', '关闭')" @click="handleCancel">
            <X :size="16" aria-hidden="true" />
          </button>
        </div>

        <!-- 文件网格 -->
        <div class="modal-body">
          <div v-if="filteredFiles.length === 0" class="empty-hint">
            {{ t('resource.noFiles', '无匹配的资源文件') }}
          </div>
          <div
            v-else
            ref="gridRef"
            class="file-grid"
            role="listbox"
            :aria-label="modalTitle"
            @keydown="handleGridKeydown"
          >
            <div
              v-for="file in filteredFiles"
              :key="file.path"
              :class="['file-item', { selected: isSelected(file.path) }]"
              role="option"
              :aria-selected="isSelected(file.path)"
              tabindex="0"
              :data-path="file.path"
              @click="handleSelect(file.path)"
              @dblclick="handleConfirm(file.path)"
            >
              <!-- 图片/视频预览或文件图标 -->
              <video
                v-if="file.isVideo && file.thumbnail"
                :src="file.thumbnail"
                class="file-thumbnail file-video-thumbnail"
                muted
                loop
                playsinline
                preload="metadata"
              ></video>
              <img
                v-else-if="file.isImage && file.thumbnail"
                :src="file.thumbnail"
                :alt="file.name"
                class="file-thumbnail"
                loading="lazy"
              />
              <div v-else class="file-icon">
                <component :is="getFileIcon(file.ext)" :size="28" aria-hidden="true" />
              </div>
              <span class="file-name" :title="file.name">{{ file.name }}</span>
            </div>
          </div>
        </div>

        <!-- 底部按钮 -->
        <div class="modal-footer">
          <button class="btn btn-cancel" type="button" @click="handleCancel">
            {{ t('common.cancel', '取消') }}
          </button>
          <button
            class="btn btn-confirm"
            type="button"
            :disabled="!selectedPath"
            @click="handleConfirm(selectedPath)"
          >
            {{ t('common.ok', '确认') }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onBeforeUnmount, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { useLocalization } from '@/composables/useLocalization'
import { RESOURCE_TYPE_EXTENSIONS, type ResourceType } from '@/stores/useResourceRegistry'
import { resolveAssetUrl } from '@/utils/assetPaths'
import { getFileIcon } from '@/utils/fileIcons'

const props = defineProps<{
  visible: boolean
  resourceType: ResourceType
  currentPath?: string
  /** 工作区文件列表（由父组件传入） */
  files?: Array<{ name: string; path?: string }>
}>()

const emit = defineEmits<{
  confirm: [path: string]
  cancel: []
}>()

const { t } = useLocalization()
const selectedPath = ref('')
const dialogRef = ref<HTMLElement | null>(null)
const gridRef = ref<HTMLElement | null>(null)
let previouslyFocusedElement: HTMLElement | null = null

const BACKGROUND_VIDEO_EXTENSIONS = ['.mp4', '.webm', '.m4v', '.mov', '.ogv']
const IMAGE_EXTENSIONS = RESOURCE_TYPE_EXTENSIONS.image

function getFileExt(name: string | undefined): string {
  const fileName = name || ''
  const dotIndex = fileName.lastIndexOf('.')
  return dotIndex >= 0 ? fileName.slice(dotIndex).toLowerCase() : ''
}

function isBackgroundAsset(path: string | undefined): boolean {
  return /[\\/]Backgrounds[\\/]/i.test(path || '')
}

function isCharacterAsset(path: string | undefined): boolean {
  return /[\\/]Characters[\\/]/i.test(path || '')
}

function getAllowedExtensions() {
  const exts = RESOURCE_TYPE_EXTENSIONS[props.resourceType] || []
  const allFiles = props.files || []
  const shouldIncludeBackgroundVideos = props.resourceType === 'image'
    && allFiles.some(file => isBackgroundAsset(file.path || file.name))

  return shouldIncludeBackgroundVideos
    ? Array.from(new Set([...exts, ...BACKGROUND_VIDEO_EXTENSIONS]))
    : exts
}

/** 模态框标题 */
const modalTitle = computed(() => {
  const titles: Record<ResourceType, string> = {
    image: t('resource.selectImage', '选择图片资源'),
    audio: t('resource.selectAudio', '选择音效资源'),
    bgm:   t('resource.selectBgm', '选择背景音乐'),
    voice: t('resource.selectVoice', '选择语音资源'),
    video: t('resource.selectVideo', '选择视频资源'),
    scene: t('resource.selectScene', '选择场景资源'),
    font:  t('resource.selectFont', '选择字体资源'),
    data:  t('resource.selectData', '选择数据资源'),
  }
  return titles[props.resourceType] || t('resource.selectResource', '选择资源')
})

/** 过滤后的文件列表 */
const filteredFiles = computed(() => {
  const allFiles = props.files || []
  const exts = getAllowedExtensions()
  return allFiles
    .filter((f: any) => {
      const ext = getFileExt(f.name)
      return exts.includes(ext)
    })
    .map((f: any) => {
      const path = f.path || f.name
      const ext = getFileExt(f.name)
      const isImage = IMAGE_EXTENSIONS.includes(ext)
      const isVideo = BACKGROUND_VIDEO_EXTENSIONS.includes(ext)
      return {
        name: f.name,
        path,
        ext,
        isImage,
        isVideo,
        thumbnail: (isImage || isVideo) && path
          ? resolveAssetUrl(path, isCharacterAsset(path) ? 'Characters' : 'Backgrounds')
          : '',
      }
    })
})

function isSelected(path: string): boolean {
  return selectedPath.value === path
}

function handleSelect(path: string): void {
  selectedPath.value = selectedPath.value === path ? '' : path
}

/** 键盘 Enter/Space：直接选中当前项，不做「再次按下取消」的切换语义。 */
function selectFromKeyboard(path: string): void {
  selectedPath.value = path
}

function getFileItems(): HTMLElement[] {
  return Array.from(gridRef.value?.querySelectorAll<HTMLElement>('.file-item') ?? [])
}

function focusFileAt(index: number): void {
  const items = getFileItems()
  if (items.length === 0) return
  const wrapped = ((index % items.length) + items.length) % items.length
  items[wrapped]?.focus()
}

function handleGridKeydown(event: KeyboardEvent): void {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('.file-item')
  if (!target) return

  const items = getFileItems()
  const index = items.indexOf(target)
  if (index < 0) return

  switch (event.key) {
    case 'Enter':
    case ' ':
    case 'Spacebar':
      event.preventDefault()
      selectFromKeyboard(target.dataset.path || '')
      break
    case 'ArrowRight':
    case 'ArrowDown':
      event.preventDefault()
      focusFileAt(index + 1)
      break
    case 'ArrowLeft':
    case 'ArrowUp':
      event.preventDefault()
      focusFileAt(index - 1)
      break
    case 'Home':
      event.preventDefault()
      focusFileAt(0)
      break
    case 'End':
      event.preventDefault()
      focusFileAt(items.length - 1)
      break
    default:
      break
  }
}

function handleWindowKeydown(event: KeyboardEvent): void {
  if (!props.visible || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  handleCancel()
}

function focusInitialFile(): void {
  const selected = gridRef.value?.querySelector<HTMLElement>('.file-item.selected')
  const first = getFileItems()[0]
  ;(selected || first || dialogRef.value)?.focus()
}

function restoreFocus(): void {
  const target = previouslyFocusedElement
  previouslyFocusedElement = null
  if (target && target.isConnected) target.focus()
}

function handleConfirm(path: string): void {
  if (!path) return
  emit('confirm', path)
  selectedPath.value = ''
}

function handleCancel(): void {
  emit('cancel')
  selectedPath.value = ''
}

// 打开时重置选中状态、把焦点移入弹窗；关闭后把焦点还给触发按钮。
watch(() => props.visible, async (val) => {
  if (val) {
    selectedPath.value = props.currentPath || ''
    previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
    window.addEventListener('keydown', handleWindowKeydown)
    await nextTick()
    focusInitialFile()
  } else {
    window.removeEventListener('keydown', handleWindowKeydown)
    restoreFocus()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWindowKeydown)
})
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: var(--vn-scrim);
  display: flex;
  align-items: center;
  justify-content: center;
  isolation: isolate;
  z-index: 2147483647;
}
.resource-picker-modal {
  position: relative;
  z-index: 1;
  width: min(920px, 92vw);
  max-height: 86vh;
  background: var(--vn-bg);
  border-radius: 0;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid #333346;
}
.modal-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--vn-text);
}
.modal-close-btn {
  background: none;
  border: none;
  color: var(--vn-text-muted);
  font-size: 18px;
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 0;
}
.modal-close-btn:hover { color: var(--vn-text); background: var(--vn-hover-strong); }
.modal-body {
  padding: 16px;
  overflow-y: auto;
  min-height: 200px;
  max-height: 68vh;
}
.file-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}
.file-item {
  border: 2px solid transparent;
  border-radius: 0;
  padding: 8px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  transition: all 0.15s ease;
  background: #2a2a3c;
}
.file-item:hover { border-color: var(--vn-border); background: var(--vn-surface); }
.file-item:focus-visible { outline: 2px solid var(--vn-focus-ring, var(--vn-accent)); outline-offset: 2px; }
.file-item.selected { border-color: #7c3aed; background: rgba(124, 58, 237, 0.15); }
.file-thumbnail {
  width: 100%;
  height: 140px;
  object-fit: contain;
  border-radius: 0;
  background: var(--vn-bg);
}
.file-video-thumbnail {
  display: block;
}
.file-icon {
  width: 100%;
  height: 140px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 0;
  background: #222235;
  color: var(--vn-text-muted);
}
.file-name {
  font-size: 11px;
  color: var(--vn-text-muted);
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  width: 100%;
}
.empty-hint {
  text-align: center;
  color: var(--vn-border);
  padding: 40px 20px;
  font-size: 14px;
}
.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 14px 20px;
  border-top: 1px solid #333346;
}
.btn {
  padding: 8px 20px;
  border-radius: 0;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  border: none;
  transition: all 0.15s;
}
.btn-cancel { background: #333346; color: var(--vn-text); }
.btn-cancel:hover { background: #444459; }
.btn-confirm { background: #7c3aed; color: #ffffff; }
.btn-confirm:hover:not(:disabled) { background: #6d28d9; }
.btn-confirm:disabled { opacity: 0.4; cursor: not-allowed; }
</style>
