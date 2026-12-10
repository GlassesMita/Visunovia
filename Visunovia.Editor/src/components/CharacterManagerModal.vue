<template>
  <Transition name="character-manager-fade">
    <div
      v-if="uiStore.showCharacterManager"
      class="character-manager-overlay"
      @click.self="uiStore.closeCharacterManager()"
    >
      <section class="character-manager" role="dialog" aria-modal="true" aria-labelledby="character-manager-title">
        <header class="character-manager-header">
          <div>
            <h2 id="character-manager-title">{{ t('characterManager.title', 'Character Manager') }}</h2>
            <p>{{ t('characterManager.descriptionPrefix', 'Reads folders under the current project') }} <code>Assets/Characters</code> {{ t('characterManager.descriptionSuffix', 'as characters, and uses the first image in Avatars as the default avatar.') }}</p>
          </div>
          <button class="icon-button" type="button" :aria-label="t('characterManager.closeAria', 'Close character manager')" @click="uiStore.closeCharacterManager()">
            <X :size="16" aria-hidden="true" />
          </button>
        </header>

        <div class="character-manager-toolbar">
          <button class="primary-button" type="button" :disabled="isRefreshing" @click="refreshCharacters">
            {{ isRefreshing ? t('characterManager.loading', 'Loading...') : t('characterManager.refresh', 'Refresh Characters') }}
          </button>
          <input
            v-model.trim="searchQuery"
            class="character-search-input"
            type="search"
            :placeholder="t('characterManager.searchPlaceholder', 'Quickly find a character...')"
          />
          <span class="character-count">{{ formatCount('characterManager.characterCount', '{count} characters', characterStore.characters.length) }}</span>
        </div>

        <div v-if="loadError" class="manager-message error-message">{{ loadError }}</div>

        <div v-if="characterStore.characters.length === 0" class="empty-characters">
          <Users class="empty-icon" :size="32" aria-hidden="true" />
          <strong>{{ t('characterManager.emptyTitle', 'No character folders found') }}</strong>
          <span>{{ t('characterManager.emptyDescription', 'Make sure the current project contains Assets/Characters/<CharacterID> folders.') }}</span>
        </div>

        <div v-else-if="filteredCharacters.length === 0" class="empty-characters">
          <Search class="empty-icon" :size="32" aria-hidden="true" />
          <strong>{{ t('characterManager.noMatchTitle', 'No matching characters') }}</strong>
          <span>{{ t('characterManager.noMatchDescription', 'Try another name or note keyword.') }}</span>
        </div>

        <div v-else class="character-list">
          <article v-for="character in filteredCharacters" :key="character.id" class="character-card">
            <div class="avatar-tools">
              <button class="avatar-picker" type="button" :style="getAvatarStyle(character)" :title="formatCharacter('characterManager.pickAvatarTitle', 'Choose avatar for {name}', characterLabel(character))" @click="openAvatarPicker(character)">
                <span v-if="!character.avatar">{{ getInitial(character.displayId || character.name) }}</span>
              </button>
              <div class="avatar-actions">
                <label class="color-dot" :style="{ backgroundColor: character.color }" :title="t('characterManager.pickColorTitle', 'Choose character color')">
                  <input
                    type="color"
                    :value="character.color"
                    @input="updateCharacter(character.id, { color: ($event.target as HTMLInputElement).value })"
                  />
                </label>
                <button v-if="character.avatar" class="avatar-clear" type="button" :aria-label="t('characterManager.removeAvatarTitle', 'Remove avatar')" @click="updateCharacter(character.id, { avatar: '' })"><X :size="14" aria-hidden="true" /></button>
              </div>
            </div>

            <div class="character-fields">
              <label class="field-label">
                <span>{{ t('characterManager.displayId', 'Display ID') }}</span>
                <input
                  class="character-name-input"
                  type="text"
                  :value="character.displayId"
                  :placeholder="t('characterManager.displayIdPlaceholder', 'e.g. Plana')"
                  @input="updateCharacter(character.id, { displayId: ($event.target as HTMLInputElement).value })"
                />
              </label>
              <label class="field-label">
                <span>{{ t('characterManager.affiliation', 'Affiliation') }}</span>
                <input
                  class="character-affiliation-input"
                  type="text"
                  :value="character.affiliation"
                  :placeholder="t('characterManager.affiliationPlaceholder', 'e.g. Abydos / Seminar / Millenium')"
                  @input="updateCharacter(character.id, { affiliation: ($event.target as HTMLInputElement).value })"
                />
              </label>
              <div class="character-folder-input readonly-field" :title="character.spriteFolder">{{ t('characterManager.folder', 'Folder') }}: {{ character.name }}</div>
              <div class="character-folder-input readonly-field" :title="character.spriteFolder">{{ t('characterManager.path', 'Path') }}: {{ getCharacterRelativePath(character) }}</div>
              <div class="sprite-anchor-editor">
                <div class="sprite-anchor-preview" :title="t('characterManager.dragAnchorTitle', 'Drag to position sprite anchor')" @pointerdown="startAnchorDrag($event, character)">
                  <div class="sprite-anchor-handle" :style="getAnchorHandleStyle(character)"></div>
                </div>
                <label>
                  <span>{{ t('characterManager.spriteAnchorX', 'Sprite Anchor X%') }}</span>
                  <input type="number" min="0" max="100" step="1" :value="character.spriteAnchorX" @input="updateCharacter(character.id, { spriteAnchorX: normalizePercentInput(($event.target as HTMLInputElement).value, character.spriteAnchorX) })" />
                </label>
                <label>
                  <span>{{ t('characterManager.spriteAnchorY', 'Sprite Anchor Y%') }}</span>
                  <input type="number" min="0" max="100" step="1" :value="character.spriteAnchorY" @input="updateCharacter(character.id, { spriteAnchorY: normalizePercentInput(($event.target as HTMLInputElement).value, character.spriteAnchorY) })" />
                </label>
              </div>
              <div class="expression-editor">
                <div class="expression-header">
                  <strong>{{ t('characterManager.expressions', '表情差分') }}</strong>
                  <button type="button" class="expression-add" @click="addExpression(character)">
                    {{ t('characterManager.addExpression', '+ 添加表情') }}
                  </button>
                  <button type="button" class="expression-add" :title="t('characterManager.autoFillHint', '文件名本身就是表情名时，可直接按文件名补全')" @click="autoFillExpressions(character)">
                    {{ t('characterManager.autoFillExpressions', '按文件名补全') }}
                  </button>
                </div>
                <div v-if="expressionEntries(character).length === 0" class="expression-empty">
                  {{ t('characterManager.noExpressions', '还没有配置表情。台词写成「角色(微笑): …」时，会优先用这里配置的立绘；文件名等于表情名时可以不配置。') }}
                </div>
                <div
                  v-for="entry in expressionEntries(character)"
                  :key="entry.name"
                  class="expression-row"
                >
                  <input
                    class="expression-name"
                    type="text"
                    :value="entry.name"
                    :placeholder="t('characterManager.expressionName', '表情名')"
                    @change="renameExpression(character, entry.name, ($event.target as HTMLInputElement).value)"
                  />
                  <select
                    class="expression-sprite"
                    :value="entry.sprite"
                    @change="setExpressionSprite(character, entry.name, ($event.target as HTMLSelectElement).value)"
                  >
                    <option value="">{{ t('characterManager.expressionSpritePlaceholder', '（未指定，按文件名匹配）') }}</option>
                    <option v-for="sprite in character.sprites" :key="sprite" :value="sprite">{{ spriteBaseName(sprite) }}</option>
                  </select>
                  <button type="button" class="expression-remove" :aria-label="t('characterManager.removeExpression', '删除表情')" @click="removeExpression(character, entry.name)"><X :size="14" aria-hidden="true" /></button>
                </div>
              </div>
              <textarea
                class="character-note-input"
                :value="character.note"
                :placeholder="t('characterManager.notePlaceholder', 'Notes, such as voice, identity, or sprite details')"
                rows="2"
                @input="updateCharacter(character.id, { note: ($event.target as HTMLTextAreaElement).value })"
              />
            </div>
          </article>
        </div>

        <div v-if="avatarPickerVisible" class="avatar-modal-overlay" @click.self="closeAvatarPicker">
          <section class="avatar-modal">
            <header class="avatar-modal-header">
              <strong>{{ t('characterManager.chooseAvatar', 'Choose Avatar') }}: {{ avatarPickerCharacter ? characterLabel(avatarPickerCharacter) : '' }}</strong>
              <button class="icon-button" type="button" :aria-label="t('common.close', 'Close')" @click="closeAvatarPicker">
                <X :size="16" aria-hidden="true" />
              </button>
            </header>
            <div v-if="avatarFiles.length === 0" class="empty-characters compact-empty">
              <Image class="empty-icon" :size="28" aria-hidden="true" />
              <strong>{{ t('characterManager.noAvatarImagesTitle', 'No images in Avatars folder') }}</strong>
              <span>{{ formatAvatarPath('characterManager.noAvatarImagesDescription', 'Place avatar images in Assets/Characters/{name}/Avatars.', avatarPickerCharacter?.name || '') }}</span>
            </div>
            <div v-else class="avatar-grid">
              <button
                v-for="file in avatarFiles"
                :key="file.path"
                :class="['avatar-grid-item', { selected: file.path === avatarPickerCharacter?.avatar }]"
                type="button"
                @click="selectAvatar(file.path)"
              >
                <img :src="getPreviewUrl(file.path)" :alt="file.name" loading="lazy" />
                <span :title="file.name">{{ file.name }}</span>
              </button>
            </div>
          </section>
        </div>
      </section>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { Image, Search, Users, X } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { useCharacterStore, type CharacterProfile } from '@/stores/useCharacterStore'
