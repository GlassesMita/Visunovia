// VNScript 检查器（Inspector）：schema → 表单模型 / 补丁校验 / 取值持久化
//
// 宿主进程只负责「读反射、给值、写值」，这里负责编辑器侧的所有纯逻辑：
// 分组、控件映射、客户端校验、以及 .values.json 的合并。全部是纯函数，
// 不碰 DOM、不碰 IPC，方便单测，也方便以后换成别的 UI 框架。

/** 资产种类 → 允许的扩展名。`file` 表示不限。 */
export const ASSET_KINDS = {
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg'],
  audio: ['.ogg', '.mp3', '.wav', '.flac', '.m4a', '.opus'],
  video: ['.mp4', '.webm', '.mkv', '.mov'],
  font: ['.ttf', '.otf', '.woff', '.woff2'],
  script: ['.vnscript'],
  file: null,
}

const KIND_CONTROLS = {
  bool: 'toggle',
  int: 'integer',
  long: 'integer',
  number: 'number',
  string: 'text',
  enum: 'enum',
  vector2: 'vector2',
  color: 'color',
  asset: 'asset',
}

const NUMERIC_KINDS = new Set(['int', 'long', 'number'])

/** 把 `FadeSeconds` 拆成 `Fade Seconds`，与 Unity 检查器的可读性对齐。 */
export function humanizeFieldName(name) {
  const text = String(name ?? '').replace(/^_+/, '')
  if (!text) return ''
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/** 该扩展名是否属于某种资产；`file` 或不认识的种类一律放行。 */
export function matchAssetKind(path, kind) {
  const text = String(path ?? '')
  if (!text) return true
  const allowed = ASSET_KINDS[kind]
  if (!allowed) return true
  const lower = text.toLowerCase()
  return allowed.some((extension) => lower.endsWith(extension))
}

function defaultValue(kind) {
  switch (kind) {
    case 'bool':
      return false
    case 'int':
    case 'long':
    case 'number':
      return 0
    case 'string':
    case 'asset':
      return ''
    case 'enum':
      return ''
    case 'vector2':
      return { X: 0, Y: 0 }
    case 'color':
      return { R: 1, G: 1, B: 1, A: 1 }
    default:
      return null
  }
}

function toField(member) {
  const kind = String(member?.kind ?? '')
  const base = KIND_CONTROLS[kind]
  if (!base) return null

  const lines = member?.lines && Number.isFinite(Number(member.lines.max))
    ? { min: Number(member.lines.min) || 1, max: Number(member.lines.max) }
    : null

  let control = base
  if (kind === 'number' && member?.range) control = 'slider'
  if (kind === 'string' && lines) control = 'textarea'

  return {
    name: String(member.name),
    label: humanizeFieldName(member.name),
    kind,
    control,
    type: String(member.type ?? ''),
    tooltip: typeof member.tooltip === 'string' && member.tooltip ? member.tooltip : null,
    readOnly: member.readOnly === true,
    value: member.value === undefined || member.value === null ? defaultValue(kind) : member.value,
    range: member?.range && Number.isFinite(Number(member.range.min)) && Number.isFinite(Number(member.range.max))
      ? { min: Number(member.range.min), max: Number(member.range.max) }
      : null,
    assetKind: kind === 'asset' ? String(member.asset ?? 'file') : null,
    options: kind === 'enum' && Array.isArray(member.options) ? member.options.map(String) : null,
    lines,
  }
}

/**
 * schema（宿主返回的成员表）→ 表单模型。
 * 分组规则与 Unity 一致：`[Header]` 开启新组，没有 header 的成员归入首组。
 */
export function buildInspectorModel(schema) {
  const members = Array.isArray(schema?.members) ? schema.members : []
  const groups = []
  const fields = []
  const byName = new Map()

  let current = null
  let lastHeader

  for (const member of members) {
    const field = toField(member)
    if (!field) continue
    if (byName.has(field.name)) continue

    const header = typeof member.header === 'string' && member.header ? member.header : null
    if (!current || header !== lastHeader) {
      current = { header, fields: [] }
      groups.push(current)
      lastHeader = header
    }

    current.fields.push(field)
    fields.push(field)
    byName.set(field.name, field)
  }

  return {
    script: String(schema?.script ?? ''),
    type: String(schema?.type ?? ''),
    groups,
    fields,
    byName,
  }
}

function coerceField(field, raw) {
  switch (field.kind) {
    case 'bool':
      return typeof raw === 'boolean' ? { value: raw } : { error: 'TYPE' }
    case 'int':
    case 'long':
      return Number.isInteger(raw) ? { value: raw } : { error: 'TYPE' }
    case 'number': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return { error: 'TYPE' }
      if (!field.range) return { value: raw }
      const clamped = Math.min(Math.max(raw, field.range.min), field.range.max)
      return { value: clamped, clamped: clamped !== raw }
    }
    case 'string':
      return typeof raw === 'string' ? { value: raw } : { error: 'TYPE' }
    case 'enum':
      return field.options?.includes(String(raw))
        ? { value: String(raw) }
        : { error: 'ENUM_VALUE' }
    case 'asset': {
      if (typeof raw !== 'string') return { error: 'TYPE' }
      return matchAssetKind(raw, field.assetKind) ? { value: raw } : { error: 'ASSET_KIND' }
    }
    case 'vector2': {
      const x = Number(raw?.X)
      const y = Number(raw?.Y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { error: 'TYPE' }
      return { value: { X: x, Y: y } }
    }
    case 'color': {
      const channels = ['R', 'G', 'B', 'A'].map((key) => Number(raw?.[key]))
      if (channels.some((channel) => !Number.isFinite(channel))) return { error: 'TYPE' }
      const [R, G, B, A] = channels.map((channel) => Math.min(Math.max(channel, 0), 1))
      return { value: { R, G, B, A } }
    }
    default:
      return { error: 'UNSUPPORTED' }
  }
}

const ERROR_MESSAGES = {
  UNKNOWN_FIELD: '字段不存在',
  READ_ONLY: '只读字段',
  TYPE: '类型不匹配',
  ENUM_VALUE: '不在枚举范围内',
  ASSET_KIND: '资产类型不匹配',
  UNSUPPORTED: '不支持的类型',
}

/**
 * 校验并合并一次检查器改动。
 * 客户端先钳制/拒绝一遍是为了即时反馈；宿主仍会再校验一次，以它为准。
 */
export function applyInspectorPatch(model, patch) {
  const values = {}
  for (const field of model?.fields ?? []) {
    values[field.name] = field.value
  }

  const applied = []
  const clamped = []
  const errors = []

  for (const [name, raw] of Object.entries(patch ?? {})) {
    const field = model?.byName?.get?.(name)
    if (!field) {
      errors.push({ name, code: 'UNKNOWN_FIELD', message: ERROR_MESSAGES.UNKNOWN_FIELD })
      continue
    }
    if (field.readOnly) {
      errors.push({ name, code: 'READ_ONLY', message: ERROR_MESSAGES.READ_ONLY })
      continue
    }

    const result = coerceField(field, raw)
    if (result.error) {
      errors.push({ name, code: result.error, message: ERROR_MESSAGES[result.error] ?? result.error })
      continue
    }

    values[name] = result.value
    applied.push(name)
    if (result.clamped) clamped.push(name)
  }

  return { values, applied, clamped, errors }
}

/** 把宿主返回的 schema 值导出成可持久化的普通对象。 */
export function collectInspectorValues(model) {
  const values = {}
  for (const field of model?.fields ?? []) {
    values[field.name] = field.value
  }
  return values
}

/**
 * 把 `.values.json` 里存的值合并进模型（用于打开工程/重新加载脚本）。
 * 缺失字段用默认值，多余字段进 `unknown`，类型不对进 `invalid`——都不静默丢弃。
 */
export function mergeInspectorValues(model, stored) {
  const values = {}
  const unknown = []
  const invalid = []

  for (const field of model?.fields ?? []) {
    const raw = stored?.[field.name]
    if (raw === undefined) {
      values[field.name] = field.value
      continue
    }
    const result = coerceField(field, raw)
    if (result.error) {
      invalid.push({ name: field.name, code: result.error })
      values[field.name] = field.value
      continue
    }
    values[field.name] = result.value
  }

  for (const name of Object.keys(stored ?? {})) {
    if (!model?.byName?.has?.(name)) unknown.push(name)
  }

  return { values, unknown, invalid }
}

/** 生成 `<id>.values.json` 的内容。 */
export function serializeInspectorValues(model, values = collectInspectorValues(model)) {
  return {
    version: 1,
    script: String(model?.script ?? ''),
    values: { ...values },
  }
}

/** 只保留改动过的字段，写盘时减少 diff 噪音。 */
export function diffInspectorValues(before, after) {
  const changed = {}
  for (const [name, value] of Object.entries(after ?? {})) {
    if (JSON.stringify(before?.[name]) !== JSON.stringify(value)) changed[name] = value
  }
  return changed
}
