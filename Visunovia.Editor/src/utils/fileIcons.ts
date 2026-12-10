import { FileAudio, FileCode2, FileCog, FileImage, FileText, FileType2, FileVideo, Workflow } from 'lucide-vue-next'
import { RESOURCE_TYPE_EXTENSIONS } from '@/stores/useResourceRegistry'

const imageExtensions = new Set([...RESOURCE_TYPE_EXTENSIONS.image, '.dds', '.tga'])
const audioExtensions = new Set([
  ...RESOURCE_TYPE_EXTENSIONS.audio,
  ...RESOURCE_TYPE_EXTENSIONS.bgm,
  ...RESOURCE_TYPE_EXTENSIONS.voice,
])
const scriptExtensions = new Set(['.actelia', '.csx', '.vns', '.js', '.ts'])
const sceneExtensions = new Set(['.lor', '.scene', '.vn'])
const settingsExtensions = new Set(['.tlor', '.json', '.xml'])

export function getFileIcon(extension?: string | null) {
  const normalized = extension?.toLowerCase() ?? ''

  if (imageExtensions.has(normalized)) return FileImage
  if (audioExtensions.has(normalized)) return FileAudio
  if (RESOURCE_TYPE_EXTENSIONS.video.includes(normalized)) return FileVideo
  if (RESOURCE_TYPE_EXTENSIONS.font.includes(normalized)) return FileType2
  if (scriptExtensions.has(normalized)) return FileCode2
  if (sceneExtensions.has(normalized)) return Workflow
  if (settingsExtensions.has(normalized)) return FileCog
  return FileText
}