import { useUIStore } from '@/stores/useUIStore'
import { getEntries, type DirEntry } from '@/api/fileBrowser'
import { resolveAssetUrl } from '@/utils/assetPaths'
import { joinProjectPath } from '@/utils/paths'
import { useLocalization } from '@/composables/useLocalization'

const characterStore = useCharacterStore()
const uiStore = useUIStore()
const { t } = useLocalization()
const searchQuery = ref('')
const isRefreshing = ref(false)
const loadError = ref('')
const avatarPickerVisible = ref(false)
const avatarPickerCharacter = ref<CharacterProfile | null>(null)
const avatarFiles = ref<DirEntry[]>([])

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg']

const filteredCharacters = computed(() => characterStore.searchCharacters(searchQuery.value))

onMounted(() => {
  refreshCharacters()
})

async function updateCharacter(id: string, updates: Partial<CharacterProfile>) {
  try {
    await characterStore.updateCharacter(id, updates)
  } catch (error: any) {
    loadError.value = error?.message || t('characterManager.saveFailed', 'Failed to save character configuration')
  }
}

// ---------------------------------------------------------------------------
// 表情差分：表情名 → 立绘
// ---------------------------------------------------------------------------
function spriteBaseName(path: string) {
  const file = String(path || '').split(/[\\/]/).pop() || ''
  return file.replace(/\.[^.]+$/, '')
}

