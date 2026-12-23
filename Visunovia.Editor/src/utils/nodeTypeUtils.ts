/**
 * 节点类型与角色控制的共享工具函数
 *
 * 从 useNodeGraphStore、useNodeOperations、useLorToBlueprint 中提取的重复逻辑。
 * 所有函数均为纯函数或仅依赖 Editor 类型参数，不依赖任何 Pinia store。
 */
import type { Editor } from '@baklavajs/core'
import { NODE_TYPES, canonicalizeNodeType } from '@core'
import { normalizeAssetProperties } from '@/utils/assetPaths'

// ───────────────────────── 节点类型 ─────────────────────────

export function extractNodeType(node: any): string {
  return node.type || 'UnknownNode'
}

/** 编辑器注册的规范节点类型（与 Core 的词汇表同源） */
export const CANONICAL_NODE_TYPES = NODE_TYPES

/**
 * 将任意来源（后端/MCP/旧工程文件）的节点类型拼写矫正为编辑器注册名。
 * 例：'dialogue'、'dialogue_node'、'DIALOGUENODE' → 'DialogueNode'。
 * 无法识别的类型原样返回。
 */
export function normalizeNodeType(nodeType: string | undefined): string {
  const raw = String(nodeType || '').trim()
  if (!raw) return 'UnknownNode'
  return canonicalizeNodeType(raw)
}

// ───────────────────────── 端口 / 接口 ─────────────────────────

export function getInterfaceValue(node: any, key: string): any {
  return node?.inputs?.[key]?.value
}

export function findInterfaceKey(interfaces: Record<string, any> | undefined, iface: any, fallback: string): string {
  if (!interfaces || !iface) return fallback

  const entry = Object.entries(interfaces).find(([, candidate]) => candidate === iface)
  return entry?.[0] || normalizePortName(fallback, interfaces)
}

export function normalizePortName(portName: string | undefined, interfaces?: Record<string, any>): string {
  const name = String(portName || '').trim()
  if (!name) return ''
  if (interfaces?.[name]) return name
  if (name === '→') {
    if (interfaces?.execOut) return 'execOut'
    if (interfaces?.execIn) return 'execIn'
    if (interfaces?.controlOut) return 'controlOut'
    // 动态多输出节点（Choice/Random）没有 execOut 主键：兜底到第一个 execOut_* 端口
    const dynamicExecOut = Object.keys(interfaces || {}).find(key => key.startsWith('execOut_'))
    if (dynamicExecOut) return dynamicExecOut
  }
  if (name === 'exec_out') return interfaces?.execOut ? 'execOut' : 'execOut'
  if (name === 'exec_in') return interfaces?.execIn ? 'execIn' : 'execIn'
  if (name === 'controlOut') return interfaces?.execOut ? 'execOut' : 'controlOut'

  const characterControlMatch = name.match(/(?:◆|characterControl)\s*(\d+)/i)
  if (characterControlMatch) {
    const key = `characterControl${characterControlMatch[1]}`
    if (!interfaces || interfaces[key]) return key
  }

  return name
}

export function resolveConnectionEndpoint(editorInstance: Editor, endpoint: any, direction: 'input' | 'output') {
  const collectionKey = direction === 'input' ? 'inputs' : 'outputs'
  const nodeByEndpointId = editorInstance.graph.nodes.find((node) => node.id === endpoint?.nodeId) as any
  if (nodeByEndpointId) {
    const portKey = findInterfaceKey(nodeByEndpointId[collectionKey], endpoint, endpoint?.name || endpoint?.port)
    return { nodeId: nodeByEndpointId.id, portKey }
  }

  for (const node of editorInstance.graph.nodes as any[]) {
    const interfaces = node?.[collectionKey]
    const match = Object.entries(interfaces || {}).find(([, candidate]) => candidate === endpoint)
    if (match) {
      return { nodeId: node.id, portKey: match[0] }
    }
  }

  return {
    nodeId: String(endpoint?.nodeId || ''),
    portKey: normalizePortName(endpoint?.name || endpoint?.port),
  }
}

// ───────────────────────── 角色控制 ─────────────────────────

