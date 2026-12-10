import { defineStore } from 'pinia'
import { ref } from 'vue'

/** 停靠面板槽位（center = 中央文档区，像 Unity 的 Scene | Game 标签页） */
export type DockPaneName = 'left' | 'right' | 'bottom' | 'center'

/** 单个停靠槽位状态 */
export interface DockPaneState {
  visible: boolean
  /** 侧栏宽度或停靠区高度（像素）；中央文档区不用尺寸 */
  size: number
  /** 停靠槽内多标签时的激活面板 id */
  activeTab: string
}

export interface DockLayoutState {
  left: DockPaneState
  right: DockPaneState
  bottom: DockPaneState
  center: DockPaneState
}

const DOCK_LAYOUT_STORAGE_KEY = 'visunovia:dock-layout'

const DEFAULT_DOCK_LAYOUT: DockLayoutState = {
  left: { visible: true, size: 248, activeTab: 'hierarchy' },
  right: { visible: true, size: 332, activeTab: 'inspector' },
  bottom: { visible: true, size: 240, activeTab: 'project' },
  // graph = 节点图（蓝图），其余为注册到 center 的文档型面板
  center: { visible: true, size: 0, activeTab: 'graph' },
}

type StoredDockLayout = { [Pane in DockPaneName]?: Partial<DockPaneState> } & {
  files?: Partial<DockPaneState>
}

function sanitizeDockLayout(source: StoredDockLayout): DockLayoutState {
  const clampSize = (value: unknown, fallback: number) => {
    const num = Number(value)
    return Number.isFinite(num) ? Math.min(720, Math.max(150, Math.round(num))) : fallback
  }
  const pane = (candidate: Partial<DockPaneState> | undefined, fallback: DockPaneState): DockPaneState => ({
    visible: typeof candidate?.visible === 'boolean' ? candidate.visible : fallback.visible,
    // 中央文档区没有可拖拽的尺寸，别被 clamp 成 150
    size: fallback.size === 0 ? 0 : clampSize(candidate?.size, fallback.size),
    activeTab: typeof candidate?.activeTab === 'string' && candidate.activeTab ? candidate.activeTab : fallback.activeTab,
  })
  const bottom = pane(source.bottom, DEFAULT_DOCK_LAYOUT.bottom)
  const center = pane(source.center, DEFAULT_DOCK_LAYOUT.center)
  if (!['graph', 'script', 'vnscript'].includes(center.activeTab)) {
    center.activeTab = DEFAULT_DOCK_LAYOUT.center.activeTab
  }
  // 旧版底栏默认折叠并选中控制台。改用项目文件栏的可见状态，保留已打开的底栏或明确选中的剧本标签。
  if (source.files && typeof source.files === 'object' && source.bottom?.visible !== true && source.bottom?.activeTab !== 'script') {
    bottom.activeTab = 'project'
    bottom.visible = source.files.visible !== false
    if (bottom.size === DEFAULT_DOCK_LAYOUT.bottom.size) bottom.size = clampSize(source.files.size, bottom.size)
  }
  // 正在查看旧版底部剧本时，将此工作区带到中央，同时保留显式选中的 VNScript。
  if (bottom.activeTab === 'script' && bottom.visible && center.activeTab === 'graph') {
    center.activeTab = 'script'
  }
  if (!['project', 'console'].includes(bottom.activeTab)) {
    bottom.activeTab = DEFAULT_DOCK_LAYOUT.bottom.activeTab
  }
  return {
    left: pane({ ...source.left, activeTab: 'hierarchy' }, DEFAULT_DOCK_LAYOUT.left),
    right: pane({ ...source.right, activeTab: 'inspector' }, DEFAULT_DOCK_LAYOUT.right),
    bottom,
    center,
  }
}

function readStoredDockLayout(): DockLayoutState {
  try {
    const raw = localStorage.getItem(DOCK_LAYOUT_STORAGE_KEY)
    const stored = raw ? JSON.parse(raw) : null
    return sanitizeDockLayout(stored && typeof stored === 'object' ? stored : {})
  } catch {
    return sanitizeDockLayout({})
  }
}

