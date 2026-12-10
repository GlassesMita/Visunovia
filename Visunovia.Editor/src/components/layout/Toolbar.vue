<template>
  <div class="toolbar">
    <div class="toolbar-group toolbar-project">
      <button
        class="toolbar-button"
        :title="t('panels.project')"
        @click="emit('show-files')"
      >
        <FolderOpen :size="18" />
      </button>
      <button
        class="toolbar-button"
        title="刷新项目资源"
        @click="handleRefreshProjectTree"
      >
        <RefreshCw :size="18" />
      </button>
      <button
        class="toolbar-button"
        title="角色管理器"
        @click="uiStore.openCharacterManager()"
      >
        <Users :size="18" />
      </button>
      <button
        class="toolbar-button"
        title="表情管理器"
        @click="uiStore.openExpressionManager()"
      >
        <Sparkles :size="18" />
      </button>
      <button
        class="toolbar-button"
        :title="t('lorImport.menuImport', 'Import Lor/LRC to Blueprint')"
        @click="uiStore.openLorImportDialog()"
      >
        <Upload :size="18" />
      </button>
      <button
        v-if="graphActive"
        class="toolbar-button"
        :title="t('menu.new')"
        @click="handleNew"
      >
        <FilePlus :size="18" />
      </button>
      <button
        class="toolbar-button"
        :title="t('menu.save')"
        :disabled="graphActive ? graphSaveBusy : !scriptCommands?.canRun('save')"
        @click="handleSave"
      >
        <Save :size="18" />
      </button>
      <label class="scene-quick-open" title="快速打开场景">
        <span>场景</span>
        <NativeFreeSelect
          v-model="selectedSceneId"
          class="scene-quick-open-control"
          :options="sceneQuickOpenOptions"
          :disabled="scenesLoading || sceneOptions.length === 0 || (editorStore.isLoading && !switchingScene)"
          @change="handleSceneSelected"
        />
      </label>
    </div>

    <div class="toolbar-workspaces">
      <slot name="workspaces" />
      <button
        type="button"
        class="toolbar-button toolbar-preview"
        :aria-label="t('workspace.preview', '预览项目')"
        :title="t('workspace.preview', '预览项目')"
        @click="uiStore.openPreviewPopup()"
      >
        <Play :size="15" aria-hidden="true" />
        <span>{{ t('workspace.preview', '预览项目') }}</span>
      </button>
    </div>
    <div class="toolbar-group toolbar-view">
      <button
        v-if="graphActive"
        class="toolbar-button"
        title="将选中节点对齐到网格；未选中时对齐全部节点"
        :disabled="nodeGraphStore.nodeCount === 0"
        @click="handleAlignNodesToGrid"
      >
        <Grid3X3 :size="18" />
      </button>
      <button
        v-if="graphActive"
        class="toolbar-button"
        :title="t('nodeUI.autoLayout', '自动整理布局 (Ctrl+Shift+L)')"
        :disabled="nodeGraphStore.nodeCount === 0"
        @click="handleAutoLayout"
      >
        <Workflow :size="18" />
      </button>
      <button
        v-if="graphActive"
        class="toolbar-button"
        :title="`${t('menu.undo')} (${undoDescription || 'Ctrl+Z'})`"
        :disabled="!undoRedoStore.canUndo"
        @click="handleUndo"
      >
        <Undo2 :size="18" />
      </button>
      <button
        v-if="graphActive"
        class="toolbar-button"
        :title="`${t('menu.redo')} (${redoDescription || 'Ctrl+Y'})`"
        :disabled="!undoRedoStore.canRedo"
        @click="handleRedo"
      >
        <Redo2 :size="18" />
      </button>
      <slot name="view-actions" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { FilePlus, FolderOpen, RefreshCw, Save, Undo2, Redo2, Users, Play, Grid3X3, Workflow, Sparkles, Upload } from 'lucide-vue-next'
import NativeFreeSelect from '@/components/NativeFreeSelect.vue'
import { useLocalization } from '@/composables/useLocalization'
import { useUIStore } from '@/stores/useUIStore'
import { useEditorStore } from '@/stores/useEditorStore'
import { useUndoRedoStore } from '@/stores/useUndoRedoStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useNodeOperations } from '@/composables/useNodeOperations'
import { getCurrentProject, getProjectScenes, type SceneListItem } from '@/api/projectApi'
import { getScriptWorkspaceCommands } from '@/script/workspaceCommands'

