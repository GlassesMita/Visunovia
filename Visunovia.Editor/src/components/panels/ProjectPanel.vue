<template>
  <div class="project-panel" @click="closeAssetContextMenu" @keydown="handleProjectKeyDown">
    <div class="project-panel-toolbar">
      <div class="project-toolbar-group">
        <button type="button" class="project-tool-button project-import-file" :disabled="!canImportHere || assetBusy" title="导入文件" @click="beginAssetImport('files')">
          <Upload :size="15" aria-hidden="true" /><span>导入文件</span>
        </button>
        <button type="button" class="project-tool-button project-import-folder" :disabled="!canImportHere || assetBusy" title="导入文件夹" @click="beginAssetImport('folder')">
          <FolderUp :size="15" aria-hidden="true" /><span>导入文件夹</span>
        </button>
        <button type="button" class="project-tool-button project-rename" :disabled="!canRenameAsset(renameTarget) || assetBusy" title="重命名" @click="openRenameAssetDialog(renameTarget)">
          <Pencil :size="14" aria-hidden="true" />
        </button>
        <button type="button" class="project-tool-button project-delete" :disabled="!canDeleteSelection || assetBusy" title="删除所选资产" @click="deleteSelectedAssets()">
          <Trash2 :size="15" aria-hidden="true" />
        </button>
      </div>
      <label class="project-search">
        <Search :size="15" aria-hidden="true" />
        <input v-model="searchQuery" type="search" placeholder="搜索项目文件" aria-label="搜索项目文件" @keydown.esc.stop="searchQuery = ''" />
        <button v-if="searchQuery" type="button" class="project-tool-button" title="清除搜索" @click="searchQuery = ''">
          <X :size="14" aria-hidden="true" />
        </button>
      </label>
      <div class="project-toolbar-group">
        <button type="button" class="project-tool-button" :disabled="isLoading" title="刷新资源列表" @click="loadProjectTree()">
          <RefreshCw :size="14" :class="{ spinning: isLoading }" aria-hidden="true" />
        </button>
        <button type="button" class="project-tool-button" :disabled="!projectRoot" :aria-pressed="showRecoveryFiles" aria-label="显示恢复副本" title="显示恢复副本" @click="showRecoveryFiles = !showRecoveryFiles">
          <component :is="showRecoveryFiles ? Eye : EyeOff" :size="15" aria-hidden="true" />
        </button>
        <button type="button" class="project-tool-button project-view-button" :aria-pressed="viewMode === 'grid'" title="网格视图" @click="viewMode = 'grid'">
          <LayoutGrid :size="15" aria-hidden="true" />
        </button>
        <button type="button" class="project-tool-button project-view-button" :aria-pressed="viewMode === 'list'" title="列表视图" @click="viewMode = 'list'">
          <List :size="16" aria-hidden="true" />
        </button>
      </div>
      <input ref="assetImportInput" type="file" class="hidden-input" multiple @change="handleAssetImport" />
      <input ref="assetFolderImportInput" type="file" class="hidden-input" webkitdirectory multiple @change="handleAssetImport" />
    </div>
    <div v-if="!projectRoot" class="panel-state" :class="{ 'panel-state-error': errorMessage }">
      {{ errorMessage || (isLoading ? '正在加载项目文件…' : '当前没有打开的项目') }}
    </div>
    <div v-else class="project-browser" :aria-busy="isLoading">
      <aside class="project-tree" aria-label="项目文件夹">
        <div
          v-for="{ node, depth, hasFolders } in visibleFolders"
          :key="node.path"
          class="project-folder-row"
          :class="{ active: activeDirectory?.path === node.path }"
          :style="{ '--tree-depth': depth }"
          @contextmenu.prevent.stop="openAssetContextMenu($event, node, true)"
        >
          <button
            v-if="hasFolders"
            type="button"
            class="project-folder-toggle"
            :aria-expanded="expandedFolders.has(node.path)"
            :title="expandedFolders.has(node.path) ? '折叠文件夹' : '展开文件夹'"
            @click="toggleFolder(node.path)"
          >
            <component :is="expandedFolders.has(node.path) ? ChevronDown : ChevronRight" :size="14" aria-hidden="true" />
          </button>
          <span v-else class="project-folder-toggle-placeholder"></span>
          <button type="button" class="project-folder-label" :title="node.path" :aria-pressed="activeDirectory?.path === node.path" @click="browseFolder(node)">
            <component :is="expandedFolders.has(node.path) ? FolderOpen : Folder" :size="15" aria-hidden="true" />
            <span>{{ node.label }}</span>
          </button>
        </div>
      </aside>

      <section class="project-folder-contents" aria-label="文件夹内容">
        <nav class="project-breadcrumb" aria-label="文件夹路径">
          <template v-for="(directory, index) in breadcrumb" :key="directory.path">
            <ChevronRight v-if="index > 0" :size="13" aria-hidden="true" />
            <button type="button" :aria-current="index === breadcrumb.length - 1 ? 'location' : undefined" :title="directory.path" @click="browseFolder(directory)">
              {{ directory.label }}
            </button>
          </template>
        </nav>
        <div v-if="!visibleItems.length" class="project-empty">
          {{ searchTerms.length ? '没有匹配的文件' : '此文件夹为空' }}
        </div>
        <div v-else class="project-contents" :class="`view-${viewMode}`" :style="{ '--thumbnail-size': thumbnailSize + 'px' }">
          <button
            v-for="item in visibleItems"
            :key="item.path"
            type="button"
            class="asset-card"
            :class="{ active: selectedPaths.has(item.path) }"
            :aria-pressed="selectedPaths.has(item.path)"
            :title="item.path"
            :draggable="Boolean(draggableAssetKind(item))"
            @dragstart="startAssetDrag($event, item)"
            @click="selectAsset(item, $event)"
            @dblclick="activateItem(item)"
            @keydown.enter.prevent="activateItem(item)"
            @contextmenu.prevent.stop="openAssetContextMenu($event, item)"
          >
            <span class="asset-card-visual" :class="{ 'is-folder': item.isDirectory }">
              <img v-if="thumbnailUrl(item)" :src="thumbnailUrl(item)" alt="" loading="lazy" draggable="false" @error="recordThumbnailError(item.path)" />
              <component v-else :is="item.isDirectory ? Folder : getFileIcon(item.extension)" :size="viewMode === 'grid' ? 27 : 17" aria-hidden="true" />
            </span>
            <span class="asset-card-description">
              <span class="asset-card-name">{{ item.label }}</span>
              <span v-if="searchTerms.length" class="asset-card-path">{{ getRelativeProjectPath(getPrimaryPath(item.path)) }}</span>
            </span>
            <span class="asset-card-meta">{{ item.isDirectory ? `${item.children?.length ?? 0} 项` : formatFileSize(item.size) }}</span>
          </button>
        </div>
      </section>
    </div>
    <div v-if="projectRoot" class="project-panel-status">
      <span v-if="assetError || errorMessage" class="asset-error" role="alert">{{ assetError || errorMessage }}</span>
      <span v-else-if="assetBusy" role="status">正在处理资产…</span>
      <span v-else>{{ searchTerms.length ? `${visibleItems.length} 个搜索结果` : `${visibleItems.length} 项` }}{{ selectedPaths.size ? ` · 已选 ${selectedPaths.size} 项` : '' }}</span>
      <div class="project-status-actions">
        <button v-if="selectedItem && getPreviewKind(selectedItem) !== 'none'" type="button" class="project-tool-button project-preview" title="预览选中文件" @click="previewAsset(selectedItem)">
          <Eye :size="14" aria-hidden="true" />预览
        </button>
        <input v-if="viewMode === 'grid'" v-model.number="thumbnailSize" class="project-thumbnail-size" type="range" min="76" max="160" step="4" title="缩略图大小" aria-label="缩略图大小" />
      </div>
    </div>
    <Teleport to="body">
      <Transition name="asset-menu-fade">
        <div
          v-if="assetContextMenu"
          class="asset-context-menu"
          :style="{ left: assetContextMenu.x + 'px', top: assetContextMenu.y + 'px' }"
          @click.stop
          @keydown.esc.stop="closeAssetContextMenu"
        >
          <button v-if="canOpenItem(assetContextMenu.node)" type="button" @click="activateItem(assetContextMenu.node)">打开</button>
          <button v-if="getPreviewKind(assetContextMenu.node) !== 'none'" type="button" @click="previewAsset(assetContextMenu.node)">预览</button>
          <template v-if="assetContextMenu.importDirectory">
            <button type="button" :disabled="assetBusy" @click="beginAssetImport('files', assetContextMenu.importDirectory)">导入文件到此目录</button>
            <button type="button" :disabled="assetBusy" @click="beginAssetImport('folder', assetContextMenu.importDirectory)">导入文件夹到此目录</button>
          </template>
          <button v-if="canRenameAsset(assetContextMenu.node)" type="button" :disabled="assetBusy" @click="openRenameAssetDialog(assetContextMenu.node)">重命名</button>
          <button v-if="contextDeletable" type="button" :disabled="assetBusy" @click="deleteContextAssets">删除</button>
        </div>
      </Transition>
      <Transition name="asset-modal-fade">
        <div v-if="assetRenameTarget" class="asset-dialog-overlay" @click.self="closeRenameAssetDialog">
          <section class="asset-small-dialog" role="dialog" aria-modal="true" aria-labelledby="asset-rename-title" @click.stop>
            <header class="asset-small-dialog-header">
              <h3 id="asset-rename-title">重命名{{ assetRenameTarget.isDirectory ? '文件夹' : '文件' }}</h3>
              <button class="preview-close" type="button" aria-label="关闭重命名窗口" @click="closeRenameAssetDialog"><X :size="16" aria-hidden="true" /></button>
            </header>
            <form class="asset-dialog-form" @submit.prevent="submitRenameAsset">
              <label class="asset-dialog-label" for="asset-rename-input">新名称</label>
              <input id="asset-rename-input" v-model.trim="assetRenameName" class="asset-dialog-input" type="text" autocomplete="off" />
              <p v-if="assetRenameError" class="asset-error">{{ assetRenameError }}</p>
              <div class="asset-dialog-actions">
                <button type="button" @click="closeRenameAssetDialog">取消</button>
                <button class="primary" type="submit" :disabled="assetBusy || !assetRenameName">确认重命名</button>
              </div>
            </form>
          </section>
        </div>
      </Transition>

      <Transition name="asset-modal-fade">
        <div v-if="assetConfirmDialog" class="asset-dialog-overlay" @click.self="cancelAssetConfirm">
          <section class="asset-small-dialog" role="dialog" aria-modal="true" aria-labelledby="asset-confirm-title" @click.stop>
            <header class="asset-small-dialog-header">
              <h3 id="asset-confirm-title">{{ assetConfirmDialog.title }}</h3>
              <button class="preview-close" type="button" aria-label="关闭确认窗口" @click="cancelAssetConfirm"><X :size="16" aria-hidden="true" /></button>
            </header>
            <div class="asset-dialog-message">{{ assetConfirmDialog.message }}</div>
            <div class="asset-dialog-actions">
              <button type="button" @click="cancelAssetConfirm">取消</button>
              <button type="button" :class="{ danger: assetConfirmDialog.danger }" @click="acceptAssetConfirm">{{ assetConfirmDialog.confirmText }}</button>
            </div>
          </section>
        </div>
      </Transition>

      <Transition name="asset-modal-fade">
        <div v-if="preview" class="preview-overlay" @click.self="closePreview" @keydown.esc.stop="closePreview">
          <div class="preview-dialog" role="dialog" aria-modal="true" aria-labelledby="project-preview-title">
            <div class="preview-header">
              <div id="project-preview-title" class="preview-title" :title="preview.path">{{ preview.name }}</div>
              <button ref="previewCloseButton" class="preview-close" type="button" aria-label="关闭资产预览" @click="closePreview"><X :size="16" aria-hidden="true" /></button>
            </div>
            <p v-if="preview.error" class="preview-content asset-error" role="alert">{{ preview.error }}</p>
            <pre v-else-if="preview.kind === 'text'" class="preview-content">{{ preview.content }}</pre>
            <img v-else-if="preview.kind === 'image'" class="project-preview-media" :src="preview.url" :alt="preview.name" @error="markPreviewError" />
            <audio v-else-if="preview.kind === 'audio'" class="project-preview-audio" :src="preview.url" controls @error="markPreviewError" />
            <video v-else class="project-preview-media" :src="preview.url" controls @error="markPreviewError" />
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  FolderUp,
  LayoutGrid,
  List,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-vue-next'
