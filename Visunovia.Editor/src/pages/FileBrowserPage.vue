<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import {
  ChevronLeft,
  ChevronRight,
  FileCode2,
  FileText,
  Folder,
  FolderPlus,
  Grid2X2,
  List,
  MoreHorizontal,
  Plus,
  Search,
  Volume2,
  X,
} from 'lucide-vue-next'
import { createFolder, createTextFile, getEntries, type DirEntry } from '@/api/fileBrowser'
import { createScene, getCurrentProject } from '@/api/projectApi'
import { ModPlayer } from '@/runtime/modPlayer'
import { resolveBackendUrl } from '@/utils/backendUrl'
import { joinProjectPath } from '@/utils/paths'

type CreateKind = 'folder' | 'lor' | 'text' | 'resona'
type SortMode = 'name-asc' | 'name-desc' | 'modified-desc' | 'modified-asc' | 'size-desc' | 'type-asc'
type PreviewKind = 'image' | 'audio' | 'video' | 'mod'

const currentPath = ref('')
const entries = ref<DirEntry[]>([])
const selectedPath = ref('')
const query = ref('')
const isLoading = ref(false)
const error = ref('')
const viewMode = ref<'grid' | 'list'>('grid')
const sortMode = ref<SortMode>('name-asc')
const backStack = ref<string[]>([])
const forwardStack = ref<string[]>([])
const projectPath = ref('')
const contextMenu = ref<{ x: number; y: number } | null>(null)
const createKind = ref<CreateKind | null>(null)
const newName = ref('')
const createError = ref('')
const nameInput = ref<HTMLInputElement | null>(null)
const previewEntry = ref<DirEntry | null>(null)
const previewError = ref('')
const modPlayer = new ModPlayer()

const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.tga', '.dds'])
const audioExtensions = new Set(['.mp3', '.wav', '.ogg', '.oga', '.flac', '.m4a', '.aac', '.opus', '.weba'])
const videoExtensions = new Set(['.mp4', '.webm', '.m4v', '.mov', '.ogv'])
const modExtensions = new Set(['.mod', '.xm', '.s3m', '.it', '.mptm'])

const filteredEntries = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  return entries.value
    .filter(entry => !needle || entry.name.toLocaleLowerCase().includes(needle))
    .sort(compareEntries)
})

const previewKind = computed<PreviewKind | null>(() => previewEntry.value ? getPreviewKind(previewEntry.value) : null)
const previewUrl = computed(() => previewEntry.value ? getPreviewUrl(previewEntry.value) : '')

const breadcrumbs = computed(() => {
  const isPosixAbsolute = currentPath.value.startsWith('/') && !currentPath.value.startsWith('//')
  const parts = currentPath.value.split(/[/\\]/).filter(Boolean)
  return parts.map((name, index) => ({
    name,
    path: index === 0 && /^[A-Za-z]:$/.test(name)
      ? `${name}/`
      : joinProjectPath(isPosixAbsolute ? '/' : '', ...parts.slice(0, index + 1)),
  }))
})

const createTitle = computed(() => ({
  folder: '新建文件夹',
  lor: '新建场景脚本',
  text: '新建文本文件',
  resona: '新建 Resona 配置',
}[createKind.value ?? 'folder']))

const createPlaceholder = computed(() => ({
  folder: '例如：Characters',
  lor: '例如：Opening.lor',
  text: '例如：Notes.txt',
  resona: '例如：Manifest.resona',
}[createKind.value ?? 'folder']))

