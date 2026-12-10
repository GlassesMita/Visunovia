import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getCharacterConfig, getCurrentProject, saveCharacterConfig } from '@/api/projectApi'
import { getEntries } from '@/api/fileBrowser'
import { syncCharacterSelectOptions } from '@/services/characterOptions'
import { joinProjectPath, normalizePathSlashes, toProjectRelativePath } from '@/utils/paths'

export interface CharacterProfile {
  id: string
  name: string
  displayId: string
  affiliation: string
  color: string
  avatar: string
  spriteFolder: string
  sprites: string[]
  /** 表情名 → 立绘路径（表情差分；文件名为空时按文件名约定匹配） */
  expressions: Record<string, string>
  spriteAnchorX: number
  spriteAnchorY: number
  note: string
}

function normalizePercent(value: unknown, fallback: number) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.max(0, Math.min(100, Math.trunc(numeric)))
}

const DEFAULT_COLORS = ['#569cd6', '#ce9178', '#c586c0', '#4ec9b0', '#dcdcaa', '#b5cea8']
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg']

/** 表情表只保留「非空名字 → 字符串路径」，坏数据不至于让整份配置失效 */
function normalizeExpressions(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {}
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(name || '').trim()
    if (!key) continue
    result[key] = String(value ?? '')
  }
  return result
}

function normalizeCharacter(raw: Partial<CharacterProfile>, index = 0): CharacterProfile {
  const name = String(raw.name || '').trim()
  const id = raw.id || name
  return {
    id,
    name,
    displayId: raw.displayId || id,
    affiliation: raw.affiliation || '',
    color: raw.color || DEFAULT_COLORS[index % DEFAULT_COLORS.length],
    avatar: raw.avatar || '',
    spriteFolder: raw.spriteFolder || '',
    sprites: raw.sprites || [],
    expressions: normalizeExpressions(raw.expressions),
    spriteAnchorX: normalizePercent(raw.spriteAnchorX, 50),
    spriteAnchorY: normalizePercent(raw.spriteAnchorY, 100),
    note: raw.note || '',
  }
}

function toRelativeCharacterPath(projectPath: string, path: string) {
  if (!path) return ''

  const normalizedPath = normalizePathSlashes(path)
  // Manifest.resona 里已经是相对 Assets/Characters 的路径：原样保留。
  if (normalizedPath.startsWith('/')) return normalizedPath

  const charactersRoot = joinProjectPath(projectPath, 'Assets', 'Characters')
  const relative = toProjectRelativePath(charactersRoot, normalizedPath)
  if (relative === null) return normalizedPath

  return relative ? `/${relative}` : '/'
}

function toAbsoluteCharacterPath(projectPath: string, path: string) {
  if (!path || !path.startsWith('/')) return path
  return joinProjectPath(projectPath, 'Assets', 'Characters', path.replace(/^[/\\]+/, ''))
}

function isImageFile(name: string) {
  const dotIndex = name.lastIndexOf('.')
  if (dotIndex < 0) return false
  return IMAGE_EXTENSIONS.includes(name.slice(dotIndex).toLowerCase())
}

