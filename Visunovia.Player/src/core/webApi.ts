interface WebProject {
  manifest: { packageId: string; theme: Record<string, string>; assemblies: unknown[] }
  scenes: Record<string, unknown>
  characters: unknown
  localization: Record<string, Record<string, string>>
  localizedAssets?: Record<string, string[]>
  assemblyCode: Record<string, string>
  playerInterface?: unknown
}

interface WebSaves {
  slots: Record<string, Record<string, unknown>>
  persistent: Record<string, unknown>
}

/** 与 contentServer.cjs 的 SAVE_SCHEMA_VERSION 保持一致：更新版本的存档读不了。 */
const SAVE_SCHEMA_VERSION = 2
const STORE_KEY_PREFIX = 'visunovia:game:'
const CORRUPT_KEY_SEGMENT = ':corrupt:'
const SLOT_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

let projectLoad: Promise<WebProject> | undefined
let baseUri = ''
let activePackageId = ''
let localizedAssets = new Map<string, Set<string>>()

export function configureWebGame(uri: string) {
  baseUri = uri
}

export function webGameUrl(relativePath: string): string {
  return new URL(relativePath, baseUri).href
}

export function hasLocalizedWebAsset(language: string, asset: string): boolean {
  return localizedAssets.get(language)?.has(asset) ?? false
}

function project(): Promise<WebProject> {
  projectLoad ??= fetch(webGameUrl('web-project/data.json')).then(async (response) => {
    if (!response.ok) throw new Error(`无法读取网页游戏 (${response.status})`)
    const data: WebProject = await response.json()
    activePackageId = String(data.manifest?.packageId || '')
    localizedAssets = new Map(Object.entries(data.localizedAssets || {}).map(([language, paths]) => [language, new Set(paths)]))
    return data
  }).catch((error) => {
    projectLoad = undefined
    throw error
  })
  return projectLoad
}

/** 存档读写错误带上稳定的 code，调用方（已有 notice）可以直接展示 message。 */
export class WebSaveError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'WebSaveError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function emptySaves(): WebSaves {
  return { slots: {}, persistent: {} }
}

// P1-11：损坏的 localStorage 值先备份到独立键（失败也忽略），再重建空结构。
// 旧实现直接 JSON.parse：一旦值损坏，连「写入」本身都会抛 SyntaxError，
// 玩家只能手动清浏览器存储。
function resetCorruptStore(key: string, raw: string) {
  try {
    localStorage.setItem(`${key}${CORRUPT_KEY_SEGMENT}${Date.now()}`, raw)
  } catch {
    // 隐私模式/配额满时备份失败，但不能因此阻止玩家继续游玩
  }
  try {
    localStorage.setItem(key, JSON.stringify(emptySaves()))
  } catch {
    // 写不进去（被禁用/配额满）时仍以内存里的空结构继续；真正的写入会报错给调用方
  }
}

function readSaves(key: string): WebSaves {
  let raw: string | null
  try {
    raw = localStorage.getItem(key)
  } catch {
    return emptySaves()
  }
  if (!raw) return emptySaves()

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    resetCorruptStore(key, raw)
    return emptySaves()
  }
  // slots / persistent 必须是对象；形状不对同样按损坏处理（备份后重建）。
  if (!isRecord(parsed)
    || (parsed.slots !== undefined && !isRecord(parsed.slots))
    || (parsed.persistent !== undefined && !isRecord(parsed.persistent))) {
    resetCorruptStore(key, raw)
    return emptySaves()
  }

  const slots: Record<string, Record<string, unknown>> = {}
  for (const [slot, record] of Object.entries(parsed.slots ?? {})) {
    // 单个槽位损坏只丢该槽（saves/list 也不会再把它列出来），其它存档照常可用
    if (SLOT_PATTERN.test(slot) && isRecord(record)) slots[slot] = record
  }
  return { slots, persistent: { ...(parsed.persistent ?? {}) } }
}

function stored(packageId: string) {
  const key = `${STORE_KEY_PREFIX}${packageId}`
  const data = readSaves(key)
  return {
    data,
    write: () => {
      try {
        localStorage.setItem(key, JSON.stringify(data))
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new WebSaveError('ESAVEWRITE', `无法保存网页存档（浏览器存储可能已满或被禁用）：${detail}`)
      }
    },
  }
}