function normalizePath(path: string) {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

async function loadPath(path: string, remember = true) {
  const target = normalizePath(path)
  if (!target) return
  try {
    isLoading.value = true
    error.value = ''
    const result = await getEntries(target)
    if (remember && currentPath.value && currentPath.value !== result.currentPath) {
      backStack.value.push(currentPath.value)
      forwardStack.value = []
    }
    currentPath.value = result.currentPath
    entries.value = result.entries
    selectedPath.value = ''
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '无法读取此目录'
  } finally {
    isLoading.value = false
  }
}

async function initialize() {
  try {
    const project = await getCurrentProject()
    projectPath.value = project.data?.projectPath ?? ''
    const preferredPath = projectPath.value ? joinProjectPath(projectPath.value, 'Assets') : ''
    await loadPath(preferredPath || projectPath.value, false)
  } catch {
    error.value = '请先在编辑器中打开项目。'
  }
}

async function goBack() {
  const target = backStack.value.pop()
  if (!target) return
  forwardStack.value.push(currentPath.value)
  await loadPath(target, false)
}

async function goForward() {
  const target = forwardStack.value.pop()
  if (!target) return
  backStack.value.push(currentPath.value)
  await loadPath(target, false)
}

function activateEntry(entry: DirEntry) {
  selectedPath.value = entry.path
  if (entry.isDirectory) void loadPath(entry.path)
}

function selectEntry(entry: DirEntry) {
  selectedPath.value = entry.path
  if (getPreviewKind(entry)) openPreview(entry)
}

function compareEntries(left: DirEntry, right: DirEntry) {
  if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
  switch (sortMode.value) {
    case 'name-desc': return right.name.localeCompare(left.name, 'zh-CN')
    case 'modified-desc': return Date.parse(right.lastModified) - Date.parse(left.lastModified) || left.name.localeCompare(right.name, 'zh-CN')
    case 'modified-asc': return Date.parse(left.lastModified) - Date.parse(right.lastModified) || left.name.localeCompare(right.name, 'zh-CN')
    case 'size-desc': return right.size - left.size || left.name.localeCompare(right.name, 'zh-CN')
    case 'type-asc': return (left.extension || '').localeCompare(right.extension || '', 'zh-CN') || left.name.localeCompare(right.name, 'zh-CN')
    default: return left.name.localeCompare(right.name, 'zh-CN')
  }
}

function getPreviewKind(entry: DirEntry): PreviewKind | null {
  if (entry.isDirectory) return null
  const extension = entry.extension.toLocaleLowerCase()
  if (imageExtensions.has(extension)) return 'image'
  if (audioExtensions.has(extension)) return 'audio'
  if (videoExtensions.has(extension)) return 'video'
  if (modExtensions.has(extension)) return 'mod'
  return null
}

function getPreviewUrl(entry: DirEntry) {
  return resolveBackendUrl(`/api/FileBrowser/preview?path=${encodeURIComponent(entry.path)}`)
}

async function openPreview(entry: DirEntry) {
  const kind = getPreviewKind(entry)
  if (!kind) return
  previewError.value = ''
  previewEntry.value = entry
  if (kind === 'mod') {
    try {
      await modPlayer.play(getPreviewUrl(entry), 0.8, true)
    } catch (reason) {
      previewError.value = reason instanceof Error ? reason.message : 'MOD 渲染器无法加载此文件'
    }
  }
}

function closePreview() {
  modPlayer.stop()
  previewEntry.value = null
  previewError.value = ''
}

function openContextMenu(event: MouseEvent) {
  event.preventDefault()
  if (!currentPath.value) return
  contextMenu.value = { x: event.clientX, y: event.clientY }
}

function beginCreate(kind: CreateKind) {
  contextMenu.value = null
  createKind.value = kind
  createError.value = ''
  newName.value = kind === 'lor' ? 'NewScene.lor' : kind === 'text' ? 'NewText.txt' : kind === 'resona' ? 'NewConfig.resona' : 'New Folder'
  nextTick(() => nameInput.value?.select())
}

function closeCreate() {
  createKind.value = null
  createError.value = ''
}

async function createEntry() {
  const kind = createKind.value
  const name = newName.value.trim()
  if (!kind || !name) return
  try {
    createError.value = ''
    if (kind === 'lor') {
      if (!projectPath.value) throw new Error('请先在编辑器中打开项目')
      const sceneId = name.replace(/\.lor$/i, '').trim()
      if (!sceneId) throw new Error('请输入场景名称')
      await createScene(sceneId, projectPath.value)
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel('visunovia:scene-list-changed')
        channel.postMessage({ projectPath: projectPath.value })
        channel.close()
      }
      await loadPath(joinProjectPath(projectPath.value, 'Scripts', 'Main'))
      selectedPath.value = joinProjectPath(currentPath.value, sceneId + '.lor')
    } else {
      const fileName = kind === 'resona' && !/\.resona$/i.test(name) ? name + '.resona' : name
      const result = kind === 'folder'
        ? await createFolder(currentPath.value, name)
        : await createTextFile(currentPath.value, fileName)
      await loadPath(currentPath.value, false)
      selectedPath.value = result.path
    }
    closeCreate()
  } catch (reason) {
    createError.value = reason instanceof Error ? reason.message : '无法创建项目'
  }
}

