// VNScript 检查器：类型声明（实现见 vnscriptInspector.mjs）

export type VnscriptControl =
  | 'toggle'
  | 'integer'
  | 'number'
  | 'slider'
  | 'text'
  | 'textarea'
  | 'enum'
  | 'asset'
  | 'vector2'
  | 'color'

export interface VnscriptSchemaMember {
  name: string
  kind: string
  type?: string
  header?: string | null
  tooltip?: string | null
  readOnly?: boolean
  value?: unknown
  range?: { min: number; max: number } | null
  asset?: string | null
  options?: string[] | null
  lines?: { min: number; max: number } | null
}

export interface VnscriptSchema {
  script?: string
  type?: string
  members?: VnscriptSchemaMember[]
}

export interface VnscriptField {
  name: string
  label: string
  kind: string
  control: VnscriptControl
  type: string
  tooltip: string | null
  readOnly: boolean
  value: unknown
  range: { min: number; max: number } | null
  assetKind: string | null
  options: string[] | null
  lines: { min: number; max: number } | null
}

export interface VnscriptInspectorGroup {
  header: string | null
  fields: VnscriptField[]
}

export interface VnscriptInspectorModel {
  script: string
  type: string
  groups: VnscriptInspectorGroup[]
  fields: VnscriptField[]
  byName: Map<string, VnscriptField>
}

export interface VnscriptPatchError {
  name: string
  code: string
  message: string
}

export interface VnscriptPatchResult {
  values: Record<string, unknown>
  applied: string[]
  clamped: string[]
  errors: VnscriptPatchError[]
}

export interface VnscriptValuesFile {
  version: number
  script: string
  values: Record<string, unknown>
}

export const ASSET_KINDS: Record<string, string[] | null>

export declare function humanizeFieldName(name: string): string

export declare function matchAssetKind(path: string, kind: string | null | undefined): boolean

export declare function buildInspectorModel(schema: VnscriptSchema | null | undefined): VnscriptInspectorModel

export declare function applyInspectorPatch(
  model: VnscriptInspectorModel,
  patch: Record<string, unknown>,
): VnscriptPatchResult

export declare function collectInspectorValues(model: VnscriptInspectorModel): Record<string, unknown>

export declare function mergeInspectorValues(
  model: VnscriptInspectorModel,
  stored: Record<string, unknown> | null | undefined,
): {
  values: Record<string, unknown>
  unknown: string[]
  invalid: { name: string; code: string }[]
}

export declare function serializeInspectorValues(
  model: VnscriptInspectorModel,
  values?: Record<string, unknown>,
): VnscriptValuesFile

export declare function diffInspectorValues(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): Record<string, unknown>