function expressionEntries(character: CharacterProfile) {
  return Object.entries(character.expressions || {}).map(([name, sprite]) => ({ name, sprite }))
}

function nextExpressionName(character: CharacterProfile, base = '新表情') {
  const existing = new Set(Object.keys(character.expressions || {}))
  if (!existing.has(base)) return base
  let index = 2
  while (existing.has(`${base}${index}`)) index += 1
  return `${base}${index}`
}

function addExpression(character: CharacterProfile) {
  const name = nextExpressionName(character)
  void updateCharacter(character.id, {
    expressions: { ...(character.expressions || {}), [name]: '' },
  })
}

function renameExpression(character: CharacterProfile, oldName: string, rawName: string) {
  const newName = String(rawName || '').trim()
  if (!newName || newName === oldName) return
  const next: Record<string, string> = {}
  for (const [name, sprite] of Object.entries(character.expressions || {})) {
    if (name === oldName) next[newName] = sprite
    else if (name !== newName) next[name] = sprite
  }
  void updateCharacter(character.id, { expressions: next })
}

function setExpressionSprite(character: CharacterProfile, name: string, sprite: string) {
  void updateCharacter(character.id, {
    expressions: { ...(character.expressions || {}), [name]: sprite },
  })
}

function removeExpression(character: CharacterProfile, name: string) {
  const next = { ...(character.expressions || {}) }
  delete next[name]
  void updateCharacter(character.id, { expressions: next })
}

