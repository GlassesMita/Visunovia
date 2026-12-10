import { nextTick, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useUndoRedoStore } from '@/stores/useUndoRedoStore'
import { useUIStore } from '@/stores/useUIStore'
import { getScriptWorkspaceCommands, type ScriptWorkspaceCommand } from '@/script/workspaceCommands'
import { tSync } from '@/services/translationService'

export interface ShortcutAction {
  action: string
  handler: () => void
  description: string
  preventDefault?: boolean
}

interface ShortcutConfig {
  key: string
  ctrl?: boolean
  shift?: boolean
  alt?: boolean
  action: ShortcutAction
}

let clipboardNodes: any[] = []
let clipboardConnections: Array<{ fromNodeId: string; fromPortKey: string; toNodeId: string; toPortKey: string }> = []

export function useShortcuts() {
  const router = useRouter()
  const editorStore = useEditorStore()
  const nodeGraphStore = useNodeGraphStore()
  const undoRedoStore = useUndoRedoStore()
  const uiStore = useUIStore()

  const shortcuts: ShortcutConfig[] = [
    {
      key: 'o',
      ctrl: true,
      action: {
        action: 'open',
        handler: () => uiStore.openSceneManager(),
        description: 'Open Scene',
        preventDefault: true
      }
    },
    {
      key: 's',
      ctrl: true,
      shift: false,
      action: {
        action: 'save',
        handler: () => editorStore.save(),
        description: 'Save',
        preventDefault: true
      }
    },
    {
      key: 's',
      ctrl: true,
      shift: true,
      action: {
        action: 'saveAs',
        handler: () => uiStore.openSceneSaveAs(),
        description: 'Save Scene As',
        preventDefault: true
      }
    },
    {
      key: 'F11',
      action: {
        action: 'toggleFullscreen',
        handler: toggleFullscreen,
        description: 'Toggle Fullscreen',
        preventDefault: true
      }
    },
    {
      key: 'z',
      ctrl: true,
      shift: false,
      action: {
        action: 'undo',
        handler: handleUndo,
        description: 'Undo',
        preventDefault: true
      }
    },
    {
      key: 'y',
      ctrl: true,
      action: {
        action: 'redo',
        handler: handleRedo,
        description: 'Redo',
        preventDefault: true
      }
    },
    {
      key: 'z',
      ctrl: true,
      shift: true,
      action: {
        action: 'redo',
        handler: handleRedo,
        description: 'Redo (Alternative)',
        preventDefault: true
      }
    },
    {
      key: 'c',
      ctrl: true,
      action: {
        action: 'copy',
        handler: copySelectedNodes,
        description: 'Copy Selected Nodes',
        preventDefault: false
      }
    },
    {
      key: 'd',
      ctrl: true,
      action: {
        action: 'duplicate',
        handler: duplicateSelectedNodes,
        description: 'Duplicate Selected Nodes',
        preventDefault: true
      }
    },
    {
      key: 'l',
      ctrl: true,
      shift: true,
      action: {
        action: 'autoLayout',
        handler: () => nodeGraphStore.requestAutoLayout(),
        description: 'Auto Layout Nodes',
        preventDefault: true
      }
    },
    {
      key: 'f',
      action: {
        action: 'zoomToFit',
        handler: () => (window as any).__baklavaViewModel?.commandHandler?.executeCommand?.('ZOOM_TO_FIT_GRAPH'),
        description: 'Zoom to Fit Graph',
        preventDefault: true
      }
    },
    {
      key: 'v',
      ctrl: true,
      action: {
        action: 'paste',
        handler: pasteNodes,
        description: 'Paste Nodes',
        preventDefault: false
      }
    },
    {
      key: 'x',
      ctrl: true,
      action: {
        action: 'cut',
        handler: cutSelectedNodes,
        description: 'Cut Selected Nodes',
        preventDefault: true
      }
    },
    {
      key: 'Delete',
      action: {
        action: 'delete',
        handler: deleteSelectedNodes,
        description: 'Delete Selected Nodes',
        preventDefault: true
      }
    },
    {
      key: 'Backspace',
      action: {
        action: 'delete',
        handler: deleteSelectedNodes,
        description: 'Delete Selected Nodes (Backspace)',
        preventDefault: true
      }
    },
    {
      key: 'a',
      ctrl: true,
      action: {
        action: 'selectAll',
        handler: selectAllNodes,
        description: 'Select All Nodes',
        preventDefault: true
      }
    },
    {
      key: 'n',
      ctrl: true,
      action: {
        action: 'new',
        handler: handleNew,
        description: 'New Project',
        preventDefault: true
      }
    },
    {
      key: 'Escape',
      action: {
        action: 'deselect',
        handler: () => editorStore.selectNode(null),
        description: 'Deselect Node',
        preventDefault: false
      }
    },
    {
      key: ',',
      ctrl: true,
      action: {
        action: 'preferences',
        handler: () => router.push('/preferences'),
        description: 'Open Preferences',
        preventDefault: true
      }
    }
  ]

  function handleUndo() {
    // 属性编辑/拖动是去抖提交的：先把待提交快照落进历史再判断 canUndo。
    nodeGraphStore.commitPendingUndo()
    if (!undoRedoStore.canUndo) return

    const state = undoRedoStore.undo()
    if (state) {
      // DATA-1：撤销/重做后的图与磁盘不再一致，保持 dirty
      nodeGraphStore.deserializeGraph({
        nodes: state.nodes,
        connections: state.connections
      }, { markSaved: false })
    }
  }

  function handleRedo() {
    if (!undoRedoStore.canRedo) return

    const state = undoRedoStore.redo()
    if (state) {
      nodeGraphStore.deserializeGraph({
        nodes: state.nodes,
        connections: state.connections
      }, { markSaved: false })
    }
  }

  function copySelectedNodes() {
    const graph = getBaklavaGraph()
    const selected = getSelectedBaklavaNodes()
    if (selected.length === 0 && editorStore.selectedNodeId) {
      const single = nodeGraphStore.nodes.find(n => n.id === editorStore.selectedNodeId)
      if (single) {
        clipboardNodes = [JSON.parse(JSON.stringify(single))]
        return
      }
    }
    if (selected.length > 0) {
      // 记录克隆集合内部连线，粘贴时恢复
      const ids = new Set(selected.map((node: any) => node.id))
      const internalConnections = (graph?.connections || [])
        .filter((connection: any) => ids.has(connection.from?.nodeId) && ids.has(connection.to?.nodeId))
        .map((connection: any) => ({
          fromNodeId: connection.from.nodeId,
          fromPortKey: findPortKey(connection.from),
          toNodeId: connection.to.nodeId,
          toPortKey: findPortKey(connection.to),
        }))
      clipboardNodes = selected.map((node: any) => ({
        id: node.id,
        type: node.type,
        position: JSON.parse(JSON.stringify(node.position)),
        data: JSON.parse(JSON.stringify((node as any).data || {})),
        subType: node.inputs?.subType?.value,
        inputs: Object.fromEntries(Object.entries(node.inputs || {})
          .filter(([key]) => key !== 'execIn' && key !== 'exec_in' && key !== 'subType')
          .map(([key, iface]: [string, any]) => [key, iface.value])),
      }))
      clipboardConnections = internalConnections
    }
  }

  function findPortKey(interfaceRef: any): string {
    const graph = getBaklavaGraph()
    for (const node of graph?.nodes || []) {
      for (const [key, iface] of Object.entries({ ...node.inputs, ...node.outputs })) {
        if (iface === interfaceRef) return key
      }
    }
    return String(interfaceRef?.name || '')
  }

  async function duplicateSelectedNodes() {
    const graph = getBaklavaGraph()
    const selected = getSelectedBaklavaNodes()
    if (!graph || selected.length === 0) return

    // 快照在克隆完成后由事件系统/手动 push 一起形成完整撤销点
    const undoRedo = undoRedoStore
    undoRedo.setRecording(false)
    const idMap = new Map<string, string>()
    const clones: any[] = []
    // DATA-5：先把属性值快照下来（key → value），后续不再依赖 source 存活
    const valueSnapshots = new Map<string, Record<string, unknown>>()

    try {
      const OFFSET = 40
      for (const source of selected) {
        const typeInfo = (window as any).__editor?.nodeTypes?.get(source.type)
        if (!typeInfo) continue
        const values: Record<string, unknown> = {}
        for (const [key, iface] of Object.entries(source.inputs || {})) {
          if (key === 'execIn' || key === 'exec_in' || key === 'subType') continue
          values[key] = (iface as any)?.value
        }
        const clone: any = new typeInfo.type()
        clone.id = `dup-${source.id}-${Math.random().toString(36).slice(2, 8)}`
        clone.position = { x: source.position.x + OFFSET, y: source.position.y + OFFSET }
        for (const iface of Object.values(clone.inputs || {})) (iface as any).nodeId = clone.id
        for (const iface of Object.values(clone.outputs || {})) (iface as any).nodeId = clone.id
        if (source.inputs?.subType && clone.inputs?.subType) {
          ;(clone.inputs.subType as any).value = source.inputs.subType.value
        }
        ;(clone as any).data = JSON.parse(JSON.stringify((source as any).data || {}))
        graph.addNode(clone)
        const proxy = graph.nodes.find((candidate: any) => candidate.id === clone.id)
        idMap.set(source.id, proxy.id)
        valueSnapshots.set(proxy.id, values)
        clones.push({ source, clone: proxy })
      }
    } finally {
      undoRedo.setRecording(true)
    }

    // 动态节点接口重建完成后恢复属性值与克隆集合内部连线。
    // 旧实现固定等 60 ms；改为「立刻写 + 下一帧复核」，并跳过已被撤销/切场景
    // 删除的节点，避免把属性写到已经不存在的克隆上。
    const applyValues = () => {
      for (const { clone } of clones) {
        const live: any = graph.nodes.find((node: any) => node.id === clone.id)
        if (!live) continue
        for (const [key, value] of Object.entries(valueSnapshots.get(clone.id) || {})) {
          const target = live.inputs?.[key]
          if (target) (target as any).value = value
        }
      }
    }
    applyValues()
    await nextTick()
    applyValues()

    for (const connection of [...(graph.connections || [])]) {
      const cloneFromId = idMap.get(connection.from?.nodeId)
      const cloneToId = idMap.get(connection.to?.nodeId)
      if (!cloneFromId || !cloneToId) continue
      const cloneFrom = graph.nodes.find((node: any) => node.id === cloneFromId)
      const cloneTo = graph.nodes.find((node: any) => node.id === cloneToId)
      if (!cloneFrom || !cloneTo) continue
      const fromPort = Object.values(cloneFrom?.outputs || {}).find((candidate: any) => candidate === connection.from)
      const toPort = Object.values(cloneTo?.inputs || {}).find((candidate: any) => candidate === connection.to)
      if (fromPort && toPort) graph.addConnection(fromPort, toPort)
    }
    graph.selectedNodes = clones.map(({ clone }) => graph.nodes.find((node: any) => node.id === clone.id)).filter(Boolean)
    if (graph.selectedNodes[0]) editorStore.selectNode(graph.selectedNodes[0].id)
    const snapshot = nodeGraphStore.serializeGraph()
    if (snapshot) undoRedo.pushState(snapshot, 'Duplicate Nodes')
    nodeGraphStore.markDirty()
  }

  function cutSelectedNodes() {
    if (!editorStore.selectedNodeId) return

    copySelectedNodes()
    deleteSelectedNodes()
  }

  async function pasteNodes() {
    if (clipboardNodes.length === 0) return

    // 不在粘贴前手动压栈：addNode 事件会为每个节点压入「变更后」状态。
    // 旧实现先压一次当前状态，导致撤销出现空步/重复状态。
    const idMap = new Map<string, any>()
    const pending: Array<{ nodeId: string; inputs: Record<string, unknown> }> = []
    clipboardNodes.forEach((nodeData, index) => {
      const newNode = nodeGraphStore.addNode(nodeData.type, {
        x: nodeData.position.x + 30 * (index + 1),
        y: nodeData.position.y + 30 * (index + 1)
      })

      if (newNode) {
        idMap.set(nodeData.id, newNode.id)
        // 恢复子类型与属性接口值（动态节点需先设子类型再等接口重建）
        const graph = getBaklavaGraph()
        const proxy = graph?.nodes.find((candidate: any) => candidate.id === newNode.id)
        if (proxy) {
          if (nodeData.subType && proxy.inputs?.subType) proxy.inputs.subType.value = nodeData.subType
          ;(proxy as any).data = JSON.parse(JSON.stringify(nodeData.data || {}))
          pending.push({ nodeId: newNode.id, inputs: nodeData.inputs || {} })
        }
        editorStore.selectNode(newNode.id)
      }
    })

    // DATA-5：粘贴同样不再用固定 60/120 ms 等接口重建，改为
    // 「立刻写 + nextTick 后对活节点复核」，节点已被删除就跳过。
    const applyValues = () => {
      const graph = getBaklavaGraph()
      if (!graph) return
      for (const { nodeId, inputs } of pending) {
        const live: any = graph.nodes.find((node: any) => node.id === nodeId)
        if (!live) continue
        for (const [key, value] of Object.entries(inputs)) {
          if (live.inputs?.[key]) live.inputs[key].value = value
        }
      }
    }
    const restoreConnections = () => {
      const graph = getBaklavaGraph()
      if (!graph || clipboardConnections.length === 0) return
      for (const connection of clipboardConnections) {
        const fromId = idMap.get(connection.fromNodeId)
        const toId = idMap.get(connection.toNodeId)
        if (!fromId || !toId) continue
        const fromNode = graph.nodes.find((node: any) => node.id === fromId)
        const toNode = graph.nodes.find((node: any) => node.id === toId)
        const fromPort = fromNode?.outputs?.[connection.fromPortKey]
        const toPort = toNode?.inputs?.[connection.toPortKey]
        if (fromPort && toPort) graph.addConnection(fromPort, toPort)
      }
    }

    applyValues()
    await nextTick()
    applyValues()
    restoreConnections()
    nodeGraphStore.markDirty()
  }

  function deleteSelectedNodes() {
    if (hasPanelShortcutFocus()) return

    const graph = getBaklavaGraph()
    const selectedNodes = getSelectedBaklavaNodes()

    if (graph && selectedNodes.length > 0) {
      // removeNode 事件会为每个节点压入「变更后」状态，不再手动先压一次。
      for (const node of selectedNodes) {
        if (graph.nodes?.includes(node)) {
          graph.removeNode(node)
        }
      }

      graph.selectedNodes = []
      editorStore.selectNode(null)
      nodeGraphStore.markDirty()
      return
    }

    if (!editorStore.selectedNodeId) return

    nodeGraphStore.removeNode(editorStore.selectedNodeId)
    editorStore.selectNode(null)
  }

  function selectAllNodes() {
    const graph = getBaklavaGraph()
    if (graph?.nodes && graph?.selectedNodes) {
      graph.selectedNodes = [...graph.nodes]
      return
    }

    if (nodeGraphStore.nodes.length > 0) {
      editorStore.selectNode(nodeGraphStore.nodes[0].id)
    }
  }

  function getBaklavaGraph(): any | null {
    return (window as any).__baklavaViewModel?.displayedGraph || (window as any).__editor?.graph || null
  }

  function getSelectedBaklavaNodes(): any[] {
    const graph = getBaklavaGraph()
    if (!graph?.selectedNodes) return []
    return [...graph.selectedNodes]
  }

  function handleNew() {
    if (confirm(tSync('shortcuts.newProjectConfirm', 'Create new project? Unsaved changes will be lost.'))) {
      nodeGraphStore.deserializeGraph({ nodes: [], connections: [] })
      // BUG-NEW-1：新建后必须解除「当前场景」绑定。旧实现保留了 currentSceneId，
      // 于是新建文档里的第一次编辑会让自动保存把这张（几乎是空的）图写回
      // 上一个场景文件，直接覆盖掉正在编辑的 chapter_01。
      nodeGraphStore.currentSceneId = null
      nodeGraphStore.markClean()
      editorStore.currentFileName = 'Untitled'
      // DATA-4：空图也要有基线，否则新建后的第一个编辑无法撤销
      undoRedoStore.initializeWithState({ nodes: [], connections: [] })
      editorStore.selectNode(null)
    }
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen()
      } else {
        await document.documentElement.requestFullscreen()
      }
    } catch (error) {
      console.warn('[Shortcuts] Fullscreen toggle failed:', error)
    }
  }

  function hasPanelShortcutFocus(): boolean {
    const activeElement = document.activeElement
    if (!activeElement) return false

    const tagName = activeElement.tagName
    const isInput = tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT'
    const isContentEditable = (activeElement as HTMLElement).isContentEditable

    return isInput || isContentEditable || Boolean(activeElement.closest('.monaco-editor, .project-panel'))
  }

  function matchesShortcut(event: KeyboardEvent, shortcut: ShortcutConfig): boolean {
    if (event.key.toLowerCase() !== shortcut.key.toLowerCase()) return false
    if (shortcut.ctrl !== undefined && event.ctrlKey !== shortcut.ctrl) return false
    if (shortcut.shift !== undefined && event.shiftKey !== shortcut.shift) return false
    if (shortcut.alt !== undefined && event.altKey !== shortcut.alt) return false

    return true
  }

  function getScriptShortcut(event: KeyboardEvent): ScriptWorkspaceCommand | undefined {
    const key = event.key.toLowerCase()
    if (key === 'f' && event.shiftKey && event.altKey && !event.ctrlKey && !event.metaKey) return 'format'
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo'
    if (event.shiftKey) return
    if (key === 's') return 'save'
    if (key === 'y') return 'redo'
    if (key === 'a') return 'selectAll'
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (hasPanelShortcutFocus()) return
    if ((event.ctrlKey || event.metaKey) && ['c', 'x'].includes(event.key.toLowerCase()) && !window.getSelection()?.isCollapsed) return
    // 菜单打开时 Esc 交给 MenuBar 关闭菜单，Delete/Backspace 不能删后台节点。
    if (document.querySelector('.menu-bar .menu-dropdown')
      && ['Escape', 'Delete', 'Backspace'].includes(event.key)) return
    // 预览、外部变更对话框等模态浮层打开时，图编辑快捷键一律让位。
    // 新增弹窗统一标记 data-modal-overlay；已有的 role=dialog/alertdialog 也纳入守卫。
    if (document.querySelector('[data-modal-overlay], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')) return
    const workspace = uiStore.dockLayout.center.activeTab
    if (workspace === 'script' || workspace === 'vnscript') {
      const command = getScriptShortcut(event)
      const actions = getScriptWorkspaceCommands(workspace)
      if (command && actions?.canRun(command)) {
        event.preventDefault()
        event.stopPropagation()
        void Promise.resolve().then(() => actions.run(command)).catch(error => console.error('[Shortcuts]', error))
      }
      const key = event.key.toLowerCase()
      const isWorkspaceWideShortcut = Boolean(event.ctrlKey && !event.shiftKey && key === 'o')
        || (key === 'f11' && !event.ctrlKey && !event.altKey && !event.shiftKey)
      if (!(event.ctrlKey && event.key === ',') && !isWorkspaceWideShortcut) return
    }
    if (nodeGraphStore.isWritingActiveSceneDocument) return

    for (const shortcut of shortcuts) {
      if (matchesShortcut(event, shortcut)) {
        if (shortcut.action.preventDefault) {
          event.preventDefault()
        }
        event.stopPropagation()

        try {
          shortcut.action.handler()
        } catch (error) {
          console.error(`[Shortcuts] Error executing ${shortcut.action.action}:`, error)
        }

        return
      }
    }
  }

  onMounted(() => {
    window.addEventListener('keydown', handleKeyDown, true)
  })

  onUnmounted(() => {
    window.removeEventListener('keydown', handleKeyDown, true)
  })

  return {
    shortcuts,
    copySelectedNodes,
    pasteNodes,
    cutSelectedNodes,
    deleteSelectedNodes
  }
}
