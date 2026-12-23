import { shallowRef } from 'vue'
import { STORAGE_KEYS } from '@/config/constants'

export const defaultPreferences = {
  autoSave: false,
  autoSaveInterval: 60,
  showGrid: true,
  gridSize: 20,
  snapToGrid: true,
  defaultZoom: '1',
  defaultNodeSize: 200,
  fullscreenPreview: false,
  apiBaseUrl: '/api',
  requestTimeout: 30_000,
}

export function readLocalPreferences(): Record<string, unknown> {
  if (typeof window === 'undefined') return {}
  try {
    return JSON.parse(window.localStorage.getItem(STORAGE_KEYS.USER_SETTINGS) || '{}') || {}
  } catch {
    return {}
  }
}

// Only accept a same-origin path. Network preferences also affect requests containing project data.
export function apiPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const path = value.trim().replace(/\/$/, '')
  if (!/^\/[\w.-]+(?:\/[\w.-]+)*$/.test(path) || path.split('/').some(part => part === '.' || part === '..')) return null
  return path
}

function bounded(value: unknown, fallback: number, min: number, max: number) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.min(max, Math.max(min, Math.round(number))) : fallback
}

export function normalizePreferences(raw: Record<string, unknown>) {
  const defaults = defaultPreferences
  const zoom = String(raw.defaultZoom)
  return {
    autoSave: typeof raw.autoSave === 'boolean' ? raw.autoSave : Number(raw.AutoSaveInterval) > 0,
    autoSaveInterval: bounded(raw.autoSaveInterval ?? raw.AutoSaveInterval, defaults.autoSaveInterval, 10, 300),
    showGrid: raw.showGrid !== false,
    gridSize: bounded(raw.gridSize, defaults.gridSize, 10, 50),
    snapToGrid: raw.snapToGrid !== false,
    defaultZoom: ['0.5', '0.75', '1', '1.25', '1.5'].includes(zoom) ? zoom : defaults.defaultZoom,
    defaultNodeSize: bounded(raw.defaultNodeSize, defaults.defaultNodeSize, 100, 400),
    fullscreenPreview: raw.fullscreenPreview === true,
    apiBaseUrl: apiPath(raw.apiBaseUrl) ?? defaults.apiBaseUrl,
    requestTimeout: bounded(raw.requestTimeout, defaults.requestTimeout, 5000, 120000),
  }
}

export const editorPreferences = shallowRef(normalizePreferences(readLocalPreferences()))

export function snapPosition(position: { x: number; y: number }, gridSize = editorPreferences.value.gridSize) {
  return {
    x: Math.round((position.x || 0) / gridSize) * gridSize,
    y: Math.round((position.y || 0) / gridSize) * gridSize,
  }
}