export const useUIStore = defineStore('ui', () => {
  /**
   * Unity/Godot 式停靠布局（左栏 / 中央编辑器 / 右栏 / 底部面板）。
   * 主窗口使用；多窗口阶段同一结构可按窗口分别存储或合并。
   */
  const dockLayout = ref<DockLayoutState>(readStoredDockLayout())

  function updateDockPane(pane: DockPaneName, patch: Partial<DockPaneState>) {
    dockLayout.value[pane] = { ...dockLayout.value[pane], ...patch }
    try {
      localStorage.setItem(DOCK_LAYOUT_STORAGE_KEY, JSON.stringify(dockLayout.value))
    } catch {
      // localStorage 不可用时静默忽略
    }
  }

  function toggleDockPane(pane: DockPaneName) {
    updateDockPane(pane, { visible: !dockLayout.value[pane].visible })
  }

  function setDockTab(pane: DockPaneName, tabId: string) {
    updateDockPane(pane, { activeTab: tabId })
  }

  /** 切到中央文档区的某个视图（'graph' = 节点图，其余为面板 id） */
  function openCenterView(viewId: string) {
    updateDockPane('center', { activeTab: viewId, visible: true })
  }

  /** 已拖出为独立窗口的面板（会话级；应用重启后全部回停靠） */
  const floatingPanels = ref<Record<string, boolean>>({})

  function setPanelFloating(panelId: string, floating: boolean) {
    if (floating) floatingPanels.value = { ...floatingPanels.value, [panelId]: true }
    else {
      const next = { ...floatingPanels.value }
      delete next[panelId]
      floatingPanels.value = next
    }
  }

  function isPanelFloating(panelId: string): boolean {
    return Boolean(floatingPanels.value[panelId])
  }

  const showProjectPanel = ref(true)
  const showInspectorPanel = ref(true)
  const showConsolePanel = ref(false)
  const showPreviewPanel = ref(false)
  const showHierarchyPanel = ref(true)
  const showProjectPopup = ref(false)
  const showNewProjectExplorer = ref(false)
  const showNewProjectModal = ref(false)
  const showProjectPreferences = ref(false)
  const showCharacterManager = ref(false)
  const showExpressionManager = ref(false)
  const showSceneManager = ref(false)
  const showSceneSaveAs = ref(false)
  const showPluginManager = ref(false)
  const showLorImportDialog = ref(false)
  const showPreviewPopup = ref(false)
  const showNodeDetailsModal = ref(false)
// A-2/A-3：项目检查（结构问题 + 变量清单）
const showProjectCheck = ref(false)
// 剧本本地化工作表（台词/选项 → 文本键 → Locales/*.po）
const showLocalization = ref(false)
  const activePanel = ref<string | null>(null)
  const theme = ref<'light' | 'dark'>('dark')
  const openingFilePath = ref<string | null>(null)
  const showWelcomeModal = ref(false)
  const projectTreeRefreshToken = ref(0)
  const projectInfoRefreshToken = ref(0)
  const previewReloadToken = ref(0)

  function togglePanel(panelName: string) {
    switch (panelName) {
      case 'project':
        showProjectPanel.value = !showProjectPanel.value
        break
      case 'inspector':
        showInspectorPanel.value = !showInspectorPanel.value
        break
      case 'console':
        showConsolePanel.value = !showConsolePanel.value
        break
      case 'preview':
        showPreviewPanel.value = !showPreviewPanel.value
        break
      case 'hierarchy':
        showHierarchyPanel.value = !showHierarchyPanel.value
        break
    }
  }

  function setActivePanel(panelName: string | null) {
    activePanel.value = panelName
  }

  function setTheme(newTheme: 'light' | 'dark') {
    theme.value = newTheme
  }

  function toggleTheme() {
    theme.value = theme.value === 'light' ? 'dark' : 'light'
  }

  function openProjectPopup() {
    showProjectPopup.value = true
  }

  function closeProjectPopup() {
    showProjectPopup.value = false
  }

  function openNewProjectExplorer() {
    showNewProjectExplorer.value = true
  }

  function closeNewProjectExplorer() {
    showNewProjectExplorer.value = false
  }

  function openNewProjectModal() {
    showNewProjectModal.value = true
  }

  function closeNewProjectModal() {
    showNewProjectModal.value = false
  }

  function openProjectPreferences() {
    showProjectPreferences.value = true
  }

  function closeProjectPreferences() {
    showProjectPreferences.value = false
  }

  function openCharacterManager() {
    showCharacterManager.value = true
  }

  function closeCharacterManager() {
    showCharacterManager.value = false
  }

  function openExpressionManager() {
    showExpressionManager.value = true
  }

  function closeExpressionManager() {
    showExpressionManager.value = false
  }

  function openSceneManager() {
    showSceneManager.value = true
  }

  function closeSceneManager() {
    showSceneManager.value = false
  }

  function openSceneSaveAs() {
    showSceneSaveAs.value = true
  }

  function closeSceneSaveAs() {
    showSceneSaveAs.value = false
  }

  function openPluginManager() {
    showPluginManager.value = true
  }

  function closePluginManager() {
    showPluginManager.value = false
  }

  function openLorImportDialog() {
    showLorImportDialog.value = true
  }

  function closeLorImportDialog() {
    showLorImportDialog.value = false
  }

  function openPreviewPopup() {
    showPreviewPopup.value = true
    previewReloadToken.value += 1
  }

  function closePreviewPopup() {
    showPreviewPopup.value = false
  }

  function openNodeDetailsModal() {
    showNodeDetailsModal.value = true
  }

  function closeNodeDetailsModal() {
    showNodeDetailsModal.value = false
  }

  function openFileByPath(path: string) {
    openingFilePath.value = path
  }

  function openWelcomeModal() {
    showWelcomeModal.value = true
  }

  function closeWelcomeModal() {
    showWelcomeModal.value = false
  }

  function refreshProjectTree() {
    projectTreeRefreshToken.value += 1
  }

  function refreshProjectInfo() {
    projectInfoRefreshToken.value += 1
  }

  return {
    dockLayout,
    floatingPanels,
    setPanelFloating,
    isPanelFloating,
    updateDockPane,
    toggleDockPane,
    setDockTab,
    openCenterView,
    showProjectPanel,
    showInspectorPanel,
    showConsolePanel,
    showPreviewPanel,
    showHierarchyPanel,
    showProjectPopup,
    activePanel,
    theme,
    togglePanel,
    setActivePanel,
    setTheme,
    toggleTheme,
    openProjectPopup,
    closeProjectPopup,
    showNewProjectExplorer,
    openNewProjectExplorer,
    closeNewProjectExplorer,
    showNewProjectModal,
    openNewProjectModal,
    closeNewProjectModal,
    showProjectPreferences,
    openProjectPreferences,
    closeProjectPreferences,
    showCharacterManager,
    openCharacterManager,
    closeCharacterManager,
    showExpressionManager,
    openExpressionManager,
    closeExpressionManager,
    showSceneManager,
    openSceneManager,
    closeSceneManager,
    showSceneSaveAs,
    openSceneSaveAs,
    closeSceneSaveAs,
    showPluginManager,
    openPluginManager,
    closePluginManager,
    showLorImportDialog,
    openLorImportDialog,
    closeLorImportDialog,
    showPreviewPopup,
    previewReloadToken,
    openPreviewPopup,
    closePreviewPopup,
    showNodeDetailsModal,
    openNodeDetailsModal,
    closeNodeDetailsModal,
    showProjectCheck,
    openProjectCheck: () => { showProjectCheck.value = true },
    closeProjectCheck: () => { showProjectCheck.value = false },
    showLocalization,
    openLocalization: () => { showLocalization.value = true },
    closeLocalization: () => { showLocalization.value = false },
    openingFilePath,
    openFileByPath,
    showWelcomeModal,
    openWelcomeModal,
    closeWelcomeModal,
    projectTreeRefreshToken,
    projectInfoRefreshToken,
    refreshProjectTree,
    refreshProjectInfo
  }
})