import { deleteProjectAsset, getCurrentProject, getProjectFileContent, getProjectFolderTree, importProjectAsset, renameProjectAsset } from '@/api/projectApi'
import type { FolderNode } from '@/api/projectApi'
import { useUIStore } from '@/stores/useUIStore'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useNodeOperations } from '@/composables/useNodeOperations'
import { RESOURCE_TYPE_EXTENSIONS } from '@/stores/useResourceRegistry'
import { resolveBackendUrl } from '@/utils/backendUrl'
import { getFileIcon } from '@/utils/fileIcons'
import { getProjectAssetKind, writeProjectAssetDrag } from '@/utils/projectAssetDrag'

const uiStore = useUIStore()
const nodeGraphStore = useNodeGraphStore()
const editorStore = useEditorStore()
const { loadSceneGraph } = useNodeOperations()

type DisplayNode = Omit<FolderNode, 'children'> & {
  label: string
  children: DisplayNode[]
}

type Preview = {
  name: string
  path: string
  kind: 'image' | 'audio' | 'video' | 'text'
  url?: string
  content?: string
  error?: string
}

type AssetContextMenu = {
  x: number
  y: number
  node: DisplayNode
  importDirectory: DisplayNode | null
  fromTree: boolean
}

type AssetConfirmDialog = {
  title: string
  message: string
  confirmText: string
  danger?: boolean
  resolve: (confirmed: boolean) => void
}