/** 文件名即表情名：一次性把还没配置的立绘按文件名补成表情 */
function autoFillExpressions(character: CharacterProfile) {
  const next = { ...(character.expressions || {}) }
  const usedSprites = new Set(Object.values(next).filter(Boolean))
  let added = 0
  for (const sprite of character.sprites || []) {
    const name = spriteBaseName(sprite)
    if (!name || next[name] || usedSprites.has(sprite)) continue
    next[name] = sprite
    added += 1
  }
  if (added > 0) void updateCharacter(character.id, { expressions: next })
}

async function refreshCharacters() {
  isRefreshing.value = true
  loadError.value = ''
  try {
    await characterStore.refreshFromAssets()
  } catch (error: any) {
    loadError.value = error?.message || t('characterManager.loadFailed', 'Failed to read Assets/Characters')
    await characterStore.load()
  } finally {
    isRefreshing.value = false
  }
}

function getInitial(name: string) {
  return name.trim().charAt(0).toUpperCase() || t('characterManager.initialFallback', 'C')
}

function formatCount(key: string, fallback: string, count: number) {
  return t(key, fallback).replace('{count}', String(count))
}

function formatCharacter(key: string, fallback: string, name: string) {
  return t(key, fallback).replace('{name}', name)
}

function formatAvatarPath(key: string, fallback: string, name: string) {
  return t(key, fallback).replace('{name}', name)
}

function characterLabel(character: CharacterProfile) {
  const displayId = character.displayId?.trim() || character.id
  return `${character.name} (${displayId})`
}

function getCharacterRelativePath(character: CharacterProfile) {
  return `/${character.name}/`
}

function getAvatarStyle(character: CharacterProfile) {
  return character.avatar
    ? { backgroundImage: `url(${getPreviewUrl(character.avatar)})`, backgroundColor: character.color }
    : { backgroundColor: character.color }
}

function normalizePercentInput(value: unknown, fallback = 0) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.max(0, Math.min(100, Math.trunc(numeric)))
}

function getAnchorHandleStyle(character: CharacterProfile) {
  return {
    left: `${normalizePercentInput(character.spriteAnchorX, 50)}%`,
    top: `${normalizePercentInput(character.spriteAnchorY, 100)}%`,
  }
}

function startAnchorDrag(event: PointerEvent, character: CharacterProfile) {
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture?.(event.pointerId)
  const updateFromPointer = (pointerEvent: PointerEvent) => {
    const rect = target.getBoundingClientRect()
    const x = normalizePercentInput(((pointerEvent.clientX - rect.left) / rect.width) * 100, character.spriteAnchorX)
    const y = normalizePercentInput(((pointerEvent.clientY - rect.top) / rect.height) * 100, character.spriteAnchorY)
    updateCharacter(character.id, { spriteAnchorX: x, spriteAnchorY: y })
  }
  const stop = () => {
    window.removeEventListener('pointermove', updateFromPointer)
    window.removeEventListener('pointerup', stop)
  }
  updateFromPointer(event)
  window.addEventListener('pointermove', updateFromPointer)
  window.addEventListener('pointerup', stop, { once: true })
}

function getPreviewUrl(path: string) {
  return resolveAssetUrl(path, 'Characters')
}

function isImageFile(name: string) {
  const dotIndex = name.lastIndexOf('.')
  if (dotIndex < 0) return false
  return IMAGE_EXTENSIONS.includes(name.slice(dotIndex).toLowerCase())
}