function saveVersionError(version: number): WebSaveError {
  return new WebSaveError(
    'ESAVEVERSION',
    `存档版本 ${version} 比当前游戏支持的 ${SAVE_SCHEMA_VERSION} 更新，无法读取（请升级游戏）`,
  )
}

export function isWebGame(): boolean {
  return Boolean(baseUri)
}

/**
 * 网页导出的同步持久化：`beforeunload` 里浏览器不会等待异步请求，
 * 直接把待写值合并进 localStorage，避免最后一条解锁丢失。
 */
export function writeWebPersistentNow(updates: Record<string, unknown>): boolean {
  if (!activePackageId || !updates || typeof updates !== 'object') return false
  try {
    const { data, write } = stored(activePackageId)
    data.persistent = { ...data.persistent, ...updates }
    write()
    return true
  } catch {
    return false
  }
}

export async function webRequest(url: string, init?: RequestInit): Promise<unknown> {
  const release = await project()
  const route = new URL(url, baseUri)
  const request = route.pathname.slice('/api/player/'.length)
  if (request === 'manifest') return { ...release.manifest, kind: 'web' }
  if (request === 'theme') return release.manifest.theme
  if (request === 'characters') return release.characters
  if (request === 'assemblies') return release.manifest.assemblies
  if (request === 'interface') return release.playerInterface ?? null
  if (request.startsWith('scenes/')) {
    const id = decodeURIComponent(request.slice('scenes/'.length))
    if (Object.hasOwn(release.scenes, id)) return release.scenes[id]
    throw new Error(`场景不存在：${id}`)
  }
  if (request.startsWith('assembly/')) {
    const id = decodeURIComponent(request.slice('assembly/'.length))
    if (Object.hasOwn(release.assemblyCode, id)) return { id, code: release.assemblyCode[id] }
    throw new Error(`程序集不存在：${id}`)
  }
  if (request === 'localization') {
    const language = route.searchParams.get('lang') || ''
    const translations = Object.hasOwn(release.localization, language) ? release.localization[language] : {}
    const assetLanguages = [...localizedAssets.keys()]
    return { language, assetLanguages, languages: [...new Set([...Object.keys(release.localization), ...assetLanguages])], translations }
  }

  const { data, write } = stored(release.manifest.packageId)
  // persistent 永远返回对象：boot() 会直接 Object.entries(persistent)
  if (request === 'persistent') return data.persistent
  if (request === 'saves') {
    return Object.values(data.slots)
      .filter(isRecord)
      .map(({ slot, name, savedAt, sceneId, chapter, auto }) => ({ slot, name, savedAt, sceneId, chapter, auto }))
  }
  if (init?.method !== 'POST' || typeof init.body !== 'string') throw new Error(`无效的网页播放器请求：${request}`)
  const body = JSON.parse(init.body) as Record<string, unknown>
  if (request === 'persistent/write') {
    const updates = isRecord(body.updates) ? body.updates : {}
    data.persistent = { ...data.persistent, ...updates }
    write()
    return data.persistent
  }
  const slot = String(body.slot ?? '')
  if (!SLOT_PATTERN.test(slot)) throw new Error('无效的存档槽位')
  if (request === 'saves/read') {
    if (!Object.hasOwn(data.slots, slot)) return null
    const record = data.slots[slot]
    const version = Number(record.schemaVersion) || 1
    // 玩家用更新版本的游戏存过档后降级：必须明确报错，而不是把字段读成 undefined
    if (version > SAVE_SCHEMA_VERSION) throw saveVersionError(version)
    return record
  }
  if (request === 'saves/write') {
    const savedAt = new Date().toISOString()
    data.slots = { ...data.slots, [slot]: { ...body, slot, savedAt, schemaVersion: SAVE_SCHEMA_VERSION } }
    write()
    return { slot, savedAt, schemaVersion: SAVE_SCHEMA_VERSION }
  }
  if (request === 'saves/delete') {
    delete data.slots[slot]
    write()
    return { slot }
  }
  throw new Error(`无效的网页播放器请求：${request}`)
}