const CATEGORY_LABELS: Record<string, string> = {
  assets: '资产',
  characters: '立绘',
  backgrounds: '背景',
  musics: '音乐',
  music: '音乐',
  bgm: '音乐',
  voices: '语音',
  voice: '语音',
  sfx: '音效',
  sfxs: '音效',
  fonts: '字体',
  customscripts: '自定义脚本',
}

const FIXED_ASSET_FOLDERS = new Set(['backgrounds', 'characters', 'musics', 'sfx', 'voices', 'emoji', 'customscripts', 'scripts'])
const TEXT_EXTENSIONS = new Set(['.resona', '.json', '.xml', '.txt', '.md', '.po', '.css', '.js', '.ts', '.html', '.lor', '.tlor', '.actelia', '.csx', '.vns', '.vnscript', '.csv'])
const RECOVERY_FILE_SUFFIX = /\.(?:prev|backup(?:\.\d+|-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})?)$/i
const ATOMIC_TEMP_FILES = [
  /^\..+\.\d+\.\d{13}\.tmp$/i,
  /\.(?:json|vnscript)\.[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.tmp$/i,
  /\.json\.\d+\.\d{13}\.[\da-f]{1,6}\.tmp$/i,
]
const AUDIO_EXTENSIONS = new Set([
  ...RESOURCE_TYPE_EXTENSIONS.audio,
  ...RESOURCE_TYPE_EXTENSIONS.bgm,
  ...RESOURCE_TYPE_EXTENSIONS.voice,
])
const fileNameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const folderTree = ref<FolderNode | null>(null)
const expandedFolders = ref(new Set<string>())
const currentDirectoryPath = ref('')
const searchQuery = ref('')
const showRecoveryFiles = ref(false)
const viewMode = ref<'grid' | 'list'>('grid')
const thumbnailSize = ref(96)
const selectedPaths = ref(new Set<string>())
const selectionAnchor = ref<string | null>(null)
const failedThumbnails = ref(new Set<string>())
const isLoading = ref(false)
const errorMessage = ref('')
const assetError = ref('')
const assetBusy = ref(false)
const assetImportInput = ref<HTMLInputElement | null>(null)
const assetFolderImportInput = ref<HTMLInputElement | null>(null)
const assetContextMenu = ref<AssetContextMenu | null>(null)
const assetRenameTarget = ref<DisplayNode | null>(null)
const assetRenameName = ref('')
const assetRenameError = ref('')
const assetConfirmDialog = ref<AssetConfirmDialog | null>(null)
const preview = ref<Preview | null>(null)
const previewCloseButton = ref<HTMLButtonElement | null>(null)

let pendingImportDirectory: string | null = null
let previewTrigger: HTMLElement | null = null
let treeRequestId = 0
let previewRequestId = 0

const projectRoot = computed(() => folderTree.value ? toDisplayNode(folderTree.value) : null)
const assetsRoot = computed(() => projectRoot.value?.children.find((item) => item.isDirectory && item.name.toLowerCase() === 'assets'))
const itemIndex = computed(() => {
  const items = new Map<string, { node: DisplayNode; parent: DisplayNode | null }>()
  function visit(node: DisplayNode, parent: DisplayNode | null) {
    items.set(node.path, { node, parent })
    for (const child of node.children) visit(child, node)
  }
  if (projectRoot.value) visit(projectRoot.value, null)
  return items
})
const activeDirectory = computed(() => itemIndex.value.get(currentDirectoryPath.value)?.node ?? assetsRoot.value ?? projectRoot.value)
const breadcrumb = computed(() => ancestorsOf(activeDirectory.value))
const visibleFolders = computed(() => {
  const rows: { node: DisplayNode; depth: number; hasFolders: boolean }[] = []
  function visit(node: DisplayNode, depth: number) {
    const folders = node.children.filter((item) => item.isDirectory)
    rows.push({ node, depth, hasFolders: folders.length > 0 })
    if (expandedFolders.value.has(node.path)) {
      for (const folder of folders) visit(folder, depth + 1)
    }
  }
  if (projectRoot.value) visit(projectRoot.value, 0)
  return rows
})

const searchTerms = computed(() => searchQuery.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean))
const visibleItems = computed(() => {
  if (!searchTerms.value.length) return activeDirectory.value?.children ?? []
  const matches: DisplayNode[] = []
  for (const { node, parent } of itemIndex.value.values()) {
    if (!parent) continue
    const searchable = [node.label, node.name, getRelativeProjectPath(getPrimaryPath(node.path))].join(' ').toLocaleLowerCase()
    if (searchTerms.value.every((term) => searchable.includes(term))) matches.push(node)
  }
  return matches.sort(compareItems)
})
const selectedItems = computed(() => visibleItems.value.filter((item) => selectedPaths.value.has(item.path)))
const selectedItem = computed(() => selectedItems.value.length === 1 ? selectedItems.value[0] : null)
const renameTarget = computed(() => selectedItems.value.length ? selectedItem.value : activeDirectory.value)
const canImportHere = computed(() => Boolean(activeDirectory.value && isUnderAssets(activeDirectory.value.path)))
const canDeleteSelection = computed(() => selectedItems.value.length > 0 && selectedItems.value.every(canDeleteAsset))
const contextDeletable = computed(() => {
  const menu = assetContextMenu.value
  if (!menu) return false
  return menu.fromTree ? canDeleteAsset(menu.node) : canDeleteSelection.value
})

