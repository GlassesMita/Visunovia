// VNS 剧本语言：词法/语法层的类型声明（实现见 vnsLanguage.mjs）

export interface VnsKeyword {
  /** 首选命令词（中文） */
  name: string
  /** 可接受的别名（英文等） */
  aliases: string[]
  /** 语义类型，编译器按它分派 */
  kind: string
  /** 用法示例，补全里作为 detail 显示 */
  usage: string
  /** 一句话说明 */
  summary: string
}

export interface VnsDiagnostic {
  line: number
  column: number
  length: number
  severity: 'error' | 'warning'
  code: string
  message: string
}

export interface VnsDialogueItem {
  kind: 'dialogue'
  line: number
  /** 空字符串表示旁白 */
  speaker: string
  emotion: string
  text: string
  textKey?: string
  voices?: string[]
}

export interface VnsOptionItem {
  kind: 'option'
  line: number
  text: string
  /** 「-> 标记」的目标；空表示继续走主流程 */
  target: string
  condition: string
  textKey?: string
}

export interface VnsChoiceItem {
  kind: 'choice'
  line: number
  timeoutSeconds: number
  defaultOption: number
  hideUnavailable: boolean
  options: VnsOptionItem[]
}

export interface VnsEndItem {
  kind: 'endchoice' | 'endif' | 'else'
  line: number
}

/** 命令指令：字段随 kind 变化（background 有 path/transition/duration，等等） */
export interface VnsCommandItem {
  kind: string
  line: number
  column?: number
  keyword?: string
  args?: string[]
  [field: string]: unknown
}

export type VnsItem = VnsDialogueItem | VnsOptionItem | VnsChoiceItem | VnsEndItem | VnsCommandItem

export declare const VNS_KEYWORDS: VnsKeyword[]
export declare const VNS_TEMPLATE: string
export type VnsLanguage = 'en' | 'zh-CN'
export declare function getVnsLanguage(source: string): VnsLanguage
export declare function getVnsLanguageEdit(source: string, language: VnsLanguage): { start: number; end: number; text: string } | null
export declare function lookupKeyword(word: string): VnsKeyword | null
export declare function tokenizeArgs(text: string): string[]
export declare function parseVns(source: string): { items: VnsItem[]; diagnostics: VnsDiagnostic[] }
