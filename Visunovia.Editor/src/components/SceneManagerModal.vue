<script setup lang="ts">
import { X } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createScene, deleteScene, getCurrentProject, getProjectScenes, getSceneReferences, renameScene, type SceneListItem } from '@/api/projectApi'
import { getScriptWorkspaceCommands } from '@/script/workspaceCommands'
import { isComposingKey } from '@/utils/editorShortcuts'
import { sceneGraphApi } from '@/api'
import { useUIStore } from '@/stores/useUIStore'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useNodeOperations } from '@/composables/useNodeOperations'

const uiStore = useUIStore()
const editorStore = useEditorStore()
const nodeGraphStore = useNodeGraphStore()
const { loadSceneGraph } = useNodeOperations()

const scenes = ref<SceneListItem[]>([])
const isLoading = ref(false)
const error = ref('')
const newSceneName = ref('')
const renameTarget = ref<SceneListItem | null>(null)
const renameSceneName = ref('')
const references = ref<string[] | null>(null)
let sceneChannel: BroadcastChannel | undefined

onMounted(() => {
  if (typeof BroadcastChannel === 'undefined') return
  sceneChannel = new BroadcastChannel('visunovia:scene-list-changed')
  sceneChannel.onmessage = () => {
    uiStore.refreshProjectTree()
    window.dispatchEvent(new CustomEvent('visunovia:scene-list-changed'))
    if (uiStore.showSceneManager && !isLoading.value) void loadScenes()
  }
})
onBeforeUnmount(() => sceneChannel?.close())

const currentSceneId = computed(() => nodeGraphStore.currentSceneId || '')
const canCreate = computed(() => newSceneName.value.trim().length > 0 && !isLoading.value)
const canRename = computed(() => renameTarget.value !== null && references.value !== null && renameSceneName.value.trim().length > 0 && !isLoading.value)

watch(
  () => uiStore.showSceneManager,
  (visible) => {
    if (visible) {
      resetForm()
      loadScenes()
    }
  }
)

function resetForm() {
  error.value = ''
  newSceneName.value = ''
  renameTarget.value = null
  renameSceneName.value = ''
}

async function loadScenes() {
  isLoading.value = true
  error.value = ''
  try {
    const currentProject = await getCurrentProject()
    if (!currentProject.data?.projectPath) {
      scenes.value = []
      error.value = '当前没有打开的项目'
      return
    }

    scenes.value = await getProjectScenes(currentProject.data.projectPath)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '读取场景列表失败'
  } finally {
    isLoading.value = false
  }
}

function validateSceneName(value: string): string {
  const name = value.trim()
  if (!name) return ''
  return name.replace(/\.lor$/i, '')
}

async function saveCurrentSceneIfNeeded() {
  if (await editorStore.prepareSceneSwitch()) return true
  if (uiStore.showSceneSaveAs) close()
  else error.value = editorStore.error || '场景仍在保存或修改中，请稍后重试'
  return false
}

function checkSceneDrafts(sceneIds: string[]) {
  if (getScriptWorkspaceCommands('script')?.hasSceneDraft?.(sceneIds)) {
    throw new Error('关联的剧本有未保存修改，请先保存剧本后重试')
  }
}

async function openSavedGraph(sceneId: string) {
  if (!await loadSceneGraph(sceneId)) throw new Error(editorStore.error || '无法载入场景，请重新打开')
}

async function handleCreateScene() {
  const sceneId = validateSceneName(newSceneName.value)
  if (!sceneId) return

  isLoading.value = true
  error.value = ''
  try {
    if (!await saveCurrentSceneIfNeeded()) return
    await createScene(sceneId)
    await loadScenes()
    window.dispatchEvent(new CustomEvent('visunovia:scene-list-changed'))
    await openSavedGraph(sceneId)
    newSceneName.value = ''
    uiStore.refreshProjectTree()
  } catch (err) {
    error.value = err instanceof Error ? err.message : '新建场景失败'
  } finally {
    isLoading.value = false
  }
}

/**
 * 用新 ID 复制 LOR 场景及其中保存的剧本。
 * 项目里常见「拿一章当模板开新支线」，手抄一遍节点不现实。
 */