onMounted(() => {
  document.addEventListener('pointerdown', handleDocumentPointerDown)
  void loadProjectTree()
})

onUnmounted(() => {
  treeRequestId++
  previewRequestId++
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
  cancelAssetConfirm()
})

watch(() => uiStore.projectTreeRefreshToken, () => { void loadProjectTree() })
watch(searchQuery, () => {
  clearAssetSelection()
  closeAssetContextMenu()
})
watch(showRecoveryFiles, () => {
  selectedPaths.value = new Set([...selectedPaths.value].filter((path) => itemIndex.value.has(path)))
  if (selectionAnchor.value && !itemIndex.value.has(selectionAnchor.value)) selectionAnchor.value = null
  closeAssetContextMenu()
})

function ancestorsOf(node: DisplayNode | null | undefined) {
  const ancestors: DisplayNode[] = []
  for (let current = node; current; current = itemIndex.value.get(current.path)?.parent) {
    ancestors.unshift(current)
  }
  return ancestors
}

async function loadProjectTree(preferredDirectoryPath?: string) {
  const requestId = ++treeRequestId
  isLoading.value = true
  errorMessage.value = ''

  try {
    const currentProject = await getCurrentProject()
    const projectPath = currentProject.data?.projectPath
    const tree = projectPath ? await getProjectFolderTree(projectPath) : null
    if (requestId !== treeRequestId) return

    const projectChanged = folderTree.value?.path !== tree?.path
    const previousFolders = breadcrumb.value.map((node) => node.path).reverse()
    const paths = preferredDirectoryPath ? [preferredDirectoryPath, ...previousFolders] : previousFolders
    folderTree.value = tree
    failedThumbnails.value = new Set()

    if (projectChanged) {
      searchQuery.value = ''
      showRecoveryFiles.value = false
      clearAssetSelection()
      currentDirectoryPath.value = assetsRoot.value?.path ?? tree?.path ?? ''
      expandedFolders.value = new Set(breadcrumb.value.map((node) => node.path))
    } else {
      const previousDirectory = paths.map(findFolder).find((node) => node !== undefined)
      currentDirectoryPath.value = previousDirectory?.path ?? assetsRoot.value?.path ?? tree?.path ?? ''
      expandedFolders.value = new Set([...expandedFolders.value].flatMap((path) => findFolder(path)?.path ?? []))
      selectedPaths.value = new Set([...selectedPaths.value].filter((path) => itemIndex.value.has(path)))
    }
  } catch (error) {
    if (requestId === treeRequestId) {
      errorMessage.value = error instanceof Error ? error.message : '项目文件加载失败'
    }
  } finally {
    if (requestId === treeRequestId) isLoading.value = false
  }
}

function findFolder(path: string): DisplayNode | undefined {
  const exact = itemIndex.value.get(path)?.node
  if (exact?.isDirectory) return exact
  const primaryPath = getPrimaryPath(path)
  for (const { node } of itemIndex.value.values()) {
    if (node.isDirectory && node.path.split('|').includes(primaryPath)) return node
  }
}

function toggleFolder(path: string) {
  if (expandedFolders.value.has(path)) expandedFolders.value.delete(path)
  else expandedFolders.value.add(path)
}

function browseFolder(node: DisplayNode) {
  closeAssetContextMenu()
  searchQuery.value = ''
  clearAssetSelection()
  assetError.value = ''
  currentDirectoryPath.value = node.path
  for (const ancestor of ancestorsOf(node).slice(0, -1)) {
    expandedFolders.value.add(ancestor.path)
  }
}

function selectAsset(node: DisplayNode, event?: MouseEvent) {
  const next = new Set(selectedPaths.value)
  const start = visibleItems.value.findIndex((item) => item.path === selectionAnchor.value)
  if (event?.shiftKey && start >= 0) {
    const end = visibleItems.value.findIndex((item) => item.path === node.path)
    if (!event.ctrlKey && !event.metaKey) next.clear()
    for (const item of visibleItems.value.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(item.path)
  } else {
    if (event?.ctrlKey || event?.metaKey) {
      if (next.has(node.path)) next.delete(node.path)
      else next.add(node.path)
    } else {
      next.clear()
      next.add(node.path)
    }
    selectionAnchor.value = node.path
  }
  selectedPaths.value = next
  assetError.value = ''
}

function clearAssetSelection() {
  selectedPaths.value = new Set()
  selectionAnchor.value = null
}

function handleProjectKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    closeAssetContextMenu()
    return
  }
  if (event.target instanceof HTMLInputElement || event.repeat) return
  if (event.key === 'Delete' && canDeleteSelection.value) {
    event.preventDefault()
    void deleteSelectedAssets()
  } else if (event.key === 'F2' && canRenameAsset(renameTarget.value)) {
    event.preventDefault()
    openRenameAssetDialog(renameTarget.value)
  }
}

function canOpenItem(node: DisplayNode) {
  return node.isDirectory || getPreviewKind(node) !== 'none'
}

