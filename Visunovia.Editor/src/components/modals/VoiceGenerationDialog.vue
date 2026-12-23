<template>
  <Teleport to="body">
    <dialog ref="dialog" class="voice-dialog" :aria-labelledby="titleId" @cancel.prevent="close">
      <h2 :id="titleId">{{ t('voiceGeneration.title', 'GPT-SoVITS 配音') }}</h2>

      <form @submit.prevent="generate">
        <div v-if="canCheckService && !result" class="voice-service">
          <div class="voice-service-row">
            <p class="hint" role="status">{{ serviceStatusText }}</p>
            <button v-if="!serviceStatus?.ready" type="button" class="voice-button"
              :disabled="checkingService || openingLauncher" @click="checkVoiceService">
              {{ t('voiceGeneration.recheckService', '重新检查服务') }}
            </button>
          </div>
          <button v-if="canLaunchService" type="button" class="voice-button launch-voice-service"
            :disabled="checkingService || openingLauncher || busy" @click="openVoiceServiceLauncher">
            {{ t('voiceGeneration.launchService', '安装或启动 GPT-SoVITS') }}
          </button>
          <p v-if="launcherError" class="voice-error" role="alert">{{ launcherError }}</p>
        </div>

        <fieldset v-if="!result" :disabled="busy">
          <label>
            {{ t('voiceGeneration.text', '配音文本') }}
            <textarea v-model="input.text" rows="3" required />
          </label>
          <div class="field-row">
            <label>
              <span :id="textLangId">{{ t('voiceGeneration.textLang', '文本语言') }}</span>
              <select v-model="input.textLang" :aria-labelledby="textLangId">
                <option v-for="language in languages" :key="language.code" :value="language.code">
                  {{ t(`voiceGeneration.language.${language.code}`, language.label) }}
                </option>
              </select>
            </label>
            <label>
              <span :id="slotId">{{ t('voiceGeneration.slot', '语音槽位') }}</span>
              <select v-model.number="slot" :aria-labelledby="slotId" @change="replaceVoice = false">
                <option v-for="(path, index) in voicePaths" :key="index" :value="index + 1">
                  {{ index + 1 }}{{ path ? ` · ${t('voiceGeneration.occupied', '已有音频')}` : '' }}
                </option>
              </select>
            </label>
          </div>

          <label v-if="replacingVoice" class="inline-checkbox">
            <input v-model="replaceVoice" type="checkbox" />
            {{ t('voiceGeneration.replace', '替换这个槽位现有的配音') }}
          </label>

          <div class="reference-row">
            <label>
              {{ t('voiceGeneration.refAudioPath', '参考音频路径') }}
              <input v-model="input.refAudioPath" type="text" :aria-describedby="refHelpId" required />
            </label>
            <button v-if="nativeBrowse" type="button" class="voice-button" @click="browseReferenceAudio">
              <FolderOpen :size="15" aria-hidden="true" />
              {{ t('common.browse', '浏览') }}
            </button>
          </div>
          <p :id="refHelpId" class="hint">
            {{ t('voiceGeneration.refAudioHelp', '填写 GPT-SoVITS 服务能读取的路径，推荐使用 3–10 秒的清晰语音。') }}
          </p>

          <label>
            {{ t('voiceGeneration.promptText', '参考音频文本') }}
            <textarea v-model="input.promptText" rows="2" :aria-describedby="promptHelpId" />
          </label>
          <p :id="promptHelpId" class="hint">
            {{ t('voiceGeneration.promptHelp', '填写参考音频中实际说出的内容。部分模型要求填写。') }}
          </p>

          <label>
            <span :id="promptLangId">{{ t('voiceGeneration.promptLang', '参考音频语言') }}</span>
            <select v-model="input.promptLang" :aria-labelledby="promptLangId">
              <option v-for="language in languages" :key="language.code" :value="language.code">
                {{ t(`voiceGeneration.language.${language.code}`, language.label) }}
              </option>
            </select>
          </label>
        </fieldset>

        <div v-else class="voice-result">
          <p role="status">
            {{ result.attached
              ? t('voiceGeneration.attached', '已生成并关联到当前对白。')
              : t('voiceGeneration.savedOnly', '对白或目标槽位已变化。音频已存入项目，可手动关联。') }}
          </p>
          <p class="voice-path">{{ result.path }}</p>
          <audio v-if="result.canPreview" :src="resolveAssetUrl(result.path, 'Voices')" controls preload="metadata" />
        </div>

        <p v-if="error" class="voice-error" role="alert">{{ error }}</p>
        <footer class="voice-actions">
          <button type="button" class="voice-button" :disabled="busy" @click="close">
            {{ result ? t('voiceGeneration.done', '完成') : t('common.cancel', '取消') }}
          </button>
          <button v-if="!result" type="submit" class="voice-button primary" :disabled="!canGenerate">
            {{ busy ? t('voiceGeneration.generating', '正在生成…') : t('voiceGeneration.submit', '生成并关联') }}
          </button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, useId } from 'vue'
