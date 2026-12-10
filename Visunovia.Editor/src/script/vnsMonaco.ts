/**
 * Monaco 集成：注册 VNS 语言、语法高亮、补全与诊断标记。
 *
 * 与语言层解耦：这里只做「把补全/诊断翻译成 Monaco 的数据结构」，
 * 判断逻辑全在 vnsComplete.mjs / vnsCompile.mjs 里（有单测覆盖）。
 */

import type * as MonacoNamespace from 'monaco-editor'
import { getVnsLanguage, lookupKeyword, VNS_KEYWORDS } from './vnsLanguage.mjs'
import { buildCompletions, describeVnsKeyword, filterCompletions, getCompletionContext, getVnsSnippets } from './vnsComplete.mjs'
import type { VnsCompletionItem, VnsCompletionKind, VnsCompletionSymbols } from './vnsComplete.mjs'
import type { VnsDiagnostic } from './vnsLanguage.mjs'

type Monaco = typeof MonacoNamespace

export const VNS_LANGUAGE_ID = 'vns'
export const VNS_THEME_ID = 'vns-dark'
export const VNS_LIGHT_THEME_ID = 'vns-light'

export function resolveVnsMonacoTheme(mode?: string): string {
  const effective = mode || (typeof document !== 'undefined' ? document.documentElement.dataset.vnThemeMode : 'dark')
  return effective === 'light' ? VNS_LIGHT_THEME_ID : VNS_THEME_ID
}

export type { VnsCompletionSymbols }

let registered = false
let symbolsProvider: () => VnsCompletionSymbols = () => ({})

