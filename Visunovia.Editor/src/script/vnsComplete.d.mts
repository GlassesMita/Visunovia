// VNS 补全：上下文判定与候选生成（实现见 vnsComplete.mjs）

import type { VnsKeyword } from './vnsLanguage.mjs'

export type VnsCompletionKind =
  | 'none'
  | 'command'
  | 'directive'
  | 'character'
  | 'label'
  | 'variable'
  | 'operator'
  | 'position'
  | 'transition'
  | 'loop'
  | 'asset'
  | 'emotion'
  | 'scene'

export interface VnsCompletionSymbols {
  characters?: Array<{ id: string; name?: string }>
  labels?: string[]
  variables?: string[]
  expressions?: string[]
  assets?: Record<string, string[]>
  scenes?: Array<{ id: string; name?: string }>
}

export interface VnsCompletionContext {
  kind: VnsCompletionKind
  language?: 'en' | 'zh-CN'
  prefix: string
  replaceStart?: number
  replaceEnd?: number
  category?: string
  keyword?: string
  commandKind?: string
  wordIndex?: number
  insideOption?: boolean
  insideExpression?: boolean
}

export interface VnsCompletionItem {
  label: string
  insertText?: string
  detail?: string
  documentation?: string
  kind?: string
  sortText?: string
}

export declare function getVnsSnippets(language?: 'en' | 'zh-CN'): Array<{ label: string; detail: string; insertText: string }>
export declare function describeVnsKeyword(keyword: VnsKeyword, language: 'en' | 'zh-CN'): { name: string; usage: string }
export declare function getCompletionContext(text: string, offset: number): VnsCompletionContext
export declare function buildCompletions(
  context: VnsCompletionContext,
  symbols?: VnsCompletionSymbols,
): VnsCompletionItem[]
export declare function filterCompletions(items: VnsCompletionItem[], prefix: string): VnsCompletionItem[]
