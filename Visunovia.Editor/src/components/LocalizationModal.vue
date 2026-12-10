<template>
  <Transition name="loc-fade">
    <div v-if="uiStore.showLocalization" class="loc-overlay" @click.self="close">
      <section
        class="loc-modal"
        role="dialog"
        aria-modal="true"
        data-testid="localization-modal"
        aria-labelledby="loc-title"
      >
        <header class="loc-header">
          <div>
            <h2 id="loc-title">{{ t('localization.title', '剧本本地化') }}</h2>
            <p class="loc-hint">
              {{ t('localization.hint', '把每个场景的台词和选项抽成工作表，译文写进 Locales/<语言>.po，播放器切换语言后生效。') }}
            </p>
          </div>
          <button type="button" class="loc-close" :aria-label="t('common.close', '关闭')" @click="close"><X :size="16" aria-hidden="true" /></button>
        </header>

        <div class="loc-toolbar">
          <label class="loc-field">
            <span>{{ t('localization.language', '目标语言') }}</span>
            <input
              v-model.trim="language"
              class="loc-input"
              type="text"
              list="loc-language-options"
              data-testid="localization-language"
              @change="reloadTranslations"
            />
            <datalist id="loc-language-options">
              <option v-for="code in languageOptions" :key="code" :value="code" />
            </datalist>
          </label>
          <button type="button" class="loc-button" :disabled="busy" @click="scan">
            {{ t('localization.scan', '扫描剧本') }}
          </button>
          <button
            type="button"
            class="loc-button"
            :disabled="busy || !missingKeyCount"
            data-testid="localization-generate-keys"
            @click="generateKeys"
          >
            {{ t('localization.generateKeys', '生成文本键') }}
          </button>
          <button type="button" class="loc-button" :disabled="!rows.length" @click="exportCsv">
            {{ t('localization.export', '导出工作表') }}
          </button>
          <label class="loc-button loc-upload" :class="{ disabled: busy }">
            {{ t('localization.import', '导入工作表') }}
            <input
              type="file"
              accept=".csv,text/csv"
              data-testid="localization-import-input"
              :disabled="busy"
              @change="importCsv"
            />
          </label>
        </div>

        <p class="loc-summary" data-testid="localization-summary">
          {{ t('localization.summary', '共 {total} 条 · 缺文本键 {missing} · 已翻译 {translated}')
            .replace('{total}', String(rows.length))
            .replace('{missing}', String(missingKeyCount))
            .replace('{translated}', String(translatedCount)) }}
        </p>
        <p v-if="staleCount" class="loc-error" data-testid="localization-stale-count">
          {{ t('localization.staleCount', '{n} 条译文的原文已改动，待复核。').replace('{n}', String(staleCount)) }}
        </p>
        <p v-if="status" class="loc-status" data-testid="localization-status">{{ status }}</p>
        <p v-if="error" class="loc-error">{{ error }}</p>

        <div class="loc-table-wrap">
          <table class="loc-table">
            <thead>
              <tr>
                <th>{{ t('localization.columnScene', '场景') }}</th>
                <th>{{ t('localization.columnNode', '节点') }}</th>
                <th>{{ t('localization.columnKind', '类型') }}</th>
                <th class="loc-col-text">{{ t('localization.columnSource', '原文') }}</th>
                <th>{{ t('localization.columnKey', '文本键') }}</th>
                <th class="loc-col-text">{{ t('localization.columnTranslated', '译文') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="`${row.sceneId}|${row.nodeId}|${row.keyField}`">
                <td class="loc-cell-scene" :title="row.sceneId">{{ row.sceneName }}</td>
                <td><code>{{ row.nodeId }}</code></td>
                <td>{{ row.kind === 'choice' ? t('localization.kindChoice', '选项 {n}').replace('{n}', String(row.option)) : t('localization.kindDialogue', '台词') }}</td>
                <td class="loc-col-text">{{ row.text }}</td>
                <td>
                  <code v-if="row.textKey" class="loc-key">{{ row.textKey }}</code>
                  <span v-else class="loc-key-missing" :title="row.suggestedKey">{{ t('localization.noKey', '未设置') }}</span>
                </td>
                <td class="loc-col-text loc-translated">
                  {{ translatedOf(row) }}
                  <span v-if="isStale(row)" class="loc-key-missing">{{ t('localization.sourceChanged', '原文已改动') }}</span>
                </td>
              </tr>
              <tr v-if="!rows.length && !busy">
                <td colspan="6" class="loc-empty">
                  {{ t('localization.empty', '还没有扫描到可翻译的文案。点「扫描剧本」开始。') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <footer class="loc-footer">
          {{ t('localization.footer', '导入的译文合并进 Locales/<语言>.po（已存在的条目会被更新，其它条目保留）。') }}
        </footer>
      </section>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { X } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { localizationApi, sceneGraphApi } from '@/api'
import { useUIStore } from '@/stores/useUIStore'
import { useLocalization } from '@/composables/useLocalization'
import {
  applyTextKeys,
  buildTranslationCsv,
  collectSceneStrings,
  parseTranslationCsv,
  prepareTranslationImport,
  translationSourceMatches,
  type SceneTextRow,
} from '@/localization/sceneText.mjs'

const uiStore = useUIStore()
const { t } = useLocalization()

const rows = ref<SceneTextRow[]>([])
const raws = ref<Array<Record<string, any>>>([])
const translations = ref<Record<string, string>>({})
const translationSources = ref<Record<string, string>>({})
const language = ref('en-US')
const languageOptions = ref<string[]>(['zh-CN', 'zh-TW', 'en-US', 'ja-JP'])
const busy = ref(false)
const status = ref('')
const error = ref('')

const missingKeyCount = computed(() => rows.value.filter((row) => !row.textKey).length)
const translatedCount = computed(() => rows.value.filter((row) => translatedOf(row).trim()).length)
const staleCount = computed(() => rows.value.filter(isStale).length)

function translatedOf(row: SceneTextRow) {
  const key = row.textKey || row.suggestedKey
  if (!key) return ''
  return translations.value[key] ?? translations.value[String(key).toLowerCase()] ?? ''
}

function isStale(row: SceneTextRow) {
  const source = translationSources.value[(row.textKey || row.suggestedKey || '').toLowerCase()]
  return typeof source === 'string' && !translationSourceMatches(source, row.text)
}

function close() {
  uiStore.closeLocalization()
}

async function loadLanguageOptions() {
  try {
    const response = await localizationApi.getLanguages()
    const payload = (response as any)?.data?.data ?? (response as any)?.data ?? []
    const codes = (Array.isArray(payload) ? payload : [])
      .map((entry: any) => String(entry?.code ?? ''))
      .filter(Boolean)
    if (codes.length > 0) languageOptions.value = [...new Set([...codes, ...languageOptions.value])]
  } catch {
    // 语言清单读不到不影响手工输入语言代码
  }
}

async function reloadTranslations() {
  const targetLanguage = language.value
  try {
    const response = await localizationApi.get(targetLanguage)
    if (targetLanguage !== language.value) return
    const payload = (response as any)?.data?.data ?? (response as any)?.data
    translations.value = payload?.translations && typeof payload.translations === 'object' ? payload.translations : {}
    translationSources.value = payload?.sources && typeof payload.sources === 'object' ? payload.sources : {}
  } catch {
    if (targetLanguage !== language.value) return
    translations.value = {}
    translationSources.value = {}
  }
}

async function loadLocalizationScenes() {
  const list = await sceneGraphApi.list()
  const payload = (list as any)?.data?.data ?? (list as any)?.data ?? []
  const ids: string[] = (Array.isArray(payload) ? payload : []).map(String)
  const loaded: Array<Record<string, any>> = []
  for (const id of ids) {
    try {
      const response = await sceneGraphApi.get(id)
      const graph = response.data?.data ?? response.data
      if (Array.isArray(graph?.nodes)) loaded.push({ ...graph, id: String(graph.id ?? id), name: graph.name ?? id })
    } catch {
      // Individual scenes may have been removed or be temporarily unreadable.
    }
  }
  return loaded
}

async function scan() {
  busy.value = true
  error.value = ''
  status.value = ''
  try {
    const loaded = await loadLocalizationScenes()
    raws.value = loaded
    rows.value = collectSceneStrings(loaded)
    await reloadTranslations()
    status.value = t('localization.scanned', '已扫描 {n} 个场景').replace('{n}', String(loaded.length))
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

async function generateKeys() {
  busy.value = true
  error.value = ''
  status.value = ''
  try {
    const { scenes, changes } = applyTextKeys(raws.value)
    if (changes.length === 0) {
      status.value = t('localization.noMissingKeys', '所有文案都已经有文本键了。')
      return
    }
    const touched = new Set(changes.map((change) => change.sceneId))
    for (const scene of scenes) {
      if (!touched.has(String(scene.id))) continue
      await sceneGraphApi.save(String(scene.id), scene)
    }
    raws.value = scenes
    rows.value = collectSceneStrings(scenes)
    status.value = t('localization.keysGenerated', '已补上 {n} 个文本键（{s} 个场景已保存）')
      .replace('{n}', String(changes.length))
      .replace('{s}', String(touched.size))
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

function exportCsv() {
  try {
    const reviewed = Object.fromEntries(rows.value.filter(row => !isStale(row))
      .map(row => [row.textKey || row.suggestedKey, translatedOf(row)]))
    const csv = buildTranslationCsv(rows.value, { translations: reviewed })
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `localization-${language.value || 'lang'}.csv`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
    status.value = t('localization.exported', '工作表已导出，可用 Excel 或文本编辑器填写译文。')
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

async function importCsv(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const targetLanguage = language.value
  busy.value = true
  error.value = ''
  status.value = ''
  try {
    const text = await file.text()
    const parsed = parseTranslationCsv(text)
    const current = await loadLocalizationScenes()
    raws.value = current
    rows.value = collectSceneStrings(current)
    const { translations: filled, sources, missing, stale } = prepareTranslationImport(parsed.rows, rows.value)
    const staleMessage = t('localization.importStale', '已跳过 {n} 条原文已变、键已移除或键重复的译文。').replace('{n}', String(stale.length))
    const count = Object.keys(filled).length
    if (count === 0) {
      error.value = stale.length ? staleMessage : t('localization.importEmpty', '工作表里没有可用的译文（需要同时有文本键和译文）。')
      return
    }
    await localizationApi.saveTranslations(targetLanguage, filled, sources)
    await reloadTranslations()
    status.value = t('localization.imported', '已写入 {n} 条译文到 Locales/{lang}.po')
      .replace('{n}', String(count))
      .replace('{lang}', targetLanguage)
    if (stale.length > 0) status.value += ` ${staleMessage}`
    if (missing.length > 0) {
      status.value += ` ${t('localization.importSkipped', '（{n} 条因缺少文本键或译文被跳过）').replace('{n}', String(missing.length))}`
    }
    if (parsed.errors.length > 0) {
      status.value += ` ${t('localization.importFormatIssues', '（{n} 行格式不正确）').replace('{n}', String(parsed.errors.length))}`
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
    input.value = ''
  }
}

watch(
  () => uiStore.showLocalization,
  (visible) => {
    if (!visible) return
    status.value = ''
    error.value = ''
    void loadLanguageOptions()
    void scan()
  },
)
</script>

<style scoped>
.loc-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--vn-scrim);
  backdrop-filter: blur(2px);
}

.loc-modal {
  display: flex;
  flex-direction: column;
  width: min(1080px, 92vw);
  max-height: 86vh;
  overflow: hidden;
  color: var(--text-primary, var(--vn-text));
  background: var(--panel-bg, var(--vn-bg));
  border: 1px solid var(--border-color, var(--vn-control-bg));
  border-radius: 0;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
}

.loc-header {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  justify-content: space-between;
  padding: 16px 18px 10px;
  border-bottom: 1px solid var(--border-color, var(--vn-control-bg));
}

.loc-header h2 {
  margin: 0 0 4px;
  font-size: 15px;
}

.loc-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary, var(--vn-text-muted));
}

.loc-close {
  padding: 2px 6px;
  color: inherit;
  cursor: pointer;
  background: transparent;
  border: none;
}

.loc-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding: 12px 18px;
}

.loc-field {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
}

.loc-input {
  width: 110px;
  padding: 4px 6px;
  color: inherit;
  background: var(--input-bg, var(--vn-surface));
  border: 1px solid var(--border-color, var(--vn-control-bg));
  border-radius: 0;
}

.loc-button {
  padding: 5px 10px;
  font-size: 12px;
  color: inherit;
  cursor: pointer;
  background: var(--button-bg, var(--vn-surface));
  border: 1px solid var(--border-color, var(--vn-control-bg));
  border-radius: 0;
}

.loc-button:disabled,
.loc-button.disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.loc-upload input {
  display: none;
}

.loc-summary {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary, var(--vn-text-muted));
  padding: 0 18px 8px;
}

.loc-status {
  margin: 0 18px 8px;
  font-size: 12px;
  color: var(--vn-success);
}

.loc-error {
  margin: 0 18px 8px;
  font-size: 12px;
  color: var(--vn-danger);
}

.loc-table-wrap {
  flex: 1;
  overflow: auto;
  border-top: 1px solid var(--border-color, var(--vn-control-bg));
}

.loc-table {
  width: 100%;
  font-size: 12px;
  border-collapse: collapse;
}

.loc-table th,
.loc-table td {
  padding: 6px 10px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--vn-border);
}

.loc-table th {
  position: sticky;
  top: 0;
  background: var(--panel-bg, var(--vn-bg));
}

.loc-col-text {
  max-width: 320px;
  white-space: pre-wrap;
  word-break: break-word;
}

.loc-cell-scene {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.loc-key {
  font-size: 11px;
  opacity: 0.85;
}

.loc-key-missing {
  color: var(--vn-warning);
}

.loc-translated {
  color: var(--vn-success);
}

.loc-empty {
  padding: 24px;
  color: var(--text-secondary, var(--vn-text-muted));
  text-align: center;
}

.loc-footer {
  padding: 10px 18px;
  font-size: 11px;
  color: var(--text-secondary, var(--vn-text-muted));
  border-top: 1px solid var(--border-color, var(--vn-control-bg));
}

.loc-fade-enter-active,
.loc-fade-leave-active {
  transition: opacity 0.15s ease;
}

.loc-fade-enter-from,
.loc-fade-leave-to {
  opacity: 0;
}
</style>
