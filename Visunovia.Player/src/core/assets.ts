// L1 · 平台适配层：包内相对路径 → 本机内容服务器的资源 URL。
// 反斜杠统一成正斜杠，否则 Windows 上 `bg\\room.png` 会被编码成非法路径。
import { hasLocalizedWebAsset, isWebGame, webGameUrl } from './webApi'

let assetLanguage = ''

export function setAssetLanguage(language: string, available: string[] = []): void {
  assetLanguage = available.includes(language) ? language : ''
}

export function assetUrl(relativePath: string): string {
  const asset = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '')
  const encoded = asset.split('/').map(encodeURIComponent).join('/')
  const locale = encodeURIComponent(assetLanguage)
  if (isWebGame()) {
    const webPath = assetLanguage && hasLocalizedWebAsset(assetLanguage, asset) ? `Locales/${locale}/${encoded}` : encoded
    return webGameUrl(`web-project/content/${webPath}`)
  }
  return `/api/player/asset/${encoded}${locale ? `?lang=${locale}` : ''}`
}
