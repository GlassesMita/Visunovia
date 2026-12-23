import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useEditorStore } from '@/stores/useEditorStore'
import { useUndoRedoStore } from '@/stores/useUndoRedoStore'
import { useCharacterStore } from '@/stores/useCharacterStore'
import { sceneGraphApi } from '@/api'
import { tSync } from '@/services/translationService'
import { toRaw } from 'vue'
import type { Editor } from '@baklavajs/core'
import { normalizeAssetProperties } from '@/utils/assetPaths'
import {
  extractNodeType,
  normalizeNodeType,
  getInterfaceValue,
  parseCharacterControls,
  normalizeCharacterControl,
  getCharacterControlsFromNode,
  buildCharacterControlsForDialogue,
  findInterfaceKey,
  normalizePortName,
  resolveConnectionEndpoint,
} from '@/utils/nodeTypeUtils'

export interface SerializedNode {
  /** 节点唯一标识符（UUID） */
  uuid: string
  /** 节点类型名称 */
  nodeType: string
  /** 节点子类型 */
  subType?: string
  /** 蓝图视图中的绝对坐标位置 */
  position: { x: number; y: number }
  /** 节点属性 */
  properties: Record<string, any>
  /** 下一个执行步骤的节点 UUID 列表 */
  nextNodeUuids: string[]
  /** 兼容旧代码的 id 属性 */
  id: string
}

export interface SerializedConnection {
  /** 连线唯一标识符（UUID） */
  uuid: string
  /** 源节点 UUID */
  sourceNodeUuid: string
  /** 源端口名称 */
  sourcePort: string
  /** 目标节点 UUID */
  targetNodeUuid: string
  /** 目标端口名称 */
  targetPort: string
  /** 兼容旧代码的属性 */
  id: string
  source: string
  target: string
}

export interface SerializedSceneGraph {
  id: string
  nodes: SerializedNode[]
  connections: SerializedConnection[]
  /** 场景级配置（背景/BGM/蓝图原点等）；后端原样写回 .lor */
  sceneConfig?: Record<string, any>
  /** 场景内容版本：保存时回传，后端据此拒绝覆盖并发修改 */
  revision?: string | null
}

function getEditorInstance(): Editor | null {
  return (window as any).__editor as Editor | null
}

function extractSubType(node: any): string | undefined {
  const subTypeInterface = node.inputs?.subType
  if (subTypeInterface && subTypeInterface.value !== undefined) {
    return subTypeInterface.value
  }
  return undefined
}

function extractNodeProperties(node: any): Record<string, any> {
  const properties: Record<string, any> = {}
  
  if (!node.inputs) return properties
  
  Object.entries(node.inputs).forEach(([key, iface]: [string, any]) => {
    if (key === 'exec_in' || key === 'execIn' || key.startsWith('characterControl') || key === 'subType') return
    
    if (iface && iface.value !== undefined) {
      properties[key] = iface.value
    }
  })

  if (normalizeNodeType(extractNodeType(node)) === 'DialogueNode') {
    const speakers = ['speaker', 'speaker2', 'speaker3', 'speaker4', 'speaker5']
      .map(key => String(properties[key] ?? '').trim())
      .filter(Boolean)
      .slice(0, 5)
    const dialogueCharacters = [1, 2, 3, 4, 5, 6]
      .map(index => {
        const suffix = index === 1 ? '' : String(index)
        return {
          speaker: String(properties[`speaker${suffix}`] ?? '').trim(),
          sprite: String(properties[`sprite${index}`] ?? '').trim(),
          voice: String(properties[`voice${index}`] ?? properties[`voice${suffix}`] ?? '').trim(),
          slot: String(index),
        }
      })
      .filter(item => item.speaker || item.sprite || item.voice)

    if (speakers.length > 0) {
      properties.speakers = speakers
      properties.speaker = speakers[0]
    }

    if (dialogueCharacters.length > 0) {
      properties.dialogueCharacters = dialogueCharacters
      properties.sprites = dialogueCharacters
        .filter(item => item.sprite)
        .map((item, index) => ({ path: item.sprite, character: item.speaker, position: 'center', layer: index }))
      properties.voices = dialogueCharacters
        .filter(item => item.voice)
        .map(item => ({ speaker: item.speaker, slot: item.slot, path: item.voice }))
    }
  }
  
  return properties
}