export const useCharacterStore = defineStore('characters', () => {
  const characters = ref<CharacterProfile[]>([])
  const isLoaded = ref(false)
  const isLoading = ref(false)
  const projectRoot = ref('')
  /** 最近一次读取到的原始 Manifest.resona：保存时用它保留未知字段 */
  const rawConfig = ref<Record<string, any>>({})

  function rawEntriesById(raw: Record<string, any>): Map<string, Record<string, any>> {
    const entries = [
      ...(Array.isArray(raw?.characters) ? raw.characters : []),
      ...(Array.isArray(raw?.Characters) ? raw.Characters : []),
    ]
    const result = new Map<string, Record<string, any>>()
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue
      const id = String(entry.id || entry.Id || '').trim()
      if (id && !result.has(id)) result.set(id, entry)
    }
    return result
  }

  const sortedCharacters = computed(() =>
    [...characters.value].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  )

  function searchCharacters(query: string) {
    const keyword = query.trim().toLocaleLowerCase('zh-CN')
    if (!keyword) return sortedCharacters.value

    return sortedCharacters.value.filter(character =>
      character.name.toLocaleLowerCase('zh-CN').includes(keyword)
      || character.displayId.toLocaleLowerCase('zh-CN').includes(keyword)
      || character.spriteFolder.toLocaleLowerCase('zh-CN').includes(keyword)
      || character.note.toLocaleLowerCase('zh-CN').includes(keyword)
    )
  }

  async function load() {
    if ((isLoaded.value && projectRoot.value) || isLoading.value) return
    await refreshFromAssets()
  }

  async function save() {
    // BUG-CHAR-SAVE-1：旧实现只写 10 个字段并整文件覆盖，插件/新版本写入的
    // 未知字段会静默消失。保存前按 id 合并原始条目，并把原始根对象的其它字段带回。
    const rawRoot = rawConfig.value && typeof rawConfig.value === 'object' ? rawConfig.value : {}
    const previousById = rawEntriesById(rawRoot)
    const charactersPayload = characters.value.map(character => ({
      ...(previousById.get(character.id) || {}),
      id: character.id,
      displayId: character.displayId,
      affiliation: character.affiliation,
      color: character.color,
      avatar: toRelativeCharacterPath(projectRoot.value, character.avatar),
      sprites: character.sprites.map(sprite => toRelativeCharacterPath(projectRoot.value, sprite)),
      expressions: Object.fromEntries(
        Object.entries(character.expressions || {}).map(([name, sprite]) => [
          name,
          sprite ? toRelativeCharacterPath(projectRoot.value, sprite) : '',
        ]),
      ),
      spriteAnchorX: normalizePercent(character.spriteAnchorX, 50),
      spriteAnchorY: normalizePercent(character.spriteAnchorY, 100),
      note: character.note,
    }))
    // 统一写小写 characters；删除历史 PascalCase 副本，避免两份数据长期分叉。
    const { Characters: _pascalCharacters, ...rootRest } = rawRoot
    const payload = { ...rootRest, characters: charactersPayload }
    await saveCharacterConfig(payload as any)
    rawConfig.value = payload
  }

  async function findSpriteFiles(characterFolder: string) {
    try {
      const result = await getEntries(characterFolder)
      return result.entries
        .filter(entry => !entry.isDirectory && isImageFile(entry.name))
        .filter(entry => !/[\\/]Avatars[\\/]/i.test(entry.path || ''))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
        .map(entry => entry.path || '')
        .filter(Boolean)
    } catch {
      return []
    }
  }

  async function findDefaultAvatar(characterFolder: string) {
    const avatarsFolder = joinProjectPath(characterFolder, 'Avatars')

    try {
      const result = await getEntries(avatarsFolder)
      const avatar = result.entries
        .filter(entry => !entry.isDirectory && isImageFile(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))[0]
      return avatar?.path || ''
    } catch (error) {
      return ''
    }
  }

  async function refreshFromAssets() {
    if (isLoading.value) return

    isLoading.value = true
    try {
      const currentProject = await getCurrentProject()
      const projectPath = currentProject.data?.projectPath
      if (!projectPath) {
        projectRoot.value = ''
        characters.value = []
        rawConfig.value = {}
        isLoaded.value = true
        syncCharacterSelectOptions([])
        return
      }

      projectRoot.value = projectPath
      const { config, raw } = await getCharacterConfig()
      // BUG-CHAR-READ-1：只读刷新，绝不在这里写盘。旧实现刷新后立即 save()，
      // 于是「打开一个场景」会重写 Manifest.resona：目录缺失的角色被删掉、
      // 未知字段被丢弃，用户完全看不到这次写盘。
      rawConfig.value = raw
      const configuredById = new Map((config.characters || []).map(character => [character.id, character]))
      const charactersFolder = joinProjectPath(projectPath, 'Assets', 'Characters')
      const result = await getEntries(charactersFolder)
      const folders = result.entries
        .filter(entry => entry.isDirectory)
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))

      const loadedCharacters = await Promise.all(folders.map(async (folder, index) => {
        const configured = configuredById.get(folder.name)
        return normalizeCharacter({
          id: folder.name,
          name: folder.name,
          displayId: configured?.displayId || folder.name,
          affiliation: configured?.affiliation || '',
          color: configured?.color || DEFAULT_COLORS[index % DEFAULT_COLORS.length],
          avatar: configured?.avatar
            ? toAbsoluteCharacterPath(projectPath, configured.avatar)
            : await findDefaultAvatar(folder.path),
          spriteFolder: folder.path,
          sprites: (configured?.sprites && configured.sprites.length > 0)
            ? configured.sprites.map(sprite => toAbsoluteCharacterPath(projectPath, sprite))
            : await findSpriteFiles(folder.path),
          expressions: Object.fromEntries(
            Object.entries(normalizeExpressions(configured?.expressions)).map(([name, sprite]) => [
              name,
              sprite ? toAbsoluteCharacterPath(projectPath, sprite) : '',
            ]),
          ),
          spriteAnchorX: normalizePercent((configured as any)?.spriteAnchorX, 50),
          spriteAnchorY: normalizePercent((configured as any)?.spriteAnchorY, 100),
          note: configured?.note || '',
        }, index)
      }))

      // 配置里有、但磁盘上暂时没有对应目录的角色：保留在内存清单里，
      // 否则下一次保存会把它从 Manifest.resona 中永久删除。
      const folderNames = new Set(folders.map(folder => folder.name))
      const orphanCharacters = [...configuredById.values()]
        .filter(character => character.id && !folderNames.has(character.id))
        .map((character, index) => normalizeCharacter({
          id: character.id,
          name: character.id,
          displayId: character.displayId || character.id,
          affiliation: character.affiliation || '',
          color: character.color || '',
          avatar: character.avatar ? toAbsoluteCharacterPath(projectPath, character.avatar) : '',
          spriteFolder: '',
          sprites: (character.sprites || []).map(sprite => toAbsoluteCharacterPath(projectPath, sprite)),
          expressions: Object.fromEntries(
            Object.entries(normalizeExpressions(character.expressions)).map(([name, sprite]) => [
              name,
              sprite ? toAbsoluteCharacterPath(projectPath, sprite) : '',
            ]),
          ),
          spriteAnchorX: normalizePercent((character as any)?.spriteAnchorX, 50),
          spriteAnchorY: normalizePercent((character as any)?.spriteAnchorY, 100),
          note: character.note || '',
        }, loadedCharacters.length + index))

      characters.value = [...loadedCharacters, ...orphanCharacters]
      syncCharacterSelectOptions(characters.value)
      isLoaded.value = true
    } catch (error) {
      // 角色清单只是场景编辑的辅助数据：读取失败时保留上一次的内存状态，
      // 不能让一个 500 把「打开场景」整条链路带崩。
      console.warn('[CharacterStore] 刷新角色清单失败，保留现有内存状态:', error)
    } finally {
      isLoading.value = false
    }
  }

  async function addCharacter(name = '新角色') {
    await load()
    const character = normalizeCharacter({ name }, characters.value.length)
    characters.value.push(character)
    syncCharacterSelectOptions(characters.value)
    await save()
    return character
  }

  async function updateCharacter(id: string, updates: Partial<CharacterProfile>) {
    await load()
    const character = characters.value.find(item => item.id === id)
    if (!character) return

    character.name = String(updates.name ?? character.name).trim() || character.id
    character.displayId = String(updates.displayId ?? character.displayId).trim() || character.id
    character.affiliation = String(updates.affiliation ?? character.affiliation).trim()
    character.color = updates.color || character.color
    character.avatar = updates.avatar ?? character.avatar
    character.spriteFolder = updates.spriteFolder ?? character.spriteFolder
    character.sprites = updates.sprites ?? character.sprites
    character.expressions = updates.expressions ? normalizeExpressions(updates.expressions) : character.expressions
    character.spriteAnchorX = normalizePercent(updates.spriteAnchorX ?? character.spriteAnchorX, 50)
    character.spriteAnchorY = normalizePercent(updates.spriteAnchorY ?? character.spriteAnchorY, 100)
    character.note = updates.note ?? character.note
    syncCharacterSelectOptions(characters.value)
    await save()
  }

  async function removeCharacter(id: string) {
    await load()
    characters.value = characters.value.filter(item => item.id !== id)
    syncCharacterSelectOptions(characters.value)
    await save()
  }

  async function ensureCharacter(name: string) {
    await load()
    const normalizedName = name.trim()
    if (!normalizedName) return null

    const existing = characters.value.find(item => item.name === normalizedName)
    if (existing) return existing

    return await addCharacter(normalizedName)
  }

  return {
    characters,
    isLoaded,
    isLoading,
    sortedCharacters,
    searchCharacters,
    load,
    refreshFromAssets,
    addCharacter,
    updateCharacter,
    removeCharacter,
    ensureCharacter,
    findSpriteFiles,
  }
})