async function handleDuplicateScene(scene: SceneListItem) {
  isLoading.value = true
  error.value = ''
  try {
    if (!await saveCurrentSceneIfNeeded()) return
    const base = `${scene.id}_copy`
    let candidate = base
    let suffix = 2
    while (scenes.value.some((entry) => entry.id === candidate)) {
      candidate = `${base}${suffix}`
      suffix += 1
    }

    await sceneGraphApi.copy(scene.id, candidate)
    await loadScenes()
    window.dispatchEvent(new CustomEvent('visunovia:scene-list-changed'))
    uiStore.refreshProjectTree()
  } catch (err) {
    error.value = err instanceof Error ? err.message : '复制场景失败'
  } finally {
    isLoading.value = false
  }
}

async function startRename(scene: SceneListItem) {
  renameTarget.value = scene
  renameSceneName.value = scene.id
  error.value = ''
  references.value = null
  try {
    const result = await getSceneReferences(scene.id)
    if (renameTarget.value?.id === scene.id) references.value = result
  } catch (err) {
    if (renameTarget.value?.id === scene.id) error.value = err instanceof Error ? err.message : '无法检查场景引用'
  }
}

function cancelRename() {
  renameTarget.value = null
  references.value = null
  renameSceneName.value = ''
}

async function handleRenameScene() {
  if (!renameTarget.value || !canRename.value) return

  const oldSceneId = renameTarget.value.id
  const newSceneId = validateSceneName(renameSceneName.value)
  if (!newSceneId) return

  isLoading.value = true
  error.value = ''
  try {
    if (!await saveCurrentSceneIfNeeded()) return
    checkSceneDrafts([oldSceneId, ...(references.value ?? [])])
    const active = currentSceneId.value
    const changedSources = await renameScene(oldSceneId, newSceneId)
    await loadScenes()
    window.dispatchEvent(new CustomEvent('visunovia:scene-list-changed'))
    cancelRename()
    uiStore.refreshProjectTree()
    // Reset the undo baseline and revision of an already open jump source as well.
    if (active === oldSceneId || changedSources.includes(active)) {
      await openSavedGraph(active === oldSceneId ? newSceneId : active)
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : '重命名场景失败'
  } finally {
    isLoading.value = false
  }
}

async function handleDeleteScene(scene: SceneListItem) {
  if (!window.confirm(`确定删除场景“${scene.id}”吗？该操作会删除对应 .lor 文件。`)) return

  isLoading.value = true
  error.value = ''
  try {
    const deletingCurrent = currentSceneId.value === scene.id
    if (!await saveCurrentSceneIfNeeded()) return
    checkSceneDrafts([scene.id])

    await deleteScene(scene.id)
    await loadScenes()
    window.dispatchEvent(new CustomEvent('visunovia:scene-list-changed'))
    if (deletingCurrent) {
      const nextScene = scenes.value[0]
      if (nextScene) {
        await openSavedGraph(nextScene.id)
      }
    }
    uiStore.refreshProjectTree()
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除场景失败'
  } finally {
    isLoading.value = false
  }
}

async function openScene(scene: SceneListItem) {
  if (scene.id === currentSceneId.value) return

  isLoading.value = true
  error.value = ''
  try {
    if (!await saveCurrentSceneIfNeeded()) return
    await openSavedGraph(scene.id)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '打开场景失败'
  } finally {
    isLoading.value = false
  }
}

function close() {
  uiStore.closeSceneManager()
}
</script>

<template>
  <Teleport to="body">
    <Transition name="scene-modal-fade">
      <div v-if="uiStore.showSceneManager" class="scene-overlay" @click.self="close">
        <section class="scene-manager" role="dialog" aria-modal="true" aria-labelledby="scene-manager-title">
          <header class="scene-header">
            <div>
              <h3 id="scene-manager-title">场景管理</h3>
              <p>新建、重命名或删除当前项目中的场景文件。</p>
            </div>
            <button class="icon-button" type="button" aria-label="关闭" @click="close"><X :size="16" aria-hidden="true" /></button>
          </header>

          <div class="scene-create-row">
            <input
              v-model="newSceneName"
              type="text"
              placeholder="新场景名称，例如 chapter_01"
              :disabled="isLoading"
              @keydown.enter="!isComposingKey($event) && !$event.repeat && !isLoading && handleCreateScene()"
            />
            <button type="button" class="primary" :disabled="!canCreate" @click="handleCreateScene">新建场景</button>
          </div>

          <p v-if="error" class="scene-error">{{ error }}</p>
          <p v-else-if="renameTarget && references?.length">将同步更新跳转场景的引用：{{ references.join('、') }}</p>

          <div class="scene-list">
            <div v-if="isLoading && scenes.length === 0" class="scene-empty">正在加载场景...</div>
            <div v-else-if="scenes.length === 0" class="scene-empty">暂无场景</div>
            <div
              v-for="scene in scenes"
              v-else
              :key="scene.id"
              class="scene-item"
              :class="{ active: scene.id === currentSceneId }"
            >
              <template v-if="renameTarget?.id === scene.id">
                <input
                  v-model="renameSceneName"
                  class="rename-input"
                  type="text"
                  :disabled="isLoading"
                  @keydown.enter="!isComposingKey($event) && !$event.repeat && handleRenameScene()"
                  @keydown.esc="!isComposingKey($event) && cancelRename()"
                />
                <button type="button" class="primary" :disabled="!canRename" @click="handleRenameScene">保存</button>
                <button type="button" @click="cancelRename">取消</button>
              </template>
              <template v-else>
                <button type="button" class="scene-open" :disabled="isLoading" :title="scene.lorFilePath" @click="openScene(scene)">
                  <span class="scene-name">{{ scene.id }}</span>
                  <span v-if="scene.id === currentSceneId" class="scene-current">当前</span>
                </button>
                <button type="button" :disabled="isLoading" @click="startRename(scene)">重命名</button>
                <button type="button" :disabled="isLoading" title="复制为新场景（如分支章节）" @click="handleDuplicateScene(scene)">复制</button>
                <button type="button" class="danger" :disabled="isLoading || scenes.length <= 1" @click="handleDeleteScene(scene)">删除</button>
              </template>
            </div>
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.scene-overlay {
  position: fixed;
  inset: 0;
  z-index: 10020;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--vn-scrim);
  backdrop-filter: blur(6px);
}