async function activateItem(node: DisplayNode) {
  closeAssetContextMenu()
  if (node.isDirectory) {
    browseFolder(node)
    return
  }

  const name = node.name.toLowerCase()
  if (name.endsWith('.lor')) {
    const filePath = getPrimaryPath(node.path)
    const isProjectScene = /^scripts\/main\/[^/]+\.lor$/i.test(getRelativeProjectPath(filePath))
    const sceneId = node.name.slice(0, -4)
    if (nodeGraphStore.editor) {
      const currentScene = nodeGraphStore.currentSceneId
      if (isProjectScene && currentScene === sceneId) {
        uiStore.openCenterView('graph')
        return
      }
      if (!await editorStore.prepareSceneSwitch()) {
        assetError.value = editorStore.error || ''
        return
      }
      uiStore.openCenterView('graph')
    }
    uiStore.closeProjectPopup()
    uiStore.openFileByPath(isProjectScene ? sceneId : filePath)
  } else if (name === 'project.tlor') {
    uiStore.closeProjectPopup()
    uiStore.openProjectPreferences()
  } else {
    void previewAsset(node)
  }
}

async function previewAsset(node: DisplayNode) {
  const kind = getPreviewKind(node)
  if (kind === 'none') return
  const activeElement = document.activeElement
  previewTrigger = activeElement instanceof HTMLElement ? activeElement : null
  closeAssetContextMenu()
  const requestId = ++previewRequestId
  const path = getPrimaryPath(node.path)
  preview.value = { kind, name: node.name, path, content: '正在加载…', url: getAssetFileUrl(node) }
  await nextTick()
  previewCloseButton.value?.focus()
  if (kind !== 'text') return

  try {
    const result = await getProjectFileContent(path)
    if (requestId === previewRequestId && preview.value) preview.value.content = result.content
  } catch (error) {
    if (requestId === previewRequestId && preview.value) {
      preview.value.error = error instanceof Error ? error.message : '文件内容加载失败'
    }
  }
}

function closePreview() {
  previewRequestId++
  preview.value = null
  const target = previewTrigger
  previewTrigger = null
  if (target?.isConnected) target.focus()
}

function markPreviewError() {
  if (preview.value) preview.value.error = '无法加载此文件的预览'
}

function thumbnailUrl(node: DisplayNode) {
  if (failedThumbnails.value.has(node.path) || getPreviewKind(node) !== 'image') return ''
  return getAssetFileUrl(node)
}

function recordThumbnailError(path: string) {
  failedThumbnails.value.add(path)
}

function openAssetContextMenu(event: MouseEvent, node: DisplayNode, fromTree = false) {
  if (!fromTree && !selectedPaths.value.has(node.path)) selectAsset(node)
  const directory = node.isDirectory ? node : itemIndex.value.get(node.path)?.parent
  const importDirectory = directory && isUnderAssets(directory.path) ? directory : null
  if (!canOpenItem(node) && !importDirectory && !canDeleteSelection.value) return
  assetContextMenu.value = {
    x: Math.max(4, Math.min(event.clientX, window.innerWidth - 208)),
    y: Math.max(4, Math.min(event.clientY, window.innerHeight - 200)),
    node,
    importDirectory,
    fromTree,
  }
  void nextTick(() => document.querySelector<HTMLButtonElement>('.asset-context-menu button')?.focus())
}

function closeAssetContextMenu() {
  assetContextMenu.value = null
}

function handleDocumentPointerDown(event: PointerEvent) {
  if (event.target instanceof Element && !event.target.closest('.asset-context-menu')) closeAssetContextMenu()
}

function beginAssetImport(mode: 'files' | 'folder', directory = activeDirectory.value) {
  if (assetBusy.value || !directory || !isUnderAssets(directory.path)) return
  closeAssetContextMenu()
  assetError.value = ''
  pendingImportDirectory = getPrimaryPath(directory.path)
  const input = mode === 'files' ? assetImportInput : assetFolderImportInput
  input.value?.click()
}

async function handleAssetImport(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  const targetDirectory = pendingImportDirectory
  pendingImportDirectory = null
  if (!files.length || !targetDirectory || assetBusy.value) return

  assetBusy.value = true
  assetError.value = ''
  try {
    for (const file of files) {
      await importProjectAsset(targetDirectory, file, file.webkitRelativePath || file.name)
    }
  } catch (error) {
    assetError.value = error instanceof Error ? error.message : '导入资产失败'
  } finally {
    await loadProjectTree()
    assetBusy.value = false
  }
}

function deleteContextAssets() {
  const menu = assetContextMenu.value
  if (!menu) return
  closeAssetContextMenu()
  void deleteSelectedAssets(menu.fromTree ? [menu.node] : selectedItems.value)
}

async function deleteSelectedAssets(items = selectedItems.value) {
  if (assetBusy.value || !items.length || !items.every(canDeleteAsset)) return
  const confirmed = await requestAssetConfirm({
    title: '删除资产',
    message: items.length === 1
      ? '将删除「' + getRelativeProjectPath(items[0].path) + '」。文件夹及其内容会一并删除，此操作不可撤销。'
      : '将删除所选 ' + items.length + ' 个资产。文件夹及其内容会一并删除，此操作不可撤销。',
    confirmText: '删除所选',
    danger: true,
  })
  if (!confirmed) return

  assetBusy.value = true
  assetError.value = ''
  try {
    for (const item of items) await deleteProjectAsset(getPrimaryPath(item.path))
    clearAssetSelection()
  } catch (error) {
    assetError.value = error instanceof Error ? error.message : '删除资产失败'
  } finally {
    await loadProjectTree()
    assetBusy.value = false
  }
}

function canDeleteAsset(node: DisplayNode) {
  return !node.path.includes('|') && /^assets\//i.test(getRelativeProjectPath(node.path))
}

function canRenameAsset(node: DisplayNode | null | undefined) {
  if (!node || !canDeleteAsset(node)) return false
  const segments = getRelativeProjectPath(node.path).split('/')
  return !node.isDirectory || segments.length !== 2 || !FIXED_ASSET_FOLDERS.has(segments[1].toLowerCase())
}

