<template>
  <div class="app-layout" :class="{ 'focus-mode': focusMode, 'script-workspace': centerActiveView === 'script' }">
    <header class="app-header">
      <MenuBar />
    </header>

    <div class="app-toolbar">
      <Toolbar @show-files="showProjectFiles">
        <template #workspaces>
          <nav class="center-tabs" :aria-label="t('workspace.views', '编辑工作区')">
            <button
              type="button"
              class="dock-tab center-tab"
              :class="{ active: centerActiveView === 'graph' }"
              :aria-pressed="centerActiveView === 'graph'"
              :title="t('panels.graphHint', '节点图')"
              @click="activateCenterView('graph')"
            >
              <Workflow :size="15" aria-hidden="true" />
              <span class="dock-tab-label">{{ t('panels.graph', '蓝图') }}</span>
            </button>
            <button
              v-for="panel in centerDocked"
              :key="panel.id"
              type="button"
              class="dock-tab center-tab"
              :class="{ active: centerActiveView === panel.id }"
              :data-workspace="panel.id"
              :aria-pressed="centerActiveView === panel.id"
              :title="t(panel.titleKey, panel.titleFallback)"
              @click="handleTabClick(panel.id, 'center')"
              @pointerdown="beginTabDrag(panel.id, 'center', $event)"
              @contextmenu.prevent.stop="openTabContextMenu(panel.id, 'center', $event)"
            >
              <component :is="panel.id === 'script' ? FileText : Code2" :size="15" aria-hidden="true" />
              <span class="dock-tab-label">{{ t(panel.titleKey, panel.titleFallback) }}</span>
              <span
                class="dock-tab-float"
                role="presentation"
                title="在独立窗口中打开"
                @pointerdown.stop
                @click.stop="floatPanel(panel.id)"
              ><ExternalLink :size="12" aria-hidden="true" /></span>
            </button>
          </nav>
        </template>
        <template #view-actions>
          <button
            type="button"
            class="workspace-focus"
            :aria-pressed="focusMode"
            :aria-label="focusMode ? t('workspace.restore', '恢复停靠栏') : t('workspace.focus', '专注工作区')"
            :title="focusMode ? t('workspace.restore', '恢复停靠栏') : t('workspace.focus', '专注工作区')"
            @click="toggleWorkspaceFocus"
          >
            <component :is="focusMode ? Minimize2 : Maximize2" :size="17" aria-hidden="true" />
          </button>
        </template>
      </Toolbar>
    </div>

    <div
      class="app-dock-area"
      :style="{
        '--dock-left-width': `${dockLayout.left.size}px`,
        '--dock-right-width': `${dockLayout.right.visible ? dockLayout.right.size : 0}px`,
      }"
    >
      <aside v-show="hierarchyVisible" class="dock-pane dock-left" :aria-label="t('panels.hierarchy', '层级')">
        <div class="dock-tabbar">
          <button
            v-for="panel in leftDocked"
            :key="panel.id"
            type="button"
            class="dock-tab"
            :class="{ active: dockLayout.left.activeTab === panel.id }"
            title="拖动标签可拖出为独立窗口；右键更多操作"
            @click="handleTabClick(panel.id, 'left')"
            @pointerdown="beginTabDrag(panel.id, 'left', $event)"
            @contextmenu.prevent.stop="openTabContextMenu(panel.id, 'left', $event)"
          >
            <ListTree :size="15" aria-hidden="true" />
            <span class="dock-tab-label">{{ t(panel.titleKey, panel.titleFallback) }}</span>
            <span
              class="dock-tab-float"
              role="presentation"
              title="在独立窗口中打开"
              @pointerdown.stop
              @click.stop="floatPanel(panel.id)"
            ><ExternalLink :size="12" aria-hidden="true" /></span>
          </button>
          <button type="button" class="dock-collapse-btn" title="折叠面板" @click="uiStore.toggleDockPane('left')">
            <PanelLeftClose :size="15" aria-hidden="true" />
          </button>
        </div>
        <div class="dock-body">
          <template v-for="panel in leftDocked" :key="panel.id">
            <div v-show="dockLayout.left.activeTab === panel.id" class="dock-panel-host">
              <component :is="panel.component" />
            </div>
          </template>
        </div>
      </aside>

      <div
        v-show="hierarchyVisible"
        class="dock-splitter dock-splitter-vertical"
        @pointerdown="beginDockResize('left', $event)"
      ></div>

      <main class="app-editor" @click="closeProjectPanel">
        <div class="center-body">
          <!-- 节点图保持挂载：切走再切回不该重建 Baklava 实例 -->
          <BaklavaEditor v-show="centerActiveView === 'graph'" />
          <div
            v-for="panel in centerDocked"
            v-show="centerActiveView === panel.id"
            :key="panel.id"
            class="dock-panel-host center-panel-host"
          >
            <component :is="panel.component" />
          </div>
        </div>
      </main>

      <div
        v-show="dockLayout.right.visible && rightDocked.length > 0"
        class="dock-splitter dock-splitter-vertical"
        @pointerdown="beginDockResize('right', $event)"
      ></div>

      <!-- 右停靠栏 -->
      <aside v-show="dockLayout.right.visible && rightDocked.length > 0" class="dock-pane dock-right">
        <div class="dock-tabbar">
          <button
            v-for="panel in rightDocked"
            :key="panel.id"
            type="button"
            class="dock-tab"
            :class="{ active: dockLayout.right.activeTab === panel.id }"
            title="拖动标签可拖出为独立窗口；右键更多操作"
            @click="handleTabClick(panel.id, 'right')"
            @pointerdown="beginTabDrag(panel.id, 'right', $event)"
            @contextmenu.prevent.stop="openTabContextMenu(panel.id, 'right', $event)"
          >
            <SlidersHorizontal :size="15" aria-hidden="true" />
            <span class="dock-tab-label">{{ t(panel.titleKey, panel.titleFallback) }}</span>
            <span
              class="dock-tab-float"
              role="presentation"
              title="在独立窗口中打开"
              @pointerdown.stop
              @click.stop="floatPanel(panel.id)"
            ><ExternalLink :size="12" aria-hidden="true" /></span>
          </button>
          <button type="button" class="dock-collapse-btn" title="折叠面板" @click="uiStore.toggleDockPane('right')">
            <PanelRightClose :size="15" aria-hidden="true" />
          </button>
        </div>
        <div class="dock-body">
          <template v-for="panel in rightDocked" :key="panel.id">
            <div v-show="dockLayout.right.activeTab === panel.id" class="dock-panel-host">
              <component :is="panel.component" />
            </div>
          </template>
        </div>
      </aside>
    </div>

    <!-- 折叠后的左/右栏唤出把手 -->
    <button
      v-if="!dockLayout.left.visible"
      class="dock-restore-handle dock-restore-left"
      title="展开层级面板"
      @click="uiStore.toggleDockPane('left')"
    ><PanelLeftOpen :size="15" aria-hidden="true" /></button>
    <button
      v-if="!dockLayout.right.visible"
      class="dock-restore-handle dock-restore-right"
      title="展开检查器面板"
      @click="uiStore.toggleDockPane('right')"
    ><PanelRightOpen :size="15" aria-hidden="true" /></button>

    <!-- 底部停靠栏：项目资源 / 控制台 -->
    <section
      v-show="bottomDocked.length > 0"
      class="dock-bottom"
      :class="{ expanded: dockLayout.bottom.visible }"
      :style="{ '--dock-bottom-height': `${dockLayout.bottom.size}px` }"
    >
      <div
        class="dock-bottom-handle"
        title="拖拽调整高度；双击折叠/展开"
        @pointerdown="beginDockResize('bottom', $event)"
        @dblclick="uiStore.toggleDockPane('bottom')"
      >
        <div class="dock-bottom-tabs">
          <button
            v-for="panel in bottomDocked"
            :key="panel.id"
            type="button"
            class="dock-tab"
            :class="{ active: dockLayout.bottom.activeTab === panel.id }"
            :aria-pressed="dockLayout.bottom.visible && dockLayout.bottom.activeTab === panel.id"
            title="拖动标签可拖出为独立窗口；右键更多操作"
            @click.stop="handleTabClick(panel.id, 'bottom')"
            @pointerdown.stop="beginTabDrag(panel.id, 'bottom', $event)"
            @contextmenu.prevent.stop="openTabContextMenu(panel.id, 'bottom', $event)"
          >
            <component :is="bottomTabIcons[panel.id] || FileText" :size="15" aria-hidden="true" />
            <span class="dock-tab-label">{{ t(panel.titleKey, panel.titleFallback) }}</span>
            <span
              class="dock-tab-float"
              role="presentation"
              title="在独立窗口中打开"
              @pointerdown.stop
              @click.stop="floatPanel(panel.id)"
            ><ExternalLink :size="12" aria-hidden="true" /></span>
          </button>
        </div>
        <button
          type="button"
          class="dock-bottom-toggle"
          :title="dockLayout.bottom.visible ? '折叠下方停靠栏' : '展开下方停靠栏'"
          :aria-expanded="dockLayout.bottom.visible"
          @pointerdown.stop
          @click="uiStore.toggleDockPane('bottom')"
          @dblclick.stop
        >
          <component :is="dockLayout.bottom.visible ? PanelBottomClose : PanelBottomOpen" :size="15" aria-hidden="true" />
        </button>
      </div>
      <div v-show="dockLayout.bottom.visible" class="dock-bottom-body">
        <template v-for="panel in bottomDocked" :key="panel.id">
          <div v-show="dockLayout.bottom.activeTab === panel.id" class="dock-panel-host">
            <component :is="panel.component" />
          </div>
        </template>
      </div>
    </section>

    <!-- 标签拖出手势的跟随提示 -->
    <div
      v-if="tabDragGhost.visible"
      class="dock-drag-ghost"
      :style="{ left: `${tabDragGhost.x + 14}px`, top: `${tabDragGhost.y + 14}px` }"
    >
      松开以分离为窗口
    </div>

    <!-- 停靠标签右键菜单 -->
    <div
      v-if="tabContextMenu.visible"
      class="dock-context-menu"
      :style="{ left: `${tabContextMenu.x}px`, top: `${tabContextMenu.y}px` }"
      @pointerdown.stop
      @contextmenu.prevent
    >
      <button type="button" class="dock-context-item" @click="floatFromContextMenu">
        <ExternalLink :size="15" aria-hidden="true" />
        在独立窗口中打开
      </button>
      <button
        v-if="tabContextMenu.pane !== 'center'"
        type="button"
        class="dock-context-item"
        @click="togglePaneFromContextMenu"
      >
        <component :is="dockLayout[tabContextMenu.pane].visible ? ChevronDown : ChevronUp" :size="15" aria-hidden="true" />
        {{ dockLayout[tabContextMenu.pane].visible ? '折叠此栏' : '展开此栏' }}
      </button>
    </div>

    <div v-if="panelWindowError" class="panel-window-error" role="alert">
      <span>{{ panelWindowError }}</span>
      <button type="button" :aria-label="t('common.close', '关闭')" @click="clearPanelWindowError"><X :size="15" aria-hidden="true" /></button>
    </div>

    <footer class="app-footer">
      <StatusBar />
    </footer>

    <div
      v-if="isSceneLoading || nodeGraphStore.isLoadingScene || nodeGraphStore.isWritingActiveSceneDocument"
      class="scene-loading-overlay" role="status" aria-live="polite"
      :aria-label="nodeGraphStore.isWritingActiveSceneDocument ? t('script.sceneWriting', '正在保存场景…') : '正在载入场景'"
    >
      <span class="scene-loading-spinner" aria-hidden="true"></span>
      <span>{{ nodeGraphStore.isWritingActiveSceneDocument ? t('script.sceneWriting', '正在保存场景…') : '正在载入场景...' }}</span>
    </div>

    <div v-if="projectOpenError" class="project-open-error" role="alert">
      <span>{{ projectOpenError }}</span>
      <button type="button" :aria-label="t('common.close', '关闭')" @click="projectOpenError = ''"><X :size="15" aria-hidden="true" /></button>
    </div>

    <div v-if="externalSceneChange" class="external-change-overlay" role="alertdialog" aria-modal="true" aria-labelledby="external-change-title">
      <section class="external-change-dialog">
        <h2 id="external-change-title">检测到场景文件已在外部修改</h2>
        <p>当前场景“{{ externalSceneChange.sceneId }}”的磁盘版本已变化。请选择要保留的版本。</p>
        <div class="external-change-actions">
          <button type="button" class="external-change-load" @click="loadExternalSceneVersion">
            <strong>加载本地修改后的版本</strong>
            <span>丢弃当前编辑器中的未保存内容，并加载磁盘上的新版本。</span>
          </button>
          <button type="button" class="external-change-keep" @click="writeCurrentSceneVersion">
            <strong>保留当前编辑器版本</strong>
            <span>将当前编辑器中的版本保存回文件，覆盖磁盘上的外部修改。</span>
          </button>
        </div>
      </section>
    </div>

    <!-- 新建项目模态框 -->
    <NewProjectModal />

    <!-- 项目首选项模态框 -->
    <ProjectPreferencesModal />

    <!-- 角色管理器 -->
    <CharacterManagerModal />

    <!-- 表情管理器 -->
    <ExpressionManagerModal />

    <!-- 场景管理器 -->
    <SceneManagerModal />

    <!-- 场景另存为对话框 -->
    <SceneSaveAsModal />

    <!-- A-2/A-3：项目检查（结构问题 + 变量清单） -->
    <ProjectCheckModal />

    <!-- 剧本本地化工作表（台词/选项 → 文本键 → Locales/*.po） -->
    <LocalizationModal />

    <!-- 插件管理器 -->
    <PluginManagerModal />

    <!-- Lor/LRC 导入器 -->
    <LorImportDialog
      :visible="uiStore.showLorImportDialog"
      @close="uiStore.closeLorImportDialog()"
      @imported="handleLorImported"
    />

    <!-- 项目预览 -->
    <PreviewPopup
      :visible="uiStore.showPreviewPopup"
      :reload-token="uiStore.previewReloadToken"
      @close="uiStore.closePreviewPopup()"
    />

    <!-- 节点详情弹窗（双击节点深度编辑；检查器常驻右栏） -->
    <NodeDetailsModal
      v-if="uiStore.showNodeDetailsModal"
      @close="uiStore.closeNodeDetailsModal()"
    />

  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick, reactive } from 'vue'
import {
  ChevronDown,
  ChevronUp,
  Code2,
  ExternalLink,
  FileText,
  FolderTree,
  ListTree,
  Maximize2,
  Minimize2,
  PanelBottomClose,
  PanelBottomOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  SlidersHorizontal,
  Terminal,
  Workflow,
  X,
} from 'lucide-vue-next'
import { useLocalization } from '@/composables/useLocalization'
import { settingsApi } from '@/api'
import { editorPreferences, normalizePreferences, readLocalPreferences } from '@/utils/editorPreferences'
import { useUIStore } from '@/stores/useUIStore'
import { useEditorStore } from '@/stores/useEditorStore'
import { useShortcuts } from '@/composables/useShortcuts'
import { useProjectImport } from '@/composables/useProjectImport'
import { useLorImport } from '@/composables/useLorImport'
import { useNodeOperations } from '@/composables/useNodeOperations'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { getPanelsForDock, getPanelDefinition, type DockLocation } from '@/config/panelRegistry'
import { usePanelWindows, PANEL_CHANNEL_NAME } from '@/composables/usePanelWindows'
import { usePanelWindowHost } from '@/composables/usePanelWindowSync'
import { useLocalizationStore } from '@/stores/useLocalizationStore'
import { useTheme, type ThemeMode } from '@/composables/useTheme'
import { applyExternalThemeSync } from '@/theme'
import MenuBar from './MenuBar.vue'
import Toolbar from './Toolbar.vue'
import StatusBar from './StatusBar.vue'
import BaklavaEditor from '@/components/BaklavaEditor.vue'
import NewProjectModal from '@/components/NewProjectModal.vue'
import ProjectPreferencesModal from '@/components/ProjectPreferencesModal.vue'
import CharacterManagerModal from '@/components/CharacterManagerModal.vue'
import ExpressionManagerModal from '@/components/ExpressionManagerModal.vue'
import SceneManagerModal from '@/components/SceneManagerModal.vue'
import SceneSaveAsModal from '@/components/SceneSaveAsModal.vue'
import ProjectCheckModal from '@/components/ProjectCheckModal.vue'
import LocalizationModal from '@/components/LocalizationModal.vue'
import PluginManagerModal from '@/components/PluginManagerModal.vue'
import LorImportDialog from '@/components/LorImportDialog.vue'
import PreviewPopup from '@/components/PreviewPopup.vue'
import NodeDetailsModal from '@/components/NodeDetailsModal.vue'
import { getCurrentProject, getProjectFileContent } from '@/api/projectApi'

const { t } = useLocalization()
const uiStore = useUIStore()
const editorStore = useEditorStore()
const nodeGraphStore = useNodeGraphStore()
const localizationStore = useLocalizationStore()
const { setTheme } = useTheme()
const projectImport = useProjectImport()
const lorImport = useLorImport()
const { loadSceneGraph, saveSceneGraph, newGraph } = useNodeOperations()

// ===== Unity/Godot 式停靠布局 =====
const {
  lastError: panelWindowError,
  floatPanel,
  handleDockBack,
  handleFloatingClosed,
} = usePanelWindows()
// 主窗口作为同步 host：独立窗口里的层级/检查器仍然跟随当前场景与选择
usePanelWindowHost()

const dockLayout = uiStore.dockLayout
const leftPanels = getPanelsForDock('left')
const rightPanels = getPanelsForDock('right')
const bottomPanels = getPanelsForDock('bottom')
const centerPanels = getPanelsForDock('center')
const bottomTabIcons: Record<string, typeof FileText> = { project: FolderTree, console: Terminal }

/** 面板是否已拖出为独立窗口（停靠槽内跳过渲染） */
function isPanelFloating(panelId: string) {
  return uiStore.isPanelFloating(panelId)
}
function dockedPanels(panels: typeof leftPanels) {
  return panels.filter((panel) => !isPanelFloating(panel.id))
}
const leftDocked = computed(() => dockedPanels(leftPanels))
const rightDocked = computed(() => dockedPanels(rightPanels))
const bottomDocked = computed(() => dockedPanels(bottomPanels))
const centerDocked = computed(() => dockedPanels(centerPanels))
const hierarchyVisible = computed(() => dockLayout.left.visible && leftDocked.value.length > 0)
const focusMode = ref(false)