const { t } = useLocalization()
const emit = defineEmits<{ 'show-files': [] }>()
const uiStore = useUIStore()
const editorStore = useEditorStore()
const undoRedoStore = useUndoRedoStore()
const nodeGraphStore = useNodeGraphStore()
const { loadSceneGraph } = useNodeOperations()
const graphActive = computed(() => uiStore.dockLayout.center.activeTab === 'graph')
const graphSaveBusy = computed(() => nodeGraphStore.isLoadingScene || nodeGraphStore.isRestoring
  || nodeGraphStore.isWritingActiveSceneDocument)
const scriptCommands = computed(() => getScriptWorkspaceCommands(uiStore.dockLayout.center.activeTab))

const undoDescription = computed(() => undoRedoStore.getUndoDescription())
const redoDescription = computed(() => undoRedoStore.getRedoDescription())
const sceneOptions = ref<SceneListItem[]>([])
const selectedSceneId = ref('')
const scenesLoading = ref(false)
const switchingScene = ref(false)
let pendingSceneId: string | null = null
let sceneListRequest = 0
const sceneQuickOpenOptions = computed(() => sceneOptions.value.length === 0
  ? [{ value: '', label: '无场景', disabled: true }]
  : sceneOptions.value.map(scene => ({ value: scene.id, label: scene.id }))
)

onMounted(() => {
  window.addEventListener('visunovia:project-changed', refreshSceneOptions)
  window.addEventListener('visunovia:scene-list-changed', refreshSceneOptions)
  refreshSceneOptions()
})

onBeforeUnmount(() => {
  window.removeEventListener('visunovia:project-changed', refreshSceneOptions)
  window.removeEventListener('visunovia:scene-list-changed', refreshSceneOptions)
})

watch(
  () => nodeGraphStore.currentSceneId,
  (sceneId) => {
    if (switchingScene.value) return
    selectedSceneId.value = sceneId || ''
    refreshSceneOptions()
  }
)

watch(() => uiStore.projectTreeRefreshToken, refreshSceneOptions)

function handleNew() {
  uiStore.openNewProjectModal()
}

function handleSave() {
  if (graphActive.value) void editorStore.save()
  else if (scriptCommands.value?.canRun('save')) void scriptCommands.value.run('save')
}

function handleRefreshProjectTree() {
  emit('show-files')
  uiStore.refreshProjectTree()
}

async function refreshSceneOptions() {
  const request = ++sceneListRequest
  scenesLoading.value = true
  try {
    const currentProject = await getCurrentProject()
    const projectPath = currentProject.data?.projectPath
    const scenes = projectPath ? await getProjectScenes(projectPath) : []

    if (request !== sceneListRequest) return
    sceneOptions.value = scenes
    if (!switchingScene.value) {
      const active = scenes.find((scene) => scene.id === nodeGraphStore.currentSceneId)
      selectedSceneId.value = active?.id ?? scenes[0]?.id ?? ''
    }
  } catch (error) {
    if (request !== sceneListRequest) return
    console.warn('[Toolbar] 获取场景列表失败:', error)
    sceneOptions.value = []
  } finally {
    if (request === sceneListRequest) scenesLoading.value = false
  }
}

async function handleSceneSelected(targetSceneId: string) {
  if (!targetSceneId) return
  pendingSceneId = targetSceneId
  if (switchingScene.value) return
  switchingScene.value = true
  try {
    while (pendingSceneId) {
      const nextSceneId = pendingSceneId
      pendingSceneId = null
      const currentSceneId = nodeGraphStore.currentSceneId
      if (nextSceneId === currentSceneId) continue
      if (currentSceneId && editorStore.isModified) {
        await editorStore.save()
        if (editorStore.error) return
        // 保存期间如果用户又选了场景，直接处理最后的选择。
        if (pendingSceneId) continue
      }
      editorStore.isLoading = true
      await loadSceneGraph(nextSceneId)
    }
  } finally {
    pendingSceneId = null
    selectedSceneId.value = nodeGraphStore.currentSceneId || ''
    switchingScene.value = false
    editorStore.isLoading = false
  }
}

function handleAlignNodesToGrid() {
  nodeGraphStore.alignNodesToGrid()
  ;(window as any).__baklavaViewModel?.editor?.hooks?.load?.execute?.({})
}

