import { nextTick, onMounted, onUnmounted, watch } from 'vue'
import type { Editor } from '@baklavajs/core'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore, type GraphConnection, type GraphNode } from '@/stores/useNodeGraphStore'
import { useUndoRedoStore } from '@/stores/useUndoRedoStore'
import { useUIStore } from '@/stores/useUIStore'
import { getScriptWorkspaceCommands, type ScriptWorkspaceCommand } from '@/script/workspaceCommands'
import { isComposingKey, matchesShortcut, openPreferencesWindow } from '@/utils/editorShortcuts'
import { useGraphSelection } from './useGraphSelection'
import { restoreNodePropertiesSync, useNodeOperations } from './useNodeOperations'

type NodeBatch = { nodes: GraphNode[]; connections: GraphConnection[] }

function snapshot(batch: NodeBatch): NodeBatch {
  return JSON.parse(JSON.stringify(batch))
}

// The context menu and keyboard must create the same nodes, connections and undo record.
export function useNodeClipboard() {
  const store = useNodeGraphStore()
  const history = useUndoRedoStore()
  const selection = useGraphSelection()
  let clipboard: NodeBatch | null = null

  function capture(ids: string[]): NodeBatch | null {
    if (!ids.length) return null
    const graph = store.serializeGraph()
    if (!graph) return null
    const selected = new Set(ids)
    const nodes = graph.nodes.filter(node => selected.has(node.id))
    if (!nodes.length) return null
    return snapshot({
      nodes,
      connections: graph.connections.filter(edge => selected.has(edge.from.nodeId) && selected.has(edge.to.nodeId)),
    })
  }

  async function editBatch(description: string, change: (editor: Editor) => Promise<void> | void) {
    const editor = store.editor as Editor | null
    if (!editor || !history.isRecording || store.isRestoring || store.isLoadingScene || store.isWritingActiveSceneDocument) return
    store.commitPendingUndo()
    const start = store.serializeGraph()
    if (!start) return
    const before = snapshot(start)
    const scene = store.currentSceneId
    const active = () => store.editor === editor && store.currentSceneId === scene && !store.isLoadingScene
    // Baklava emits add/remove events before the pasted node has its properties.
    // Suppress their intermediate snapshots and commit only the complete result.
    history.setRecording(false)
    try {
      await change(editor)
    } catch (error) {
      if (active()) store.deserializeGraph(before, { markSaved: false })
      throw error
    } finally {
      history.setRecording(true)
    }
    if (!active()) return
    const after = store.serializeGraph()
    if (after) history.pushState(after, description)
  }

  function insert(batch: NodeBatch | null, offset: number, description: string) {
    if (!batch) return
    const { nodes, connections } = snapshot(batch)
    return editBatch(description, async editor => {
      const copies = new Map<string, string>()
      for (const { id, type, position, data } of nodes) {
        const copy = store.addNode(type, { x: position.x + offset, y: position.y + offset })
        if (!copy) throw new Error('Unknown node type ' + type)
        copies.set(id, copy.id)
        if (copy.inputs.subType && data.subType) copy.inputs.subType.value = data.subType
      }
      // A subtype change creates dynamic ports. Never write to a replacement scene.
      await nextTick()
      const live = new Map(editor.graph.nodes.map(node => [node.id, node]))
      if (store.editor !== editor || store.isLoadingScene || [...copies.values()].some(id => !live.has(id))) return
      for (const { id, type, data } of nodes) {
        restoreNodePropertiesSync(editor, copies.get(id)!, type, data.subType, data)
      }
      await nextTick()
      if (store.editor !== editor || store.isLoadingScene) return
      for (const { from, to } of connections) {
        const output = live.get(copies.get(from.nodeId)!)?.outputs[from.port]
        const input = live.get(copies.get(to.nodeId)!)?.inputs[to.port]
        if (!output || !input || !editor.graph.addConnection(output, input)) {
          throw new Error('Could not restore connection ' + from.port + ' → ' + to.port)
        }
      }
      selection.selectIds([...copies.values()])
    })
  }

  function copySelectedNodes() {
    const batch = capture(selection.selectedIds())
    if (batch) clipboard = batch
  }

  function duplicateSelectedNodes(ids = selection.selectedIds()) {
    return insert(capture(ids), 40, 'Duplicate Nodes')
  }

  function pasteNodes() {
    return insert(clipboard, 30, 'Paste Nodes')
  }

  function deleteSelectedNodes(ids = selection.selectedIds()) {
    if (!ids.length) return
    return editBatch('Remove Nodes', () => {
      selection.selectNode(null)
      for (const id of ids) store.removeNode(id)
    })
  }

  function cutSelectedNodes() {
    const ids = selection.selectedIds()
    const batch = capture(ids)
    if (!batch) return
    clipboard = batch
    return deleteSelectedNodes(ids)
  }

  return { copySelectedNodes, duplicateSelectedNodes, pasteNodes, deleteSelectedNodes, cutSelectedNodes }
}

