// 场景图 → 剧本脚本（反编译）：类型声明（实现见 vnsDecompile.mjs）

import type { VnsGraph } from './vnsCompile.mjs'

export interface VnsDecompileDiagnostic {
  code: string
  message: string
  severity: 'error' | 'warning'
  line: number
  column: number
  length: number
}

export interface VnsDecompileResult {
  source: string
  diagnostics: VnsDecompileDiagnostic[]
  stats: {
    lines: number
    labels: number
    warnings: number
  }
}

export declare function decompileSceneGraph(
  graph: Partial<VnsGraph> | { nodes?: unknown[]; connections?: unknown[]; edges?: unknown[] } | null | undefined,
  options?: { language?: 'en' | 'zh-CN' },
): VnsDecompileResult