function setInterfaceValue(iface: any, value: any) {
  if (!iface || value === undefined) return

  if (typeof iface.setValue === 'function') {
    iface.setValue(value)
    return
  }

  iface.value = value
}

function resolvePort(ports: Record<string, any> | undefined, requestedName: string | undefined, direction: 'input' | 'output') {
  if (!ports) return undefined
  if (requestedName && ports[requestedName]) return ports[requestedName]

  const normalizedName = normalizePortName(requestedName, ports)
  if (normalizedName && ports[normalizedName]) return ports[normalizedName]

  const aliases = direction === 'input'
    ? ['execIn', 'exec_in']
    : ['execOut', 'exec_out', 'controlOut']

  for (const alias of aliases) {
    if (ports[alias]) return ports[alias]
  }

  return undefined
}

function normalizeBlueprintPosition(position: { x: number; y: number } | undefined) {
  return {
    x: Math.max(0, Number(position?.x ?? 0)),
    y: Number(position?.y ?? 0),
  }
}

function clearEditorGraph(editor: Editor) {
  const graph = editor.graph as any
  if (typeof graph.clear === 'function') {
    graph.clear()
  } else {
    if (Array.isArray(graph.connections)) graph.connections.splice(0, graph.connections.length)
    else graph.connections = []
    if (Array.isArray(graph.nodes)) graph.nodes.splice(0, graph.nodes.length)
    else graph.nodes = []
  }

  if (Array.isArray(graph.connections)) graph.connections.length = 0
  if (Array.isArray(graph.nodes)) graph.nodes.length = 0
}

function currentCanvasOriginY(): number {
  const editorElement = document.querySelector<HTMLElement>('.baklava-editor-wrapper, .baklava-editor')
  // 切到 VNScript 时蓝图仍挂载，但其高度为 0，改用可见的中央工作区高度。
  const height = editorElement?.clientHeight || editorElement?.closest<HTMLElement>('.center-body')?.clientHeight || window.innerHeight
  return height / 2
}

/**
 * 蓝图坐标原点。旧实现每次都取当前画布高度的一半：保存与加载时窗口/停靠栏
 * 尺寸一旦不同，整张图就会纵向漂移 (h_load - h_save)/2，反复保存会累积。
 * 现在首次加载/保存时把原点写进 sceneConfig.blueprintOriginY，后续读写都用
 * 同一份值；没有记录的历史场景才退回当前画布高度。
 */
function getBlueprintOriginY(): number {
  const stored = useNodeGraphStore().blueprintOriginY
  return typeof stored === 'number' && Number.isFinite(stored) ? stored : currentCanvasOriginY()
}

function editorToBlueprintPosition(position: { x: number; y: number } | undefined) {
  const normalized = normalizeBlueprintPosition(position)
  return {
    x: normalized.x,
    y: normalized.y - getBlueprintOriginY(),
  }
}

function blueprintToEditorPosition(position: { x: number; y: number } | undefined) {
  const normalized = normalizeBlueprintPosition(position)
  return {
    x: normalized.x,
    y: normalized.y + getBlueprintOriginY(),
  }
}

// BUG-AUTOSAVE-2：自动保存必须复用这份序列化（蓝图坐标 + nextNodeUuids），
// 否则自动保存写编辑器坐标、手动保存写蓝图坐标，重开场景后整张图会下移半个画布。
export function serializeEditorGraph(editor: Editor): SerializedSceneGraph {
  const nodes: SerializedNode[] = editor.graph.nodes.map((node) => {
    const nodeType = normalizeNodeType(extractNodeType(node))
    const properties = normalizeAssetProperties(extractNodeProperties(node))
    if (nodeType === 'CharacterControlNode') {
      const characterControls = getCharacterControlsFromNode(node)
      properties.characterControls = characterControls
      properties.characterControlsJson = JSON.stringify(characterControls)
      properties.tlorFormatVersion = '1.1'
    }
    if (nodeType === 'DialogueNode') {
      const characterControls = buildCharacterControlsForDialogue(editor, node)
      if (characterControls.length > 0) {
        properties.characterControls = characterControls
      }
    }

    return {
      uuid: node.id,
      id: node.id,
      nodeType,
      subType: extractSubType(node),
      position: editorToBlueprintPosition(node.position),
      properties,
      nextNodeUuids: (node as any).nextNodeUuids || []
    }
  })
  
  const connections: SerializedConnection[] = editor.graph.connections.map((conn) => {
    const source = resolveConnectionEndpoint(editor, conn.from, 'output')
    const target = resolveConnectionEndpoint(editor, conn.to, 'input')
    const id = `${source.nodeId}:${source.portKey}->${target.nodeId}:${target.portKey}`

    return {
      uuid: id,
      id,
      sourceNodeUuid: source.nodeId,
      source: source.nodeId,
      sourcePort: source.portKey,
      targetNodeUuid: target.nodeId,
      target: target.nodeId,
      targetPort: target.portKey
    }
  })
  
  return {
    id: '',
    nodes,
    connections
  }
}