function closeMenus() {
  contextMenu.value = null
}

function formatDate(value: string) {
  return value ? new Date(value).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' }) : ''
}

function formatSize(size: number) {
  if (!size) return '--'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = size
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit ? 1 : 0)} ${units[unit]}`
}

onMounted(() => {
  void initialize()
  window.addEventListener('click', closeMenus)
})

onUnmounted(() => window.removeEventListener('click', closeMenus))
onUnmounted(() => modPlayer.stop())
</script>

<template>
  <main class="browser" @contextmenu="openContextMenu">
    <header class="browser-toolbar">
      <div class="toolbar-group">
        <button class="icon-button" title="后退" :disabled="backStack.length === 0" @click.stop="goBack"><ChevronLeft :size="18" /></button>
        <button class="icon-button" title="前进" :disabled="forwardStack.length === 0" @click.stop="goForward"><ChevronRight :size="18" /></button>
        <span class="toolbar-divider"></span>
        <button class="tool-button" title="创建资源" :disabled="!currentPath" @click.stop="beginCreate('folder')"><Plus :size="16" /> 创建</button>
      </div>
      <label class="search-box"><Search :size="15" /><input v-model="query" type="search" placeholder="搜索 Assets" /></label>
      <div class="toolbar-group view-switch">
        <label class="sort-picker" title="排序模式"><span>排序</span><select v-model="sortMode"><option value="name-asc">名称 A-Z</option><option value="name-desc">名称 Z-A</option><option value="modified-desc">修改日期（新到旧）</option><option value="modified-asc">修改日期（旧到新）</option><option value="size-desc">大小（大到小）</option><option value="type-asc">类型</option></select></label>
        <button class="icon-button" :class="{ active: viewMode === 'grid' }" title="网格视图" @click.stop="viewMode = 'grid'"><Grid2X2 :size="17" /></button>
        <button class="icon-button" :class="{ active: viewMode === 'list' }" title="列表视图" @click.stop="viewMode = 'list'"><List :size="18" /></button>
      </div>
    </header>

    <nav class="breadcrumb-bar" aria-label="当前路径">
      <button class="root-crumb" @click.stop="projectPath && loadPath(joinProjectPath(projectPath, 'Assets'))">Assets</button>
      <template v-for="crumb in breadcrumbs" :key="crumb.path">
        <ChevronRight :size="14" class="crumb-chevron" />
        <button class="crumb" @click.stop="loadPath(crumb.path)">{{ crumb.name }}</button>
      </template>
    </nav>

    <section class="browser-body">
      <aside class="project-tree">
        <div class="tree-heading">PROJECT</div>
        <button class="tree-item" :class="{ active: normalizePath(currentPath) === normalizePath(joinProjectPath(projectPath, 'Assets')) }" @click.stop="projectPath && loadPath(joinProjectPath(projectPath, 'Assets'))"><Folder :size="16" /> Assets</button>
        <button v-if="projectPath" class="tree-item" :class="{ active: normalizePath(currentPath) === normalizePath(projectPath) }" @click.stop="loadPath(projectPath)"><Folder :size="16" /> 项目根目录</button>
      </aside>

      <section class="asset-pane">
        <div class="pane-heading"><span>{{ currentPath || '资源浏览器' }}</span><span>{{ filteredEntries.length }} 个项目</span></div>
        <div v-if="isLoading" class="state">正在读取资源...</div>
        <div v-else-if="error" class="state state-error">{{ error }}</div>
        <div v-else-if="filteredEntries.length === 0" class="state">此文件夹为空</div>
        <div v-else :class="['asset-list', `asset-list--${viewMode}`]">
          <button v-for="entry in filteredEntries" :key="entry.path" class="asset-item" :class="{ selected: selectedPath === entry.path }" @click.stop="selectEntry(entry)" @dblclick.stop="activateEntry(entry)">
            <Folder v-if="entry.isDirectory" class="asset-icon asset-icon-folder" :size="viewMode === 'grid' ? 48 : 20" fill="currentColor" />
            <FileCode2 v-else-if="entry.extension === '.lor' || entry.extension === '.resona'" class="asset-icon asset-icon-code" :size="viewMode === 'grid' ? 48 : 20" />
            <Volume2 v-else-if="getPreviewKind(entry) === 'audio' || getPreviewKind(entry) === 'mod'" class="asset-icon asset-icon-media" :size="viewMode === 'grid' ? 48 : 20" />
            <FileText v-else class="asset-icon" :size="viewMode === 'grid' ? 48 : 20" />
            <span class="asset-name">{{ entry.name }}</span>
            <template v-if="viewMode === 'list'"><span>{{ entry.isDirectory ? '文件夹' : entry.extension || '文件' }}</span><span>{{ formatDate(entry.lastModified) }}</span><span>{{ entry.isDirectory ? '' : formatSize(entry.size) }}</span></template>
          </button>
        </div>
      </section>
    </section>

    <footer class="browser-status"><span>{{ currentPath || '未选择目录' }}</span><span>{{ selectedPath ? selectedPath.split(/[/\\]/).pop() : '未选择资源' }}</span></footer>

    <div v-if="contextMenu" class="context-menu" :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }" @click.stop>
      <button @click="beginCreate('folder')"><FolderPlus :size="16" /> 新建文件夹</button>
      <button @click="beginCreate('lor')"><FileCode2 :size="16" /> 新建场景脚本</button>
      <button @click="beginCreate('text')"><FileText :size="16" /> 新建文本文件</button>
      <button @click="beginCreate('resona')"><MoreHorizontal :size="16" /> 新建 Resona 配置</button>
    </div>

    <div v-if="createKind" class="dialog-backdrop" @mousedown.self="closeCreate">
      <form class="create-dialog" @submit.prevent="createEntry">
        <h1>{{ createTitle }}</h1>
        <p v-if="createKind === 'lor'">场景将保存到项目的 Scripts/Main 目录。</p>
        <input ref="nameInput" v-model="newName" :placeholder="createPlaceholder" autofocus />
        <p v-if="createError" class="create-error">{{ createError }}</p>
        <div class="dialog-actions"><button type="button" @click="closeCreate">取消</button><button type="submit">创建</button></div>
      </form>
    </div>

    <div v-if="previewEntry" class="preview-backdrop" @mousedown.self="closePreview">
      <section class="media-preview-dialog" role="dialog" aria-modal="true" :aria-label="`${previewEntry.name} 预览`">
        <header class="media-preview-header"><div><span>资源预览</span><strong>{{ previewEntry.name }}</strong></div><button type="button" title="关闭预览" @click="closePreview"><X :size="19" /></button></header>
        <div class="media-preview-content">
          <img v-if="previewKind === 'image'" :src="previewUrl" :alt="previewEntry.name" @error="previewError = '图片无法渲染'" />
          <audio v-else-if="previewKind === 'audio'" :src="previewUrl" controls autoplay @error="previewError = '音频无法播放'" />
          <video v-else-if="previewKind === 'video'" :src="previewUrl" controls autoplay playsinline @error="previewError = '视频无法渲染'" />
          <div v-else class="mod-preview"><Volume2 :size="48" /><strong>MOD 模块音乐正在渲染</strong><span>{{ previewEntry.extension.toUpperCase().slice(1) }} · 使用 libopenmpt</span></div>
          <p v-if="previewError" class="preview-error">{{ previewError }}</p>
        </div>
        <footer><span>{{ previewKind === 'mod' ? '关闭预览将停止播放' : formatSize(previewEntry.size) }}</span><span>{{ formatDate(previewEntry.lastModified) }}</span></footer>
      </section>
    </div>
  </main>
</template>

<style scoped>
:global(body) { margin: 0; overflow: hidden; background: var(--vn-bg); }
.browser { --panel: var(--vn-surface); --edge: var(--vn-border); --text: var(--vn-text); --muted: var(--vn-text-muted); --blue: var(--vn-accent); height: 100vh; display: grid; grid-template-rows: 44px 36px minmax(0, 1fr) 25px; background: var(--vn-bg); color: var(--text); font: 13px "Segoe UI", "Microsoft YaHei", sans-serif; user-select: none; }
.browser-toolbar, .breadcrumb-bar, .browser-status { display: flex; align-items: center; border-bottom: 1px solid var(--edge); background: var(--panel); }
.browser-toolbar { justify-content: space-between; padding: 0 10px; }
.toolbar-group { display: flex; align-items: center; gap: 3px; }.toolbar-divider { width: 1px; height: 20px; margin: 0 5px; background: var(--edge); }
.icon-button, .tool-button, .crumb, .root-crumb, .tree-item, .asset-item, .context-menu button, .dialog-actions button { font: inherit; color: inherit; border: 0; background: transparent; cursor: pointer; }
.icon-button { width: 28px; height: 28px; display: grid; place-items: center; color: var(--vn-text-muted); }.icon-button:hover:not(:disabled), .icon-button.active { background: var(--vn-hover); color: var(--vn-text); }.icon-button:disabled { opacity: .35; cursor: default; }
.tool-button { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px; background: var(--vn-surface); }.tool-button:hover { background: var(--vn-hover-strong); }.tool-button:disabled { opacity: .4; }
.search-box { width: min(320px, 35vw); height: 28px; display: flex; align-items: center; gap: 7px; padding: 0 8px; background: var(--vn-control-bg); color: var(--muted); }.search-box:focus-within { box-shadow: inset 0 -2px 0 var(--blue); }.search-box input { min-width: 0; flex: 1; border: 0; outline: 0; color: var(--text); background: transparent; font: inherit; }
.sort-picker { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 6px; color: var(--muted); background: var(--vn-control-bg); }.sort-picker select { max-width: 132px; color: var(--text); border: 0; outline: 0; background: transparent; font: inherit; cursor: pointer; }.sort-picker select option { background: var(--vn-surface); }
.breadcrumb-bar { gap: 4px; padding: 0 13px; overflow: auto; white-space: nowrap; }.root-crumb { color: var(--vn-accent); }.crumb { color: var(--vn-text); }.crumb:hover, .root-crumb:hover { color: var(--vn-accent); text-decoration: underline; }.crumb-chevron { color: var(--vn-text-muted); flex: none; }
.browser-body { min-height: 0; display: grid; grid-template-columns: 190px minmax(0, 1fr); }.project-tree { padding: 12px 7px; border-right: 1px solid var(--edge); background: var(--vn-bg-elevated); }.tree-heading { padding: 0 8px 8px; font-size: 11px; color: var(--muted); }.tree-item { display: flex; align-items: center; gap: 7px; width: 100%; padding: 6px 8px; text-align: left; }.tree-item:hover { background: var(--vn-hover); }.tree-item.active { background: var(--vn-selection); color: var(--vn-text); }.tree-item svg { color: #e2b64d; }
.asset-pane { min-width: 0; min-height: 0; display: grid; grid-template-rows: 32px minmax(0, 1fr); }.pane-heading { display: flex; justify-content: space-between; align-items: center; padding: 0 14px; border-bottom: 1px solid var(--edge); color: var(--muted); font-size: 12px; }.pane-heading span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.asset-list { overflow: auto; }.asset-list--grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(108px, 1fr)); align-content: start; gap: 4px; padding: 10px; }.asset-item { min-width: 0; color: var(--vn-text); }.asset-list--grid .asset-item { height: 112px; display: grid; place-items: center; align-content: center; gap: 7px; padding: 8px; }.asset-item:hover { background: var(--vn-hover); }.asset-item.selected { background: var(--vn-selection); color: var(--vn-text); }.asset-icon { color: var(--vn-text-muted); }.asset-icon-folder { color: #e2b64d; }.asset-icon-code { color: var(--vn-accent); }.asset-name { min-width: 0; width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; }.asset-list--list .asset-item { width: 100%; min-height: 30px; display: grid; grid-template-columns: minmax(220px, 1.4fr) 130px 180px 90px; align-items: center; gap: 12px; padding: 0 14px; text-align: left; }.asset-list--list .asset-icon { grid-row: 1; }.asset-list--list .asset-name { grid-column: 1; padding-left: 28px; text-align: left; }.asset-list--list .asset-item > span:not(.asset-name) { color: var(--muted); }
.state { display: grid; place-items: center; color: var(--muted); }.state-error, .create-error { color: #f08a85; }.browser-status { justify-content: space-between; padding: 0 10px; border-top: 1px solid var(--edge); border-bottom: 0; color: var(--muted); font-size: 11px; }
.context-menu { position: fixed; z-index: 5; min-width: 210px; padding: 4px; background: var(--vn-surface); border: 1px solid var(--vn-border-strong); box-shadow: 0 8px 24px #0008; }.context-menu button { display: flex; width: 100%; align-items: center; gap: 9px; padding: 8px; text-align: left; }.context-menu button:hover { background: var(--vn-accent); color: var(--md-sys-color-on-primary); }
.dialog-backdrop, .preview-backdrop { position: fixed; inset: 0; z-index: 10; display: grid; place-items: center; background: #0009; }.create-dialog { width: min(400px, calc(100vw - 40px)); padding: 18px; background: var(--vn-surface); box-shadow: 0 16px 44px #0009; }.create-dialog h1 { margin: 0 0 15px; font-size: 15px; font-weight: 600; }.create-dialog input { width: 100%; box-sizing: border-box; padding: 8px 9px; border: 0; outline: 0; background: var(--vn-control-bg); color: var(--vn-text); font: inherit; box-shadow: inset 0 -1px 0 var(--vn-border); }.create-dialog input:focus { box-shadow: inset 0 -2px 0 var(--vn-accent); }.create-error { margin: 9px 0 0; }.dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }.dialog-actions button { padding: 7px 14px; background: var(--vn-control-bg); }.dialog-actions button[type="submit"] { background: var(--vn-accent); color: var(--md-sys-color-on-primary); }.dialog-actions button:hover { filter: brightness(1.12); }
.preview-backdrop { z-index: 20; }.media-preview-dialog { width: min(840px, calc(100vw - 48px)); max-height: calc(100vh - 48px); display: grid; grid-template-rows: auto minmax(0, 1fr) auto; background: var(--vn-surface); box-shadow: 0 24px 60px #000c; }.media-preview-header { display: flex; justify-content: space-between; align-items: center; min-height: 52px; padding: 0 14px 0 18px; background: var(--vn-surface); }.media-preview-header div { display: grid; gap: 2px; min-width: 0; }.media-preview-header span, .media-preview-dialog footer { color: var(--muted); font-size: 11px; }.media-preview-header strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }.media-preview-header button { display: grid; place-items: center; width: 30px; height: 30px; border: 0; color: var(--text); background: transparent; cursor: pointer; }.media-preview-header button:hover { color: white; background: #b64747; }.media-preview-content { min-height: 260px; display: grid; place-items: center; overflow: auto; padding: 18px; background: var(--vn-canvas-bg); }.media-preview-content img, .media-preview-content video { display: block; max-width: 100%; max-height: min(65vh, 620px); object-fit: contain; }.media-preview-content audio { width: min(520px, 100%); }.mod-preview { display: grid; place-items: center; gap: 12px; color: var(--vn-text); text-align: center; }.mod-preview svg { color: #e2b64d; }.mod-preview span { color: var(--muted); }.preview-error { position: absolute; bottom: 48px; padding: 8px 12px; color: #ffd3d1; background: #702f30; }.media-preview-dialog footer { display: flex; justify-content: space-between; padding: 8px 14px; background: var(--vn-surface); }
@media (max-width: 620px) { .browser-body { grid-template-columns: 145px minmax(0, 1fr); }.search-box { width: 150px; }.asset-list--list .asset-item { grid-template-columns: minmax(160px, 1fr) 90px; }.asset-list--list .asset-item > span:nth-last-child(-n + 2) { display: none; } }
</style>
