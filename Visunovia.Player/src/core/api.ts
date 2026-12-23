// L1 · 平台适配层：播放器与本机回环内容服务器之间的 HTTP 契约。
// 这一层只描述「要什么数据」，不持有任何界面状态，也不做业务判断。
import { isWebGame, webRequest, writeWebPersistentNow } from './webApi'

export interface ExpressionPreset {
  id: string
  name?: string
  duration?: number
  canvasWidth?: number
  canvasHeight?: number
  layers: Array<{
    image: string
    x: number
    y: number
    width: number
    height: number
    rotation: number
    opacity: number
    zIndex: number
  }>
}

export interface Manifest {
  formatVersion: number
  packageId: string
  title: string
  version: string
  versionCode: string
  companyName: string
  rating: { system: string; value: string }
  entryScene: string | null
  scenes: string[]
  theme: { css: string; js: string; html: string; layout?: unknown }
  assemblies: AssemblyInfo[]
  saveAliases?: Record<string, Record<string, string>>
  gallery?: GalleryEntry[]
  kind?: string
  [key: string]: unknown
}

export interface GalleryEntry {
  id: string
  title: string
  image: string
  unlockKey?: string
}

export interface AssemblyInfo {
  id: string
  version: string
  entry: string
  description: string
  permissions: string[]
}

export interface SceneDocument {
  id: string
  sceneConfig: Record<string, unknown>
  nodes: Array<Record<string, any>>
  connections: Array<Record<string, any>>
}

export interface SaveSummary {
  slot: string
  name: string
  savedAt: string | null
  sceneId: string
  chapter: string
  /** S-1：自动存档标记（独立的 auto 槽位，不占用手动槽） */
  auto?: boolean
}

export interface MediaTrackSnapshot {
  path: string
  position: number
  volume: number
  loop: boolean
  paused: boolean
}

export interface MovieSnapshot {
  path: string
  position: number
  skippable: boolean
}

export interface CharacterTransform {
  x: number
  y: number
  scale: number
  rotation: number
  opacity: number
}

export interface CharacterMotionSnapshot {
  characterId: string
  transform: CharacterTransform
}

export interface ScriptCommand {
  kind: string
  args: unknown[]
}

export interface PlayerSnapshot {
  sceneId: string
  nodeId?: string | null
  delayRemainingMs?: number
  pendingCommands?: ScriptCommand[]
  runtime?: Record<string, any>
  media?: {
    bgm?: MediaTrackSnapshot
    mod?: MediaTrackSnapshot
    movie?: MovieSnapshot
    characterMotions?: Record<string, CharacterMotionSnapshot>
  }
}

export interface SaveRecord {
  slot: string
  name?: string
  savedAt?: string
  sceneId?: string
  chapter?: string
  auto?: boolean
  schemaVersion?: number
  snapshot?: PlayerSnapshot
  [key: string]: any
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  if (isWebGame()) return await webRequest(url, init) as T
  const response = await fetch(url, init)
  const payload = await response.json().catch(() => ({ success: false, error: `响应不是 JSON (${response.status})` }))
  if (!response.ok || payload?.success === false) {
    throw new Error(payload?.error || `请求失败 (${response.status}): ${url}`)
  }
  return (payload?.data ?? payload) as T
}

function postJson<T>(url: string, body: unknown): Promise<T> {
  return requestJson<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export const playerApi = {
  manifest: () => requestJson<Manifest>('/api/player/manifest'),
  scene: (sceneId: string) => requestJson<SceneDocument>(`/api/player/scenes/${encodeURIComponent(sceneId)}`),
  theme: () => requestJson<{ css: string; js: string; html: string }>('/api/player/theme'),
  playerInterface: () => requestJson<unknown>('/api/player/interface').then(payload =>
    payload && typeof payload === 'object' && 'success' in payload && 'data' in payload ? payload.data : payload,
  ),
  assemblies: () => requestJson<AssemblyInfo[]>('/api/player/assemblies'),
  assemblyCode: (id: string) => requestJson<{ id: string; code: string }>(`/api/player/assembly/${encodeURIComponent(id)}`),
  localization: (language: string) =>
    requestJson<{ language: string; languages: string[]; translations: Record<string, string>; assetLanguages?: string[] }>(
      `/api/player/localization?lang=${encodeURIComponent(language)}`,
    ),
  characters: () => requestJson<{ characters: Array<Record<string, any>>; expressionPresets?: ExpressionPreset[] }>('/api/player/characters'),

  saves: () => requestJson<SaveSummary[]>('/api/player/saves'),
  writeSave: (payload: Record<string, unknown>) => postJson<unknown>('/api/player/saves/write', payload),
  readSave: (slot: string) => postJson<SaveRecord>('/api/player/saves/read', { slot }),
  deleteSave: (slot: string) => postJson<unknown>('/api/player/saves/delete', { slot }),

  // N-4：跨档持久化键值
  persistent: () => requestJson<Record<string, unknown>>('/api/player/persistent'),
  writePersistent: (updates: Record<string, unknown>) => postJson<Record<string, unknown>>('/api/player/persistent/write', { updates }),

  /**
   * 退出时的同步持久化。浏览器在 beforeunload 里不会等待 fetch，所以：
   * - 网页导出：直接写 localStorage；
   * - Electron：用 sendBeacon（浏览器保证在文档卸载后仍会发送）。
   */
  persistentBeacon: (updates: Record<string, unknown>): boolean => {
    if (isWebGame()) return writeWebPersistentNow(updates)
    try {
      const blob = new Blob([JSON.stringify({ updates })], { type: 'application/json' })
      return typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function'
        ? navigator.sendBeacon('/api/player/persistent/write', blob)
        : false
    } catch {
      return false
    }
  },
}