interface LinkedLayoutBaseline {
  sceneId: string
  savedGraph: SerializedSceneGraph
  canvasSignature: string
  canvasPositions: Map<string, { x: number; y: number }>
}

const linkedLayoutBaselines = new WeakMap<Editor, LinkedLayoutBaseline>()

function canvasContentSignature(graph: SerializedSceneGraph) {
  return JSON.stringify({
    nodes: graph.nodes.map(({ position: _position, ...node }) => node),
    connections: graph.connections,
  })
}

function rememberLinkedLayoutBaseline(editor: Editor, sceneId: string, savedGraph: SerializedSceneGraph) {
  linkedLayoutBaselines.set(toRaw(editor), {
    sceneId,
    savedGraph,
    canvasSignature: canvasContentSignature(serializeEditorGraph(editor)),
    canvasPositions: new Map(editor.graph.nodes.map(node => [node.id, { ...node.position! }])),
  })
}

export function serializeSceneForSave(editor: Editor, sceneId: string): SerializedSceneGraph {
  const draft = serializeEditorGraph(editor)
  const nodeGraphStore = useNodeGraphStore()
  const sceneConfig = {
    ...nodeGraphStore.sceneConfig,
    ...(draft.sceneConfig || {}),
    blueprintOriginY: getBlueprintOriginY(),
  }
  const baseline = linkedLayoutBaselines.get(toRaw(editor))
  if (baseline?.sceneId !== sceneId || baseline.canvasSignature !== canvasContentSignature(draft)) {
    return { ...draft, sceneConfig }
  }

  // Canvas inputs supply defaults when they are displayed. For a position-only edit,
  // retain the persisted node data and ports so those defaults are not new script semantics.
  const currentPositions = new Map(editor.graph.nodes.map(node => [node.id, node.position]))
  return {
    ...baseline.savedGraph,
    sceneConfig,
    nodes: baseline.savedGraph.nodes.map(node => {
      const before = baseline.canvasPositions.get(node.id)
      const after = currentPositions.get(node.id)
      if (!before || !after) return node
      return {
        ...node,
        position: {
          x: node.position.x + (after.x - before.x),
          y: node.position.y + (after.y - before.y),
        },
      }
    }),
  }
}

/**
 * 同步恢复单个节点的属性（假设动态接口已重建完成）
 * 供 deserializeToEditor 的批量阶段调用，避免逐节点 50ms 串行等待
 * （串行等待在后台标签页会被浏览器节流放大，导致加载"卡死"数分钟）
 */
export function restoreNodePropertiesSync(
  editor: Editor,
  nodeId: string,
  nodeType: string,
  subType: string | undefined,
  properties: Record<string, any>
) {
  const node = editor.graph.nodes.find((n) => n.id === nodeId)
  if (!node || !node.inputs) return

  ;(node as any).data = {
    ...((node as any).data || {}),
    ...(properties || {}),
    subType,
  }

  const normalizedType = normalizeNodeType(nodeType)
  const normalizedProperties = { ...properties }
  if (normalizedType === 'CharacterControlNode') {
    const controls = parseCharacterControls(normalizedProperties.characterControls || normalizedProperties.characterControlsJson)
      .map((control, index) => normalizeCharacterControl(control, String(index + 1)))
    if (controls.length > 0) {
      normalizedProperties.characterControls = controls
      normalizedProperties.characterControlsJson = JSON.stringify(controls)
      ;(node as any).data = {
        ...((node as any).data || {}),
        ...normalizedProperties,
      }
    }
  }

  Object.entries(normalizedProperties).forEach(([propName, propValue]) => {
    if (propName === 'subType' || propName === 'speakerCharacterId') return
    const iface = (node.inputs as any)[propName]
    if (iface && propValue !== undefined) {
      try {
        setInterfaceValue(iface, propValue)
      } catch (e) {
        console.warn(`[useNodeOperations] Failed to restore property "${propName}":`, e)
      }
    }
  })
  // 先恢复槽位和外部角色名，再恢复动态绑定，避免依赖 .lor 的字段顺序。
  if (normalizedType === 'DialogueNode') {
    setInterfaceValue(node.inputs.speakerCharacterId, normalizedProperties.speakerCharacterId)
  }
}

