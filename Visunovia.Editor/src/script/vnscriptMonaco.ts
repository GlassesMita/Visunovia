/**
 * VNScript 的 Monaco 集成：把 `.vnscript` 注册成独立语言（复用 Monaco 自带的
 * C# monarch 词法），再挂补全与诊断标记。
 *
 * 用独立语言 id 而不是 `csharp`：补全提供者是按语言全局注册的，
 * 挂在 `csharp` 上会污染工程里其它 C# 编辑器。
 */

import type * as MonacoNamespace from 'monaco-editor'
import { conf as csharpConf, language as csharpLanguage } from 'monaco-editor/esm/vs/basic-languages/csharp/csharp.js'
import { collectVnScriptCompletions } from './vnscriptCompletions.mjs'
import type { VnScriptCompletionItem } from './vnscriptCompletions.mjs'

type Monaco = typeof MonacoNamespace

export const VNSCRIPT_LANGUAGE_ID = 'vnscript'

const KIND_MAP: Record<VnScriptCompletionItem['kind'], keyof typeof MonacoNamespace.languages.CompletionItemKind> = {
  attribute: 'Keyword',
  asset: 'Value',
  hook: 'Method',
  api: 'Function',
  type: 'Class',
  member: 'Field',
}

let registered = false

/** 幂等注册；重复调用（多面板/热更新）不会叠加 provider。 */
export function registerVnScriptLanguage(monaco: Monaco): void {
  if (registered) return
  registered = true

  if (!monaco.languages.getLanguages().some((language) => language.id === VNSCRIPT_LANGUAGE_ID)) {
    monaco.languages.register({ id: VNSCRIPT_LANGUAGE_ID, extensions: ['.vnscript'] })
  }

  monaco.languages.setLanguageConfiguration(VNSCRIPT_LANGUAGE_ID, csharpConf)
  monaco.languages.setMonarchTokensProvider(VNSCRIPT_LANGUAGE_ID, csharpLanguage)

  monaco.languages.registerCompletionItemProvider(VNSCRIPT_LANGUAGE_ID, {
    triggerCharacters: ['[', '"', '.', ' '],
    provideCompletionItems(model, position) {
      const text = model.getValue()
      const offset = model.getOffsetAt(position)
      const { items } = collectVnScriptCompletions({ text, offset })
      const word = model.getWordUntilPosition(position)
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      }

      return {
        suggestions: items.map((item) => ({
          label: item.label,
          kind: monaco.languages.CompletionItemKind[KIND_MAP[item.kind]],
          detail: item.detail,
          insertText: item.insertText,
          insertTextRules: item.snippet
            ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
            : undefined,
          range,
        })),
      }
    },
  })
}

export interface VnScriptMarkerInput {
  severity: 'error' | 'warning' | 'info'
  message: string
  line: number
  column: number
  id?: string
}

/** 把宿主/Roslyn 的诊断贴到当前 model 上；空数组即清空。 */
export function applyVnScriptMarkers(
  monaco: Monaco,
  model: MonacoNamespace.editor.ITextModel,
  diagnostics: VnScriptMarkerInput[] | null | undefined,
  owner = 'vnscript',
): void {
  const markers = (diagnostics || []).map((item) => {
    const line = Math.max(1, Number(item.line) || 1)
    const column = Math.max(1, Number(item.column) || 1)
    const severity = item.severity === 'error'
      ? monaco.MarkerSeverity.Error
      : item.severity === 'warning'
        ? monaco.MarkerSeverity.Warning
        : monaco.MarkerSeverity.Info

    return {
      severity,
      message: item.id ? `${item.id}: ${item.message}` : item.message,
      startLineNumber: line,
      startColumn: column,
      endLineNumber: line,
      endColumn: column + 1,
      source: 'vnscript',
    }
  })

  monaco.editor.setModelMarkers(model, owner, markers)
}