export function parseCharacterControls(value: any): any[] {
  if (Array.isArray(value)) return value
  const raw = String(value || '').trim()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function normalizeCharacterControl(control: any, fallbackSlot = '1') {
  const slot = String(control?.slot || fallbackSlot || '1')
  const action = String(control?.action || control?.mode || 'none').trim() || 'none'
  return {
    slot,
    mode: action,
    action,
    character: slot === '6'
      ? String(control?.unmanagedCharacter || control?.character || '').trim()
      : String(control?.character || '').trim(),
    unmanagedCharacter: String(control?.unmanagedCharacter || '').trim(),
    sprite: slot === '6' ? '' : String(normalizeAssetProperties({ sprite: control?.sprite }).sprite ?? '').trim(),
    sfx: String(normalizeAssetProperties({ sfx: control?.sfx }).sfx ?? '').trim(),
    expression: String(control?.expression ?? 'default').trim() || 'default',
    fromPosition: String(control?.fromPosition ?? '').trim(),
    toPosition: String(control?.toPosition ?? 'none').trim() || 'none',
    position: String(control?.position || '').trim() || (action === 'move' ? '' : 'center'),
    animation: String(control?.animation ?? 'fade').trim() || 'fade',
    easing: String(control?.easing ?? 'easeOutCubic').trim() || 'easeOutCubic',
    duration: Number(control?.duration ?? 0.3),
    expressionBalloon: String(control?.expressionBalloon ?? '').trim(),
    expressionIcon: String(control?.expressionIcon ?? '').trim(),
    expressionPreset: String(control?.expressionPreset ?? '').trim(),
    expressionCorner: String(control?.expressionCorner ?? 'top-right').trim() || 'top-right',
    expressionDuration: Number(control?.expressionDuration ?? 2),
    expressionScale: Number(control?.expressionScale ?? 1) || 1,
  }
}

export function getCharacterControlsFromNode(node: any, fallbackSlot = '1') {
  const rawControls = parseCharacterControls(
    getInterfaceValue(node, 'characterControlsJson') ?? node?.data?.characterControlsJson ?? node?.data?.characterControls,
  )
  if (rawControls.length > 0) {
    return rawControls
      .map((control: any, index: number) => normalizeCharacterControl(control, String(index + 1)))
      .filter((control: any) => control.action !== 'none')
  }

  const selectedSlot = String(getInterfaceValue(node, 'slot') ?? fallbackSlot).trim() || fallbackSlot
  const legacyAction = String(getInterfaceValue(node, 'action') ?? '').trim()
  const legacyCharacter = getInterfaceValue(node, 'character')
  const legacySprite = getInterfaceValue(node, 'sprite')
  if (!legacyAction && !legacyCharacter && !legacySprite) return []

  return [normalizeCharacterControl({
    slot: selectedSlot,
    character: legacyCharacter,
    unmanagedCharacter: getInterfaceValue(node, 'unmanagedCharacter'),
    action: legacyAction || 'show',
    sprite: legacySprite,
    sfx: getInterfaceValue(node, 'sfx'),
    expression: getInterfaceValue(node, 'expression'),
    fromPosition: getInterfaceValue(node, 'fromPosition'),
    toPosition: getInterfaceValue(node, 'toPosition'),
    position: getInterfaceValue(node, 'position'),
    animation: getInterfaceValue(node, 'animation'),
    easing: getInterfaceValue(node, 'easing'),
    duration: getInterfaceValue(node, 'duration'),
  }, selectedSlot)]
}

export function buildCharacterControlsForDialogue(editorInstance: Editor, dialogueNode: any) {
  return editorInstance.graph.connections
    .map((connection) => {
      if (connection.to.nodeId !== dialogueNode.id) return null

      const controlNode = editorInstance.graph.nodes.find((node) => node.id === connection.from.nodeId) as any
      if (!controlNode || normalizeNodeType(extractNodeType(controlNode)) !== 'CharacterControlNode') return null

      const sourcePort = normalizePortName(String(connection.from?.name || connection.from?.port || ''))
      const targetPort = findInterfaceKey(dialogueNode.inputs, connection.to, connection.to.name)
      const isLegacyControlPort = targetPort.startsWith('characterControl')
      const isExecutionControlLink = (sourcePort === 'execOut' || sourcePort === 'controlOut') && targetPort === 'execIn'
      if (!isLegacyControlPort && !isExecutionControlLink) return null

      return { controlNode, targetPort }
    })
    .filter(Boolean)
    .flatMap((item) => {
      const connectedSlot = item!.targetPort.startsWith('characterControl')
        ? item!.targetPort.replace('characterControl', '')
        : '1'
      return getCharacterControlsFromNode(item!.controlNode, connectedSlot || '1')
    })
    .filter(Boolean)
    .sort((a: any, b: any) => Number(a.slot) - Number(b.slot))
}

export function serializeCharacterControls(controls: any[]) {
  return JSON.stringify(controls.map((control, index) => normalizeCharacterControl(control, String(index + 1))))
}

// ───────────────────────── UUID ─────────────────────────

export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}