export interface DeserializeStats {
  nodesLoaded: number
  connectionsLoaded: number
  skippedNodes: Array<{ id: string; type: string; reason: string }>
  skippedConnections: Array<{ id: string; from: string; to: string; reason: string }>
}

async function deserializeToEditor(editor: Editor, data: SerializedSceneGraph, options: { shouldAbort?: () => boolean } = {}): Promise<DeserializeStats> {
  const stats: DeserializeStats = { nodesLoaded: 0, connectionsLoaded: 0, skippedNodes: [], skippedConnections: [] }
  const shouldAbort = options.shouldAbort || (() => false)
  clearEditorGraph(editor)
  if (shouldAbort()) return stats

  for (const nodeData of data.nodes) {
    if (shouldAbort()) return stats
    const rawType = nodeData.nodeType || (nodeData as any).type
    const normalizedNodeType = normalizeNodeType(rawType)
    const nodeTypeInfo = editor.nodeTypes.get(normalizedNodeType)
    if (!nodeTypeInfo) {
      console.warn(`[useNodeOperations] Unknown node type: ${rawType} (node ${nodeData.uuid || nodeData.id})`)
      stats.skippedNodes.push({ id: String(nodeData.uuid || nodeData.id), type: String(rawType), reason: `未注册的节点类型 ${rawType}` })
      continue
    }

    const node = new nodeTypeInfo.type()
    node.id = nodeData.uuid || nodeData.id
    node.position = blueprintToEditorPosition(nodeData.position)
    // BaklavaJS 的 addNode 不会重刷接口 nodeId（只在构造时赋值一次）。
    // 构造后修改 node.id 会让接口 nodeId 保持为构造期的随机 UUID，
    // 导致 addConnection 内部 findNodeById 失效——必须在 addNode 前同步。
    for (const iface of Object.values((node as any).inputs || {})) (iface as any).nodeId = node.id
    for (const iface of Object.values((node as any).outputs || {})) (iface as any).nodeId = node.id

    // 保存 nextNodeUuids 到节点对象上，供后续使用
    ;(node as any).nextNodeUuids = nodeData.nextNodeUuids || []

    editor.graph.addNode(node as any)
    stats.nodesLoaded += 1
  }

  await new Promise((resolve) => setTimeout(resolve, 100))
  if (shouldAbort()) return stats

  // 阶段一：统一设置所有节点的 subType（触发动态节点接口重建，一次性等待）
  for (const nodeData of data.nodes) {
    if (stats.skippedNodes.some(item => item.id === (nodeData.uuid || nodeData.id))) continue
    const nodeId = nodeData.uuid || nodeData.id
    const node = editor.graph.nodes.find((n) => n.id === nodeId)
    if (!node) continue
    const raw = nodeData as any
    const subType = nodeData.subType || raw.data?.subType || raw.properties?.subType
    if (subType && (node as any).inputs?.subType) {
      setInterfaceValue((node as any).inputs.subType, subType)
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 80))
  if (shouldAbort()) return stats

  // 阶段二：批量写入其余属性值（无逐节点等待，避免后台标签页 setTimeout 节流放大）
  for (const nodeData of data.nodes) {
    if (shouldAbort()) return stats
    const nodeId = nodeData.uuid || nodeData.id
    if (stats.skippedNodes.some(item => item.id === nodeId)) continue
    const raw = nodeData as any
    const subType = nodeData.subType || raw.data?.subType || raw.properties?.subType
    const properties = nodeData.properties || raw.data || {}
    restoreNodePropertiesSync(
      editor,
      nodeId,
      normalizeNodeType(nodeData.nodeType || raw.type),
      subType,
      properties
    )
  }

  await new Promise((resolve) => setTimeout(resolve, 60))
  if (shouldAbort()) return stats

  for (const connData of (data.connections?.length ? data.connections : (data as any).edges || [])) {
    if (shouldAbort()) return stats
    const connLabel = () => `${(connData as any).sourceNodeUuid || (connData as any).from?.nodeId} → ${(connData as any).targetNodeUuid || (connData as any).to?.nodeId}`
    try {
      const raw = connData as any
      const sourceUuid = connData.sourceNodeUuid || connData.source || connData.from?.nodeId || (typeof connData.from === 'string' ? connData.from : '')
      const targetUuid = connData.targetNodeUuid || connData.target || connData.to?.nodeId || (typeof connData.to === 'string' ? connData.to : '')

      if (!sourceUuid || !targetUuid) {
        console.warn(`[deserializeToEditor] Skipping connection with missing source/target:`, connData)
        stats.skippedConnections.push({ id: String(connData.id || ''), from: sourceUuid, to: targetUuid, reason: '连线缺少端点' })
        continue
      }

      const fromNode = editor.graph.nodes.find((n) => n.id === sourceUuid)
      const toNode = editor.graph.nodes.find((n) => n.id === targetUuid)

      if (!fromNode) {
        console.warn(`[deserializeToEditor] From node not found: ${sourceUuid}`)
        stats.skippedConnections.push({ id: String(connData.id || connLabel()), from: sourceUuid, to: targetUuid, reason: `源节点 ${sourceUuid} 不存在（可能类型被跳过）` })
        continue
      }
      if (!toNode) {
        console.warn(`[deserializeToEditor] To node not found: ${targetUuid}`)
        stats.skippedConnections.push({ id: String(connData.id || connLabel()), from: sourceUuid, to: targetUuid, reason: `目标节点 ${targetUuid} 不存在（可能类型被跳过）` })
        continue
      }

      const sourcePortName = connData.sourcePort || connData.sourceHandle || connData.from?.port || raw.fromHandle
      const targetPortName = connData.targetPort || connData.targetHandle || connData.to?.port || raw.toHandle

      const fromPort = resolvePort(fromNode.outputs, sourcePortName, 'output')
      const toPort = resolvePort(toNode.inputs, targetPortName, 'input')

      if (fromPort && toPort) {
        editor.graph.addConnection(fromPort, toPort)
        stats.connectionsLoaded += 1
      } else {
        console.warn(`[deserializeToEditor] Ports not found: fromPort=${!!fromPort}, toPort=${!!toPort}`)
        stats.skippedConnections.push({ id: String(connData.id || connLabel()), from: sourceUuid, to: targetUuid, reason: `端口不存在：${sourcePortName || '?'} / ${targetPortName || '?'}` })
      }
    } catch (e) {
      console.error(`[useNodeOperations] Failed to restore connection:`, e)
      stats.skippedConnections.push({ id: String(connData.id || connLabel()), from: String((connData as any).sourceNodeUuid || ''), to: String((connData as any).targetNodeUuid || ''), reason: e instanceof Error ? e.message : String(e) })
    }
  }

  return stats
}