function toggleWorkspaceFocus() {
  focusMode.value = !focusMode.value
  void nextTick(() => window.dispatchEvent(new Event('resize')))
}

function showProjectFiles() {
  if (isPanelFloating('project')) {
    void floatPanel('project')
    return
  }
  if (focusMode.value) toggleWorkspaceFocus()
  uiStore.updateDockPane('bottom', { visible: true, activeTab: 'project' })
}

/** 中央文档区当前视图：'graph' = 节点图，其余是 center 面板 id */
const centerActiveView = computed(() => {
  const active = dockLayout.center.activeTab
  if (!active || active === 'graph') return 'graph'
  return centerDocked.value.some((panel) => panel.id === active) ? active : 'graph'
})

function activateCenterView(viewId: string) {
  uiStore.openCenterView(viewId)
  if (viewId === 'graph') {
    // 节点图被 v-show 藏起来时尺寸变化收不到，回来补一次布局
    void nextTick(() => window.dispatchEvent(new Event('resize')))
  }
}

/** 标签点击：拖出手势结束后的那一次 click 要忽略，否则会切换标签 */
let suppressTabClickUntil = 0

function handleTabClick(panelId: string, pane: DockLocation) {
  if (performance.now() < suppressTabClickUntil) return
  if (pane === 'center') {
    uiStore.openCenterView(panelId)
    return
  }
  uiStore.setDockTab(pane, panelId)
  if (!uiStore.dockLayout[pane].visible) uiStore.toggleDockPane(pane)
}

