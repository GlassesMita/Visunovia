// 剧本本地化：把场景里的台词/选项文案抽成「文本键 → 译文」的工作表。
//
// 纯函数：只读场景数据，不读写磁盘、不碰引擎。
// 播放器侧的链路已经存在（engine 用 node.data.textKey / choiceText_iKey 查
// runtime.translation，播放器从 Locales/<lang>.po 装载），这里补的是作者工具。

import { CHOICE_OPTION_LIMITS } from '../../../Visunovia.Core/src/schema.mjs'

const DIALOGUE_KEY_FIELD = 'textKey'
const CSV_HEADER = ['scene', 'node', 'kind', 'option', 'key', 'source', 'translation']

/** 文本键只保留字母数字、汉字和 . _ - ，避免 PO 解析和路径处理出问题 */
export function sanitizeTextKey(key) {
  return String(key ?? '').trim().replace(/[^\w\u4e00-\u9fa5.-]+/g, '_').replace(/^_+|_+$/g, '')
}

export function suggestTextKey(sceneId, nodeId, suffix = 'line') {
  return sanitizeTextKey(`${sceneId}.${nodeId}.${suffix}`)
}

function choiceCount(node) {
  const raw = Number(node?.data?.optionCount)
  // 缺省时按上限扫描：历史场景可能只写了 choiceText_5/6 而没有 optionCount，
  // 抽取工作表不能漏掉这些已经存在的文案。
  if (Number.isFinite(raw) && raw > 0) return Math.min(CHOICE_OPTION_LIMITS.max, Math.floor(raw))
  return CHOICE_OPTION_LIMITS.max
}

/**
 * 收集一个项目里所有可翻译的文案。
 * 返回的行按场景 / 节点在原数组里的顺序排列，方便和编辑器里的顺序对照。
 */
export function collectSceneStrings(scenes) {
  const rows = []
  for (const scene of Array.isArray(scenes) ? scenes : []) {
    const sceneId = String(scene?.id ?? '')
    if (!sceneId) continue
    const sceneName = String(scene?.name ?? sceneId)
    const nodes = Array.isArray(scene?.nodes) ? scene.nodes : []
    for (const node of nodes) {
      const nodeId = String(node?.id ?? '')
      const data = node?.data || {}
      if (node?.type === 'DialogueNode') {
        const text = String(data.text ?? '')
        if (!text.trim()) continue
        rows.push({
          sceneId,
          sceneName,
          nodeId,
          kind: 'dialogue',
          option: 0,
          keyField: DIALOGUE_KEY_FIELD,
          textKey: String(data.textKey ?? ''),
          suggestedKey: suggestTextKey(sceneId, nodeId, 'line'),
          text,
        })
        continue
      }
      if (node?.type === 'ChoiceNode') {
        const count = choiceCount(node)
        for (let index = 1; index <= count; index += 1) {
          const text = String(data[`choiceText_${index}`] ?? '')
          if (!text.trim()) continue
          rows.push({
            sceneId,
            sceneName,
            nodeId,
            kind: 'choice',
            option: index,
            keyField: `choiceText_${index}Key`,
            textKey: String(data[`choiceText_${index}Key`] ?? ''),
            suggestedKey: suggestTextKey(sceneId, nodeId, `choice${index}`),
            text,
          })
        }
      }
    }
  }
  return rows
}

/**
 * 给缺文本键的台词/选项补上建议键。
 * 返回新的场景数组（原数组和节点都不会被改动）与变更清单。
 */
export function applyTextKeys(scenes, { overwrite = false } = {}) {
  const changes = []
  const next = (Array.isArray(scenes) ? scenes : []).map((scene) => {
    const sceneId = String(scene?.id ?? '')
    const nodes = Array.isArray(scene?.nodes) ? scene.nodes : []
    let touched = false
    const nextNodes = nodes.map((node) => {
      const nodeId = String(node?.id ?? '')
      const data = node?.data || {}
      const isDialogue = node?.type === 'DialogueNode' && String(data.text ?? '').trim()
      const optionIndexes = node?.type === 'ChoiceNode'
        ? Array.from({ length: choiceCount(node) }, (_, index) => index + 1)
          .filter((index) => String(data[`choiceText_${index}`] ?? '').trim())
        : []

      if (!isDialogue && optionIndexes.length === 0) return node

      let nextData = null
      const assign = (field, key) => {
        const current = String(data[field] ?? '')
        if (current && !overwrite) return
        if (current === key) return
        nextData = nextData || { ...data }
        nextData[field] = key
        changes.push({ sceneId, nodeId, keyField: field, from: current, to: key })
      }

      if (isDialogue) assign(DIALOGUE_KEY_FIELD, suggestTextKey(sceneId, nodeId, 'line'))
      for (const index of optionIndexes) {
        assign(`choiceText_${index}Key`, suggestTextKey(sceneId, nodeId, `choice${index}`))
      }
      if (!nextData) return node
      touched = true
      return { ...node, data: nextData }
    })
    if (!touched) return scene
    return { ...scene, nodes: nextNodes }
  })
  return { scenes: next, changes }
}