import { FolderOpen } from 'lucide-vue-next'
import type { VoiceSynthesisInput } from '@/api/voiceApi'
import { useLocalization } from '@/composables/useLocalization'
import { resolveAssetUrl } from '@/utils/assetPaths'
import { openNativeDialog } from '@/utils/nativeDialog'

interface GeneratedVoice {
  path: string
  attached: boolean
  canPreview: boolean
}

const props = defineProps<{
  text: string
  voicePaths: readonly string[]
  projectPath: string
  synthesize: (input: VoiceSynthesisInput, slot: number) => Promise<GeneratedVoice>
}>()
const emit = defineEmits<{ close: [] }>()

const { t, currentLanguage } = useLocalization()
const id = useId()
const titleId = `${id}-voice-title`
const textLangId = `${id}-voice-text-language`
const slotId = `${id}-voice-slot`
const refHelpId = `${id}-voice-reference-help`
const promptHelpId = `${id}-voice-prompt-help`
const promptLangId = `${id}-voice-reference-language`
const dialog = ref<HTMLDialogElement>()
const desktop = window.visunoviaDesktop
const nativeBrowse = Boolean(desktop?.openDialog)
const canCheckService = Boolean(desktop?.getVoiceServiceStatus)

const languages = [
  { code: 'ja', label: '日文 / 英文' },
  { code: 'ko', label: '韩文 / 英文' },
  { code: 'en', label: '英文' },
  { code: 'zh', label: '普通话（简体或繁体） / 英文' },
  { code: 'yue', label: '粤语 / 英文' },
  { code: 'auto', label: '自动识别' },
  { code: 'auto_yue', label: '自动识别（中文按粤语处理）' },
  { code: 'all_ja', label: '纯日文' },
  { code: 'all_ko', label: '纯韩文' },
  { code: 'all_zh', label: '纯普通话' },
  { code: 'all_yue', label: '纯粤语' },
]

const storageKey = `visunovia:voice-generation:${props.projectPath}`
const defaultLanguage = currentLanguage.value.split('-')[0]
const projectDefaults = loadSettings()
const input = reactive<VoiceSynthesisInput>({
  text: props.text,
  textLang: projectDefaults.textLang || defaultLanguage,
  refAudioPath: projectDefaults.refAudioPath || '',
  promptText: projectDefaults.promptText || '',
  promptLang: projectDefaults.promptLang || defaultLanguage,
})

const slot = ref(Math.max(1, props.voicePaths.indexOf('') + 1))
const replaceVoice = ref(false)
const busy = ref(false)
const error = ref('')
const result = ref<GeneratedVoice>()
const serviceStatus = ref<{ ready: boolean; canLaunch: boolean }>()
const checkingService = ref(false)
const openingLauncher = ref(false)
const launcherOpened = ref(false)
const launcherError = ref('')
let serviceTimer: number | undefined
let dialogClosed = false

const replacingVoice = computed(() => Boolean(props.voicePaths[slot.value - 1]))
const canGenerate = computed(() => !busy.value && input.text.trim() && input.refAudioPath.trim()
  && (!replacingVoice.value || replaceVoice.value))
const canLaunchService = computed(() => Boolean(desktop?.openVoiceServiceLauncher
  && serviceStatus.value?.canLaunch && !serviceStatus.value.ready))
const serviceStatusText = computed(() => {
  if (serviceStatus.value?.ready) return t('voiceGeneration.serviceReady', 'GPT-SoVITS 已就绪。')
  if (launcherOpened.value) {
    return t('voiceGeneration.launcherOpened', '启动器已打开。安装和启动进度会显示在终端窗口中。')
  }
  if (checkingService.value && !serviceStatus.value) {
    return t('voiceGeneration.checkingService', '正在检查 GPT-SoVITS 服务…')
  }
  return t('voiceGeneration.serviceUnavailable', '尚未确认 GPT-SoVITS 已就绪。')
})

onMounted(() => {
  dialog.value?.showModal()
  void checkVoiceService()
})
onBeforeUnmount(() => {
  dialogClosed = true
  window.clearTimeout(serviceTimer)
})

