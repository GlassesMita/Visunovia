/** VNScript 补全的纯逻辑（对应 vnscriptCompletions.mjs） */

export type VnScriptCompletionKind = 'attribute' | 'asset' | 'hook' | 'api' | 'type' | 'member'

export interface VnScriptCompletionItem {
  label: string
  kind: VnScriptCompletionKind
  insertText: string
  snippet: boolean
  detail: string
}

export interface VnScriptMemberNames {
  fields: string[]
  methods: string[]
}

export type VnScriptCompletionContext = 'attribute' | 'asset' | 'member' | 'default'

export const VNSCRIPT_ATTRIBUTES: Array<{ label: string; insertText: string; snippet?: boolean; detail: string }>
export const VNSCRIPT_HOOKS: Array<{ label: string; detail: string }>
export const VNSCRIPT_API: Array<{ label: string; insertText?: string; snippet?: boolean; detail: string }>
export const VNSCRIPT_TYPES: string[]
export const VNSCRIPT_ASSET_KINDS: string[]

export function extractVnScriptMembers(text: string): VnScriptMemberNames

export function collectVnScriptCompletions(options?: {
  text?: string
  offset?: number
  members?: VnScriptMemberNames | null
}): { context: VnScriptCompletionContext; items: VnScriptCompletionItem[] }