.scene-manager {
  width: 680px;
  max-width: calc(100vw - 40px);
  max-height: calc(100vh - 80px);
  display: flex;
  flex-direction: column;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  color: var(--vn-text);
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.55);
  overflow: hidden;
}

.scene-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 20px;
  background: var(--vn-bg);
  border-bottom: 1px solid var(--vn-border);
}

.scene-header h3 {
  margin: 0;
  font-size: 17px;
}

.scene-header p {
  margin: 4px 0 0;
  color: var(--vn-text-muted);
  font-size: 12px;
}

.icon-button {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--vn-text);
  cursor: pointer;
}

.icon-button:hover {
  background: var(--vn-hover-strong);
}

.scene-create-row {
  display: flex;
  gap: 10px;
  padding: 16px 20px 10px;
}

.scene-create-row input,
.rename-input {
  flex: 1;
  height: 34px;
  border: 1px solid var(--vn-surface-muted);
  border-radius: 0;
  background: var(--vn-bg);
  color: #f2f2f2;
  padding: 0 11px;
}

.scene-error {
  margin: 0 20px 10px;
  color: var(--vn-danger);
  font-size: 12px;
}

.scene-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 20px 20px;
  overflow: auto;
}

.scene-empty {
  padding: 30px 0;
  text-align: center;
  color: var(--vn-text-muted);
}

.scene-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border: 1px solid #343445;
  border-radius: 0;
  background: var(--vn-surface);
}

.scene-item.active {
  border-color: var(--vn-accent);
  background: rgba(59, 130, 246, 0.12);
}

.scene-open {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--vn-text);
  cursor: pointer;
  text-align: left;
}

.scene-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scene-current {
  margin-left: 10px;
  color: var(--vn-accent);
  font-size: 12px;
}

button {
  height: 32px;
  padding: 0 12px;
  border: 1px solid #44445a;
  border-radius: 0;
  background: var(--vn-surface);
  color: var(--vn-text);
  cursor: pointer;
}

button:hover:not(:disabled) {
  background: #393950;
}

button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

button.primary {
  border-color: var(--vn-accent);
  background: var(--vn-accent);
  color: var(--md-sys-color-on-primary);
}

button.primary:hover:not(:disabled) {
  background: #1d4ed8;
}

button.danger {
  border-color: var(--vn-danger-soft);
  color: var(--md-sys-color-error);
}

button.danger:hover:not(:disabled) {
  background: var(--vn-danger-soft);
}

.scene-modal-fade-enter-active,
.scene-modal-fade-leave-active {
  transition: opacity 0.16s ease;
}

.scene-modal-fade-enter-from,
.scene-modal-fade-leave-to {
  opacity: 0;
}
</style>