function openRenameAssetDialog(node: DisplayNode | null | undefined) {
  if (!node || assetBusy.value || !canRenameAsset(node)) return
  closeAssetContextMenu()
  assetRenameTarget.value = node
  assetRenameName.value = node.name
  assetRenameError.value = ''
  void nextTick(() => document.querySelector<HTMLInputElement>('#asset-rename-input')?.select())
}

function closeRenameAssetDialog() {
  if (assetBusy.value) return
  assetRenameTarget.value = null
  assetRenameName.value = ''
  assetRenameError.value = ''
}

async function submitRenameAsset() {
  const target = assetRenameTarget.value
  const nextName = assetRenameName.value.trim()
  if (!target || !nextName || assetBusy.value) return

  assetBusy.value = true
  assetRenameError.value = ''
  assetError.value = ''
  const renamePath = getPrimaryPath(target.path)
  const currentPath = getPrimaryPath(activeDirectory.value?.path ?? '')
  const renamedPath = getSiblingPathWithName(renamePath, nextName)

  try {
    const sceneId = nodeGraphStore.currentSceneId
    if (!await editorStore.prepareSceneSwitch()) {
      throw new Error('请先保存当前场景，再重命名资源。')
    }
    await renameProjectAsset(renamePath, nextName)
    if (nodeGraphStore.editor && sceneId && sceneId === nodeGraphStore.currentSceneId && !nodeGraphStore.isDirty) {
      await loadSceneGraph(sceneId)
    }
    const changedDirectory = currentPath === renamePath || currentPath.startsWith(renamePath + '/') || currentPath.startsWith(renamePath + '\\')
    await loadProjectTree(changedDirectory ? renamedPath + currentPath.slice(renamePath.length) : currentPath)
    if (itemIndex.value.has(renamedPath)) selectedPaths.value = new Set([renamedPath])
    assetRenameTarget.value = null
  } catch (error) {
    assetRenameError.value = error instanceof Error ? error.message : '重命名资产失败'
  } finally {
    assetBusy.value = false
  }
}

function getSiblingPathWithName(path: string, newName: string) {
  const normalizedPath = path.replace(/[\\/]+$/, '')
  const separatorIndex = Math.max(normalizedPath.lastIndexOf('\\'), normalizedPath.lastIndexOf('/'))
  return normalizedPath.slice(0, separatorIndex + 1) + newName
}

function requestAssetConfirm(options: Omit<AssetConfirmDialog, 'resolve'>) {
  return new Promise<boolean>((resolve) => {
    assetConfirmDialog.value = { ...options, resolve }
  })
}

function acceptAssetConfirm() {
  assetConfirmDialog.value?.resolve(true)
  assetConfirmDialog.value = null
}

function cancelAssetConfirm() {
  assetConfirmDialog.value?.resolve(false)
  assetConfirmDialog.value = null
}

function getPrimaryPath(path: string) {
  return path.split('|')[0]
}

function draggableAssetKind(item: DisplayNode) {
  return item.isDirectory ? null : getProjectAssetKind(getRelativeProjectPath(item.path))
}

function startAssetDrag(event: DragEvent, item: DisplayNode) {
  if (item.isDirectory || !writeProjectAssetDrag(event.dataTransfer, getRelativeProjectPath(item.path))) {
    event.preventDefault()
    return
  }
  closeAssetContextMenu()
}

function getPreviewKind(node: DisplayNode): Preview['kind'] | 'none' {
  if (node.isDirectory) return 'none'
  const extension = node.extension?.toLowerCase()
  if (RESOURCE_TYPE_EXTENSIONS.image.includes(extension)) return 'image'
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio'
  if (RESOURCE_TYPE_EXTENSIONS.video.includes(extension)) return 'video'
  if (TEXT_EXTENSIONS.has(extension)) return 'text'
  return 'none'
}

function getAssetFileUrl(node: DisplayNode) {
  const relativePath = getRelativeProjectPath(getPrimaryPath(node.path))
  return relativePath ? resolveBackendUrl('/api/resources/file/' + relativePath.split('/').map(encodeURIComponent).join('/')) : ''
}

function getRelativeProjectPath(path: string) {
  const rootPath = folderTree.value?.path
  if (!rootPath) return ''
  const normalizedRoot = rootPath.replace(/\\/g, '/').replace(/\/$/, '')
  const normalizedPath = path.replace(/\\/g, '/')
  if (!normalizedPath.toLowerCase().startsWith(normalizedRoot.toLowerCase() + '/')) return ''
  return normalizedPath.slice(normalizedRoot.length + 1)
}

function formatFileSize(size: number) {
  if (!Number.isFinite(size) || size <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = size
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex++
  }
  return value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1) + ' ' + units[unitIndex]
}

function isUnderAssets(path: string) {
  return /^assets(?:\/|$)/i.test(getRelativeProjectPath(getPrimaryPath(path)))
}

function compareItems(left: DisplayNode, right: DisplayNode) {
  return Number(right.isDirectory) - Number(left.isDirectory) || fileNameOrder.compare(left.label, right.label)
}

function toDisplayNode(node: FolderNode): DisplayNode {
  const insideAssets = isUnderAssets(node.path)
  return {
    ...node,
    label: node.isDirectory && insideAssets ? CATEGORY_LABELS[node.name.trim().toLowerCase()] ?? node.name : node.name,
    children: buildDisplayNodes(node.children ?? []),
  }
}

function buildDisplayNodes(nodes: FolderNode[]): DisplayNode[] {
  const result: DisplayNode[] = []
  const directoryGroups = new Map<string, DisplayNode>()
  for (const node of nodes) {
    if (!node.isDirectory && (
      ATOMIC_TEMP_FILES.some((pattern) => pattern.test(node.name))
      || (!showRecoveryFiles.value && RECOVERY_FILE_SUFFIX.test(node.name))
    )) continue
    const display = toDisplayNode(node)
    if (!node.isDirectory || !isUnderAssets(node.path)) {
      result.push(display)
      continue
    }

    const name = node.name.trim().toLowerCase()
    const key = CATEGORY_LABELS[name] ? name.replace(/s$/, '') : name
    const existing = directoryGroups.get(key)
    if (existing) {
      existing.children = mergeDisplayChildren(existing.children, display.children)
      existing.path += '|' + display.path
    } else {
      directoryGroups.set(key, display)
      result.push(display)
    }
  }
  return result.sort(compareItems)
}

