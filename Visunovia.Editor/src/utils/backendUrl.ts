import { desktopBridgeFor } from './desktopBridge'
import { editorPreferences } from './editorPreferences'

let cachedBackendBaseUrl = ''

export function getBackendBaseUrlSync() {
  return cachedBackendBaseUrl
}

export async function initializeBackendBaseUrl() {
  try {
    cachedBackendBaseUrl = await desktopBridgeFor('getBackendBaseUrl')?.getBackendBaseUrl() ?? ''
  } catch {
    cachedBackendBaseUrl = ''
  }
  return cachedBackendBaseUrl
}

export function resolveBackendUrl(path: string) {
  const rawPath = String(path || '')
  if (/^(?:https?:|data:|blob:|visunovia:)/i.test(rawPath)) return rawPath
  if (!/^\/api(?:[/?#]|$)/.test(rawPath)) return rawPath
  if (cachedBackendBaseUrl) return `${cachedBackendBaseUrl}${rawPath}`
  return desktopBridgeFor('request') ? rawPath : editorPreferences.value.apiBaseUrl + rawPath.slice(4)
}