async function checkVoiceService() {
  if (!desktop?.getVoiceServiceStatus || checkingService.value || dialogClosed || result.value) return
  window.clearTimeout(serviceTimer)
  checkingService.value = true
  try {
    const status = await desktop.getVoiceServiceStatus()
    if (dialogClosed) return
    serviceStatus.value = status
    if (status.ready) {
      launcherOpened.value = false
      launcherError.value = ''
    }
  } catch {
    // This status check is advisory. Some configured services may only expose /tts.
  } finally {
    checkingService.value = false
    if (!dialogClosed && !result.value && launcherOpened.value) {
      serviceTimer = window.setTimeout(checkVoiceService, 4_000)
    }
  }
}

async function openVoiceServiceLauncher() {
  if (!desktop?.openVoiceServiceLauncher || !canLaunchService.value || openingLauncher.value) return
  openingLauncher.value = true
  launcherError.value = ''
  try {
    const state = await desktop.openVoiceServiceLauncher()
    if (dialogClosed) return
    launcherOpened.value = state === 'opened'
    if (state === 'ready') serviceStatus.value = { ready: true, canLaunch: true }
    await checkVoiceService()
  } catch {
    if (!dialogClosed) {
      launcherError.value = t('voiceGeneration.launcherFailed', '无法打开启动器。请手动运行 Start-GPT-SoVITS.cmd。')
    }
  } finally {
    openingLauncher.value = false
  }
}

function loadSettings(): Partial<Omit<VoiceSynthesisInput, 'text'>> {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey) || '{}') || {}
  } catch {
    return {}
  }
}

function close() {
  if (busy.value) return
  dialogClosed = true
  window.clearTimeout(serviceTimer)
  dialog.value?.close()
  emit('close')
}

async function browseReferenceAudio() {
  error.value = ''
  try {
    const path = await openNativeDialog({
      kind: 'file',
      title: t('voiceGeneration.refAudioPath', '参考音频路径'),
      extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'opus'],
    })
    if (path) input.refAudioPath = path
  } catch (err) {
    error.value = err instanceof Error && err.message ? err.message : t('voiceGeneration.failed', '配音生成失败。')
  }
}

async function generate() {
  if (!canGenerate.value || result.value) return
  busy.value = true
  error.value = ''
  launcherError.value = ''

  const { text, ...settings } = input
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(settings))
  } catch {
    // The form also works when browser storage is unavailable.
  }

  try {
    result.value = await props.synthesize({ ...settings, text: text.trim() }, slot.value)
    window.clearTimeout(serviceTimer)
  } catch (err) {
    error.value = err instanceof Error && err.message ? err.message : t('voiceGeneration.failed', '配音生成失败。')
    void checkVoiceService()
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.voice-dialog {
  box-sizing: border-box;
  width: min(480px, calc(100% - 24px));
  max-height: calc(100% - 24px);
  padding: 16px;
  overflow: auto;
  background: var(--vn-bg-elevated);
  border: 1px solid var(--vn-border);
  color: var(--vn-text);
  box-shadow: 0 8px 28px rgb(0 0 0 / 30%);
  font-size: 13px;
}

.voice-dialog::backdrop {
  background: rgb(0 0 0 / 45%);
}

h2 {
  margin: 0 0 12px;
  font-size: 16px;
  font-weight: 600;
}

.voice-service {
  display: grid;
  gap: 6px;
  margin-bottom: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--vn-border);
}

.voice-service-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.voice-service .voice-button {
  flex-shrink: 0;
}

.launch-voice-service {
  justify-self: start;
}

fieldset {
  display: grid;
  min-width: 0;
  gap: 8px;
  margin: 0;
  padding: 0;
  border: 0;
}

label {
  display: grid;
  min-width: 0;
  gap: 4px;
}

.field-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
}

.reference-row {
  display: flex;
  align-items: end;
  gap: 6px;
}

.reference-row label {
  flex: 1;
}

.inline-checkbox {
  display: flex;
  align-items: center;
  gap: 6px;
}

textarea,
select,
input[type='text'],
.voice-button {
  min-width: 0;
  min-height: 29px;
  padding: 4px 7px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  color: var(--vn-text);
  background: var(--vn-surface);
  font: inherit;
}

textarea {
  resize: vertical;
}

.hint,
.voice-path {
  margin: 0;
  color: var(--vn-text-muted);
  overflow-wrap: anywhere;
}

.hint {
  font-size: 12px;
}

.voice-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
}

.voice-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding-inline: 9px;
  cursor: pointer;
}

.voice-button:not(:disabled):hover {
  border-color: var(--vn-accent);
}

.voice-button.primary {
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
}

.voice-button:disabled {
  opacity: .55;
  cursor: default;
}

.voice-error {
  margin: 10px 0 0;
  color: var(--md-sys-color-error);
  overflow-wrap: anywhere;
}

.voice-result {
  display: grid;
  gap: 8px;
}

audio {
  width: 100%;
}
</style>
