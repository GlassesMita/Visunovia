// VNS 编译器：指令流 → 节点图（实现见 vnsCompile.mjs）

import type { VnsDiagnostic, VnsItem } from './vnsLanguage.mjs'

export interface VnsGraphNode {
  id: string
  type: string
  position: { x: number; y: number }
  data: Record<string, unknown>
}

export interface VnsGraphConnection {
  id: string
  from: { nodeId: string; port: string }
  to: { nodeId: string; port: string }
}

export interface VnsGraph {
  id: string
  name: string
  sceneConfig: Record<string, unknown>
  nodes: VnsGraphNode[]
  connections: VnsGraphConnection[]
  edges: unknown[]
}

export interface VnsStats {
  nodes: number
  connections: number
  dialogues: number
  choices: number
  labels: number
}

export interface VnsCompileOptions {
  sceneId?: string
  sceneName?: string
  /** 角色表（含表情清单）：用于校验台词里的表情名 */
  characters?: Array<{ id?: string; name?: string; expressions?: string[] }>
}

export declare function compileVnsItems(
  items: VnsItem[],
  options?: VnsCompileOptions,
): { graph: VnsGraph; diagnostics: VnsDiagnostic[]; stats: VnsStats }

export declare function compileVns(
  source: string,
  options?: VnsCompileOptions,
): {
  graph: VnsGraph
  items: VnsItem[]
  stats: VnsStats
  diagnostics: VnsDiagnostic[]
  errorCount: number
  warningCount: number
}