/** 标签拖出手势：拖动超过阈值松手 → 在释放位置创建独立面板窗口 */
const PANEL_TEAROFF_THRESHOLD = 110
const tabDragGhost = reactive({ visible: false, x: 0, y: 0 })
let tabDragState: { panelId: string; pane: DockLocation; startX: number; startY: number; active: boolean } | null = null

function beginTabDrag(panelId: string, pane: DockLocation, event: PointerEvent) {
  if (!window.visunoviaDesktop?.openPanelWindow) return // Web 模式使用标签悬停按钮/右键菜单
  if (event.button !== 0) return
  tabDragState = { panelId, pane, startX: event.clientX, startY: event.clientY, active: false }
  window.addEventListener('pointermove', onTabDragMove)
  window.addEventListener('pointerup', onTabDragUp)
  window.addEventListener('pointercancel', cancelTabDrag)
  window.addEventListener('keydown', onTabDragKeyDown)
}

function onTabDragMove(event: PointerEvent) {
  if (!tabDragState) return
  const dx = event.clientX - tabDragState.startX
  const dy = event.clientY - tabDragState.startY
  if (!tabDragState.active && Math.hypot(dx, dy) > PANEL_TEAROFF_THRESHOLD) {
    tabDragState.active = true
    tabDragGhost.visible = true
    document.body.style.cursor = 'grabbing'
    document.body.style.userSelect = 'none'
  }
  if (tabDragState.active) {
    tabDragGhost.x = event.clientX
    tabDragGhost.y = event.clientY
  }
}