const scriptKeys: Record<string, ScriptWorkspaceCommand> = {
  'Ctrl+S': 'save',
  'Ctrl+Z': 'undo',
  'Ctrl+Shift+Z': 'redo',
  'Ctrl+Y': 'redo',
  'Ctrl+A': 'selectAll',
  'Shift+Alt+F': 'format',
}

const overlays = [
  '[data-modal-overlay]', '[aria-modal="true"]', '.native-free-select__dropdown',
  '.menu-dropdown', '.dock-context-menu', '.visunovia-node-context-menu',
  '.asset-context-menu', '.console-context-menu', '.script-language-menu',
].join(',')

export function useShortcuts() {
  const editor = useEditorStore()
  const graph = useNodeGraphStore()
  const ui = useUIStore()
  const { newGraph } = useNodeOperations()
  const selection = useGraphSelection()
  const clipboard = useNodeClipboard()

  // Mouse/box selection originates inside Baklava. Keep a live primary node for
  // the inspector, including when undo or scene loading replaces the graph.
  watch(selection.selectedIds, ids => {
    if (!editor.selectedNodeId || !ids.includes(editor.selectedNodeId)) {
      editor.selectNode(ids[0] ?? null)
    }
  })

  const commands: Record<string, () => unknown> = {
    'Ctrl+O': () => ui.openSceneManager(),
    'Ctrl+S': () => editor.save(),
    'Ctrl+Shift+S': () => ui.openSceneSaveAs(),
    'Ctrl+,': openPreferencesWindow,
    'Ctrl+N': newGraph,
    'F11': () => document.fullscreenElement
      ? document.exitFullscreen() : document.documentElement.requestFullscreen(),
    'Ctrl+Z': () => editor.undo(),
    'Ctrl+Shift+Z': () => editor.redo(),
    'Ctrl+Y': () => editor.redo(),
    'Ctrl+C': clipboard.copySelectedNodes,
    'Ctrl+D': clipboard.duplicateSelectedNodes,
    'Ctrl+V': clipboard.pasteNodes,
    'Ctrl+X': clipboard.cutSelectedNodes,
    'Ctrl+Shift+L': () => graph.requestAutoLayout(),
    'F': () => (window as any).__baklavaViewModel?.commandHandler?.executeCommand?.('ZOOM_TO_FIT_GRAPH'),
    'Delete': clipboard.deleteSelectedNodes,
    'Backspace': clipboard.deleteSelectedNodes,
    'Ctrl+A': () => selection.selectIds(graph.editor?.graph.nodes.map(node => node.id) ?? []),
    'Escape': () => selection.selectNode(null),
  }

  const graphBindings = Object.keys(commands)
  const scriptBindings = [...Object.keys(scriptKeys), 'Ctrl+O', 'Ctrl+,', 'F11']

  function handleKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || isComposingKey(event)) return
    const focus = document.activeElement
    if (focus?.closest('.monaco-editor, .project-panel, [role="listbox"]') || document.querySelector(overlays)) return
    const editingText = focus?.matches('input, textarea, select') || (focus as HTMLElement)?.isContentEditable
    // On Windows Chromium may undo the last text field even after it lost focus.
    if (!editingText && event.altKey && event.key === 'Backspace') {
      event.preventDefault()
      return
    }
    if (event.repeat) return
    const workspace = ui.dockLayout.center.activeTab
    const script = (workspace === 'script' || workspace === 'vnscript') && !ui.isPanelFloating(workspace)
    const keys = (script ? scriptBindings : graphBindings).find(keys => matchesShortcut(event, keys))
    if (!keys) return
    // Save the current document without stealing native text editing or IME commands.
    if (keys !== 'Ctrl+S' && editingText) return
    if ((keys === 'Ctrl+C' || keys === 'Ctrl+X') && !window.getSelection()?.isCollapsed) return
    let run = commands[keys]
    if (script) {
      const action = scriptKeys[keys]
      if (action) {
        const handler = getScriptWorkspaceCommands(workspace)
        if (!handler?.canRun(action)) return
        run = () => handler.run(action)
      }
    } else if (graph.isWritingActiveSceneDocument || graph.isLoadingScene || graph.isRestoring) return
    event.preventDefault()
    event.stopPropagation()
    try {
      void Promise.resolve(run()).catch(error => console.error('[Shortcuts]', error))
    } catch (error) {
      console.error('[Shortcuts]', error)
    }
  }

  onMounted(() => window.addEventListener('keydown', handleKeyDown, true))
  onUnmounted(() => window.removeEventListener('keydown', handleKeyDown, true))
  return clipboard
}
