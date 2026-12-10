import { RESOURCE_TYPE_EXTENSIONS } from '@/stores/useResourceRegistry'

export type ProjectAssetKind = 'image' | 'audio' | 'video' | 'font' | 'text' | 'script'

const extensionsByKind: Record<ProjectAssetKind, readonly string[]> = {
  image: RESOURCE_TYPE_EXTENSIONS.image,
  audio: [...RESOURCE_TYPE_EXTENSIONS.audio, ...RESOURCE_TYPE_EXTENSIONS.bgm, ...RESOURCE_TYPE_EXTENSIONS.voice],
  video: RESOURCE_TYPE_EXTENSIONS.video,
  font: RESOURCE_TYPE_EXTENSIONS.font,
  text: [...RESOURCE_TYPE_EXTENSIONS.data, '.md', '.resona', '.po'],
  script: ['.actelia', '.csx', '.vns', '.vnscript', '.js', '.ts'],
}

function transferType(kind: ProjectAssetKind) {
  return `application/x-visunovia-project-asset-${kind}`
}

function normalizeProjectAssetPath(path: string) {
  const parts = path.replace(/\\/g, '/').split('/')
  if (parts.length < 2 || parts[0].toLowerCase() !== 'assets') return null
  if (parts.some(part => !part || part === '.' || part === '..' || /[\u0000-\u001f:]/.test(part))) return null
  return parts.join('/')
}

export function getProjectAssetKind(path: string): ProjectAssetKind | null {
  if (!normalizeProjectAssetPath(path)) return null
  const filename = path.split(/[\\/]/).pop() || ''
  const dot = filename.lastIndexOf('.')
  if (dot < 0) return null
  const extension = filename.slice(dot).toLowerCase()
  return (Object.keys(extensionsByKind) as ProjectAssetKind[]).find(kind => extensionsByKind[kind].includes(extension)) ?? null
}

export function writeProjectAssetDrag(transfer: DataTransfer | null, path: string): boolean {
  const normalizedPath = normalizeProjectAssetPath(path)
  const kind = normalizedPath && getProjectAssetKind(normalizedPath)
  if (!transfer || !normalizedPath || !kind) return false
  transfer.setData(transferType(kind), normalizedPath)
  transfer.effectAllowed = 'copy'
  return true
}

export function isProjectAssetDrag(transfer: DataTransfer | null, kinds: readonly ProjectAssetKind[]): boolean {
  return Boolean(transfer && kinds.some(kind => transfer.types.includes(transferType(kind))))
}

export function readProjectAssetDrag(transfer: DataTransfer | null, kinds: readonly ProjectAssetKind[]): { path: string; kind: ProjectAssetKind } | null {
  const kind = kinds.find(candidate => transfer?.types.includes(transferType(candidate)))
  if (!transfer || !kind) return null
  const path = normalizeProjectAssetPath(transfer.getData(transferType(kind)))
  return path && getProjectAssetKind(path) === kind ? { path, kind } : null
}