function resetTabDragVisuals() {
  tabDragGhost.visible = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  window.removeEventListener('pointermove', onTabDragMove)
  window.removeEventListener('pointerup', onTabDragUp)
  window.removeEventListener('pointercancel', cancelTabDrag)
  window.removeEventListener('keydown', onTabDragKeyDown)
}

function cancelTabDrag() {
  tabDragState = null
  resetTabDragVisuals()
}

function onTabDragKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape') cancelTabDrag()
}

function onTabDragUp(event: PointerEvent) {
  const state = tabDragState
  tabDragState = null
  resetTabDragVisuals()
  if (!state?.active) return

  // 拖拽结束会补发一次 click：抑制它，避免刚拖出的面板又被切回停靠标签
  suppressTabClickUntil = performance.now() + 300
  void floatPanel(state.panelId, {
    screenX: event.screenX - 160,
    screenY: event.screenY - 14,
  })
}

/** 标签右键菜单：让「拖出」不只依赖指针手势，鼠标/触控板也能发现 */
const tabContextMenu = reactive({
  visible: false,
  x: 0,
  y: 0,
  panelId: '',
  pane: 'left' as DockLocation,
})

function closeTabContextMenu() {
  tabContextMenu.visible = false
  window.removeEventListener('keydown', onTabContextKeyDown)
}

function onTabContextKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape') closeTabContextMenu()
}

function openTabContextMenu(panelId: string, pane: DockLocation, event: MouseEvent) {
  const menuWidth = 220
  const menuHeight = 88
  tabContextMenu.visible = true
  tabContextMenu.panelId = panelId
  tabContextMenu.pane = pane
  tabContextMenu.x = Math.max(4, Math.min(event.clientX, window.innerWidth - menuWidth))
  tabContextMenu.y = Math.max(4, Math.min(event.clientY, window.innerHeight - menuHeight))
  window.addEventListener('keydown', onTabContextKeyDown)
  window.addEventListener('pointerdown', closeTabContextMenu, { once: true })
}

function floatFromContextMenu() {
  const panelId = tabContextMenu.panelId
  closeTabContextMenu()
  if (panelId) void floatPanel(panelId)
}