// 场景加载代数计数器：防止快速切换场景时的竞态条件。
// BUG-LOAD-RACE-1：它必须模块级共享。旧实现写在 useNodeOperations() 工厂内部，
// 而 Toolbar / 场景管理器 / 快捷键 / 编辑器 store 各自 new 一份，于是两处同时
// 加载不同场景时互相看不见对方的代数，两边都「不是过期请求」，
// 后完成的 clearEditorGraph 会清掉先完成的图，最终得到两个场景的混合体。
let loadGeneration = 0

export function useNodeOperations() {
  const nodeGraphStore = useNodeGraphStore()
  const editorStore = useEditorStore()
  const characterStore = useCharacterStore()

  function normalizeSceneId(sceneId: string): string {
    return sceneId.replace(/\\/g, '/').split('/').pop()?.replace(/\.lor$/i, '') || sceneId
  }
  
  async function saveSceneGraph(sceneId: string, { copyFromSceneId }: { copyFromSceneId?: string | null } = {}): Promise<boolean> {
    const normalizedSceneId = normalizeSceneId(sceneId)
    const editor = getEditorInstance()
    editorStore.error = null
    nodeGraphStore.saveError = ''

    if (!editor) {
      console.error('[useNodeOperations] Editor instance not found, cannot save')
      return false
    }

    // An explicit null is Save As from an unnamed canvas. Ordinary writes must
    // still target the exact document and canvas that supplied the graph.
    const sourceId = copyFromSceneId === undefined ? normalizedSceneId : copyFromSceneId
    if (toRaw(nodeGraphStore.editor) !== toRaw(editor) || nodeGraphStore.currentSceneId !== sourceId) {
      editorStore.error = '当前画布与保存目标不匹配，已停止写入。'
      return false
    }

    // P0-4：加载时跳过了未知节点/端口，内存图是残缺的——保存会永久删除磁盘上的
    // 那些节点。必须让用户重新加载/修复，而不是"尽力保存"。
    if (nodeGraphStore.loadIncomplete) {
      editorStore.error = nodeGraphStore.incompleteReason
        || '场景加载不完整（存在未知节点或端口），已阻止保存以避免数据丢失。'
      return false
    }

    // 场景加载/切换中途拒绝保存：此时编辑器内容不完整，保存会用残缺图覆盖磁盘
    if (nodeGraphStore.sceneDocumentWriteId === normalizedSceneId) {
      editorStore.error = tSync('script.sceneWriteBusy', '正在保存剧本场景，请稍后再试。')
      return false
    }
    if (nodeGraphStore.isLoadingScene || nodeGraphStore.isRestoring) {
      console.warn('[useNodeOperations] Save skipped: scene load in progress')
      editorStore.error = '场景正在加载，已跳过本次保存以保护数据'
      return false
    }
    // 手动保存与自动保存互斥：旧实现允许两条路径同时 PUT，旧快照可能后落盘。
    if (nodeGraphStore.saveInFlight) {
      editorStore.error = tSync('script.sceneWriteBusy', '正在保存场景，请稍后再试。')
      return false
    }

    const revisionAtStart = nodeGraphStore.graphRevision
    nodeGraphStore.saveInFlight = true
    try {
      const serializedData = serializeSceneForSave(editor, copyFromSceneId || normalizedSceneId)
      serializedData.id = normalizedSceneId
      serializedData.revision = nodeGraphStore.sceneRevision

      let savedRevision = nodeGraphStore.sceneRevision
      if (copyFromSceneId) {
        const response = await sceneGraphApi.copy(copyFromSceneId, normalizedSceneId, nodeGraphStore.isDirty ? serializedData : undefined)
        if (response.data?.data?.embedded && response.data.data.graph) {
          rememberLinkedLayoutBaseline(editor, normalizedSceneId, response.data.data.graph)
        }
        // 新场景的 revision 与源场景不同；继续沿用它会让下一次保存被 409 拒绝。
        const copied = (response as any)?.data?.data
        savedRevision = typeof copied?.revision === 'string' ? copied.revision : null
      } else {
        const response = await sceneGraphApi.put(normalizedSceneId, serializedData)
        const saved = (response as any)?.data?.data ?? (response as any)?.data
        if (saved && typeof saved === 'object' && typeof saved.revision === 'string') {
          savedRevision = saved.revision
        }
      }
      if (toRaw(nodeGraphStore.editor) !== toRaw(editor) || nodeGraphStore.currentSceneId !== sourceId) return false
      nodeGraphStore.sceneRevision = savedRevision
      window.dispatchEvent(new CustomEvent('visunovia:scene-saved', { detail: { sceneId: normalizedSceneId } }))

      nodeGraphStore.currentSceneId = normalizedSceneId
      editorStore.currentFileName = `${normalizedSceneId}.lor`
      const savedSceneConfig = serializedData.sceneConfig && typeof serializedData.sceneConfig === 'object'
        ? serializedData.sceneConfig
        : {}
      nodeGraphStore.sceneConfig = { ...savedSceneConfig }
      const savedOrigin = Number(savedSceneConfig.blueprintOriginY)
      if (Number.isFinite(savedOrigin)) nodeGraphStore.blueprintOriginY = savedOrigin
      // 保存期间又有编辑：保持 dirty，自动保存会在下一轮把新内容写盘。
      nodeGraphStore.markCleanIfUnchanged(revisionAtStart)
      nodeGraphStore.saveConflict = false
      nodeGraphStore.saveError = ''
      editorStore.error = null

      return true
    } catch (error: any) {
      // 异常可能来源：网络请求失败、后端服务不可用、数据格式校验不通过
      console.error('[useNodeOperations] Failed to save scene graph:', error)
      if (error?.status === 409 || error?.code === 'SCENE_CONFLICT') {
        nodeGraphStore.saveConflict = true
        editorStore.error = '场景已在其他窗口被修改，请重新加载后再保存。'
        window.dispatchEvent(new CustomEvent('visunovia:scene-conflict', { detail: { sceneId: normalizedSceneId } }))
      } else {
        editorStore.error = error?.message || 'Failed to save scene graph'
      }
      return false
    } finally {
      nodeGraphStore.saveInFlight = false
    }
  }
  
  async function loadSceneGraph(sceneId: string, committedGraph?: SerializedSceneGraph, linkedVns = false): Promise<boolean> {
    const normalizedSceneId = normalizeSceneId(sceneId)
    const editor = getEditorInstance()

    if (!editor) {
      console.error('[useNodeOperations] Editor instance not found, cannot load')
      return false
    }
    if (!committedGraph && nodeGraphStore.sceneDocumentWriteId === normalizedSceneId) return false

    // 递增代数，使之前的加载请求失效
    const generation = ++loadGeneration
    // 挡住自动保存：加载期间序列化编辑器会把半加载/空图写回磁盘（历史数据损坏来源）
    nodeGraphStore.isLoadingScene = true

    try {
      let graphData = committedGraph
      if (!graphData) {
        // P1-8：角色清单只是辅助数据，读取失败不能阻断场景加载。
        await characterStore.refreshFromAssets().catch((error) => {
          console.warn('[useNodeOperations] 角色清单刷新失败，继续加载场景:', error)
        })
        if (generation !== loadGeneration) return false

        const response = await sceneGraphApi.get(normalizedSceneId)
        if (generation !== loadGeneration) return false
        graphData = response.data?.data || response.data
        linkedVns = response.data?.linkedVns === true
      }
      if (!graphData || !Array.isArray(graphData.nodes)) throw new Error('Invalid response format: missing node data')

      // 场景级元数据：revision 用于保存冲突检测；sceneConfig 里保存蓝图坐标原点。
      const sceneConfig = graphData.sceneConfig && typeof graphData.sceneConfig === 'object'
        ? { ...graphData.sceneConfig }
        : {}
      nodeGraphStore.sceneConfig = sceneConfig
      nodeGraphStore.sceneRevision = typeof graphData.revision === 'string' ? graphData.revision : null
      const storedOrigin = Number(sceneConfig.blueprintOriginY)
      nodeGraphStore.blueprintOriginY = Number.isFinite(storedOrigin) ? storedOrigin : currentCanvasOriginY()

      const selfHealActions = (graphData as any)?.selfHeal?.actions
      if (Array.isArray(selfHealActions) && selfHealActions.length > 0) {
        console.warn(`[useNodeOperations] 场景 ${normalizedSceneId} 已由后端自愈：`, selfHealActions)
        window.visunoviaDesktop?.appendConsoleEntry?.({
          timestamp: new Date().toISOString(),
          level: 'warning',
          source: 'Scene Self-Heal',
          message: `场景 ${normalizedSceneId} 数据已自动修复：${selfHealActions.join('；')}`,
        })
      }

      const stats = await nodeGraphStore.restoreScene(normalizedSceneId, () =>
        deserializeToEditor(editor, graphData, { shouldAbort: () => generation !== loadGeneration })
      ) as DeserializeStats

      // 最终检查：确保恢复到编辑器的仍是我们期望的场景
      if (generation !== loadGeneration) {
        return false
      }

      if (stats.skippedNodes.length > 0 || stats.skippedConnections.length > 0) {
        const summary = `场景 ${normalizedSceneId} 加载不完整：跳过 ${stats.skippedNodes.length} 个节点、${stats.skippedConnections.length} 条连线`
        console.warn(`[useNodeOperations] ${summary}`, { skippedNodes: stats.skippedNodes, skippedConnections: stats.skippedConnections })
        // P0-4：内存图缺了节点，下一次保存会把磁盘上的节点永久删掉。
        // 标记为「加载不完整」并阻断保存，直到用户重新加载一个完整版本。
        nodeGraphStore.loadIncomplete = true
        nodeGraphStore.incompleteReason = `${summary}。为避免覆盖磁盘上的完整数据，已禁止保存；请升级编辑器/安装对应节点插件后重新加载场景。`
        editorStore.error = nodeGraphStore.incompleteReason
        window.visunoviaDesktop?.appendConsoleEntry?.({
          timestamp: new Date().toISOString(),
          level: 'error',
          source: 'Scene Loader',
          message: `${summary}。磁盘数据未被修改，保存已暂时禁用。`,
        })
      }

      await new Promise(resolve => {
        // 等待两帧渲染；后台标签页 rAF 会被浏览器无限节流，需超时兜底
        let settled = false
        const settle = () => { if (!settled) { settled = true; resolve(null) } }
        requestAnimationFrame(() => requestAnimationFrame(settle))
        setTimeout(settle, 250)
      })
      if (generation !== loadGeneration) return false
      ;(window as any).__baklavaViewModel?.editor?.hooks?.load?.execute?.({})

      // 同步 store 节点列表：状态栏计数/层级/检查器依赖它，加载后必须反映新场景
      nodeGraphStore.syncNodes()
      nodeGraphStore.syncConnections()
      if (linkedVns) rememberLinkedLayoutBaseline(editor, normalizedSceneId, graphData)
      else linkedLayoutBaselines.delete(toRaw(editor))

      editorStore.currentFileName = `${normalizedSceneId}.lor`
      nodeGraphStore.markClean()
      if (!nodeGraphStore.loadIncomplete) editorStore.error = null

      return true
    } catch (error) {
      // 异常可能来源：网络请求失败、场景 ID 不存在、响应数据格式异常
      console.error('[useNodeOperations] Failed to load scene graph:', error)
      // P1-14：加载失败过去只写控制台，用户点场景"没反应"。至少把原因展示到 UI。
      editorStore.error = error instanceof Error ? error.message : String(error)
      return false
    } finally {
      if (generation === loadGeneration) {
        nodeGraphStore.isLoadingScene = false
      }
    }
  }

  async function writeSceneDocument<T extends { graph: unknown; embedded?: boolean }>(sceneId: string, action: () => Promise<T>): Promise<T> {
    const normalizedSceneId = normalizeSceneId(sceneId)
    if (nodeGraphStore.sceneDocumentWriteId !== null || nodeGraphStore.isLoadingScene || nodeGraphStore.isRestoring) {
      throw new Error(tSync('script.sceneWriteBusy', '正在加载或保存场景，请稍后再试。'))
    }
    if (nodeGraphStore.currentSceneId === normalizedSceneId && nodeGraphStore.isDirty) {
      throw new Error(tSync('script.sceneGraphDirty', '蓝图有未保存的改动。请先保存蓝图，再编辑同一场景的剧本。'))
    }

    nodeGraphStore.sceneDocumentWriteId = normalizedSceneId
    try {
      const result = await action()
      if (nodeGraphStore.currentSceneId === normalizedSceneId && !nodeGraphStore.isLoadingScene) {
        const restored = !nodeGraphStore.isDirty && await loadSceneGraph(normalizedSceneId, result.graph as SerializedSceneGraph, result.embedded)
        if (!restored && nodeGraphStore.currentSceneId === normalizedSceneId) {
          editorStore.error = tSync('script.sceneRefreshFailed', '剧本已保存。请重新打开场景以刷新蓝图。')
        }
      }
      window.dispatchEvent(new CustomEvent('visunovia:scene-saved', { detail: { sceneId: normalizedSceneId } }))
      return result
    } finally {
      nodeGraphStore.sceneDocumentWriteId = null
    }
  }
  
  const saveGraph = () => editorStore.save()
  
  async function loadGraph(sceneId: string) {
    await loadSceneGraph(sceneId)
  }
  
  function newGraph() {
    const editor = getEditorInstance()
    if (!editor || !editor.nodeTypes.has('StartNode')) return false
    if (nodeGraphStore.isLoadingScene || nodeGraphStore.isRestoring ||
        nodeGraphStore.saveInFlight || nodeGraphStore.sceneDocumentWriteId) return false
    if (nodeGraphStore.isDirty && !confirm(tSync('shortcuts.newSceneConfirm',
      'Create a new scene and discard unsaved changes?'))) return false

    // Detach the previous revision and metadata before the first graph event.
    ++loadGeneration
    linkedLayoutBaselines.delete(toRaw(editor))
    nodeGraphStore.detachScene()
    nodeGraphStore.deserializeGraph({
      nodes: [{ id: crypto.randomUUID(), type: 'StartNode', position: { x: 300, y: 200 }, data: {} }],
      connections: [],
    })
    useUndoRedoStore().initializeWithState({ nodes: nodeGraphStore.nodes, connections: [] })
    return true
  }
  
  return {
    saveSceneGraph,
    loadSceneGraph,
    writeSceneDocument,
    saveGraph,
    loadGraph,
    newGraph,
    serializeEditorGraph,
    deserializeToEditor
  }
}
