import { defineStore } from 'pinia'
import { ref, computed, toRaw } from 'vue'
import type { Editor } from '@baklavajs/core'
import { sceneGraphApi } from '@/api'
import { useUndoRedoStore } from './useUndoRedoStore'
import { useEditorStore } from './useEditorStore'
import { normalizeAssetProperties } from '@/utils/assetPaths'
import { defaultPreferences, editorPreferences, snapPosition } from '@/utils/editorPreferences'
import {
  extractNodeType,
  normalizeNodeType,
  getInterfaceValue,
  getCharacterControlsFromNode,
  buildCharacterControlsForDialogue,
  normalizePortName,
  findInterfaceKey,
  resolveConnectionEndpoint,
} from '@/utils/nodeTypeUtils'

export interface GraphNode {
  id: string
  type: string
  position: { x: number; y: number }
  data: Record<string, any>
}

export interface GraphConnection {
  id: string
  from: { nodeId: string; port: string }
  to: { nodeId: string; port: string }
}

export const useNodeGraphStore = defineStore('nodeGraph', () => {
  const editor = ref<Editor | null>(null)
  const nodes = ref<GraphNode[]>([])
  const connections = ref<GraphConnection[]>([])
  const currentSceneId = ref<string | null>(null)
  const isDirty = ref(false)
  // 场景加载/导入进行中：自动保存必须让位，否则会把空图或半加载图写回磁盘
  const isLoadingScene = ref(false)
  const sceneDocumentWriteId = ref<string | null>(null)
  const isWritingActiveSceneDocument = computed(() =>
    sceneDocumentWriteId.value !== null && sceneDocumentWriteId.value === currentSceneId.value
  )
  // 当前会话内是否见过非空场景：用于识别"空图写盘"事故
  const hasSeenNonEmptyScene = ref(false)

  // Wait for the current profile before allowing any writes, including on hide.
  const autoSaveEnabled = ref(false)
  const autoSaveInterval = ref(defaultPreferences.autoSaveInterval * 1000)
  const isRestoring = ref(false)
  /** 自动保存请求计数器：Toolbar/菜单只发请求，由 BaklavaEditor 结合真实 DOM 尺寸执行 */
  const autoLayoutRequest = ref(0)
  /** 图内容代数：每次用户编辑 +1，用于判断保存期间是否又发生了编辑 */
  const graphRevision = ref(0)
  /** 最近一次成功落盘的代数 */
  const savedRevision = ref(0)
  /** 保存互斥：手动保存与自动保存共用 */
  const saveInFlight = ref(false)
  /** 最近一次保存失败/冲突原因（UI 可显示） */
  const saveError = ref('')
  /** 场景冲突：暂停自动保存，直到重新加载场景 */
  const saveConflict = ref(false)
  /** 后端返回的场景版本；PUT 时回传，冲突则拒绝覆盖 */
  const sceneRevision = ref<string | null>(null)
  /** 场景级配置（背景/BGM/蓝图原点等），保存时原样带回 */
  const sceneConfig = ref<Record<string, any>>({})
  /** 蓝图坐标原点：首次加载/保存时确定，之后不再随窗口高度变化 */
  const blueprintOriginY = ref<number | null>(null)
  /** 加载时跳过了未知节点/端口：禁止保存，避免用残缺图覆盖磁盘 */
  const loadIncomplete = ref(false)
  const incompleteReason = ref('')
  let autoSaveTimer: ReturnType<typeof setInterval> | null = null

  const nodeCount = computed(() => nodes.value.length)
  const connectionCount = computed(() => connections.value.length)

  function clearSelection() {
    const graph = editor.value?.graph as any
    if (graph?.selectedNodes) graph.selectedNodes = []
    useEditorStore().selectNode(null)
  }

  function detachScene() {
    cancelPendingUndo()
    clearSelection()
    currentSceneId.value = null
    sceneRevision.value = null
    sceneConfig.value = {}
    blueprintOriginY.value = null
    hasSeenNonEmptyScene.value = false
    const document = useEditorStore()
    document.currentFileName = 'Untitled'
    document.error = null
    useUndoRedoStore().clearHistory()
  }

  function initializeEditor(editorInstance: Editor) {
    // A fresh Baklava canvas must never inherit the previous document's save target.
    if (editor.value && toRaw(editor.value) !== toRaw(editorInstance)) detachScene()
    editor.value = editorInstance

    editorInstance.graph.events.addNode.subscribe(editorInstance, () => {
      if (isRestoring.value) return
      syncNodes()
      markDirty()
      captureUndoState('Add Node')
      scheduleAutoSave()
    })

    editorInstance.graph.events.removeNode.subscribe(editorInstance, () => {
      if (isRestoring.value) return
      syncNodes()
      markDirty()
      captureUndoState('Remove Node')
      scheduleAutoSave()
    })

    editorInstance.graph.events.addConnection.subscribe(editorInstance, () => {
      if (isRestoring.value) return
      syncConnections()
      markDirty()
      captureUndoState('Add Connection')
      scheduleAutoSave()
    })

    editorInstance.graph.events.removeConnection.subscribe(editorInstance, () => {
      if (isRestoring.value) return
      syncConnections()
      markDirty()
      captureUndoState('Remove Connection')
      scheduleAutoSave()
    })

    startAutoSaveTimer()
  }

  function captureUndoState(description: string) {
    const undoRedoStore = useUndoRedoStore()
    if (!undoRedoStore.isRecording) return
    const serialized = serializeGraph()
    if (serialized) {
      undoRedoStore.pushState(serialized, description)
    }
  }

  // 属性编辑/拖动是高频连续事件：不能在每次 input 都压历史，否则 50 条上限
  // 会被一次输入吞掉。这里在事件停止 700ms 后压入「变更后的当前状态」，
  // 配合 undo 的「弹出当前状态并回到上一状态」语义，撤销/重做都正确。
  let undoCommitTimer: ReturnType<typeof setTimeout> | null = null

  function pushUndoSnapshotIfChanged(description: string) {
    const undoRedoStore = useUndoRedoStore()
    const serialized = serializeGraph()
    if (!serialized) return
    const last = undoRedoStore.undoStack[undoRedoStore.undoStack.length - 1]
    if (last && JSON.stringify(last.nodes) === JSON.stringify(serialized.nodes)
      && JSON.stringify(last.connections) === JSON.stringify(serialized.connections)) return
    undoRedoStore.pushState(serialized, description)
  }

  function scheduleUndoCommit(description = 'Update Property', delayMs = 700) {
    if (isRestoring.value) return
    if (undoCommitTimer !== null) clearTimeout(undoCommitTimer)
    undoCommitTimer = setTimeout(() => {
      undoCommitTimer = null
      pushUndoSnapshotIfChanged(description)
    }, delayMs)
  }

  function commitPendingUndo() {
    if (undoCommitTimer === null) return
    clearTimeout(undoCommitTimer)
    undoCommitTimer = null
    pushUndoSnapshotIfChanged('Update Property')
  }

  function cancelPendingUndo() {
    if (undoCommitTimer === null) return
    clearTimeout(undoCommitTimer)
    undoCommitTimer = null
  }

  function startAutoSaveTimer() {
    if (!autoSaveEnabled.value || autoSaveTimer !== null) return

    autoSaveTimer = setInterval(() => {
      if (autoSaveEnabled.value && isDirty.value && currentSceneId.value
        && !saveInFlight.value && !isRestoring.value && !isLoadingScene.value && !loadIncomplete.value) {
        performAutoSave()
      }
    }, autoSaveInterval.value)
  }

  function stopAutoSaveTimer() {
    if (autoSaveTimer !== null) {
      clearInterval(autoSaveTimer)
      autoSaveTimer = null
    }
  }

  function scheduleAutoSave() {
    if (!autoSaveEnabled.value || !currentSceneId.value || !isDirty.value) return

    if (autoSaveTimer === null) {
      startAutoSaveTimer()
    }
  }

  async function performAutoSave() {
    if (!autoSaveEnabled.value) return
    const sceneId = currentSceneId.value
    if (!sceneId || !editor.value || saveInFlight.value || isWritingActiveSceneDocument.value) return
    // 双重检查：定时器触发瞬间可能正处于场景切换/加载中途
    if (isRestoring.value || isLoadingScene.value) return
    // P0-4：加载时跳过了未知节点/端口，内存图是残缺的，绝不能用它覆盖磁盘。
    if (loadIncomplete.value) {
      console.warn('[NodeGraphStore] Auto-save skipped: scene loaded incompletely —', incompleteReason.value)
      return
    }
    // 冲突未解决前继续自动保存只会不断 409，暂停到用户重新加载场景。
    if (saveConflict.value) return

    const revisionAtStart = graphRevision.value
    saveInFlight.value = true
    saveError.value = ''

    try {
      // BUG-AUTOSAVE-2：自动保存曾经自己拼 payload：
      //   - 写的是编辑器坐标，而手动保存/加载用的是蓝图坐标（y 减去半个画布高度）；
      //   - 丢掉了 nextNodeUuids，流程连线在自动保存后消失。
      // 两条写路径不一致的后果是「自动保存一次、重开场景整张图下移一次」，
      // 而且每会话累计漂移。这里改为直接复用与手动保存完全相同的序列化。
      const { serializeSceneForSave } = await import('../composables/useNodeOperations')
      if (!autoSaveEnabled.value) return
      const graphData = editor.value ? serializeSceneForSave(editor.value as any, sceneId) : null
      if (!graphData) return
      // 序列化后场景已经切换（恢复了其他场景）时放弃本次保存，避免用旧场景内容覆盖新场景
      if (sceneId !== currentSceneId.value || isRestoring.value || isLoadingScene.value || isWritingActiveSceneDocument.value) return
      // 空图守卫：编辑器图为空但当前会话曾见过非空场景（典型为加载失败后的半状态），
      // 自动保存拒绝写入，防止空图覆盖磁盘上的完整场景（手动保存不受限，由用户确认）
      if (graphData.nodes.length === 0 && hasSeenNonEmptyScene.value) {
        console.warn('[NodeGraphStore] Auto-save skipped: empty graph while scene previously had nodes')
        return
      }

      const response = await sceneGraphApi.put(sceneId, {
        ...graphData,
        id: sceneId,
        revision: sceneRevision.value,
        sceneConfig: {
          ...sceneConfig.value,
          ...(graphData.sceneConfig || {}),
        },
      })
      if (currentSceneId.value !== sceneId) return
      const saved = (response as any)?.data?.data ?? (response as any)?.data
      if (saved && typeof saved === 'object' && typeof saved.revision === 'string') {
        sceneRevision.value = saved.revision
      }

      // BUG-AUTOSAVE-3：只有「序列化之后没有再编辑」才能清脏。
      // 旧实现在 PUT 返回后无条件 isDirty=false，保存期间输入的台词会被
      // 当作已保存，关窗口即丢。
      if (currentSceneId.value === sceneId && graphRevision.value === revisionAtStart) {
        isDirty.value = false
        savedRevision.value = revisionAtStart
      }
      window.dispatchEvent(new CustomEvent('visunovia:scene-saved', { detail: { sceneId } }))
      console.log('[NodeGraphStore] Auto-save completed:', sceneId)
    } catch (error: any) {
      // 异常可能来源：网络请求失败、后端服务不可用、自动保存期间数据被修改
      saveError.value = String(error?.message || error)
      console.warn('[NodeGraphStore] Auto-save failed, will retry on next interval:', error)
      if (error?.status === 409 || error?.code === 'SCENE_CONFLICT') {
        saveConflict.value = true
        saveError.value = '场景已在其他窗口被修改，自动保存已暂停，请重新加载后再编辑。'
        window.dispatchEvent(new CustomEvent('visunovia:scene-conflict', { detail: { sceneId, error } }))
      }
    } finally {
      saveInFlight.value = false
    }
  }

  function extractSubTypeFromNode(editorInstance: Editor, nodeId: string): string | undefined {
    const node = editorInstance.graph.nodes.find(n => n.id === nodeId)
    if (!node?.inputs?.subType) return undefined

    const subTypeInput = (node.inputs as any).subType
    return subTypeInput?.value ?? undefined
  }

  function extractPropertiesFromNode(editorInstance: Editor, nodeId: string): Record<string, any> {
    const node = editorInstance.graph.nodes.find(n => n.id === nodeId)
    if (!node?.inputs) return {}

    const properties: Record<string, any> = {}

    Object.entries(node.inputs as Record<string, any>).forEach(([key, iface]) => {
      // 跳过执行端口和子类型选择器，只提取动态属性值
      if (key === 'exec_in' || key === 'execIn' || key.startsWith('characterControl') || key === 'subType') return

      if (iface?.value !== undefined) {
        properties[key] = iface.value
      }
    })

    if (normalizeNodeType(extractNodeType(node)) === 'CharacterControlNode') {
      const controls = getCharacterControlsFromNode(node)
      properties.characterControls = controls
      properties.characterControlsJson = JSON.stringify(controls)
    }

    if (normalizeNodeType(extractNodeType(node)) === 'DialogueNode') {
      const characterControls = buildCharacterControlsForDialogue(editorInstance, node)
      if (characterControls.length > 0) {
        properties.characterControls = characterControls
      }
    }

    return properties
  }

  function syncNodes() {
    if (!editor.value) return

    nodes.value = editor.value.graph.nodes.map(node => ({
      id: node.id,
      type: node.type,
      subType: extractSubTypeFromNode(editor.value as Editor, node.id),
      position: { x: node.position.x, y: node.position.y },
      data: {
        ...normalizeAssetProperties(extractPropertiesFromNode(editor.value as Editor, node.id)),
        subType: extractSubTypeFromNode(editor.value as Editor, node.id),
      }
    } as any))
    if (nodes.value.length > 0) hasSeenNonEmptyScene.value = true
  }

  function syncConnections() {
    if (!editor.value) return

    connections.value = editor.value.graph.connections.map(conn => {
      const source = resolveConnectionEndpoint(editor.value as Editor, conn.from, 'output')
      const target = resolveConnectionEndpoint(editor.value as Editor, conn.to, 'input')

      return {
        id: `${source.nodeId}:${source.portKey}->${target.nodeId}:${target.portKey}`,
        from: {
          nodeId: source.nodeId,
          port: source.portKey
        },
        to: {
          nodeId: target.nodeId,
          port: target.portKey
        }
      }
    })
  }

  /**
   * 为新节点找一个不重叠的落点。
   * 调用方未指定坐标时（快捷键、菜单、脚本），旧实现固定放在 (0,0) 与起始节点重叠；
   * 这里优先放到当前选中节点右侧，否则按网格扫描空位。
   */
  function findFreeNodePosition(): { x: number; y: number } {
    const graph = editor.value?.graph as any
    const defaultWidth = editorPreferences.value.defaultNodeSize
    const defaultHeight = 150
    const gapX = 72
    const gapY = 48
    const originX = 260
    const originY = 80

    const selected = graph?.selectedNodes?.[0]
    if (selected?.position) {
      return { x: Number(selected.position.x || 0) + Number(selected.width || defaultWidth) + gapX, y: Number(selected.position.y || 0) }
    }

    const occupied = (graph?.nodes || []).map((node: any) => ({
      x: Number(node?.position?.x || 0),
      y: Number(node?.position?.y || 0),
      width: Number(node?.width || defaultWidth),
      height: defaultHeight,
    }))

    const overlaps = (x: number, y: number) => occupied.some((item: any) => (
      x < item.x + item.width + gapX &&
      x + defaultWidth + gapX > item.x &&
      y < item.y + item.height + gapY &&
      y + defaultHeight + gapY > item.y
    ))

    for (let row = 0; row < 30; row += 1) {
      for (let column = 0; column < 30; column += 1) {
        const x = originX + column * (defaultWidth + gapX)
        const y = originY + row * (defaultHeight + gapY)
        if (!overlaps(x, y)) return { x, y }
      }
    }

    return { x: originX, y: originY + (graph?.nodes?.length || 0) * 24 }
  }

  function addNode(type: string, position?: { x: number; y: number }) {
    if (!editor.value) return null

    const nodeTypeInfo = editor.value.nodeTypes.get(type)
    if (nodeTypeInfo) {
      const node = new nodeTypeInfo.type()
      const freePosition = position ?? findFreeNodePosition()
      node.position = !position && editorPreferences.value.snapToGrid ? snapPosition(freePosition) : freePosition
      editor.value.graph.addNode(node)
      return node
    }

    return null
  }

  function removeNode(nodeId: string) {
    if (!editor.value) return

    const node = editor.value.graph.nodes.find(n => n.id === nodeId)
    if (node) {
      editor.value.graph.removeNode(node as any)
    }
  }

  function updateNodeProperty(_nodeId: string, _propertyName: string, _value: any) {
    markDirty()
    captureUndoState('Update Property')
  }

  function markDirty() {
    if (isRestoring.value) return
    isDirty.value = true
    graphRevision.value += 1
    scheduleAutoSave()
  }

  function alignNodesToGrid(gridSize = editorPreferences.value.gridSize) {
    if (!editor.value) return 0

    const normalizedGridSize = Math.max(1, Number(gridSize) || editorPreferences.value.gridSize)
    const graph = editor.value.graph as any
    const selectedNodes = Array.isArray(graph.selectedNodes) && graph.selectedNodes.length > 0
      ? graph.selectedNodes
      : graph.nodes

    const targetNodes = selectedNodes.filter((node: any) => node?.position)
    if (targetNodes.length === 0) return 0

    const movedNodes = targetNodes.filter((node: any) => {
      const { x, y } = snapPosition(node.position, normalizedGridSize)
      return x !== node.position.x || y !== node.position.y
    })

    if (movedNodes.length === 0) return 0

    movedNodes.forEach((node: any) => {
      node.position = snapPosition(node.position, normalizedGridSize)
    })

    syncNodes()
    markDirty()
    // 撤销栈语义是「栈顶 = 当前状态」：变更后压入，undo 弹出它并回到上一状态。
    captureUndoState(movedNodes.length > 1 ? 'Align Nodes to Grid' : 'Align Node to Grid')
    return movedNodes.length
  }

  /** 请求一次自动布局（由画布组件执行，以便测量真实节点尺寸） */
  function requestAutoLayout() {
    autoLayoutRequest.value += 1
  }

  /**
   * 应用一批节点坐标（自动布局/对齐等批处理共用）。
   * 只在确有变化时记录撤销点，避免「点一下按钮就多一步撤销」。
   */
  function applyNodeLayout(
    positions: Record<string, { x: number; y: number }>,
    description = 'Auto Layout'
  ): number {
    if (!editor.value) return 0

    const graph = editor.value.graph as any
    const targets = (graph.nodes || []).filter((node: any) => node?.position && positions[node.id])
    const moved = targets.filter((node: any) => {
      const target = positions[node.id]
      return Math.round(node.position.x) !== Math.round(target.x) || Math.round(node.position.y) !== Math.round(target.y)
    })
    if (moved.length === 0) return 0

    moved.forEach((node: any) => {
      const target = positions[node.id]
      node.position = { x: target.x, y: target.y }
    })
    syncNodes()
    markDirty()
    captureUndoState(description)
    return moved.length
  }

  function serializeGraph() {
    if (!editor.value) return null

    syncNodes()
    syncConnections()

    return {
      nodes: nodes.value,
      connections: connections.value
    }
  }

  /**
   * 用一整套节点/连线数据重建编辑器图。
   *
   * DATA-1：`markSaved` 决定这次重建是否代表「已保存状态」。
   * 只有「加载场景 / 新建空场景」才应标记为干净；撤销/重做是把图恢复到历史状态，
   * 其结果与磁盘内容不再一致，必须保持 dirty，否则自动保存会跳过、
   * `[*]` 未保存标记消失，关闭窗口即丢失撤销结果。
   */
  function deserializeGraph(
    data: { nodes: GraphNode[]; connections: GraphConnection[] },
    { markSaved = true }: { markSaved?: boolean } = {}
  ) {
    if (!editor.value) return

    cancelPendingUndo()
    clearSelection()
    const undoRedoStore = useUndoRedoStore()
    const wasRestoring = isRestoring.value
    isRestoring.value = true
    undoRedoStore.setRecording(false)

    try {
      editor.value.graph.nodes.slice().forEach(node => {
        editor.value!.graph.removeNode(node as any)
      })

      data.nodes.forEach(nodeData => {
        const nodeTypeInfo = editor.value!.nodeTypes.get(nodeData.type)
        if (nodeTypeInfo) {
          const node = new nodeTypeInfo.type()
          node.id = nodeData.id
          node.position = nodeData.position
          // 同步接口 nodeId，避免构造期随机 UUID 残留（见 useNodeOperations.deserializeToEditor）
          for (const iface of Object.values((node as any).inputs || {})) (iface as any).nodeId = node.id
          for (const iface of Object.values((node as any).outputs || {})) (iface as any).nodeId = node.id
          editor.value!.graph.addNode(node as any)

          // 先恢复子类型，让动态节点创建该类型的字段，再写入各字段的值。
          const { speakerCharacterId, ...properties } = nodeData.data || {}
          // Restore the binding last. Changes to slot/name intentionally unbind the actor.
          Object.entries({ subType: properties.subType, ...properties, speakerCharacterId }).forEach(([key, value]) => {
            const iface = (node.inputs as any)?.[key]
            if (!iface || value === undefined) return

            if (typeof iface.setValue === 'function') {
              iface.setValue(value)
            } else {
              iface.value = value
            }
          })

          ;(node as any).data = {
            ...(node as any).data || {},
            ...(nodeData.data || {}),
          }
        }
      })

      data.connections.forEach(connData => {
        try {
          const fromNode = editor.value!.graph.nodes.find(n => n.id === connData.from.nodeId)
          const toNode = editor.value!.graph.nodes.find(n => n.id === connData.to.nodeId)

          if (fromNode && toNode) {
            editor.value!.graph.addConnection(
              fromNode.outputs[connData.from.port],
              toNode.inputs[connData.to.port]
            )
          }
        } catch (e) {
          // 异常可能来源：连接端口不存在、节点已被删除、数据格式不匹配
          console.error('[NodeGraphStore] Failed to restore connection:', e)
        }
      })

      syncNodes()
      syncConnections()
      isDirty.value = !markSaved
      if (markSaved) {
        graphRevision.value = 0
        savedRevision.value = 0
        loadIncomplete.value = false
        incompleteReason.value = ''
        saveConflict.value = false
        saveError.value = ''
      } else {
        graphRevision.value += 1
      }
    } catch (error) {
      // 异常可能来源：反序列化过程中节点创建失败、图结构损坏
      console.error('[NodeGraphStore] Failed to deserialize graph:', error)
    } finally {
      undoRedoStore.setRecording(true)
      isRestoring.value = wasRestoring
    }
  }

  async function restoreScene<T>(sceneId: string, restore: () => Promise<T>): Promise<T> {
    cancelPendingUndo()
    clearSelection()
    const previousSceneId = currentSceneId.value
    const wasRestoring = isRestoring.value
    isRestoring.value = true
    isDirty.value = false

    try {
      const result = await restore()
      currentSceneId.value = sceneId
      isDirty.value = false
      graphRevision.value = 0
      savedRevision.value = 0
      loadIncomplete.value = false
      incompleteReason.value = ''
      saveConflict.value = false
      saveError.value = ''
      // 场景切换后重置空图基线（新场景可能确实为空）
      hasSeenNonEmptyScene.value = (editor.value?.graph.nodes.length ?? 0) > 0
      // DATA-3 / DATA-4：切换场景必须重置撤销栈，并以「刚加载的状态」为基线。
      //  - 不复位 → 在场景 B 按 Ctrl+Z 会恢复场景 A 的节点，随后被自动保存写进
      //    sceneB.lor（跨场景静默数据污染）。
      //  - 不压基线 → canUndo 需要 length > 1，导致每个场景的第一次编辑无法撤销。
      syncNodes()
      syncConnections()
      useUndoRedoStore().initializeWithState({ nodes: nodes.value, connections: connections.value })
      return result
    } catch (error) {
      currentSceneId.value = previousSceneId
      throw error
    } finally {
      isRestoring.value = wasRestoring
    }
  }

  function markClean() {
    isDirty.value = false
    savedRevision.value = graphRevision.value
  }

  /** 只有图内容代数未变时才清脏（保存期间的新编辑必须继续保持 dirty） */
  function markCleanIfUnchanged(revisionAtStart: number): boolean {
    if (graphRevision.value !== revisionAtStart) return false
    isDirty.value = false
    savedRevision.value = revisionAtStart
    return true
  }

  function setAutoSave(enabled: boolean, intervalMs?: number) {
    const intervalChanged = intervalMs !== undefined && intervalMs !== autoSaveInterval.value
    autoSaveEnabled.value = enabled
    if (intervalMs !== undefined) {
      autoSaveInterval.value = intervalMs
    }

    if (enabled) {
      // 改间隔必须重建定时器：旧实现 startAutoSaveTimer() 在 timer 已存在时
      // 直接 return，设置页改完要重启编辑器才生效。
      if (intervalChanged) stopAutoSaveTimer()
      startAutoSaveTimer()
    } else {
      stopAutoSaveTimer()
    }
  }

  function cleanup() {
    stopAutoSaveTimer()
    cancelPendingUndo()
  }

  /**
   * 启用自动保存时立即把待保存内容落盘。
   * 返回 promise 便于调用方 await；内部复用 performAutoSave 的全套守卫。
   */
  async function flushAutoSave() {
    if (!autoSaveEnabled.value || !isDirty.value || !currentSceneId.value) return
    await performAutoSave()
  }

  let unloadGuardInstalled = false

  /**
   * DATA-2：自动保存启用时在「页面隐藏」和「即将卸载」两个时机冲刷。
   * 关闭自动保存也要保留未保存确认框。
   *  - 隐藏：切标签/最小化时先存，缩小丢失窗口；
   *  - 卸载：尽力同步发起保存，并阻止卸载以弹出确认（主进程侧
   *    will-prevent-unload 给出原生对话框）。
   */
  function installUnloadGuard() {
    if (unloadGuardInstalled || typeof window === 'undefined') return
    unloadGuardInstalled = true

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flushAutoSave()
    })

    window.addEventListener('beforeunload', (event) => {
      if (!isDirty.value) return
      void flushAutoSave()
      event.preventDefault()
      // 兼容旧版 Chromium：返回值非空才会真正阻止卸载
      event.returnValue = ''
    })
  }

  return {
    editor,
    nodes,
    connections,
    currentSceneId,
    isDirty,
    isLoadingScene,
    sceneDocumentWriteId,
    isWritingActiveSceneDocument,
    autoSaveEnabled,
    autoSaveInterval,
    isRestoring,
    autoLayoutRequest,
    graphRevision,
    savedRevision,
    saveInFlight,
    saveError,
    saveConflict,
    sceneRevision,
    sceneConfig,
    blueprintOriginY,
    loadIncomplete,
    incompleteReason,

    nodeCount,
    connectionCount,

    initializeEditor,
    detachScene,
    syncNodes,
    syncConnections,
    addNode,
    removeNode,
    updateNodeProperty,
    markDirty,
    alignNodesToGrid,
    requestAutoLayout,
    applyNodeLayout,
    serializeGraph,
    deserializeGraph,
    restoreScene,
    markClean,
    markCleanIfUnchanged,
    scheduleUndoCommit,
    commitPendingUndo,
    cancelPendingUndo,
    setAutoSave,
    flushAutoSave,
    installUnloadGuard,
    cleanup
  }
})
