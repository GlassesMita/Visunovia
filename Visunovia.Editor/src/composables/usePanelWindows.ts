import { ref } from 'vue'
import { getPanelDefinition, panelRegistry, type DockLocation, type PanelDefinition } from '@/config/panelRegistry'
import { useUIStore } from '@/stores/useUIStore'
import { resolveAppRoute } from '@/utils/appRoutes'
import { getScriptWorkspaceCommands, prepareScriptTransfer } from '@/script/workspaceCommands'

/** 主窗口 ↔ 独立面板窗口共用的广播通道（并入主窗口也走这里） */
export const PANEL_CHANNEL_NAME = 'visunovia:panels'

export interface FloatPanelOptions {
  screenX?: number
  screenY?: number
  width?: number
  height?: number
}

/**
 * 停靠面板 ↔ 独立窗口的统一入口。
 *
 * AppLayout（标签页/拖拽）与 MenuBar（视图菜单）共用同一套语义：
 *  - floatPanel：把面板放进独立 BrowserWindow（Web 模式退化为弹出标签页）
 *  - dockBack：把独立窗口收回停靠槽
 *  - togglePanel：视图菜单里的「显示/隐藏」，已拖出时聚焦窗口而不是静默失败
 *  - handleFloatingClosed：用户直接关掉面板窗口时把面板放回停靠槽
 */
export function usePanelWindows() {
  const uiStore = useUIStore()
  const lastError = ref('')

  function panelsInPane(pane: DockLocation): PanelDefinition[] {
    return panelRegistry.filter((panel) => panel.defaultDock === pane && !uiStore.isPanelFloating(panel.id))
  }

  /** 把某个停靠槽的激活标签切到仍然停靠着的面板（否则槽内会显示空白） */
  function ensureActiveTabStillDocked(pane: DockLocation, floatingPanelId: string) {
    if (uiStore.dockLayout[pane].activeTab !== floatingPanelId) return
    if (pane === 'center') {
      uiStore.openCenterView('graph')
      return
    }
    const remaining = panelsInPane(pane)
    if (remaining.length > 0) uiStore.setDockTab(pane, remaining[0].id)
  }

  function activateInDock(panelId: string) {
    const definition = getPanelDefinition(panelId)
    if (!definition) return
    const pane = definition.defaultDock
    uiStore.setDockTab(pane, panelId)
    if (!uiStore.dockLayout[pane].visible) uiStore.toggleDockPane(pane)
  }

  /** 拖出/打开独立窗口；成功后才把面板从停靠槽移除，避免打开失败时面板凭空消失 */
  async function floatPanel(panelId: string, options: FloatPanelOptions = {}): Promise<boolean> {
    const definition = getPanelDefinition(panelId)
    if (!definition) return false
    lastError.value = ''
    if (!await prepareScriptTransfer(panelId)) return false
    const version = getScriptWorkspaceCommands(panelId)?.dirtyVersion()

    const bridge = window.visunoviaDesktop
    if (bridge?.openPanelWindow) {
      try {
        const result = await bridge.openPanelWindow({
          panelId,
          title: `${definition.titleFallback} - Visunovia`,
          ...options,
        })
        if (!result?.ok) {
          lastError.value = `无法打开「${definition.titleFallback}」独立窗口`
          return false
        }
      } catch (error) {
        lastError.value = error instanceof Error ? error.message : `无法打开「${definition.titleFallback}」独立窗口`
        return false
      }
      // The renderer can still accept input while Electron creates the second window.
      if (version !== getScriptWorkspaceCommands(panelId)?.dirtyVersion()) {
        await bridge.dockPanelBack?.({ panelId })
        return false
      }
      uiStore.setPanelFloating(panelId, true)
      ensureActiveTabStillDocked(definition.defaultDock, panelId)
      return true
    }

    // Web 模式：用独立标签页模拟，状态同步仍由 BroadcastChannel 负责
    const url = `${resolveAppRoute('/panel')}?panel=${encodeURIComponent(panelId)}`
    const popup = window.open(url, `visunovia-panel-${panelId}`, 'popup=yes,width=460,height=640,resizable=yes')
    if (!popup) {
      lastError.value = '浏览器阻止了弹出窗口，请允许弹窗后重试'
      return false
    }
    uiStore.setPanelFloating(panelId, true)
    ensureActiveTabStillDocked(definition.defaultDock, panelId)
    return true
  }

  /** 主窗口侧：把独立窗口收回停靠槽 */
  function dockBack(panelId: string) {
    const definition = getPanelDefinition(panelId)
    if (!definition) return
    const bridge = window.visunoviaDesktop
    if (bridge?.dockPanelBack) {
      void bridge.dockPanelBack({ panelId }).catch(() => { /* 窗口可能已被用户关闭 */ })
      return
    }
    try {
      const channel = new BroadcastChannel(PANEL_CHANNEL_NAME)
      channel.postMessage({ type: 'request-dock-back', panelId })
      channel.close()
    } catch {
      // BroadcastChannel 不可用时静默忽略（仅 Web 模式会走到这里）
    }
  }

  /** 收到主进程的 panels:dock-back：面板窗口已经/即将关闭，恢复停靠 */
  function handleDockBack(panelId: string) {
    if (!getPanelDefinition(panelId)) return
    uiStore.setPanelFloating(panelId, false)
    activateInDock(panelId)
  }

  /** 用户直接关闭了面板窗口（点 X）：面板必须回到停靠槽，而不是永久消失 */
  function handleFloatingClosed(panelId: string) {
    const definition = getPanelDefinition(panelId)
    if (!definition) return
    if (!uiStore.isPanelFloating(panelId)) return
    uiStore.setPanelFloating(panelId, false)
    const pane = definition.defaultDock
    if (!uiStore.dockLayout[pane].visible) uiStore.toggleDockPane(pane)
  }

  /** 视图菜单的「显示/隐藏」：已拖出时聚焦独立窗口，停靠时切换标签/折叠 */
  async function togglePanel(panelId: string) {
    const definition = getPanelDefinition(panelId)
    if (!definition) return
    if (uiStore.isPanelFloating(panelId)) {
      await floatPanel(panelId)
      return
    }
    const pane = definition.defaultDock
    // 中央文档区没有「折叠」概念：从菜单点它就是把这个标签页切到前面
    if (pane === 'center') {
      uiStore.openCenterView(panelId)
      return
    }
    const layout = uiStore.dockLayout[pane]
    if (layout.visible && layout.activeTab === panelId) {
      uiStore.toggleDockPane(pane)
      return
    }
    uiStore.setDockTab(pane, panelId)
    if (!layout.visible) uiStore.toggleDockPane(pane)
  }

  function isPanelActive(panelId: string): boolean {
    const definition = getPanelDefinition(panelId)
    if (!definition || uiStore.isPanelFloating(panelId)) return false
    const layout = uiStore.dockLayout[definition.defaultDock]
    return layout.visible && layout.activeTab === panelId
  }

  function dockAllPanels() {
    for (const panel of panelRegistry) {
      if (uiStore.isPanelFloating(panel.id)) dockBack(panel.id)
    }
  }

  return {
    lastError,
    floatPanel,
    dockBack,
    handleDockBack,
    handleFloatingClosed,
    togglePanel,
    isPanelActive,
    dockAllPanels,
    panelsInPane,
  }
}
