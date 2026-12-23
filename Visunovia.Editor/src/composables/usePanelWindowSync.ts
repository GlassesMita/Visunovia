import { nextTick, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { matchesShortcut } from '@/utils/editorShortcuts'
import { useGraphSelection } from './useGraphSelection'

/**
 * 独立面板窗口的状态同步通道。
 *
 * 停靠面板被拖出后运行在另一个 BrowserWindow 里：它有独立的 Pinia 实例，
 * 既看不到主窗口的节点图，也收不到选择变化。这里用 BroadcastChannel 做一层
 * 轻量同步，让「层级 / 检查器」拖到第二块屏幕后仍然是在看同一张场景图：
 *
 *  - 主窗口（host）：响应状态请求；广播选择与图变更；接收面板窗口的属性补丁
 *  - 面板窗口（client）：请求一次完整状态；应用选择/图变更；把本地属性编辑回传
 *
 * 只同步「数据」，不同步 UI 状态（停靠布局仍由各自窗口的 localStorage 管理）。
 */

const SYNC_CHANNEL_NAME = 'visunovia:panel-sync'

type SyncedGraph = {
  nodes: unknown[]
  connections: unknown[]
}

interface SyncMessage {
  type: 'request-state' | 'state' | 'selection' | 'node-patch' | 'save-scene' | 'graph' | 'host-ready' | 'host-heartbeat'
  from: string
  to?: string
  panelId?: string
  sceneId?: string | null
  selectedNodeId?: string | null
  graph?: SyncedGraph | null
  nodeId?: string | null
  data?: Record<string, unknown>
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function randomId(prefix: string) {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`
}

function snapshotNodeData(nodes: Array<{ id: string; data?: unknown }>) {
  const snapshot = new Map<string, string>()
  for (const node of nodes) {
    snapshot.set(node.id, JSON.stringify(node.data ?? {}))
  }
  return snapshot
}

/** 主窗口：作为同步 host 挂载（AppLayout 调用一次） */
export function usePanelWindowHost() {
  const editorStore = useEditorStore()
  const nodeGraphStore = useNodeGraphStore()
  const selection = useGraphSelection()
  const hostId = randomId('main')

  let channel: BroadcastChannel | null = null
  let applyingRemote = false
  let graphTimer: number | null = null
  let heartbeatTimer: number | null = null

  function post(message: Omit<SyncMessage, 'from'>) {
    channel?.postMessage({ ...message, from: hostId })
  }

  function currentGraph(): SyncedGraph {
    return clone({
      nodes: nodeGraphStore.nodes as unknown[],
      connections: nodeGraphStore.connections as unknown[],
    })
  }

  function postState(to?: string) {
    post({
      type: 'state',
      to,
      sceneId: nodeGraphStore.currentSceneId,
      selectedNodeId: editorStore.selectedNodeId,
      graph: currentGraph(),
    })
  }

  function scheduleGraphBroadcast(delay = 450) {
    if (graphTimer !== null) window.clearTimeout(graphTimer)
    graphTimer = window.setTimeout(() => {
      graphTimer = null
      post({
        type: 'graph',
        sceneId: nodeGraphStore.currentSceneId,
        selectedNodeId: editorStore.selectedNodeId,
        graph: currentGraph(),
      })
    }, delay)
  }

  /**
   * 面板窗口里的检查器改了属性：把值写回主窗口真正的编辑器节点。
   * 走 input.setValue 而不是直接改 store，才能让画布上的节点同步刷新。
   */
  function applyNodePatch(nodeId: string, data: Record<string, unknown> | undefined) {
    if (!nodeId || !data || typeof data !== 'object') return
    const editorNode = nodeGraphStore.editor?.graph.nodes.find((node) => node.id === nodeId) as any
    if (!editorNode) return

    let changed = false
    for (const [key, value] of Object.entries(data)) {
      if (key === 'position') continue
      const iface = editorNode.inputs?.[key]
      if (iface && JSON.stringify(iface.value) !== JSON.stringify(value)) {
        try {
          if (typeof iface.setValue === 'function') iface.setValue(value)
          else iface.value = value
          changed = true
        } catch {
          // 端口类型不兼容（例如枚举 → 数字）时只更新 data，不让异常打断同步
        }
      }
      if (JSON.stringify(editorNode.data?.[key]) !== JSON.stringify(value)) {
        editorNode.data = { ...(editorNode.data || {}), [key]: value }
        if (value === undefined) delete editorNode.data[key]
        changed = true
      }
    }
    if (!changed) return

    nodeGraphStore.syncNodes()
    nodeGraphStore.syncConnections()
    nodeGraphStore.updateNodeProperty(nodeId, '', null)
  }

  function onMessage(event: MessageEvent<SyncMessage>) {
    const message = event.data
    if (!message || typeof message !== 'object' || message.from === hostId) return

    switch (message.type) {
      case 'request-state':
        postState(message.from)
        break
      case 'selection':
        if (message.sceneId !== nodeGraphStore.currentSceneId || nodeGraphStore.isRestoring || nodeGraphStore.isLoadingScene) {
          postState(message.from)
          break
        }
        applyingRemote = true
        selection.selectNode(message.nodeId ?? null)
        void nextTick(() => { applyingRemote = false })
        break
      case 'node-patch':
      case 'save-scene':
        if (message.sceneId !== nodeGraphStore.currentSceneId || nodeGraphStore.isRestoring || nodeGraphStore.isLoadingScene) {
          postState(message.from)
          break
        }
        if (message.type === 'node-patch') applyNodePatch(String(message.nodeId || ''), message.data)
        else if (!nodeGraphStore.isWritingActiveSceneDocument) void editorStore.save()
        break
    }
  }

  onMounted(() => {
    if (typeof BroadcastChannel === 'undefined') return
    channel = new BroadcastChannel(SYNC_CHANNEL_NAME)
    channel.addEventListener('message', onMessage)
    post({ type: 'host-ready' })
    postState()
    heartbeatTimer = window.setInterval(() => post({ type: 'host-heartbeat' }), 5000)

    watch(
      () => editorStore.selectedNodeId,
      (nodeId) => {
        if (applyingRemote) return
        post({ type: 'selection', nodeId, sceneId: nodeGraphStore.currentSceneId })
      },
    )
    // P2：旧实现 deep watch nodes/connections，每次结构变化（包括 syncNodes
    // 重建数组）都深遍历数百节点并把整图 JSON 克隆后广播；即使没有浮动面板
    // 也会执行。改为监听 graphRevision：一次编辑只广播一次，且不做深度遍历。
    watch(
      () => [nodeGraphStore.graphRevision, nodeGraphStore.currentSceneId] as const,
      () => scheduleGraphBroadcast(),
    )
  })

  onUnmounted(() => {
    if (graphTimer !== null) window.clearTimeout(graphTimer)
    if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer)
    channel?.close()
    channel = null
  })
}

/** 面板窗口：作为同步 client 挂载（PanelWindowPage 调用一次） */
export function usePanelWindowClient(panelId: Ref<string>) {
  const editorStore = useEditorStore()
  const nodeGraphStore = useNodeGraphStore()
  const clientId = randomId('panel')
  const connected = ref(false)
  const syncedSceneId = ref<string | null>(null)

  let channel: BroadcastChannel | null = null
  let applyingRemote = false
  let lastSnapshot = new Map<string, string>()
  let patchTimer: number | null = null
  let reconnectTimer: number | null = null
  let lastHostMessageAt = 0

  function post(message: Omit<SyncMessage, 'from'>) {
    channel?.postMessage({ ...message, from: clientId })
  }

  function requestState() {
    post({ type: 'request-state', panelId: panelId.value })
  }

  function applyRemoteState(message: SyncMessage) {
    if (message.to && message.to !== clientId) return
    // 本地还有没发出去的编辑时不覆盖，等下一轮主窗口回传
    if (patchTimer !== null) return

    applyingRemote = true
    connected.value = true
    lastHostMessageAt = Date.now()
    syncedSceneId.value = message.sceneId ?? null

    const graph = message.graph || { nodes: [], connections: [] }
    nodeGraphStore.nodes = clone((graph.nodes || []) as never[]) as never
    nodeGraphStore.connections = clone((graph.connections || []) as never[]) as never
    nodeGraphStore.isDirty = false
    lastSnapshot = snapshotNodeData(nodeGraphStore.nodes)

    const nextSelected = message.selectedNodeId ?? null
    const exists = nextSelected ? nodeGraphStore.nodes.some((node) => node.id === nextSelected) : false
    if (exists) editorStore.selectNode(nextSelected)
    else if (editorStore.selectedNodeId) editorStore.selectNode(null)

    void nextTick(() => { applyingRemote = false })
  }

  function flushPatches() {
    patchTimer = null
    if (!connected.value || applyingRemote) return
    for (const node of nodeGraphStore.nodes) {
      const signature = JSON.stringify(node.data ?? {})
      const previous = lastSnapshot.get(node.id)
      if (previous === signature) continue
      // Only send changed fields. A text edit must not re-bind an actor from an
      // outdated snapshot. BroadcastChannel preserves undefined for removals.
      const before = JSON.parse(previous ?? '{}')
      const after = JSON.parse(signature)
      const data: Record<string, unknown> = {}
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) data[key] = after[key]
      }
      lastSnapshot.set(node.id, signature)
      post({
        type: 'node-patch',
        sceneId: syncedSceneId.value,
        nodeId: node.id,
        data,
      })
    }
  }

  function schedulePatches() {
    if (applyingRemote) return
    if (patchTimer !== null) window.clearTimeout(patchTimer)
    patchTimer = window.setTimeout(flushPatches, 280)
  }

  function handleSave(event: KeyboardEvent) {
    if (panelId.value !== 'inspector' || !connected.value || event.defaultPrevented || !matchesShortcut(event, 'Ctrl+S')) return
    if (document.querySelector('[data-modal-overlay], [aria-modal="true"], .native-free-select__dropdown')) return
    event.preventDefault()
    // The channel delivers patches and the subsequent save request in order.
    if (patchTimer !== null) window.clearTimeout(patchTimer)
    flushPatches()
    post({ type: 'save-scene', sceneId: syncedSceneId.value })
  }

  function onMessage(event: MessageEvent<SyncMessage>) {
    const message = event.data
    if (!message || typeof message !== 'object' || message.from === clientId) return
    lastHostMessageAt = Date.now()

    if (message.type === 'state' || message.type === 'graph') {
      applyRemoteState(message)
      return
    }
    if (message.type === 'selection') {
      if (message.sceneId !== syncedSceneId.value) return
      applyingRemote = true
      editorStore.selectNode(message.nodeId ?? null)
      void nextTick(() => { applyingRemote = false })
      return
    }
    if ((message.type === 'host-ready' || message.type === 'host-heartbeat') && !connected.value) {
      requestState()
    }
  }

  onMounted(() => {
    if (typeof BroadcastChannel === 'undefined') return
    channel = new BroadcastChannel(SYNC_CHANNEL_NAME)
    channel.addEventListener('message', onMessage)
    window.addEventListener('keydown', handleSave)
    requestState()
    reconnectTimer = window.setInterval(() => {
      if (!connected.value) {
        requestState()
        return
      }
      // 主窗口已经崩溃/关闭：状态灯从「已跟随」退回「等待主窗口」
      if (Date.now() - lastHostMessageAt > 12000) connected.value = false
    }, 2500)

    watch(() => nodeGraphStore.nodes, schedulePatches, { deep: true })
    watch(
      () => editorStore.selectedNodeId,
      (nodeId) => {
        if (applyingRemote) return
        post({ type: 'selection', nodeId, sceneId: syncedSceneId.value })
      },
    )
  })

  onUnmounted(() => {
    window.removeEventListener('keydown', handleSave)
    if (patchTimer !== null) window.clearTimeout(patchTimer)
    if (reconnectTimer !== null) window.clearInterval(reconnectTimer)
    channel?.close()
    channel = null
  })

  return { connected, syncedSceneId }
}
