import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { useNodeGraphStore } from './useNodeGraphStore'
import { useUndoRedoStore } from './useUndoRedoStore'
import { useUIStore } from './useUIStore'

export const useEditorStore = defineStore('editor', () => {
  const nodeGraphStore = useNodeGraphStore()
  const undoRedoStore = useUndoRedoStore()

  const currentFileName = ref<string>('Untitled')
  const isLoading = ref(false)
  const error = ref<string | null>(null)
  const selectedNodeId = ref<string | null>(null)

  const selectedNode = computed(() => {
    if (!selectedNodeId.value) return null
    return nodeGraphStore.nodes.find(n => n.id === selectedNodeId.value) || null
  })

  // 撤销栈由 useUndoRedoStore 的图事件快照维护（基线 + 操作后快照）
  const canUndo = computed(() => undoRedoStore.undoStack.length > 1)
  const canRedo = computed(() => undoRedoStore.redoStack.length > 0)

  const isModified = computed(() => nodeGraphStore.isDirty)

  function selectNode(nodeId: string | null) {
    selectedNodeId.value = nodeId
  }

  function undo() {
    // 属性编辑/拖动是去抖提交的：先把待提交的快照落进历史，再判断能否撤销。
    nodeGraphStore.commitPendingUndo()
    if (undoRedoStore.undoStack.length <= 1) return
    // 撤销 = 弹出当前快照，恢复上一个快照（useUndoRedoStore.undo 已修正语义）
    const previousState = undoRedoStore.undo()
    if (previousState) {
      // DATA-1：撤销结果不是「已保存状态」，必须保持 dirty 以便自动保存接管
      nodeGraphStore.deserializeGraph(JSON.parse(JSON.stringify(previousState)), { markSaved: false })
    }
  }

  function redo() {
    if (undoRedoStore.redoStack.length === 0) return
    const nextState = undoRedoStore.redo()
    if (nextState) {
      nodeGraphStore.deserializeGraph(JSON.parse(JSON.stringify(nextState)), { markSaved: false })
    }
  }

  async function save(): Promise<boolean> {
    // The displayed file name is not a binding to a loaded scene.
    const sceneId = nodeGraphStore.currentSceneId
    if (!sceneId) {
      error.value = null
      useUIStore().openSceneSaveAs()
      return false
    }
    
    isLoading.value = true
    error.value = null
    
    try {
      const { useNodeOperations } = await import('@/composables/useNodeOperations')
      const { saveSceneGraph } = useNodeOperations()
      const saved = await saveSceneGraph(sceneId)
      if (!saved) {
        throw new Error(error.value || 'Failed to save scene graph')
      }
      
      // 清脏由 saveSceneGraph 按 graphRevision 条件执行：保存期间的新编辑必须保持 dirty。

      return true
    } catch (err: any) {
      error.value = err.message || 'Failed to save'
      console.error('Save error:', err)
      return false
    } finally {
      isLoading.value = false
    }
  }

  async function prepareSceneSwitch(): Promise<boolean> {
    if (nodeGraphStore.saveInFlight || nodeGraphStore.isWritingActiveSceneDocument) return false
    if (!nodeGraphStore.isDirty) return true
    return await save() && !nodeGraphStore.isDirty
  }

  async function load(sceneId: string) {
    isLoading.value = true
    error.value = null
    
    try {
      const { useNodeOperations } = await import('@/composables/useNodeOperations')
      const { loadSceneGraph } = useNodeOperations()
      const loaded = await loadSceneGraph(sceneId)
      if (!loaded) {
        throw new Error(error.value || 'Failed to load scene graph')
      }

      // DATA-4：不以「刚加载的图」为基线就清空历史，第一个编辑将无法撤销。
      // restoreScene 内部已经压好基线，这里不再 clearHistory 冲掉它。
      undoRedoStore.initializeWithState({
        nodes: nodeGraphStore.nodes,
        connections: nodeGraphStore.connections,
      })
    } catch (err: any) {
      error.value = err.message || 'Failed to load'
      console.error('Load error:', err)
    } finally {
      isLoading.value = false
    }
  }

  return {
    currentFileName,
    isLoading,
    error,
    selectedNodeId,
    
    selectedNode,
    canUndo,
    canRedo,
    isModified,
    
    selectNode,
    undo,
    redo,
    save,
    prepareSceneSwitch,
    load
  }
})
