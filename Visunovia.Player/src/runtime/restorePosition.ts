import type { NormalizedGraph } from '@core'
import type { Manifest, PlayerSnapshot, ScriptCommand } from '../core/api'

function validCommand(command: ScriptCommand) {
  if (!Array.isArray(command?.args) || Object.keys(command).length !== 2) return false
  const { kind, args } = command
  const [key, value, loop] = args
  if (typeof key !== 'string') return false
  if (kind === 'say') return args.length === 2 && typeof value === 'string'
  if (kind === 'setVariable' || kind === 'setPersistent') {
    return args.length === 2 && key.trim().length > 0 && key !== '__proto__'
  }
  if (kind !== 'playBgm' && kind !== 'playSfx') return false
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return false
  if (key.length > 4096 || /[:\0]/.test(key) || (key && key.split(/[\\/]/).some(p => !p || p === '.' || p === '..'))) return false
  return kind === 'playBgm' ? args.length === 3 && typeof loop === 'boolean' : args.length === 2 && key !== ''
}

// Resolve every continuation before replacing the live session. Legacy saves may
// omit the stack and an autosave at the scene entrance may have no node yet.
export function restorePosition(
  graph: NormalizedGraph,
  snapshot: PlayerSnapshot,
  aliases?: Manifest['saveAliases'],
): PlayerSnapshot | null {
  const mapping = aliases?.[snapshot.sceneId]
  const resolve = (id: unknown) => {
    if (typeof id !== 'string' || !id.trim()) return null
    if (graph.nodeMap.has(id)) return id
    const target = mapping && Object.hasOwn(mapping, id) ? mapping[id] : undefined
    return target && graph.nodeMap.has(target) ? target : null
  }
  const nodeId = snapshot.nodeId == null ? graph.startNodeId : resolve(snapshot.nodeId)
  if (!nodeId) return null
  const node = graph.nodeMap.get(nodeId)
  const commands = snapshot.pendingCommands
  // Up to 256 commands per lifecycle callback (Awake, Start, OnEvent).
  if (commands !== undefined && (node?.type !== 'CustomEventNode' ||
      !Array.isArray(commands) || !commands.length || commands.length > 768 || !commands.every(validCommand))) return null
  if (snapshot.delayRemainingMs !== undefined &&
      (!Number.isSafeInteger(snapshot.delayRemainingMs) || snapshot.delayRemainingMs <= 0 ||
       node?.type !== 'LogicNode' || node.data.subType !== 'delay' || Number(node.data.duration) < 0)) return null
  const stack = snapshot.runtime?.callStack
  if (stack === undefined) return { ...snapshot, nodeId: snapshot.nodeId == null ? null : nodeId }
  if (!Array.isArray(stack) || stack.length > 64) return null
  const callStack = []
  for (const frame of stack) {
    const target = resolve(frame?.nodeId)
    if (!target || frame.sceneId !== graph.id) return null
    callStack.push({ sceneId: graph.id, nodeId: target })
  }
  return { ...snapshot, nodeId: snapshot.nodeId == null ? null : nodeId, runtime: { ...snapshot.runtime, callStack } }
}