async function openAvatarPicker(character: CharacterProfile) {
  avatarPickerCharacter.value = character
  avatarPickerVisible.value = true
  avatarFiles.value = []

  try {
    const result = await getEntries(joinProjectPath(character.spriteFolder, 'Avatars'))
    avatarFiles.value = result.entries
      .filter(entry => !entry.isDirectory && isImageFile(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  } catch (error) {
    console.warn('[CharacterManager] Failed to load avatar files:', error)
    avatarFiles.value = []
  }
}

function selectAvatar(path: string) {
  if (!avatarPickerCharacter.value) return
  updateCharacter(avatarPickerCharacter.value.id, { avatar: path })
  closeAvatarPicker()
}

function closeAvatarPicker() {
  avatarPickerVisible.value = false
  avatarPickerCharacter.value = null
  avatarFiles.value = []
}
</script>

<style scoped>
.character-manager-overlay {
  position: fixed;
  inset: 0;
  z-index: 30000;
  display: flex;
  justify-content: flex-end;
  background: var(--vn-scrim);
  backdrop-filter: blur(2px);
}

.character-manager {
  width: min(520px, 100vw);
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--vn-surface);
  border-left: 1px solid var(--vn-border);
  box-shadow: -14px 0 34px rgba(0, 0, 0, 0.34);
  color: var(--vn-text);
}

.character-manager-header {
  display: flex;
  justify-content: space-between;
  gap: 18px;
  padding: 22px 24px 18px;
  border-bottom: 1px solid var(--vn-surface);
  background: linear-gradient(135deg, #252d3a 0%, #202024 70%);
}

.character-manager-header h2 {
  margin: 0 0 6px;
  font-size: 20px;
}

.character-manager-header p {
  margin: 0;
  color: #b9beca;
  font-size: 12px;
  line-height: 1.6;
}

.icon-button {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 0;
  color: var(--vn-text);
  background: var(--vn-hover-strong);
  cursor: pointer;
}

.icon-button:hover {
  background: var(--vn-hover-strong);
}

.character-manager-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--vn-surface);
}

.character-search-input {
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--vn-border-strong);
  border-radius: 0;
  color: var(--vn-text);
  background: var(--vn-bg);
  outline: none;
  font-size: 12px;
}

.character-search-input:focus {
  border-color: var(--vn-accent);
}

.primary-button {
  border: 0;
  border-radius: 0;
  cursor: pointer;
  font-size: 12px;
}

.primary-button {
  padding: 8px 12px;
  color: var(--md-sys-color-on-primary);
  background: var(--vn-accent);
}

.primary-button:hover {
  background: #1177bb;
}

.primary-button:disabled {
  opacity: 0.65;
  cursor: wait;
}

.manager-message {
  margin: 12px 18px 0;
  padding: 8px 10px;
  border-radius: 0;
  font-size: 12px;
}

.error-message {
  color: var(--vn-danger);
  background: rgba(244, 71, 71, 0.14);
  border: 1px solid rgba(244, 71, 71, 0.26);
}

.character-count {
  color: #9a9a9a;
  font-size: 12px;
}

.empty-characters {
  margin: 32px 20px;
  padding: 36px 18px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  border: 1px dashed #47474f;
  border-radius: 0;
  color: var(--vn-text-muted);
  text-align: center;
}

.empty-icon {
  color: var(--vn-text-muted);
}

.character-list {
  overflow-y: auto;
  padding: 16px 18px 28px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.character-card {
  display: grid;
  grid-template-columns: 64px 1fr;
  gap: 12px;
  align-items: center;
  padding: 12px;
  border: 1px solid #3b3b42;
  border-radius: 0;
  background: #28282d;
}

.avatar-tools {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.avatar-picker {
  position: relative;
  width: 54px;
  height: 54px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 0;
  background-position: center;
  background-size: cover;
  color: var(--vn-text);
  font-weight: 700;
  box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.22);
  cursor: pointer;
  border: 0;
}

.color-dot input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.avatar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.color-dot {
  position: relative;
  width: 18px;
  height: 18px;
  border-radius: 0;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.35);
  cursor: pointer;
}

.avatar-clear {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 0;
  color: var(--vn-danger);
  background: rgba(244, 71, 71, 0.16);
  cursor: pointer;
  line-height: 18px;
}

.character-fields {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.character-name-input,
.character-affiliation-input,
.character-folder-input,
.character-note-input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--vn-border-strong);
  border-radius: 0;
  color: var(--vn-text);
  background: var(--vn-bg);
  outline: none;
}

.field-label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: #c8c8cf;
  font-size: 11px;
}