function mergeDisplayChildren(left: DisplayNode[], right: DisplayNode[]) {
  return buildDisplayNodes([...left, ...right])
}
</script>

<style scoped>
.project-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--vn-bg-elevated);
}

.project-panel-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--vn-border);
  background: var(--vn-header-bg);
  flex-shrink: 0;
}

.project-toolbar-group {
  display: flex;
  align-items: center;
  gap: 3px;
}

.project-tool-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 24px;
  min-height: 22px;
  padding: 2px 6px;
  border: 1px solid var(--vn-border);
  background: var(--vn-surface);
  color: var(--vn-text-soft);
  font-size: 11px;
  white-space: nowrap;
  transition: background-color 0.1s ease, border-color 0.1s ease, color 0.1s ease;
}

.project-tool-button:hover:not(:disabled),
.project-tool-button[aria-pressed="true"] {
  border-color: var(--vn-border-strong);
  color: var(--vn-text);
  background: var(--vn-surface-muted);
}

.project-tool-button[aria-pressed="true"] {
  border-color: var(--vn-focus-ring, var(--vn-accent));
  background: var(--vn-selection);
  color: var(--vn-selection-text, var(--vn-text));
  box-shadow: inset 0 -2px 0 var(--vn-focus-ring, var(--vn-accent));
}

.project-tool-button:disabled {
  opacity: 0.45;
}

.project-search {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 120px;
  min-height: 25px;
  flex: 1 1 168px;
  padding-inline-start: 6px;
  border: 1px solid var(--vn-border);
  color: var(--vn-text-muted);
  background: var(--vn-control-bg);
}

.project-search:focus-within {
  border-color: var(--vn-accent);
}

.project-search input {
  flex: 1;
  min-width: 0;
  padding: 3px 3px 3px 0;
  border: 0;
  outline: none;
  color: var(--vn-text);
  font-size: 12px;
  background: transparent;
}

.project-search input::-webkit-search-cancel-button {
  display: none;
}

.project-search .project-tool-button {
  min-height: 22px;
}

.spinning {
  animation: spin 0.8s linear infinite;
}

.hidden-input {
  display: none;
}

.panel-state,
.project-empty {
  padding: 10px 12px;
  color: var(--vn-text-muted);
  font-size: 12px;
}

.panel-state-error,
.asset-error {
  color: var(--vn-danger);
}

.project-browser {
  min-height: 0;
  display: grid;
  grid-template-columns: clamp(128px, 22%, 240px) minmax(0, 1fr);
  flex: 1;
}

.project-tree {
  overflow: auto;
  min-width: 0;
  border-inline-end: 1px solid var(--vn-divider, var(--vn-border));
  padding: 2px 0;
  background: var(--vn-bg-elevated);
}

.project-folder-row {
  display: flex;
  align-items: stretch;
  min-height: 22px;
  min-width: 0;
  padding-inline-start: calc(3px + min(var(--tree-depth), 8) * 12px);
  color: var(--vn-text-soft);
}

.project-folder-row:nth-child(even) {
  background: color-mix(in oklab, var(--vn-text) 2.5%, transparent);
}

.project-folder-row:hover {
  background: var(--vn-hover-strong);
  color: var(--vn-text);
}

.project-folder-row.active {
  color: var(--vn-selection-text, var(--vn-text));
  background: var(--vn-selection);
  box-shadow: inset 2px 0 0 var(--vn-focus-ring, var(--vn-accent));
}

.project-folder-toggle,
.project-folder-toggle-placeholder {
  display: grid;
  place-items: center;
  flex: 0 0 23px;
}

.project-folder-toggle:hover {
  color: var(--vn-text);
  background: var(--vn-hover);
}

.project-folder-label {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 5px;
  padding: 2px 6px 2px 0;
  font-size: 12px;
}

.project-folder-label svg {
  flex: none;
}

.project-folder-label span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-folder-contents {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--vn-bg);
}

.project-breadcrumb {
  display: flex;
  align-items: center;
  flex: none;
  gap: 2px;
  min-height: 24px;
  overflow: auto;
  padding: 0 7px;
  border-bottom: 1px solid var(--vn-divider, var(--vn-border));
  background: var(--vn-panel-header);
  color: var(--vn-text-muted);
  font-size: 11.5px;
  white-space: nowrap;
}

.project-breadcrumb > * {
  flex-shrink: 0;
}

.project-breadcrumb button {
  min-height: 22px;
  padding: 1px 3px;
  font-size: 11px;
}

.project-breadcrumb button:hover {
  background: var(--vn-hover-strong);
}

.project-breadcrumb button[aria-current] {
  color: var(--vn-text);
  font-weight: 600;
}

.project-contents {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.project-contents.view-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(var(--thumbnail-size), 100%), 1fr));
  align-content: start;
  gap: 5px;
  padding: 6px 8px;
}

.asset-card {
  min-width: 0;
  display: grid;
  align-items: center;
  gap: 3px;
  padding: 4px;
  border: 1px solid transparent;
  color: var(--vn-text);
  cursor: pointer;
  font-size: 12px;
}

.view-grid .asset-card {
  grid-template-rows: calc(var(--thumbnail-size) * 0.48) auto auto;
  justify-items: stretch;
  text-align: center;
}

.asset-card:hover {
  background: var(--vn-hover);
  border-color: var(--vn-border);
}

.asset-card.active {
  background: var(--vn-selection);
  border-color: var(--vn-accent);
}

.asset-card-visual {
  display: flex;
  width: 100%;
  height: 100%;
  align-items: center;
  justify-content: center;
  color: var(--vn-text-muted);
}

.asset-card-visual.is-folder {
  color: var(--vn-accent);
}

