/** A-2 / A-3：场景结构检查与变量清单的类型声明 */

export interface LintNode {
  id: string
  type: string
  position?: { x: number; y: number }
  data?: Record<string, any>
}

export interface LintConnection {
  id?: string
  from: { nodeId: string; port: string }
  to: { nodeId: string; port: string }
}

export interface LintScene {
  id: string
  name?: string
  nodes: LintNode[]
  connections: LintConnection[]
}

export type LintSeverity = 'error' | 'warning' | 'info'

export interface LintIssue {
  code: string
  severity: LintSeverity
  sceneId: string
  nodeId?: string
  message: string
  detail?: Record<string, any>
}

export interface VariableUsage {
  sceneId: string
  nodeId: string
  operation?: string
  value?: string
  persistent?: boolean
  source?: 'logic' | 'branch' | 'choice'
  option?: number
}

export interface VariableInfo {
  name: string
  writes: VariableUsage[]
  reads: VariableUsage[]
  persistent: boolean
}

export interface LintResult {
  issues: LintIssue[]
  errorCount: number
  warningCount: number
}

export interface AssetInventory {
  backgrounds?: string[]
  bgm?: string[]
  sfx?: string[]
  voice?: string[]
  sprites?: string[]
}

export interface AssetReference {
  sceneId: string
  nodeId: string
  nodeType: string
  field: string
  kind: 'image' | 'bgm' | 'sfx' | 'voice' | 'movie'
  path: string
}

export declare function extractIdentifiers(expression: unknown): string[]
export declare function readLabelName(node: LintNode | undefined): string
export declare function expectedOutputPorts(node: LintNode | undefined): string[]
export declare function lintScene(scene: LintScene, options?: { characters?: string[]; sceneIds?: string[] }): LintIssue[]
export declare function collectVariables(scenes: LintScene[]): VariableInfo[]
export declare function lintVariables(scenes: LintScene[]): LintIssue[]
export declare function collectAssetReferences(scenes: LintScene[]): AssetReference[]
export declare function lintAssets(scenes: LintScene[], inventory: AssetInventory | null | undefined): LintIssue[]
export declare function lintProject(
  project: { scenes: LintScene[]; characters?: string[] },
  options?: { assets?: AssetInventory | null },
): LintResult