.character-name-input {
  padding: 8px 10px;
  font-size: 13px;
  font-weight: 600;
}

.character-affiliation-input {
  padding: 8px 10px;
  font-size: 13px;
}

.character-name-input:focus,
.character-affiliation-input:focus {
  border-color: var(--vn-accent);
}

.character-folder-input {
  padding: 7px 10px;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.readonly-field {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sprite-anchor-editor {
  display: grid;
  grid-template-columns: 82px 1fr 1fr;
  gap: 8px;
  align-items: end;
}

/* 表情差分：表情名 → 立绘 */
.expression-editor {
  display: grid;
  gap: 6px;
  padding: 8px;
  border: 1px solid #3a4150;
  border-radius: 0;
  background: var(--vn-hover);
}

.expression-header {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  color: var(--vn-text);
  font-size: 12px;
}

.expression-header strong {
  margin-right: auto;
}

.expression-add {
  padding: 2px 8px;
  font-size: 12px;
  color: #d7dae0;
  background: #2b3140;
  border: 1px solid var(--vn-surface-muted);
  border-radius: 0;
  cursor: pointer;
}

.expression-add:hover {
  background: #343b4d;
}

.expression-empty {
  font-size: 12px;
  line-height: 1.5;
  color: #8b93a1;
}

.expression-row {
  display: grid;
  grid-template-columns: 140px 1fr 26px;
  gap: 6px;
  align-items: center;
}

.expression-name,
.expression-sprite {
  min-width: 0;
  padding: 4px 6px;
  color: #e4e6eb;
  background: #232833;
  border: 1px solid var(--vn-surface-muted);
  border-radius: 0;
}

.expression-remove {
  padding: 2px 0;
  color: #ff8f8f;
  background: transparent;
  border: none;
  border-radius: 0;
  cursor: pointer;
}

.expression-remove:hover {
  background: rgba(255, 120, 120, 0.15);
}

.sprite-anchor-editor label {
  display: grid;
  gap: 4px;
  color: var(--vn-text);
  font-size: 11px;
}

.sprite-anchor-editor input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--vn-border-strong);
  border-radius: 0;
  padding: 6px 8px;
  color: var(--vn-text);
  background: var(--vn-surface);
}

.sprite-anchor-preview {
  position: relative;
  height: 54px;
  border: 1px dashed #5b6472;
  border-radius: 0;
  background: linear-gradient(135deg, rgba(96, 165, 250, 0.12), rgba(168, 85, 247, 0.1));
  cursor: crosshair;
}

.sprite-anchor-handle {
  position: absolute;
  width: 12px;
  height: 12px;
  border: 2px solid var(--vn-text);
  border-radius: 0;
  background: var(--vn-accent);
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.42);
  transform: translate(-50%, -50%);
}

.character-note-input {
  resize: vertical;
  min-height: 46px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.4;
}

.character-note-input:focus {
  border-color: var(--vn-accent);
}

.avatar-modal-overlay {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--vn-scrim);
}

.avatar-modal {
  width: min(460px, calc(100% - 32px));
  max-height: min(680px, calc(100% - 48px));
  display: flex;
  flex-direction: column;
  border: 1px solid #45454c;
  border-radius: 0;
  background: #252529;
  box-shadow: 0 18px 46px rgba(0, 0, 0, 0.42);
  overflow: hidden;
}

.avatar-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-bottom: 1px solid #3a3a40;
}

.avatar-grid {
  overflow-y: auto;
  padding: 14px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 10px;
}

.avatar-grid-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid #3f3f46;
  border-radius: 0;
  color: #d8d8d8;
  background: var(--vn-surface);
  cursor: pointer;
}

.avatar-grid-item:hover,
.avatar-grid-item.selected {
  border-color: var(--vn-accent);
  background: #263545;
}

.avatar-grid-item img {
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
  border-radius: 0;
  background: #151515;
}

.avatar-grid-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
}

.compact-empty {
  margin: 16px;
}

.character-manager-fade-enter-active,
.character-manager-fade-leave-active {
  transition: opacity 0.16s ease;
}

.character-manager-fade-enter-from,
.character-manager-fade-leave-to {
  opacity: 0;
}
</style>