/** 由面板注入「当前项目有哪些角色/标记/变量/资源」 */
export function setVnsSymbolsProvider(provider: () => VnsCompletionSymbols): void {
  symbolsProvider = provider
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function keywordPattern(): RegExp {
  const words = new Set<string>()
  for (const keyword of VNS_KEYWORDS) {
    words.add(keyword.name)
    for (const alias of keyword.aliases) words.add(alias)
  }
  const sorted = [...words].sort((left, right) => right.length - left.length).map(escapeRegExp)
  return new RegExp(`(?:${sorted.join('|')})(?=\\s|[:：]|$)`)
}

const COMPLETION_KIND_MAP: Record<string, keyof typeof MonacoNamespace.languages.CompletionItemKind> = {
  keyword: 'Keyword',
  command: 'Keyword',
  character: 'Value',
  label: 'Reference',
  variable: 'Variable',
  operator: 'Operator',
  position: 'Enum',
  transition: 'Enum',
  loop: 'Enum',
  asset: 'File',
  emotion: 'EnumMember',
  scene: 'Module',
  file: 'File',
  enum: 'Enum',
  enumMember: 'EnumMember',
  value: 'Value',
  reference: 'Reference',
  module: 'Module',
}

function mapCompletionKind(monaco: Monaco, kind: VnsCompletionKind | string | undefined) {
  const name = COMPLETION_KIND_MAP[String(kind || '')] || 'Text'
  return monaco.languages.CompletionItemKind[name]
}

/** 注册语言、主题、补全与片段（幂等，面板挂载时调用一次） */
export function registerVnsLanguage(monaco: Monaco): void {
  if (registered) return
  registered = true

  monaco.languages.register({
    id: VNS_LANGUAGE_ID,
    extensions: ['.vns'],
    aliases: ['Visunovia Script', 'vns'],
  })

  monaco.languages.setLanguageConfiguration(VNS_LANGUAGE_ID, {
    comments: { lineComment: '#' },
    brackets: [['(', ')'], ['（', '）'], ['[', ']']],
    autoClosingPairs: [
      { open: '"', close: '"' },
      { open: '(', close: ')' },
      { open: '（', close: '）' },
    ],
  })

  monaco.languages.setMonarchTokensProvider(VNS_LANGUAGE_ID, {
    defaultToken: '',
    tokenizer: {
      root: [
        [/^\s*#lang\b/, 'keyword'],
        [/#[^\n]*/, 'comment'],
        [/(?:->|→)/, 'operator'],
        [/^[\s]*[-－—](?=\s)/, 'delimiter'],
        [/"[^"\n]*"/, 'string'],
        [keywordPattern(), 'keyword'],
        // 说话人：冒号前的整段（不含空白开头）
        [/^\s*[^\s:：（(][^:：（(]*?(?=\s*[:：])/, 'type'],
        [/(?<=[（(])[^）)\n]*(?=[）)])/, 'enumMember'],
        [/\d+(?:\.\d+)?/, 'number'],
        [/[#][0-9a-fA-F]{3,8}\b/, 'number.hex'],
      ],
    },
  })

  monaco.editor.defineTheme(VNS_THEME_ID, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '636a76', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'e06c75' },
      { token: 'type', foreground: '5ea5f5' },
      { token: 'string', foreground: 'a5d6ff' },
      { token: 'number', foreground: 'e6b44c' },
      { token: 'operator', foreground: 'e59866' },
      { token: 'delimiter', foreground: 'e59866' },
      { token: 'enumMember', foreground: '5ec296' },
    ],
    colors: {
      'editor.background': '#0d0e10',
      'editor.foreground': '#e4e7ec',
      'editorLineNumber.foreground': '#525864',
      'editorLineNumber.activeForeground': '#c6cbd4',
      'editor.selectionBackground': '#23466899',
      'editor.lineHighlightBackground': '#1a1d22',
      'editorCursor.foreground': '#4c94f0',
      'editorWidget.background': '#1b1d21',
      'editorWidget.border': '#292d34',
    },
  })

  monaco.editor.defineTheme(VNS_LIGHT_THEME_ID, {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6a737d', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'b3352b' },
      { token: 'type', foreground: '005a9e' },
      { token: 'string', foreground: '0a6640' },
      { token: 'number', foreground: '8a6100' },
      { token: 'operator', foreground: 'a65e00' },
      { token: 'delimiter', foreground: 'a65e00' },
      { token: 'enumMember', foreground: '1a7f6b' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#1f1f1f',
      'editorLineNumber.foreground': '#8c8c8c',
      'editorLineNumber.activeForeground': '#1f1f1f',
      'editor.selectionBackground': '#cfe4f7',
      'editor.lineHighlightBackground': '#f3f5f8',
      'editorCursor.foreground': '#005a9e',
    },
  })

  monaco.languages.registerCompletionItemProvider(VNS_LANGUAGE_ID, {
    triggerCharacters: ['#', ' ', '(', '（', '>', ':', '：', '-'],
    provideCompletionItems(model, position) {
      const offset = model.getOffsetAt(position)
      const context = getCompletionContext(model.getValue(), offset)
      const symbols = symbolsProvider()
      const items = filterCompletions(buildCompletions(context, symbols), context.prefix)

      const start = context.replaceStart ?? offset
      const end = context.replaceEnd ?? offset
      const range = monaco.Range.fromPositions(
        model.getPositionAt(Math.max(0, start)),
        model.getPositionAt(Math.max(0, end)),
      )

      const suggestions: MonacoNamespace.languages.CompletionItem[] = items.map((item: VnsCompletionItem) => ({
        label: item.label,
        kind: mapCompletionKind(monaco, item.kind),
        insertText: item.insertText ?? item.label,
        detail: item.detail,
        documentation: item.documentation,
        sortText: item.sortText,
        range,
      }))

      // 行首补命令时，顺带给出成对的整段片段（选择/条件/立绘出场）
      if (context.kind === 'command') {
        for (const snippet of getVnsSnippets(context.language)) {
          if (!snippet.label.toLowerCase().includes(context.prefix.toLowerCase())) continue
          suggestions.push({
            label: snippet.label,
            kind: monaco.languages.CompletionItemKind.Snippet,
            insertText: snippet.insertText,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            detail: snippet.detail,
            documentation: { value: `\`\`\`\n${snippet.insertText}\n\`\`\`` },
            sortText: `1-${snippet.label}`,
            range,
          })
        }
      }

      return { suggestions }
    },
  })

  // 悬停说明：把命令用法当作文档
  monaco.languages.registerHoverProvider(VNS_LANGUAGE_ID, {
    provideHover(model, position) {
      const word = model.getWordAtPosition(position)?.word || ''
      const keyword = lookupKeyword(word)
      if (!keyword) return null
      const language = getVnsLanguage(model.getValue())
      if (language === 'en' && word === keyword.name) return null
      const { name, usage } = describeVnsKeyword(keyword, language)
      return {
        contents: [
          { value: `**${name}**` },
          { value: usage },
          { value: keyword.summary },
        ],
      }
    },
  })
}

/** 把编译诊断刷成编辑器里的波浪线 */
export function applyVnsMarkers(
  monaco: Monaco,
  model: MonacoNamespace.editor.ITextModel | null | undefined,
  diagnostics: VnsDiagnostic[],
): void {
  if (!model) return
  const lineCount = model.getLineCount()
  const markers: MonacoNamespace.editor.IMarkerData[] = diagnostics.map((item) => {
    const line = Math.min(Math.max(1, item.line), lineCount)
    const maxColumn = model.getLineMaxColumn(line)
    const startColumn = Math.min(Math.max(1, item.column), maxColumn)
    const endColumn = Math.min(startColumn + Math.max(1, item.length), maxColumn)
    return {
      severity: item.severity === 'error'
        ? monaco.MarkerSeverity.Error
        : monaco.MarkerSeverity.Warning,
      startLineNumber: line,
      startColumn,
      endLineNumber: line,
      endColumn,
      message: `[${item.code}] ${item.message}`,
      code: item.code,
    }
  })
  monaco.editor.setModelMarkers(model, 'vns', markers)
}
