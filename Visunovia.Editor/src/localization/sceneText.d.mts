/** 剧本本地化工作表：类型声明（实现见 sceneText.mjs） */

export type SceneTextKind = 'dialogue' | 'choice'

export interface SceneTextRow {
  sceneId: string
  sceneName: string
  nodeId: string
  kind: SceneTextKind
  /** 选项序号（1 起）；台词固定为 0 */
  option: number
  /** 写入节点的字段名：textKey / choiceText_3Key */
  keyField: string
  /** 节点上已有的文本键，可能为空 */
  textKey: string
  suggestedKey: string
  text: string
}

export interface TextKeyChange {
  sceneId: string
  nodeId: string
  keyField: string
  from: string
  to: string
}

export interface TranslationRow {
  sceneId: string
  nodeId: string
  kind: string
  option: number
  key: string
  source: string
  translation: string
}

export declare function sanitizeTextKey(key: unknown): string
export declare function suggestTextKey(sceneId: string, nodeId: string, suffix?: string): string
export declare function collectSceneStrings(scenes: Array<Record<string, any>>): SceneTextRow[]
export declare function applyTextKeys(
  scenes: Array<Record<string, any>>,
  options?: { overwrite?: boolean },
): { scenes: Array<Record<string, any>>; changes: TextKeyChange[] }
export declare function buildTranslationCsv(
  rows: SceneTextRow[],
  options?: { translations?: Record<string, string> | null },
): string
export declare function parseTranslationCsv(text: string): { rows: TranslationRow[]; errors: string[] }
export declare function translationSourceMatches(previous: string, current: string): boolean
export declare function prepareTranslationImport(rows: TranslationRow[], currentRows: SceneTextRow[]): {
  translations: Record<string, string>
  sources: Record<string, string>
  missing: TranslationRow[]
  stale: TranslationRow[]
}
export declare function rowsToTranslations(rows: TranslationRow[]): {
  translations: Record<string, string>
  missing: TranslationRow[]
}