function csvField(value) {
  const text = String(value ?? '')
  if (!/[",\r\n]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

/**
 * 生成工作表 CSV。`translations` 是文本键 → 译文的表（已有译文会预填）。
 */
export function buildTranslationCsv(rows, { translations = {} } = {}) {
  const lookup = translations || {}
  const lines = [CSV_HEADER.join(',')]
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = row.textKey || row.suggestedKey || ''
    const translated = key
      ? (lookup[key] ?? lookup[String(key).toLowerCase()] ?? '')
      : ''
    lines.push([
      row.sceneId,
      row.nodeId,
      row.kind,
      row.option ? String(row.option) : '',
      key,
      row.text,
      translated,
    ].map(csvField).join(','))
  }
  return `${lines.join('\r\n')}\r\n`
}

export function translationSourceMatches(previous, current) {
  const normalize = (text) => String(text ?? '').replace(/\r\n?/g, '\n').trim()
  return normalize(previous) === normalize(current)
}

/** Compare filled rows with the current project and retain their source for later reviews. */
export function prepareTranslationImport(rows, currentRows) {
  const currentByKey = new Map()
  for (const row of currentRows) {
    const key = row.textKey || row.suggestedKey
    if (!key) continue
    const previous = currentByKey.get(key.toLowerCase())
    if (previous === undefined) currentByKey.set(key.toLowerCase(), { key, text: row.text })
    else if (previous && !translationSourceMatches(previous.text, row.text)) currentByKey.set(key.toLowerCase(), null)
  }

  const entries = new Map()
  const missing = []
  const stale = []
  for (const row of rows) {
    if (!row.key || !row.translation.trim()) {
      missing.push(row)
      continue
    }
    const current = currentByKey.get(row.key.toLowerCase())
    if (!current || !translationSourceMatches(row.source, current.text)) {
      stale.push(row)
      continue
    }
    entries.set(current.key, { translation: row.translation, source: current.text })
  }

  return {
    translations: Object.fromEntries(Array.from(entries, ([key, row]) => [key, row.translation])),
    sources: Object.fromEntries(Array.from(entries, ([key, row]) => [key, row.source])),
    missing,
    stale,
  }
}

/** 解析 CSV（容忍 BOM / CRLF / 引号内的逗号与换行） */
export function parseTranslationCsv(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '')
  const rows = []
  const errors = []
  let field = ''
  let record = []
  let index = 0
  let quoted = false

  const pushRecord = () => {
    record.push(field)
    field = ''
    // 跳过表头
    const isHeader = record.length > 0
      && record[0].trim().toLowerCase() === CSV_HEADER[0]
      && record[3].trim().toLowerCase() === CSV_HEADER[3]
    if (!isHeader && record.some((value) => value.trim() !== '')) {
      if (record.length < CSV_HEADER.length) {
        errors.push(`第 ${rows.length + 1} 条记录只有 ${record.length} 列，已忽略`)
      } else {
        rows.push({
          sceneId: record[0].trim(),
          nodeId: record[1].trim(),
          kind: record[2].trim(),
          option: Number(record[3]) || 0,
          key: record[4].trim(),
          source: record[5],
          translation: record[6],
        })
      }
    }
    record = []
  }

  while (index < source.length) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 2
          continue
        }
        quoted = false
        index += 1
        continue
      }
      field += char
      index += 1
      continue
    }
    if (char === '"' && field === '') {
      quoted = true
      index += 1
      continue
    }
    if (char === ',') {
      record.push(field)
      field = ''
      index += 1
      continue
    }
    if (char === '\r' || char === '\n') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      pushRecord()
      index += 1
      continue
    }
    field += char
    index += 1
  }
  if (field !== '' || record.length > 0) pushRecord()
  return { rows, errors }
}

/** 工作表 → PO 用的「文本键 → 译文」字典（空译文不算数） */
export function rowsToTranslations(rows) {
  const translations = {}
  const missing = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = String(row?.key ?? '').trim()
    const translation = String(row?.translation ?? '')
    if (!key) {
      missing.push(row)
      continue
    }
    if (!translation.trim()) {
      missing.push(row)
      continue
    }
    translations[key] = translation
  }
  return { translations, missing }
}