function togglePaneFromContextMenu() {
  const pane = tabContextMenu.pane
  closeTabContextMenu()
  uiStore.toggleDockPane(pane)
}

function clearPanelWindowError() {
  panelWindowError.value = ''
}

let unbindPanelDockBack: (() => void) | undefined
let unbindPanelFloatingClosed: (() => void) | undefined

let panelChannel: BroadcastChannel | null = null

onMounted(() => {
  unbindPanelDockBack = window.visunoviaDesktop?.onPanelDockBack?.((panelId) => handleDockBack(panelId)) ?? undefined
  // 用户点面板窗口的 X：面板回到停靠槽，而不是永久消失
  unbindPanelFloatingClosed = window.visunoviaDesktop?.onPanelFloatingClosed?.((panelId) => handleFloatingClosed(panelId)) ?? undefined
  // Web 停靠回退与独立项目窗口的导航请求
  panelChannel = new BroadcastChannel(PANEL_CHANNEL_NAME)
  panelChannel.addEventListener('message', (event: MessageEvent) => {
    const message = event.data
    if (message?.type === 'dock-back' && message.panelId) handleDockBack(String(message.panelId))
    if (!uiStore.isPanelFloating('project')) return
    if (message?.type === 'project-open-scene' && typeof message.sceneId === 'string' && /^[^\\/]+$/.test(message.sceneId)) {
      void openSceneFromFloatingProject(message.sceneId)
    } else if (message?.type === 'project-open-settings') {
      uiStore.openProjectPreferences()
    }
  })
})

async function openSceneFromFloatingProject(sceneId: string) {
  uiStore.openCenterView('graph')
  if (nodeGraphStore.currentSceneId === sceneId) return
  if (!await editorStore.prepareSceneSwitch()) {
    if (editorStore.error) projectOpenError.value = editorStore.error
    return
  }
  uiStore.openFileByPath(sceneId)
}

type ResizableDock = Exclude<DockLocation, 'center'>
const DOCK_SIZE_LIMITS: Record<ResizableDock, { min: number; max: number }> = {
  left: { min: 150, max: 560 },
  right: { min: 150, max: 640 },
  bottom: { min: 120, max: 720 },
}

let dockResizeState: {
  pane: ResizableDock
  startCoord: number
  startSize: number
} | null = null

function beginDockResize(pane: ResizableDock, event: PointerEvent) {
  if (event.button !== 0) return
  event.preventDefault()
  const vertical = pane === 'bottom'
  dockResizeState = { pane, startCoord: vertical ? event.clientY : event.clientX, startSize: uiStore.dockLayout[pane].size }
  window.addEventListener('pointermove', onDockResizeMove)
  window.addEventListener('pointerup', endDockResize)
  window.addEventListener('pointercancel', endDockResize)
  document.body.style.cursor = vertical ? 'row-resize' : 'col-resize'
  document.body.style.userSelect = 'none'
}

function onDockResizeMove(event: PointerEvent) {
  if (!dockResizeState) return
  const { pane, startCoord, startSize } = dockResizeState
  const limits = DOCK_SIZE_LIMITS[pane]
  const coordinate = pane === 'bottom' ? event.clientY : event.clientX
  if (coordinate === startCoord && !uiStore.dockLayout[pane].visible) return
  const next = startSize + (pane === 'left' ? coordinate - startCoord : startCoord - coordinate)
  const size = Math.min(limits.max, Math.max(limits.min, Math.round(next)))
  uiStore.updateDockPane(pane, { visible: true, size })
}

function endDockResize() {
  dockResizeState = null
  window.removeEventListener('pointermove', onDockResizeMove)
  window.removeEventListener('pointerup', endDockResize)
  window.removeEventListener('pointercancel', endDockResize)
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
}

onUnmounted(() => {
  endDockResize()
  cancelTabDrag()
  closeTabContextMenu()
  unbindPanelDockBack?.()
  unbindPanelFloatingClosed?.()
  panelChannel?.close()
  panelChannel = null
})
const editorReady = ref(false)
const isSceneLoading = ref(true)
let sceneLoadToken = 0
const externalSceneChange = ref<{ sceneId: string; signature: string } | null>(null)
const sceneSignatures = new Map<string, string>()
let checkingExternalScene = false
let externalChangePollTimer: number | null = null

type SavedEditorSettings = {
  language?: string
  theme?: ThemeMode
  autoSave?: boolean
  autoSaveInterval?: number
  [key: string]: unknown
}

function applyPreferences(settings: Record<string, unknown>) {
  const next = normalizePreferences(settings)
  editorPreferences.value = next
  nodeGraphStore.setAutoSave(next.autoSave, next.autoSaveInterval * 1000)
}

async function restorePreferences() {
  // A save from a preferences window takes precedence over a slower startup read.
  const previous = editorPreferences.value
  const local = readLocalPreferences()
  let saved: Record<string, unknown> | undefined
  try {
    saved = (await settingsApi.get()).data?.data?.settings
  } catch {
    // The backend monitor reports connection failures. Use the local cache offline.
  }
  if (previous === editorPreferences.value) applyPreferences(saved ?? local)
}

function handleSettingsSaved(event: MessageEvent) {
  if (event.origin !== window.location.origin) return
  if (event.data?.type !== 'visunovia:settings-saved') return
  const settings = event.data.settings as SavedEditorSettings | undefined
  if (!settings || typeof settings !== 'object') return

  if (settings.editorThemePack || settings.stageThemePack || settings.customThemePacks) {
    applyExternalThemeSync({
      editorThemePack: typeof settings.editorThemePack === 'string' ? settings.editorThemePack : undefined,
      stageThemePack: typeof settings.stageThemePack === 'string' ? settings.stageThemePack : undefined,
      customThemePacks: Array.isArray(settings.customThemePacks) ? (settings.customThemePacks as any) : undefined,
    })
  }
  if (settings.theme) {
    void setTheme({ theme: settings.theme }, false)
  }
  if (settings.language && localizationStore.currentLanguage !== settings.language) {
    void localizationStore.setLanguage(settings.language)
  }

  applyPreferences({ ...editorPreferences.value, ...settings })
  window.dispatchEvent(new CustomEvent('visunovia:settings-changed', { detail: settings }))
}