/** 自动布局由画布组件执行（需要测量节点真实尺寸），这里只发请求 */
function handleAutoLayout() {
  nodeGraphStore.requestAutoLayout()
}

function handleUndo() {
  const state = undoRedoStore.undo()
  if (state) {
    // BUG-UNDO-1：撤销/重做本身是「有未保存改动」的状态。旧实现没传
    // { markSaved: false }，deserializeGraph 默认把 isDirty 置 false：
    // 「已修改」标记消失、自动保存跳过，撤销后的状态反而不会被写盘。
    nodeGraphStore.deserializeGraph({
      nodes: state.nodes,
      connections: state.connections
    }, { markSaved: false })
  }
}

function handleRedo() {
  const state = undoRedoStore.redo()
  if (state) {
    nodeGraphStore.deserializeGraph({
      nodes: state.nodes,
      connections: state.connections
    }, { markSaved: false })
  }
}
</script>

<style scoped>
.toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  min-height: 36px;
  padding: 4px 8px;
  gap: 8px;
  background: var(--vn-toolbar);
}

.toolbar-group {
  display: flex;
  align-items: center;
  gap: 2px;
}

.toolbar-project { flex-wrap: wrap; }
.toolbar-view { justify-content: flex-end; gap: 3px; }
.toolbar-workspaces {
  justify-self: center;
  display: flex;
  align-items: center;
  gap: 6px;
}

/* Unity 2021+ 精铣工业按钮：深碳素表面 + 顶部 1px 金属微高光 */
.toolbar-button {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 26px;
  height: 24px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  color: var(--vn-text-soft);
  cursor: pointer;
  transition: background-color 0.1s ease, border-color 0.1s ease, color 0.1s ease, box-shadow 0.1s ease;
}

.toolbar-button:hover:not(:disabled) {
  background: var(--vn-surface-muted);
  border-color: var(--vn-border-strong);
  color: var(--vn-text);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.toolbar-button:active:not(:disabled) {
  background: var(--vn-selection);
  border-color: var(--vn-focus-ring, var(--vn-accent));
  color: var(--vn-selection-text, var(--vn-text));
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.45);
}

.toolbar-button:disabled {
  opacity: 0.34;
  cursor: not-allowed;
  box-shadow: none;
}

.toolbar-button svg {
  width: 15px;
  height: 15px;
}

.scene-quick-open {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  margin-inline-start: 6px;
  padding-inline-start: 8px;
  border-inline-start: 1px solid var(--vn-border);
  color: var(--vn-text-muted);
  font-size: 11px;
  font-weight: 500;
}

.scene-quick-open > span {
  flex: none;
  white-space: nowrap;
}

.scene-quick-open-control {
  min-width: 142px;
  height: 24px;
  background: var(--vn-control-bg);
  border: 1px solid var(--vn-border);
  color: var(--vn-text);
}

:deep(.scene-quick-open-control .native-free-select__value) {
  min-height: 22px;
  padding: 0 7px;
  font-size: 11.5px;
}

.scene-quick-open-control.disabled {
  opacity: 0.48;
}

/* Unity 2021+ 中央播放控制按钮 */
.toolbar-preview {
  width: auto;
  height: 26px;
  gap: 6px;
  padding: 0 11px;
  color: var(--vn-accent-text, #ffffff);
  background: var(--vn-accent);
  border: 1px solid color-mix(in oklab, var(--vn-focus-ring, var(--vn-accent)) 55%, var(--vn-divider));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.toolbar-preview svg {
  width: 13px;
  height: 13px;
  fill: currentColor;
}

.toolbar-preview:hover:not(:disabled) {
  background: var(--vn-accent-hover);
  border-color: var(--vn-focus-ring, var(--vn-accent));
  color: var(--vn-accent-text, #ffffff);
}

.toolbar-preview:active:not(:disabled) {
  background: var(--vn-accent-pressed, var(--vn-selection));
  box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.45);
}

@media (max-width: 1040px) {
  .toolbar {
    grid-template-columns: minmax(0, 1fr) auto auto;
  }
  .toolbar-preview span { display: none; }
  .scene-quick-open-control { min-width: 108px; }
}

@media (max-width: 780px) {
  .toolbar-workspaces { grid-column: 1 / -1; grid-row: 2; }
}
</style>