.asset-card-visual img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.asset-card-description,
.asset-card-name,
.asset-card-path {
  min-width: 0;
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-card-meta,
.asset-card-path {
  color: var(--vn-text-muted);
  font-size: 10px;
}

.asset-card-meta {
  white-space: nowrap;
}

.view-list .asset-card {
  width: 100%;
  min-height: 27px;
  grid-template-columns: 26px minmax(0, 1fr) auto;
  padding: 2px 9px;
}

.view-list .asset-card-visual {
  height: 22px;
}

.view-list .asset-card-description {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.project-panel-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 25px;
  padding: 0 8px;
  border-top: 1px solid var(--vn-border);
  color: var(--vn-text-muted);
  font-size: 11px;
}

.project-panel-status .project-tool-button {
  min-height: 23px;
}

.project-status-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.project-thumbnail-size {
  appearance: none;
  width: 84px;
  height: 16px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}

.project-thumbnail-size::-webkit-slider-runnable-track {
  height: 2px;
  background: var(--vn-border-strong);
}

.project-thumbnail-size::-webkit-slider-thumb {
  appearance: none;
  width: 8px;
  height: 12px;
  margin-top: -5px;
  background: var(--vn-focus-ring);
  border: 1px solid var(--vn-bg-elevated);
}

.project-thumbnail-size::-moz-range-track {
  height: 2px;
  background: var(--vn-border-strong);
}

.project-thumbnail-size::-moz-range-thumb {
  width: 6px;
  height: 10px;
  background: var(--vn-focus-ring);
  border: 1px solid var(--vn-bg-elevated);
  border-radius: 0;
}

.project-preview-media {
  width: 100%;
  max-height: min(540px, 72vh);
  object-fit: contain;
  background: var(--vn-bg);
}

.project-preview-audio {
  width: calc(100% - 24px);
  margin: 12px;
}


.asset-context-menu {
  position: fixed;
  z-index: 3500;
  min-width: 168px;
  padding: 5px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.4);
}

.asset-context-menu button {
  width: 100%;
  padding: 7px 9px;
  text-align: left;
  color: var(--vn-text);
  background: transparent;
  border: 0;
  cursor: pointer;
  font-size: 12px;
}

.asset-context-menu button:hover {
  background: var(--vn-accent);
  color: var(--md-sys-color-on-primary);
}

.asset-context-menu button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.asset-context-menu button:disabled:hover {
  background: transparent;
  color: var(--vn-text);
}

.asset-dialog-overlay {
  position: fixed;
  inset: 0;
  z-index: 3800;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--vn-scrim);
}

.asset-small-dialog {
  width: min(420px, calc(100vw - 48px));
  overflow: hidden;
  color: var(--vn-text);
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  box-shadow: 0 22px 60px rgba(0, 0, 0, 0.5);
}

.asset-small-dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  background: var(--vn-surface);
  border-bottom: 1px solid var(--vn-border);
}

.asset-small-dialog-header h3 {
  margin: 0;
  color: var(--vn-text);
  font-size: 14px;
}

.asset-dialog-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
}

.asset-dialog-label {
  color: var(--vn-text);
  font-size: 12px;
}

.asset-dialog-input {
  width: 100%;
  padding: 8px 10px;
  color: var(--vn-text);
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  outline: none;
  font-size: 13px;
}

.asset-dialog-input:focus {
  border-color: var(--vn-accent);
  box-shadow: 0 0 0 2px rgba(14, 99, 156, 0.28);
}

.asset-dialog-message {
  padding: 16px 14px 4px;
  color: var(--vn-text);
  font-size: 13px;
  line-height: 1.55;
}

.asset-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 14px 14px;
}

.asset-dialog-form .asset-dialog-actions {
  padding: 4px 0 0;
}

.asset-dialog-actions button {
  padding: 7px 12px;
  color: var(--vn-text);
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  cursor: pointer;
  font-size: 12px;
}

.asset-dialog-actions button:hover:not(:disabled),
.asset-dialog-actions button.primary {
  background: var(--vn-accent);
  border-color: var(--vn-focus-ring, var(--vn-accent));
  color: var(--vn-accent-text, #ffffff);
}

.asset-dialog-actions button.danger {
  background: var(--vn-danger-soft);
  border-color: var(--vn-danger);
  color: var(--vn-danger-text, #ffe4e4);
}

.asset-dialog-actions button.danger:hover {
  background: var(--vn-danger);
  color: #ffffff;
}

.asset-dialog-actions button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.asset-modal-fade-enter-active,
.asset-modal-fade-leave-active {
  transition: opacity 0.18s ease;
}

.asset-modal-fade-enter-from,
.asset-modal-fade-leave-to {
  opacity: 0;
}

.asset-modal-fade-enter-active .asset-small-dialog,
.asset-modal-fade-leave-active .asset-small-dialog,
.asset-modal-fade-enter-active .preview-dialog,
.asset-modal-fade-leave-active .preview-dialog {
  transition: transform 0.18s ease, opacity 0.18s ease;
}

.asset-modal-fade-enter-from .asset-small-dialog,
.asset-modal-fade-leave-to .asset-small-dialog,
.asset-modal-fade-enter-from .preview-dialog,
.asset-modal-fade-leave-to .preview-dialog {
  opacity: 0;
  transform: translateY(8px) scale(0.98);
}

.asset-menu-fade-enter-active,
.asset-menu-fade-leave-active {
  transition: opacity 0.12s ease, transform 0.12s ease;
}

.asset-menu-fade-enter-from,
.asset-menu-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.98);
}

.preview-overlay {
  position: fixed;
  inset: 0;
  z-index: 3700;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--vn-scrim);
}

.preview-dialog {
  width: min(720px, calc(100vw - 48px));
  max-height: min(620px, calc(100vh - 48px));
  display: flex;
  flex-direction: column;
  background: var(--vn-bg);
  border: 1px solid var(--vn-border);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}

.preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  background: var(--vn-surface);
  border-bottom: 1px solid var(--vn-border);
}

.preview-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--vn-text);
  font-size: 13px;
}

.preview-close {
  color: var(--vn-text-muted);
  background: transparent;
  cursor: pointer;
  padding: 2px 6px;
}

.preview-close:hover {
  background: var(--vn-danger);
  color: #ffffff;
}

.preview-content {
  margin: 0;
  padding: 14px;
  overflow: auto;
  color: var(--vn-text);
  background: var(--vn-bg);
  font-family: Consolas, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  user-select: text;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