// Track whether a project is currently open
const hasOpenProject = ref(false)
const projectOpenError = ref('')

useShortcuts()

/**
 * Check if a project is currently open.
 * Returns true if a project was opened, false otherwise.
 */
async function checkHasOpenProject(): Promise<boolean> {
  try {
    const result = await getCurrentProject()
    return result.data !== null && result.data !== undefined
  } catch {
    return false
  }
}

function waitForAnimationFrame(): Promise<void> {
  return new Promise(resolve => window.requestAnimationFrame(() => resolve()))
}

async function waitForSceneRender(): Promise<void> {
  await nextTick()
  await waitForAnimationFrame()
  await waitForAnimationFrame()
}

async function withSceneLoading(loadScene: () => Promise<void>): Promise<void> {
  const token = ++sceneLoadToken
  isSceneLoading.value = true
  try {
    await loadScene()
    await waitForSceneRender()
  } finally {
    if (token === sceneLoadToken) isSceneLoading.value = false
  }
}

function sceneSignature(graph: unknown) {
  return JSON.stringify(graph)
}

async function rememberSceneSignature(sceneId: string) {
  const response = await (await import('@/api')).sceneGraphApi.get(sceneId)
  const graph = response.data?.data || response.data
  if (graph) sceneSignatures.set(sceneId, sceneSignature(graph))
}

async function checkForExternalSceneChange() {
  const sceneId = nodeGraphStore.currentSceneId
  if (!sceneId || externalSceneChange.value || checkingExternalScene || nodeGraphStore.isWritingActiveSceneDocument) return
  checkingExternalScene = true
  try {
    const response = await (await import('@/api')).sceneGraphApi.get(sceneId)
    if (nodeGraphStore.currentSceneId !== sceneId || nodeGraphStore.isWritingActiveSceneDocument) return
    const graph = response.data?.data || response.data
    if (!graph) return
    const signature = sceneSignature(graph)
    const previousSignature = sceneSignatures.get(sceneId)
    if (previousSignature && previousSignature !== signature) {
      externalSceneChange.value = { sceneId, signature }
    } else if (!previousSignature) {
      sceneSignatures.set(sceneId, signature)
    }
  } finally {
    checkingExternalScene = false
  }
}

async function loadExternalSceneVersion() {
  const change = externalSceneChange.value
  if (!change) return
  await withSceneLoading(async () => {
    const loaded = await loadSceneGraph(change.sceneId)
    if (!loaded) throw new Error('无法加载磁盘上的场景版本')
    sceneSignatures.set(change.sceneId, change.signature)
  })
  externalSceneChange.value = null
}

async function writeCurrentSceneVersion() {
  const change = externalSceneChange.value
  if (!change) return
  await withSceneLoading(async () => {
    const saved = await saveSceneGraph(change.sceneId)
    if (!saved) throw new Error('无法将当前编辑器版本写回文件')
    await rememberSceneSignature(change.sceneId)
  })
  externalSceneChange.value = null
}

onMounted(async () => {
  window.addEventListener('message', handleSettingsSaved)
  void restorePreferences()
  const handleSceneSaved = (event: Event) => {
    const sceneId = (event as CustomEvent<{ sceneId?: string }>).detail?.sceneId
    if (sceneId) void rememberSceneSignature(sceneId)
  }
  window.addEventListener('visunovia:scene-saved', handleSceneSaved)
  ;(window as any).__handleSceneSaved = handleSceneSaved
  const unsubscribeMcpSceneUpdated = window.visunoviaDesktop?.onMcpSceneUpdated(async (sceneId) => {
    if (sceneId !== nodeGraphStore.currentSceneId) return
    await checkForExternalSceneChange()
  })
  ;(window as any).__unsubscribeMcpSceneUpdated = unsubscribeMcpSceneUpdated
  window.addEventListener('focus', checkForExternalSceneChange)
  // Web 开发模式没有 IPC 推送，用低频轮询兜底检测 MCP/外部对当前场景的修改
  externalChangePollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') void checkForExternalSceneChange()
  }, 10_000)
  // Wait for editor to be ready, then check for project
  const checkEditorReady = async () => {
    if ((window as any).__editor) {
      editorReady.value = true

      // First try to import from URL
      let imported = false
      await withSceneLoading(async () => {
        imported = await importProjectIfNeeded()
      })

      if (!imported) {
        hasOpenProject.value = false
      } else {
        hasOpenProject.value = true
        uiStore.refreshProjectTree()
        if (nodeGraphStore.currentSceneId) await rememberSceneSignature(nodeGraphStore.currentSceneId)
      }

    } else {
      setTimeout(checkEditorReady, 100)
    }
  }
  checkEditorReady()
})

// 监听 openingFilePath，当创建项目后自动打开 start.lor
watch(
  () => uiStore.openingFilePath,
  async (filePath) => {
    if (filePath) {
      try {
        await withSceneLoading(async () => {
          await nextTick()
          const normalizedPath = filePath.replace(/\\/g, '/')
          let loaded = false
          if (normalizedPath.toLowerCase().endsWith('.lor')) {
            const sceneId = normalizedPath.split('/').pop()?.replace(/\.lor$/i, '') || 'untitled'
            const fileContent = await getProjectFileContent(filePath)
            loaded = await lorImport.importFromContent(fileContent.content, sceneId, { validate: false })
          } else {
            loaded = await loadSceneGraph(filePath)
          }
          if (!loaded) {
            throw new Error(lorImport.importError.value || '场景加载失败，请检查后端控制台中的详细错误。')
          }
          hasOpenProject.value = true
          uiStore.refreshProjectTree()
          if (nodeGraphStore.currentSceneId) await rememberSceneSignature(nodeGraphStore.currentSceneId)
          uiStore.closeWelcomeModal()
          projectOpenError.value = ''
        })
      } catch (error) {
        projectOpenError.value = error instanceof Error ? error.message : '场景加载失败'
      } finally {
        uiStore.openingFilePath = null
      }
    }
  }
)

async function importProjectIfNeeded(): Promise<boolean> {
  if (editorReady.value) {
    const success = await projectImport.importFromUrl()
    if (success) {
      console.log(`[AppLayout] 项目已导入: ${projectImport.importedSceneId.value}`)
      return true
    }
  }
  return false
}

function closeProjectPanel() {
  uiStore.closeProjectPopup()
}

function handleLorImported(sceneId: string) {
  hasOpenProject.value = true
  projectOpenError.value = ''
  void rememberSceneSignature(sceneId)
  console.log(`[AppLayout] LRC/Lor 已导入: ${sceneId}`)
}

onUnmounted(() => {
  window.removeEventListener('message', handleSettingsSaved)
  const handleSceneSaved = (window as any).__handleSceneSaved
  if (handleSceneSaved) window.removeEventListener('visunovia:scene-saved', handleSceneSaved)
  delete (window as any).__handleSceneSaved
  window.removeEventListener('focus', checkForExternalSceneChange)
  if (externalChangePollTimer !== null) {
    clearInterval(externalChangePollTimer)
    externalChangePollTimer = null
  }
  ;(window as any).__unsubscribeMcpSceneUpdated?.()
  delete (window as any).__unsubscribeMcpSceneUpdated
})
</script>

<style scoped>
.app-layout {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: var(--vn-bg);
}

.app-header {
  position: relative;
  z-index: 10001;
  height: 26px;
  background: var(--vn-toolbar);
  border-bottom: 1px solid var(--vn-divider, var(--vn-border));
  flex-shrink: 0;
  overflow: visible;
}

.app-toolbar {
  background: var(--vn-toolbar);
  border-bottom: 1px solid var(--vn-divider, var(--vn-border));
  color: var(--vn-text);
  flex-shrink: 0;
}

.app-dock-area {
  display: flex;
  flex: 1;
  overflow: hidden;
  min-height: 0;
}

.dock-pane {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--vn-bg-elevated);
  min-width: 0;
  flex-shrink: 0;
}

.dock-left {
  width: min(var(--dock-left-width), 28vw);
}

.dock-right {
  width: min(var(--dock-right-width), 32vw);
}

.dock-tabbar {
  display: flex;
  align-items: stretch;
  background: var(--vn-panel-header);
  border-bottom: 1px solid var(--vn-divider, var(--vn-border));
  flex-shrink: 0;
  min-height: 26px;
}

.dock-tab {
  border: 0;
  background: transparent;
  color: var(--vn-text-muted);
  font-size: 11.5px;
  font-weight: 500;
  padding: 2px 8px 2px 10px;
  cursor: pointer;
  border-inline-end: 1px solid var(--vn-divider, var(--vn-border));
  transition: background-color 0.1s ease, color 0.1s ease;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.dock-tab-label {
  pointer-events: none;
  white-space: nowrap;
}

/* 停靠标签上的「分离为窗口」按钮：悬停时才出现，避免标签栏过于嘈杂 */
.dock-tab-float {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  font-size: 12px;
  line-height: 1;
  color: var(--vn-text-muted);
  opacity: 0;
  transition: opacity 0.12s, background 0.12s;
}

.dock-tab:hover .dock-tab-float,
.dock-tab.active .dock-tab-float {
  opacity: 0.75;
}

.dock-tab-float:hover {
  opacity: 1;
  background: var(--vn-hover-strong);
  color: var(--vn-accent);
}

.dock-drag-ghost {
  position: fixed;
  z-index: 30000;
  pointer-events: none;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--vn-text);
  background: var(--vn-surface);
  border: 1px solid var(--vn-accent);
  box-shadow: var(--vn-shadow-2);
  white-space: nowrap;
}

.dock-context-menu {
  position: fixed;
  z-index: 30000;
  min-width: 210px;
  padding: 4px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  box-shadow: var(--vn-shadow-2);
}

.dock-context-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  background: transparent;
  color: var(--vn-text);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.dock-context-item:hover {
  background: var(--vn-selection);
}

.panel-window-error {
  position: fixed;
  left: 50%;
  top: 64px;
  z-index: 5000;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: min(680px, calc(100vw - 48px));
  padding: 9px 14px;
  color: #f8d7da;
  background: rgba(96, 24, 32, 0.96);
  border: 1px solid rgba(248, 113, 113, 0.5);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
  transform: translateX(-50%);
}

.panel-window-error button {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 12px;
}

.dock-tab:hover {
  color: var(--vn-text);
  background: var(--vn-hover);
}

.dock-tab.active {
  color: var(--vn-text);
  background: var(--vn-bg-elevated);
  box-shadow: inset 0 2px 0 var(--vn-focus-ring, var(--vn-accent));
}

.dock-collapse-btn {
  margin-left: auto;
  align-self: center;
  border: 0;
  background: transparent;
  color: var(--vn-text-muted);
  font-size: 14px;
  padding: 2px 8px;
  cursor: pointer;
}

.dock-collapse-btn:hover {
  background: var(--vn-hover-strong);
  color: var(--vn-text);
}

.dock-body {
  flex: 1;
  overflow: hidden;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.dock-panel-host {
  flex: 1;
  overflow: auto;
  min-height: 0;
}

.dock-splitter {
  position: relative;
  flex: 0 0 5px;
  background: var(--vn-bg);
}

.dock-splitter::after {
  position: absolute;
  content: '';
  background: var(--vn-border);
}

.dock-splitter:hover::after,
.dock-splitter:active::after {
  background: var(--vn-accent);
}

.dock-splitter-vertical {
  cursor: col-resize;
}

.dock-splitter-vertical::after {
  inset: 0 2px;
}

.dock-restore-handle {
  position: fixed;
  top: 96px;
  z-index: 500;
  display: grid;
  place-items: center;
  width: 18px;
  height: 56px;
  border: 1px solid var(--vn-border);
  background: var(--vn-bg-elevated);
  color: var(--vn-text-muted);
  cursor: pointer;
  font-size: 12px;
  padding: 0;
}

.dock-restore-handle:hover {
  color: var(--vn-text);
  background: var(--vn-surface);
}

.dock-restore-left {
  left: 0;
}

.dock-restore-right {
  right: 0;
}

/* 中央文档区：标签页 + 内容（节点图 / 代码编辑器） */
.app-editor {
  flex: 1;
  overflow: hidden;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--vn-canvas-bg);
}

.center-tabs {
  display: flex;
  align-items: stretch;
  min-height: 26px;
  background: var(--vn-surface-sunken);
  border: 1px solid var(--vn-border);
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.35);
}

.center-tab {
  justify-content: center;
  gap: 5px;
  min-width: 72px;
  padding: 2px 10px;
  font-size: 11.5px;
  background: transparent;
  border-inline-end: 1px solid var(--vn-border);
}

.center-tab:last-child {
  border-inline-end: 0;
}

.center-tab.active {
  background: var(--vn-surface-muted);
  color: var(--vn-text);
  font-weight: 600;
  box-shadow: inset 0 2px 0 var(--vn-focus-ring, var(--vn-accent));
}

.workspace-focus {
  display: grid;
  place-items: center;
  flex: 0 0 26px;
  width: 26px;
  height: 24px;
  border: 1px solid var(--vn-border);
  background: var(--vn-surface);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  color: var(--vn-text-soft);
  cursor: pointer;
}

.workspace-focus:hover,
.workspace-focus[aria-pressed="true"] {
  color: var(--vn-text);
  background: var(--vn-selection);
  border-color: var(--vn-focus-ring, var(--vn-accent));
}

.focus-mode .dock-left,
.focus-mode .dock-right,
.focus-mode .dock-splitter-vertical,
.focus-mode .dock-restore-handle,
.focus-mode .dock-bottom {
  display: none;
}

.script-workspace .dock-left,
.script-workspace .dock-right,
.script-workspace .dock-splitter-vertical,
.script-workspace .dock-restore-handle {
  display: none;
}

.center-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.center-panel-host {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

/* ===== 底部停靠栏（控制台/项目） ===== */
.dock-bottom {
  flex-shrink: 0;
  border-top: 2px solid var(--vn-divider, var(--vn-border));
  background: var(--vn-bg-elevated);
  height: 27px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  transition: height 0.16s ease;
}

.dock-bottom.expanded {
  height: min(var(--dock-bottom-height, 240px), 52vh);
}

@media (max-height: 720px) {
  .script-workspace .dock-bottom.expanded {
    height: min(var(--dock-bottom-height, 240px), 32vh);
  }
}

.dock-bottom-handle {
  display: flex;
  align-items: stretch;
  min-height: 26px;
  background: var(--vn-panel-header);
  cursor: row-resize;
  user-select: none;
  flex-shrink: 0;
}

.dock-bottom-tabs {
  display: flex;
  flex: 1;
}

.dock-bottom.expanded .dock-bottom-handle {
  border-bottom: 1px solid var(--vn-border);
}

.dock-bottom-toggle {
  display: grid;
  place-items: center;
  border-inline-start: 1px solid var(--vn-border);
  background: transparent;
  color: var(--vn-text-muted);
  font-size: 12px;
  padding: 4px 12px;
  cursor: pointer;
}

.dock-bottom-toggle:hover {
  color: var(--vn-text);
  background: var(--vn-hover);
}

.dock-bottom-body {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.app-footer {
  height: 24px;
  min-height: 24px;
  background: var(--vn-bg-elevated);
  border-top: 1px solid var(--vn-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  position: relative;
}

.scene-loading-overlay {
  position: fixed;
  z-index: 20000;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--vn-text);
  background: rgba(10, 11, 13, 0.86);
  cursor: wait;
  font-size: 13px;
}

.scene-loading-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid var(--vn-border-strong);
  border-top-color: var(--vn-focus-ring, var(--vn-accent));
  border-radius: 50%;
  animation: scene-loading-spin 0.8s linear infinite;
}

@keyframes scene-loading-spin {
  to {
    transform: rotate(360deg);
  }
}

.project-open-error {
  position: fixed;
  left: 50%;
  bottom: 28px;
  z-index: 5000;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: min(680px, calc(100vw - 48px));
  padding: 10px 14px;
  color: #f8d7da;
  background: rgba(96, 24, 32, 0.96);
  border: 1px solid rgba(248, 113, 113, 0.5);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
  transform: translateX(-50%);
}

.external-change-overlay {
  position: fixed;
  z-index: 21000;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--vn-scrim);
}

.external-change-dialog {
  width: min(620px, 100%);
  padding: 20px;
  border: 1px solid var(--vn-border-strong);
  background: var(--vn-surface);
  box-shadow: var(--vn-shadow-2);
  color: var(--vn-text);
}

.external-change-dialog h2 {
  margin: 0 0 8px;
  font-size: 15px;
  font-weight: 600;
}

.external-change-dialog > p {
  margin: 0;
  color: var(--vn-text-muted);
  line-height: 1.5;
}

.external-change-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 16px;
}

.external-change-actions button {
  display: grid;
  gap: 6px;
  min-height: 96px;
  padding: 12px;
  border: 1px solid var(--vn-border);
  background: var(--vn-bg-elevated);
  color: var(--vn-text);
  cursor: pointer;
  text-align: left;
  transition: border-color 0.12s ease, background-color 0.12s ease;
}

.external-change-actions button:hover {
  border-color: var(--vn-focus-ring, var(--vn-accent));
  background: var(--vn-surface-muted);
}

.external-change-actions strong {
  font-size: 13px;
}

.external-change-actions span {
  color: var(--vn-text-muted);
  font-size: 11.5px;
  line-height: 1.45;
}

.project-open-error button {
  color: inherit;
  background: transparent;
  border: none;
  cursor: pointer;
  font-size: 14px;
}

</style>
