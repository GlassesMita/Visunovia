<template>
  <Transition name="preview-popup-fade">
    <div v-if="visible" class="preview-popup-overlay" @click.self="closePreview">
      <section ref="dialogRef" class="preview-popup-dialog" role="dialog" aria-modal="true" aria-labelledby="preview-popup-title" tabindex="-1">
        <header class="preview-popup-header">
          <div>
            <h3 id="preview-popup-title">项目预览</h3>
            <p>{{ viewport.width }} × {{ viewport.height }}</p>
          </div>
          <div class="preview-popup-actions">
            <label class="preview-resolution-picker">
              <span>渲染分辨率</span>
              <select :value="selectedResolutionKey" @change="handleResolutionChange">
                <option
                  v-for="resolution in PREVIEW_RESOLUTIONS"
                  :key="resolution.key"
                  :value="resolution.key"
                >
                  {{ resolution.label }}
                </option>
              </select>
            </label>
            <div class="preview-popup-window-actions" aria-label="录制演出预览">
              <span>录制模式</span>
              <button type="button" @click="openStageModal(1920, 1080)">1080P</button>
              <button type="button" @click="openStageModal(1280, 720)">720P</button>
            </div>
            <button type="button" @click="restartPreview">重新播放</button>
            <button class="preview-popup-close" type="button" aria-label="关闭预览" @click="closePreview">
              <X :size="16" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div class="preview-popup-body">
          <div
            class="preview-stage-shell"
            :style="stageShellStyle"
          >
            <div
              ref="stageRef"
              class="preview-stage"
              data-vn-scope="stage"
              :class="{ 'preview-camera-shake': cameraShakeActive }"
              :style="stageStyle"
              @click="advanceFromStage"
            >
              <video
                v-if="currentBackground.url && currentBackground.type === 'video'"
                class="preview-background"
                :src="currentBackground.url"
                autoplay
                loop
                muted
                playsinline
                @error="logMediaError('背景视频', currentBackground.url)"
              ></video>
              <img v-else-if="currentBackground.url" class="preview-background" :src="currentBackground.url" alt="background" @error="logMediaError('背景图片', currentBackground.url)" />
              <div v-else class="preview-background-placeholder">Visunovia Preview</div>

              <div class="preview-characters">
                <img
                  v-for="character in renderableCharacters"
                  :key="character.slot"
                  class="preview-character"
                  :class="getCharacterClass(character)"
                  :style="getCharacterStyle(character)"
                  :src="character.spriteUrl"
                  :alt="character.character || `character-${character.slot}`"
                  @error="logMediaError('角色立绘', character.spriteUrl)"
                />
                <div
                  v-for="expression in activeExpressions"
                  :key="expression.id"
                  class="preview-character-expression"
                  :class="[`preview-expression-${expression.corner}`]"
                  :style="getExpressionStyle(expression)"
                >
                  <template v-if="expression.layers.length > 0">
                    <img
                      v-for="layer in expression.layers"
                      :key="layer.id"
                      class="preview-expression-layer"
                      :style="getExpressionLayerStyle(layer)"
                      :src="layer.imageUrl"
                      :alt="layer.name || layer.id"
                      @error="logMediaError('表情图层', layer.imageUrl)"
                    />
                  </template>
                  <template v-else>
                    <img v-if="expression.balloonUrl" class="preview-expression-balloon" :src="expression.balloonUrl" alt="balloon" @error="logMediaError('表情气泡', expression.balloonUrl)" />
                    <img v-if="expression.iconUrl" class="preview-expression-icon" :src="expression.iconUrl" alt="expression" @error="logMediaError('表情图像', expression.iconUrl)" />
                  </template>
                </div>
              </div>

              <video
                v-if="movie"
                :key="movie.id"
                class="preview-movie"
                :src="movie.src"
                :data-movie-id="movie.id"
                :loop="movie.loop"
                autoplay
                playsinline
                @ended="finishMovieEvent"
                @error="finishMovieEvent"
                @click.stop="skipMovie"
              />

              <div v-if="choices.length > 0" class="preview-choices" @click.stop>
                <button
                  v-for="choice in choices"
                  :key="choice.port"
                  :disabled="!choice.available"
                  type="button"
                  @click="selectChoice(choice)"
                >
                  {{ choice.text }}
                </button>
              </div>

              <div v-if="dialogueVisible" class="preview-dialogue" @click.stop="advancePreview">
                <div v-if="speaker" class="preview-speaker-row">
                  <span class="preview-speaker">{{ speaker }}</span>
                  <span v-if="speakerAffiliation" class="preview-affiliation">{{ speakerAffiliation }}</span>
                </div>
                <div class="preview-dialogue-line" aria-hidden="true"></div>
                <div class="preview-text markdown-body" v-html="renderedDialogueHtml"></div>
                <div v-if="textComplete && !previewEnded" class="preview-continue-indicator" aria-hidden="true"></div>
              </div>

              <div v-if="inputWait" class="preview-input-wait">
                <span class="preview-input-wait-prompt">{{ inputWait.prompt }}</span>
                <span class="preview-input-wait-hint">
                  <Mouse v-if="inputWait.mode !== 'key'" :size="16" aria-hidden="true" />
                  <Keyboard v-if="inputWait.mode !== 'click'" :size="16" aria-hidden="true" />
                  {{ inputWait.mode === 'click' ? '点击继续' : inputWait.mode === 'key' ? '按任意键继续' : '点击 / 按键继续' }}
                </span>
              </div>

              <div v-if="statusMessage" class="preview-status">{{ statusMessage }}</div>
              <div
                class="preview-fade-screen-overlay"
                :class="{ active: fadeScreenOverlay.active }"
                :style="{ backgroundColor: fadeScreenOverlay.color, opacity: fadeScreenOverlay.opacity }"
              ></div>
            </div>
          </div>
        </div>

        <audio ref="bgmAudio"></audio>
      </section>

      <Teleport to="body">
        <div v-if="stageModalVisible" class="preview-recording-modal" @click.self="closeStageModal">
          <div class="preview-recording-launcher" ref="recordingDialogRef" role="dialog" aria-modal="true" aria-label="录制演出模式" tabindex="-1">
            <h3>录制演出模式</h3>
            <p>{{ viewport.width }} × {{ viewport.height }}</p>
            <button type="button" class="preview-recording-play" @click="startFullscreenRecordingPreview">
              <Play :size="16" aria-hidden="true" />
              播放并进入全屏
            </button>
            <button type="button" class="preview-recording-cancel" @click="closeStageModal">取消</button>
          </div>
        </div>
      </Teleport>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { Keyboard, Mouse, Play, X } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, ref, toRaw, watch } from 'vue'
import DOMPurify from 'dompurify'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useCharacterStore } from '@/stores/useCharacterStore'
import { useExpressionStore } from '@/stores/useExpressionStore'
import { resolveAssetUrl } from '@/utils/assetPaths'
import { editorPreferences } from '@/utils/editorPreferences'
import { localizationApi, sceneGraphApi } from '@/api'
import { getProjectTheme } from '@/api/projectApi'
import { applyCharacterControls, GameRuntime, normalizeSceneGraph, resolveCharacterSprite, SceneRunner } from '@core'
import { ModPlayer } from '@/runtime/modPlayer'
import { parseCustomEventScript, type CustomEventCommand } from '@/runtime/customEventScript'
import { getCurrentLanguage } from '@/services/translationService'
import {
  countDialogueVisibleCharacters,
  normalizeDialogueEscapes,
  renderDialogueInlineMarkup,
  renderDialogueMarkdown,
  stripHtml,
} from '@/utils/dialogueMarkdown'

type PreviewSettings = {
  previewWidth?: number
  previewHeight?: number
  fullscreenPreview?: boolean
}

type CharacterSlotState = {
  slot: string
  character: string
  sprite: string
  spriteUrl: string
  position: string
  animation: string
  fromPosition?: string
  easing?: string
  duration?: number
  effect?: string
  anchorX?: number
  anchorY?: number
}

type MotionTransform = { x: number; y: number; scale: number; rotation: number; opacity: number }
type MotionStep = Partial<MotionTransform> & { durationMs: number; easing: string }
type MotionTrack = { characterId: string; steps: MotionStep[] }
const defaultMotion: MotionTransform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }

type CharacterExpressionState = {
  id: string
  slot: string
  balloon: string
  balloonUrl: string
  icon: string
  iconUrl: string
  corner: string
  duration: number
  scale: number
  fading: boolean
  canvasWidth: number
  canvasHeight: number
  layers: Array<{
    id: string
    name: string
    image: string
    imageUrl: string
    x: number
    y: number
    width: number
    height: number
    rotation: number
    opacity: number
    zIndex: number
  }>
}

type PreviewChoice = {
  text: string
  port: string
  index: number
  available: boolean
}

type PreviewNode = {
  id: string
  type: string
  data: Record<string, any>
}

type PreviewResourceKind = 'background' | 'character' | 'bgm' | 'sfx' | 'voice'

type PreviewResourceTrace = {
  kind: PreviewResourceKind
  label: string
  nodeId: string
  nodeType: string
  field: string
  rawPath: string
  resolvedUrl: string
}

const props = defineProps<{
  visible: boolean
  reloadToken: number
}>()

const emit = defineEmits<{
  close: []
}>()

const SETTINGS_STORAGE_KEY = 'visunovia-settings'
const DEFAULT_VIEWPORT = { width: 1280, height: 720 }
const VIDEO_ASSET_EXTENSIONS = new Set(['.mp4', '.webm', '.m4v', '.mov', '.ogv'])
const PREVIEW_RESOLUTIONS = [
  { key: '2560x1440', label: '2560 × 1440', width: 2560, height: 1440 },
  { key: '1920x1080', label: '1920 × 1080', width: 1920, height: 1080 },
  { key: '1280x720', label: '1280 × 720', width: 1280, height: 720 },
]

const nodeGraphStore = useNodeGraphStore()
const characterStore = useCharacterStore()
const expressionStore = useExpressionStore()
const viewport = ref({ ...DEFAULT_VIEWPORT })
const currentBackground = ref<{ url: string; type: 'image' | 'video' }>({ url: '', type: 'image' })
const movie = ref<{ id: number; src: string; loop: boolean; skippable: boolean } | null>(null)
let nextMovieId = 0
let movieFinished: (() => void) | null = null
const speaker = ref('')
const speakerAffiliation = ref('')
const dialogueText = ref('')
const fullDialogueText = ref('')
const visibleTextLength = ref(0)
const dialogueVisible = ref(false)
const textComplete = ref(false)
const statusMessage = ref('')
const previewEnded = ref(false)
const choices = ref<PreviewChoice[]>([])
const stageRef = ref<HTMLElement | null>(null)
const dialogRef = ref<HTMLElement | null>(null)
const recordingDialogRef = ref<HTMLElement | null>(null)
let previouslyFocusedElement: HTMLElement | null = null
const bgmAudio = ref<HTMLAudioElement | null>(null)
const stageModalVisible = ref(false)
const characterSlots = ref<Record<string, CharacterSlotState>>({})
const characterMotions = ref<Record<string, { characterId: string; transform: MotionTransform; durationMs: number; easing: string }>>({})
const activeExpressions = ref<CharacterExpressionState[]>([])
const resourceTraceByUrl = ref<Record<string, PreviewResourceTrace>>({})
const fadeScreenOverlay = ref<{ active: boolean; color: string; opacity: number }>({ active: false, color: '#000000', opacity: 0 })
const cameraShakeActive = ref(false)
// 等待输入节点状态：激活时舞台点击/按键解析等待，超时自动继续
const inputWait = ref<{ prompt: string; mode: 'click' | 'key' | 'any' } | null>(null)
let inputWaitResolve: (() => void) | null = null
let activeRunner: SceneRunner | null = null
let playbackAbort = new AbortController()
let playbackGeneration = 0
let previewRuntime = new GameRuntime()
let continueDialogue: (() => void) | null = null
let chooseOption: ((index?: number) => void) | null = null
let typewriterTimer: number | null = null
const expressionTimers = new Map<string, number>()
const modPlayer = new ModPlayer()

const visibleCharacters = computed(() => Object.values(characterSlots.value).sort((a, b) => Number(a.slot) - Number(b.slot)))
const renderableCharacters = computed(() => visibleCharacters.value.filter(character => character.slot !== '6' && Boolean(character.sprite && character.spriteUrl)))

const POSITION_LEFT: Record<string, string> = {
  left: '13%',
  center: '50%',
  right: '87%',
}

const POSITION_TRANSFORM: Record<string, string> = {
  left: 'translateX(0)',
  center: 'translateX(-50%)',
  right: 'translateX(-100%)',
}

const EASING_CURVES: Record<string, string> = {
  easeOutCubic: 'cubic-bezier(0.22, 1, 0.36, 1)',
  easeInOutCubic: 'cubic-bezier(0.65, 0, 0.35, 1)',
  easeOutBack: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  linear: 'linear',
}

const renderedDialogueHtml = computed(() => DOMPurify.sanitize(renderDialogueMarkdown(fullDialogueText.value, visibleTextLength.value), {
  ADD_TAGS: ['ruby', 'rp', 'rt', 'i', 'u', 'mark', 'span'],
  ADD_ATTR: ['class', 'title'],
}))

const selectedResolutionKey = computed(() => `${viewport.value.width}x${viewport.value.height}`)

const stageShellStyle = computed(() => ({
  aspectRatio: `${viewport.value.width} / ${viewport.value.height}`,
  maxWidth: `${viewport.value.width}px`,
}))

const stageStyle = computed(() => ({
  width: `${viewport.value.width}px`,
  height: `${viewport.value.height}px`,
  '--preview-width': viewport.value.width,
  '--preview-height': viewport.value.height,
}))

watch(
  () => props.visible,
  async (visible) => {
    if (visible) {
      previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
      window.addEventListener('keydown', handlePreviewKeydown)
      window.addEventListener('contextmenu', handlePreviewContextMenu)
      previewRuntime = new GameRuntime()
      await nextTick()
      if (!props.visible) return
      dialogRef.value?.focus()
      if (editorPreferences.value.fullscreenPreview) requestPreviewStageFullscreen()
      await characterStore.load().catch((error) => console.warn('[PreviewPopup] 角色配置加载失败', error))
      await expressionStore.load().catch((error) => console.warn('[PreviewPopup] 表情配置加载失败', error))
      await nextTick()
      if (!props.visible) return
      restartPreview()
    } else {
      window.removeEventListener('keydown', handlePreviewKeydown)
      window.removeEventListener('contextmenu', handlePreviewContextMenu)
      stageModalVisible.value = false
      stopPlayback()
      stopAudio()
      modPlayer.stop()
      restorePreviewFocus()
    }
  }
)

watch(
  () => props.reloadToken,
  () => {
    if (props.visible) {
      restartPreview()
    }
  }
)

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handlePreviewKeydown)
  window.removeEventListener('contextmenu', handlePreviewContextMenu)
  stopPlayback()
  stopAudio()
  modPlayer.stop()
  closeStageModal()
})

function openStageModal(width: number, height: number) {
  applyPreviewResolution(width, height)
  stageModalVisible.value = true
  void nextTick(() => recordingDialogRef.value?.focus())
}

function startFullscreenRecordingPreview() {
  stageModalVisible.value = false
  requestPreviewStageFullscreen()
  restartPreview()
}

function requestPreviewStageFullscreen() {
  const target = stageRef.value
  if (!target?.requestFullscreen || document.fullscreenElement) return
  target.requestFullscreen().catch((error) => {
    console.warn('[PreviewPopup] 全屏请求失败', error)
  })
}

function isObsBrowserSourceUserAgent() {
  return /\bOBS\/\d+(?:\.\d+)*\b/i.test(navigator.userAgent)
}

function handlePreviewContextMenu(event: MouseEvent) {
  if (!isObsBrowserSourceUserAgent()) return
  if (document.fullscreenElement !== stageRef.value) return

  event.preventDefault()
  document.exitFullscreen().catch((error) => {
    console.warn('[PreviewPopup] OBS 右键退出全屏失败', error)
  })
}

function closeStageModal() {
  const wasVisible = stageModalVisible.value
  stageModalVisible.value = false
  if (wasVisible && props.visible) {
    void nextTick(() => dialogRef.value?.focus())
  }
}

function loadViewportSettings() {
  const settings = readSettings()
  const width = clampNumber(settings.previewWidth, DEFAULT_VIEWPORT.width, 640, 7680)
  const height = clampNumber(settings.previewHeight, DEFAULT_VIEWPORT.height, 360, 4320)
  viewport.value = { width, height }
}

function readSettings(): PreviewSettings {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}') as PreviewSettings
  } catch {
    return {}
  }
}

function persistViewportSettings(width: number, height: number) {
  const settings = readSettings()
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({
    ...settings,
    previewWidth: width,
    previewHeight: height,
  }))
}

function handleResolutionChange(event: Event) {
  const target = event.target as HTMLSelectElement | null
  const resolution = PREVIEW_RESOLUTIONS.find((item) => item.key === target?.value)
  if (!resolution) return
  applyPreviewResolution(resolution.width, resolution.height)
}

function applyPreviewResolution(width: number, height: number) {
  viewport.value = { width, height }
  persistViewportSettings(width, height)
}

function clampNumber(value: unknown, fallback: number, min: number, max: number) {
  const numericValue = Number(value)
  if (!Number.isFinite(numericValue)) return fallback
  return Math.min(max, Math.max(min, Math.round(numericValue)))
}

// restartPreview 防抖：visible 与 reloadToken 两个 watch 可能同帧触发，
// 双重启动会让两轮 runFromNode 交错执行（一轮被另一轮的 reset 唤醒后产生幽灵状态）
let restartDebounceTimer: number | null = null

function restartPreview() {
  if (restartDebounceTimer !== null) window.clearTimeout(restartDebounceTimer)
  restartDebounceTimer = window.setTimeout(() => {
    restartDebounceTimer = null
    if (props.visible) void restartPreviewImmediate()
  }, 60)
}

async function restartPreviewImmediate() {
  loadViewportSettings()
  resetPlaybackState()
  const generation = playbackGeneration
  const serialized = nodeGraphStore.serializeGraph()
  if (!serialized?.nodes.length) {
    statusMessage.value = '当前蓝图没有可预览的节点'
    return
  }
  const [response, theme] = await Promise.all([
    localizationApi.get(getCurrentLanguage()).catch(() => null),
    getProjectTheme().catch(() => null),
  ])
  if (generation !== playbackGeneration) return
  previewRuntime.translation = response?.data?.data?.translations || {}
  previewRuntime.manifest.animations = theme?.animations || {}
  const sceneId = nodeGraphStore.currentSceneId || 'preview'
  await runPreview(normalizeSceneGraph(serialized, sceneId), generation)
}

function stopPlayback() {
  playbackGeneration += 1
  if (restartDebounceTimer !== null) {
    window.clearTimeout(restartDebounceTimer)
    restartDebounceTimer = null
  }
  activeRunner?.abort()
  activeRunner = null
  playbackAbort.abort()
  playbackAbort = new AbortController()
  stopTypewriter()
  continueDialogue?.()
  chooseOption?.()
  resolveInputWait()
  finishMovie()
}

function clearStageCharacters() {
  previewRuntime.characterSlots.clear()
  characterSlots.value = {}
  characterMotions.value = {}
  clearExpressions()
}

function resetPlaybackState() {
  stopPlayback()
  previewRuntime.reset()
  currentBackground.value = { url: '', type: 'image' }
  speaker.value = ''
  speakerAffiliation.value = ''
  dialogueText.value = ''
  fullDialogueText.value = ''
  visibleTextLength.value = 0
  dialogueVisible.value = false
  textComplete.value = false
  statusMessage.value = ''
  previewEnded.value = false
  choices.value = []
  clearStageCharacters()
  fadeScreenOverlay.value = { active: false, color: '#000000', opacity: 0 }
  cameraShakeActive.value = false
  resourceTraceByUrl.value = {}
  stopAudio()
  modPlayer.stop()
}

function resolveInputWait() {
  const resolve = inputWaitResolve
  inputWaitResolve = null
  inputWait.value = null
  resolve?.()
}

function waitForUserInput({ prompt, waitMode, timeoutSeconds }: { prompt: string; waitMode: string; timeoutSeconds: number }) {
  return new Promise<void>((resolve) => {
    const mode = waitMode === 'click' || waitMode === 'key' ? waitMode : 'any'
    const timeoutMs = Math.max(0, timeoutSeconds) * 1000
    let timer: number | undefined
    inputWait.value = { prompt: prompt.trim() || '点击继续', mode }
    inputWaitResolve = () => {
      if (timer !== undefined) window.clearTimeout(timer)
      inputWaitResolve = null
      inputWait.value = null
      resolve()
    }
    if (timeoutMs > 0) {
      timer = window.setTimeout(resolveInputWait, timeoutMs)
    }
  })
}

function scheduleExpressionLifecycle(expression: CharacterExpressionState) {
  const fadeTimer = window.setTimeout(() => {
    const activeExpression = activeExpressions.value.find(candidate => candidate.id === expression.id)
    if (activeExpression) activeExpression.fading = true
    const removeTimer = window.setTimeout(() => {
      activeExpressions.value = activeExpressions.value.filter(candidate => candidate.id !== expression.id)
      expressionTimers.delete(expression.id)
    }, 350)
    expressionTimers.set(expression.id, removeTimer)
  }, expression.duration * 1000)
  expressionTimers.set(expression.id, fadeTimer)
}

function playOneShotAudio(type: string, path: string, url: string, volume: number) {
  if (!path) return
  const audio = new Audio(url)
  audio.volume = Math.max(0, Math.min(1, volume))
  audio.play().catch((error) => {
    reportAudioPlaybackError(type, path, audio.src, error)
  })
}

async function runPreview(graph: ReturnType<typeof normalizeSceneGraph>, generation: number) {
  const runtime = previewRuntime
  const signal = playbackAbort.signal
  let startNodeId: string | undefined
  try {
    for (let sceneCount = 0; sceneCount < 200 && generation === playbackGeneration; sceneCount += 1) {
      const currentGraph = graph
      const getNode = () => currentGraph.nodeMap.get(runner.currentNodeId || '')!
      const runner = new SceneRunner({
        graph: currentGraph,
        runtime,
        driver: {
          showDialogue: (entry: { speaker: string; text: string; speakerSlot?: string; emotion?: string }) => {
            renderDialogueNode(getNode(), entry)
            return new Promise<void>((resolve) => {
              continueDialogue = () => {
                continueDialogue = null
                stopTypewriter()
                resolve()
              }
            })
          },
          showChoices: waitForChoice,
          waitInput: waitForUserInput,
          applyEvent: (payload: Record<string, unknown>) => processEventNode({ ...getNode(), data: payload }, signal),
          runCustomScript: ({ scriptRef }: { scriptRef: string }) => {
            if (/\.vnscript$/i.test(scriptRef)) throw new Error('此事件使用 C#。请从「文件 → 用正式播放器预览」运行。')
            return processCustomEventNode(getNode(), signal)
          },
          applyCharacterControls: (controls: unknown[]) => {
            const node = getNode()
            applyPreviewControls(controls?.length ? controls : parseCharacterControlEntries(node.data), node)
          },
          preload: () => processResourceNode(getNode()),
          delay: (seconds: number) => waitForPreview(Math.max(0, seconds * 1000), signal),
          log: (level: string, message: string) => {
            if (level === 'error') console.error('[PreviewPopup]', message)
            else console.warn('[PreviewPopup]', message)
          },
        },
      })
      activeRunner = runner
      const outcome = await runner.run({ startNodeId })
      if (generation !== playbackGeneration || outcome.kind === 'aborted') return
      if (outcome.kind === 'error') throw outcome.error
      if (outcome.action !== 'jumpScene' || !outcome.sceneId) {
        showEnd()
        if (outcome.action === 'returnToMenu') statusMessage.value = '返回主菜单'
        return
      }
      const response = await sceneGraphApi.get(outcome.sceneId)
      if (generation !== playbackGeneration) return
      const nextGraph = response.data?.data
      if (!Array.isArray(nextGraph?.nodes) || !nextGraph.nodes.length) throw new Error(`场景 ${outcome.sceneId} 没有节点数据`)
      graph = normalizeSceneGraph(nextGraph, outcome.sceneId)
      clearStageCharacters()
      startNodeId = outcome.nodeId ?? undefined
    }
    if (generation === playbackGeneration) throw new Error('场景跳转次数超出预览上限')
  } catch (error) {
    if (generation === playbackGeneration) {
      pauseWithError(`节点执行失败：${error instanceof Error ? error.message : String(error)}`, { nodeId: activeRunner?.currentNodeId })
    }
  }
}

function waitForChoice(
  options: Array<{ index: number; text: string; available: boolean }>,
  { timeoutSeconds = 0 }: { timeoutSeconds?: number } = {},
) {
  if (fullDialogueText.value) {
    completeTypewriter()
    dialogueVisible.value = true
  }
  choices.value = options.map((option) => ({ ...option, port: `execOut_${option.index}` }))
  return new Promise<number | undefined>((resolve) => {
    let timer: number | undefined
    let countdown: number | undefined
    chooseOption = (index) => {
      if (timer !== undefined) window.clearTimeout(timer)
      if (countdown !== undefined) window.clearInterval(countdown)
      chooseOption = null
      choices.value = []
      statusMessage.value = ''
      resolve(index)
    }
    if (timeoutSeconds <= 0) return
    const deadline = performance.now() + timeoutSeconds * 1000
    const update = () => { statusMessage.value = `选择剩余 ${Math.max(0, Math.ceil((deadline - performance.now()) / 1000))} 秒` }
    update()
    countdown = window.setInterval(update, 200)
    timer = window.setTimeout(() => chooseOption?.(), timeoutSeconds * 1000)
  })
}

function renderDialogueNode(node: PreviewNode, entry: { speaker: string; text: string; speakerSlot?: string; emotion?: string }) {
  applyPreviewControls(getCharacterControlsForDialogue(node), node)
  const slot = entry.speakerSlot && previewRuntime.characterSlots.has(entry.speakerSlot)
    && characterSlots.value[entry.speakerSlot]
  if (slot && entry.emotion) {
    const profile = characterStore.characters.find(character => character.id === slot.character)
    const sprite = resolveCharacterSprite(profile, entry.emotion)
    if (sprite) {
      const actor = previewRuntime.characterSlots.get(slot.slot)
      if (actor) actor.sprite = sprite
      setCharacterSlot(slot.slot, { ...slot, sprite }, node)
    }
  }
  playDialogueVoices(node)
  choices.value = []
  statusMessage.value = ''
  const speakerId = entry.speaker || getDialogueSpeaker(node)
  const speakerInfo = getCharacterDisplayInfo(speakerId)
  speaker.value = speakerInfo.name
  speakerAffiliation.value = speakerInfo.affiliation
  startTypewriter(entry.text)
  dialogueVisible.value = true
}

function startTypewriter(text: string) {
  stopTypewriter()
  fullDialogueText.value = text
  dialogueText.value = ''
  visibleTextLength.value = 0
  const totalVisibleLength = countDialogueVisibleCharacters(text)
  textComplete.value = totalVisibleLength === 0

  if (totalVisibleLength === 0) return

  const step = () => {
    visibleTextLength.value += 1
    dialogueText.value = stripHtml(renderDialogueInlineMarkup(normalizeDialogueEscapes(text), visibleTextLength.value).html)
    if (visibleTextLength.value >= totalVisibleLength) {
      textComplete.value = true
      typewriterTimer = null
      return
    }
    typewriterTimer = window.setTimeout(step, getTypewriterDelay(dialogueText.value.slice(-1)))
  }

  typewriterTimer = window.setTimeout(step, getTypewriterDelay(''))
}

function stopTypewriter() {
  if (typewriterTimer !== null) {
    window.clearTimeout(typewriterTimer)
    typewriterTimer = null
  }
}

function completeTypewriter() {
  stopTypewriter()
  dialogueText.value = fullDialogueText.value
  visibleTextLength.value = countDialogueVisibleCharacters(fullDialogueText.value)
  textComplete.value = true
}

function getTypewriterDelay(character: string) {
  return /[，。！？、,.!?]/.test(character) ? 86 : 28
}

function getDialogueSpeaker(node: PreviewNode) {
  const speakerSlot = String(node.data.speakerSlot ?? '').trim()
  const controls = getCharacterControlsForDialogue(node)
  if (speakerSlot === 'all') {
    return [...previewRuntime.characterSlots.values()].map(actor => actor.characterId).filter(Boolean).join(' / ')
  }
  if (speakerSlot) {
    const controlledSpeakerSlot = controls.find((control: any) => String(control?.slot || '') === speakerSlot)
    if (controlledSpeakerSlot?.character || controlledSpeakerSlot?.unmanagedCharacter) {
      return String(speakerSlot === '6'
        ? controlledSpeakerSlot.unmanagedCharacter || controlledSpeakerSlot.character || ''
        : controlledSpeakerSlot.character || '').trim()
    }
    const slot6OnlyControl = controls.length > 0
      && !controls.some((control: any) => String(control?.slot || '') !== '6')
      && controls.find((control: any) => String(control?.slot || '') === '6')
    if (speakerSlot === '1' && slot6OnlyControl) {
      return String((slot6OnlyControl as any).unmanagedCharacter || (slot6OnlyControl as any).character || '').trim()
    }
    // The image may still be animating offstage after the actor has left.
    return String(previewRuntime.characterSlots.get(speakerSlot)?.characterId || '').trim()
  }

  const directSpeaker = String(node.data.speaker || node.data.character || '').trim()
  if (directSpeaker) return directSpeaker

  const firstSpeakerControl = controls.find((control: any) => control?.character || control?.unmanagedCharacter)
  if (!firstSpeakerControl) return ''
  return String(firstSpeakerControl.slot === '6'
    ? firstSpeakerControl.unmanagedCharacter || firstSpeakerControl.character || ''
    : firstSpeakerControl.character || '').trim()
}

async function processEventNode(node: PreviewNode, signal: AbortSignal) {
  const subType = inferEventSubType(node.data)
  const resourcePath = getEventResourcePath(node.data, subType)

  if (isStageWindowEvent(subType)) {
    await executeStageWindowCommand(subType, node.data)
    return
  }

  if (subType === 'changeBackground') {
    setBackground(resourcePath.value, createResourceTrace(node, 'background', '背景', resourcePath.field, resourcePath.value, resolveAssetUrl(resourcePath.value, 'Backgrounds')))
  } else if (subType === 'playBgm') {
    playBgm(resourcePath.value, Number(node.data.volume ?? 1), toBoolean(node.data.loop, true), createResourceTrace(node, 'bgm', 'BGM', resourcePath.field, resourcePath.value, resolveAssetUrl(resourcePath.value, 'Musics')))
  } else if (subType === 'stopBgm') {
    stopAudio()
  } else if (subType === 'playMod') {
    const url = resolveAssetUrl(resourcePath.value, 'Musics')
    const trace = createResourceTrace(node, 'bgm', 'MOD', resourcePath.field, resourcePath.value, url)
    registerResourceTrace(trace)
    modPlayer.play(url, Number(node.data.volume ?? 1), toBoolean(node.data.loop, true)).catch((error) => {
      reportAudioPlaybackError('MOD', resourcePath.value, url, error)
    })
  } else if (subType === 'stopMod') {
    modPlayer.stop()
  } else if (subType === 'pauseMod') {
    modPlayer.pause()
  } else if (subType === 'resumeMod') {
    modPlayer.resume()
  } else if (subType === 'seekMod') {
    modPlayer.seek(Number(node.data.position ?? 0))
  } else if (subType === 'setModVolume') {
    modPlayer.setVolume(Number(node.data.volume ?? 1))
  } else if (subType === 'playSfx') {
    playSfx(resourcePath.value, Number(node.data.volume ?? 1), createResourceTrace(node, 'sfx', '音效', resourcePath.field, resourcePath.value, resolveAssetUrl(resourcePath.value, 'Sfx')))
  } else if (subType === 'playVoice') {
    playVoice(resourcePath.value, createResourceTrace(node, 'voice', '语音', resourcePath.field, resourcePath.value, resolveAssetUrl(resourcePath.value, 'Voices')))
  } else if (subType === 'playMovie') {
    await playMovie(String(node.data.moviePath || ''), node.data.loop === true, node.data.skippable !== false)
  } else if (subType === 'stopMovie') {
    finishMovie()
  } else if (subType === 'showCharacter') {
    const character = String(node.data.characterId || '')
    const slots = previewRuntime.characterSlots
    const slot = Array.from(slots).find(([, actor]) => actor.characterId === character)?.[0]
      || ['1', '2', '3', '4', '5'].find(id => !slots.has(id)) || '5'
    const profile = characterStore.characters.find(entry => entry.id === character)
    const sprite = resourcePath.value || resolveCharacterSprite(profile, node.data.expression)
    const position = String(node.data.position || 'center')
    if (slots.get(slot)?.characterId !== character) delete characterMotions.value[slot]
    slots.set(slot, {
      characterId: character, displayName: profile?.displayId || character, sprite,
      expression: String(node.data.expression || ''), position, mode: 'show',
    })
    setCharacterSlot(slot, {
      character,
      sprite,
      position,
      animation: String(node.data.transition || 'none'),
      easing: 'easeOutCubic',
      duration: Math.max(0, Number(node.data.duration) || 300) / 1000,
    }, node)
  } else if (subType === 'hideCharacter') {
    const characterId = String(node.data.characterId || '')
    for (const [slot, actor] of previewRuntime.characterSlots) {
      if (actor.characterId !== characterId) continue
      previewRuntime.characterSlots.delete(slot)
      delete characterMotions.value[slot]
    }
    characterSlots.value = Object.fromEntries(Object.entries(characterSlots.value).filter(([, slot]) => slot.character !== characterId))
  } else if (subType === 'fadeScreen') {
    const fadeType = String(node.data.fadeType || 'out').trim().toLowerCase()
    const color = String(node.data.color || '#000000').trim()
    const duration = Number(node.data.duration ?? 0.5)
    await executeFadeScreen(fadeType, color, duration)
  } else if (subType === 'cameraShake') {
    const intensity = Number(node.data.intensity ?? 1)
    const duration = Number(node.data.duration ?? 0.5)
    await executeCameraShake(intensity, duration)
  } else if (subType === 'animateCharacter' && Array.isArray(node.data.tracks)) {
    await Promise.all(node.data.tracks.map((track: MotionTrack) => animatePreviewCharacter(track, signal)))
  } else {
    console.warn('[PreviewPopup] 无法识别 EventNode 类型，已跳过', { node, inferredSubType: subType })
  }
}

function waitForPreview(durationMs: number, signal: AbortSignal) {
  if (signal.aborted || durationMs <= 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const finish = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, durationMs)
    signal.addEventListener('abort', finish, { once: true })
  })
}

async function animatePreviewCharacter(track: MotionTrack, signal: AbortSignal) {
  const target = visibleCharacters.value.find(character => character.character === track.characterId)
  if (!target || signal.aborted) return
  const prior = characterMotions.value[target.slot]
  let transform = prior?.characterId === track.characterId ? prior.transform : defaultMotion
  for (const { durationMs, easing, ...step } of track.steps) {
    transform = { ...transform, ...step }
    characterMotions.value[target.slot] = { characterId: track.characterId, transform, durationMs, easing }
    await waitForPreview(durationMs, signal)
    if (signal.aborted) return
  }
  characterMotions.value[target.slot] = { characterId: track.characterId, transform, durationMs: 0, easing: 'linear' }
}

function playMovie(path: string, loop: boolean, skippable: boolean) {
  if (!path) return
  finishMovie()
  movie.value = { id: ++nextMovieId, src: resolveAssetUrl(path, 'Backgrounds'), loop, skippable }
  if (!loop) return new Promise<void>((resolve) => { movieFinished = resolve })
}

function finishMovie() {
  movie.value = null
  const resolve = movieFinished
  movieFinished = null
  resolve?.()
}

function finishMovieEvent(event: Event) {
  if (Number((event.currentTarget as HTMLElement).dataset.movieId) !== movie.value?.id) return
  if (event.type === 'error') console.warn('[PreviewPopup] 视频加载失败:', movie.value?.src)
  finishMovie()
}

function skipMovie() {
  if (movie.value?.skippable) finishMovie()
}

function isStageWindowEvent(subType: string) {
  return [
    'createWindow',
    'closeWindow',
    'showWindow',
    'hideWindow',
    'moveWindow',
    'resizeWindow',
    'setWindowAlwaysOnTop',
  ].includes(subType)
}

async function executeFadeScreen(fadeType: string, color: string, duration: number) {
  const durationMs = Math.max(100, duration * 1000)
  const stage = stageRef.value
  if (stage) {
    stage.style.setProperty('--fade-duration', `${durationMs}ms`)
  }
  if (fadeType === 'in') {
    fadeScreenOverlay.value = { active: true, color, opacity: 1 }
    await nextTick()
    stageRef.value?.offsetHeight
    fadeScreenOverlay.value = { active: true, color, opacity: 0 }
    await new Promise(resolve => setTimeout(resolve, durationMs))
    fadeScreenOverlay.value = { active: false, color, opacity: 0 }
  } else {
    fadeScreenOverlay.value = { active: true, color, opacity: 0 }
    await nextTick()
    stageRef.value?.offsetHeight
    fadeScreenOverlay.value = { active: true, color, opacity: 1 }
    await new Promise(resolve => setTimeout(resolve, durationMs))
  }
  if (stage) {
    stage.style.removeProperty('--fade-duration')
  }
}

async function executeCameraShake(intensity: number, duration: number) {
  const durationMs = Math.max(100, duration * 1000)
  const stage = stageRef.value
  if (!stage) return
  const clampedIntensity = Math.min(20, Math.max(1, intensity * 8))
  stage.style.setProperty('--shake-intensity', `${clampedIntensity}px`)
  cameraShakeActive.value = true
  await new Promise(resolve => setTimeout(resolve, durationMs))
  cameraShakeActive.value = false
  stage.style.removeProperty('--shake-intensity')
}

type StageWindowCommandType =
  | 'createWindow' | 'closeWindow' | 'showWindow' | 'hideWindow'
  | 'moveWindow' | 'resizeWindow' | 'setWindowAlwaysOnTop'

const STAGE_WINDOW_COMMAND_TYPES: readonly StageWindowCommandType[] = [
  'createWindow', 'closeWindow', 'showWindow', 'hideWindow', 'moveWindow', 'resizeWindow', 'setWindowAlwaysOnTop',
]

async function executeStageWindowCommand(commandType: string, data: Record<string, any>) {
  const targetWindow = Number(data.targetWindow)
  if (!Number.isInteger(targetWindow) || targetWindow < 1 || targetWindow > 8) {
    throw new Error(`辅助窗口编号必须是 1 到 8：${data.targetWindow}`)
  }
  if (!window.visunoviaDesktop?.executeStageCommand) {
    throw new Error('窗口控制只能在 Electron 编辑器中运行')
  }
  const type = (STAGE_WINDOW_COMMAND_TYPES as readonly string[]).includes(commandType)
    ? commandType as StageWindowCommandType
    : (() => { throw new Error(`不支持的窗口指令：${commandType}`) })()
  await window.visunoviaDesktop.executeStageCommand({
    type,
    targetWindow,
    x: data.x,
    y: data.y,
    width: data.width,
    height: data.height,
    duration: data.duration,
    alwaysOnTop: data.alwaysOnTop,
  })
}

async function processCustomEventNode(node: PreviewNode, signal: AbortSignal) {
  const commands = parseCustomEventScript(node.data.code)
  for (const command of commands) {
    if (signal.aborted) return
    await executeCustomEventCommand(command, node, signal)
  }
}

async function executeCustomEventCommand(command: CustomEventCommand, node: PreviewNode, signal: AbortSignal) {
  if (command.target === 'extension') {
    await window.visunoviaDesktop?.emitExtensionEvent?.({
      name: command.name,
      args: command.args,
      nodeId: node.id,
    })
    return
  }

  if (command.target === 'system') {
    await executeSystemCommand(command)
    return
  }

  const [targetWindow, ...args] = command.args
  const data: Record<string, any> = {}
  const applyEvent = (data: Record<string, unknown>) => processEventNode({ ...node, data }, signal)

  switch (command.name) {
    case 'CreateWindow':
      Object.assign(data, { targetWindow, x: args[0], y: args[1], width: args[2], height: args[3] })
      break
    case 'CloseWindow':
    case 'ShowWindow':
    case 'HideWindow':
      data.targetWindow = targetWindow
      break
    case 'MoveWindow':
      Object.assign(data, { targetWindow, x: args[0], y: args[1], duration: args[2] })
      break
    case 'ResizeWindow':
      Object.assign(data, { targetWindow, width: args[0], height: args[1], duration: args[2] })
      break
    case 'SetWindowAlwaysOnTop':
      Object.assign(data, { targetWindow, alwaysOnTop: args[0] })
      break
    case 'ChangeBackground':
      await applyEvent({ subType: 'changeBackground', imagePath: targetWindow, transition: args[0], duration: args[1] })
      return
    case 'PlayBgm':
      await applyEvent({ subType: 'playBgm', bgmPath: targetWindow, volume: args[0], loop: args[1] })
      return
    case 'StopBgm':
      await applyEvent({ subType: 'stopBgm' })
      return
    case 'PlaySfx':
      await applyEvent({ subType: 'playSfx', sfxPath: targetWindow, volume: args[0] })
      return
    case 'PlayVoice':
      await applyEvent({ subType: 'playVoice', voicePath: targetWindow })
      return
    case 'ShowCharacter':
      await applyEvent({ subType: 'showCharacter', characterId: targetWindow, position: args[0] })
      return
    case 'HideCharacter':
      await applyEvent({ subType: 'hideCharacter', characterId: targetWindow })
      return
    case 'FadeScreen':
      await applyEvent({ subType: 'fadeScreen', duration: targetWindow, fadeType: args[0], color: args[1] })
      return
    case 'CameraShake':
      await applyEvent({ subType: 'cameraShake', intensity: targetWindow, duration: args[0] })
      return
    default:
      throw new Error(`Unsupported Event call: ${command.name}`)
  }

  await executeStageWindowCommand(toStageWindowEventType(command.name), data)
}

function toStageWindowEventType(name: string) {
  return name.charAt(0).toLowerCase() + name.slice(1)
}

/** System.* 调用：Toast 系统通知 / PowerShell 脚本，经由 Electron 主进程执行（仅桌面端） */
async function executeSystemCommand(command: CustomEventCommand) {
  const bridge = window.visunoviaDesktop as any
  if (!bridge?.systemCommand) {
    statusMessage.value = `System.${command.name} 仅在 Electron 桌面端可用（Web 预览不支持系统调用）`
    console.warn('[PreviewPopup] System command skipped in web mode:', command.name)
    return
  }

  if (command.name === 'Toast') {
    const [title, message, durationMs] = command.args
    const result = await bridge.systemCommand({
      name: 'Toast',
      args: {
        title: String(title ?? 'Visunovia'),
        message: String(message ?? ''),
        durationMs: Number(durationMs ?? 5000) || 5000,
      },
    })
    if (result?.ok) console.log('[PreviewPopup] 系统通知已发送')
    else statusMessage.value = `通知发送失败：${result?.output || '未知原因'}`
    return
  }

  if (command.name === 'PowerShell') {
    const [script] = command.args
    const result = await bridge.systemCommand({
      name: 'PowerShell',
      args: { script: String(script ?? '') },
    })
    if (result?.failed) {
      statusMessage.value = `PowerShell 执行失败：${String(result.output || '').slice(0, 200)}`
      console.warn('[PreviewPopup] PowerShell 失败', result)
    } else {
      console.log('[PreviewPopup] PowerShell 输出:', result?.output)
    }
    return
  }

  throw new Error(`Unsupported System call: ${command.name}`)
}

function inferEventSubType(data: Record<string, any>) {
  const explicitType = normalizeEventSubType(data.subType || data.eventType || data.eventName)
  if (explicitType) return explicitType

  if (hasAnyResourceField(data, ['imagePath', 'background', 'bgFile', 'bg'])) return 'changeBackground'
  if (hasAnyResourceField(data, ['bgmPath', 'bgmFile', 'bgm', 'musicFile'])) return 'playBgm'
  if (hasAnyResourceField(data, ['modPath', 'moduleFile'])) return 'playMod'
  if (hasAnyResourceField(data, ['sfxPath', 'soundFile', 'sfx'])) return 'playSfx'
  if (hasAnyResourceField(data, ['voicePath', 'voiceFile', 'voice'])) return 'playVoice'
  if (hasAnyResourceField(data, ['sprite', 'spritePath', 'characterSprite']) || data.characterId) return 'showCharacter'

  return ''
}

function hasAnyResourceField(data: Record<string, any>, fields: string[]) {
  return fields.some((field) => String(data[field] || '').trim())
}

function getEventResourcePath(data: Record<string, any>, subType: string) {
  if (subType === 'changeBackground') {
    return pickResourceField(data, ['imagePath', 'background', 'bgFile', 'bg', 'resource', 'path', 'file', 'filePath'])
  }

  if (subType === 'playBgm') {
    return pickResourceField(data, ['bgmPath', 'bgmFile', 'bgm', 'musicFile', 'resource', 'path', 'file', 'filePath'])
  }

  if (subType === 'playMod') {
    return pickResourceField(data, ['modPath', 'moduleFile', 'resource', 'path', 'file', 'filePath'])
  }

  if (subType === 'playSfx') {
    return pickResourceField(data, ['sfxPath', 'soundFile', 'sfx', 'resource', 'path', 'file', 'filePath'])
  }

  if (subType === 'playVoice') {
    return pickResourceField(data, ['voicePath', 'voiceFile', 'voice', 'resource', 'path', 'file', 'filePath'])
  }

  if (subType === 'showCharacter') {
    return pickResourceField(data, ['sprite', 'spritePath', 'characterSprite', 'resource', 'path', 'file', 'filePath'])
  }

  return { field: '', value: '' }
}

function pickResourceField(data: Record<string, any>, fields: string[]) {
  for (const field of fields) {
    const value = String(data[field] || '').trim()
    if (value) return { field, value }
  }

  return { field: fields[0] || '', value: '' }
}

function normalizeEventSubType(value: unknown) {
  const eventType = String(value || '').trim()
  const aliases: Record<string, string> = {
    ChangeBGM: 'playBgm',
    ChangeBgm: 'playBgm',
    changeBgm: 'playBgm',
    PlayBGM: 'playBgm',
    StopBGM: 'stopBgm',
    StopBgm: 'stopBgm',
    PlayMod: 'playMod',
    StopMod: 'stopMod',
    PauseMod: 'pauseMod',
    ResumeMod: 'resumeMod',
    SeekMod: 'seekMod',
    SetModVolume: 'setModVolume',
    PlaySFX: 'playSfx',
    PlayVoice: 'playVoice',
    ChangeBackground: 'changeBackground',
    ChangeBG: 'changeBackground',
    changeBG: 'changeBackground',
    changeBg: 'changeBackground',
    ShowCharacter: 'showCharacter',
    HideCharacter: 'hideCharacter',
    FadeScreen: 'fadeScreen',
    fadeScreen: 'fadeScreen',
    CameraShake: 'cameraShake',
    cameraShake: 'cameraShake',
  }

  return aliases[eventType] || eventType
}

function parseCharacterControlEntries(control: any) {
  const rawControls = control?.characterControls ?? control?.characterControlsJson
  if (Array.isArray(rawControls)) return rawControls
  if (typeof rawControls === 'string' && rawControls.trim()) {
    try {
      const parsed = JSON.parse(rawControls)
      if (Array.isArray(parsed)) return parsed
    } catch (error) {
      console.warn('[PreviewPopup] 角色控制数据解析失败', error)
    }
  }

  return [control]
}

function applyPreviewControls(controls: unknown[], node: PreviewNode) {
  const entries = controls.flatMap(parseCharacterControlEntries).map((control: any) => {
    const action = String(control?.action || control?.mode || 'none').toLowerCase()
    return { ...control, slot: String(control?.slot || '1'), action, mode: action }
  }).filter(control => control.action !== 'none')
  if (!entries.length) return

  // 一次提交整批变更，再从运行时投影到预览；音效、气泡等只在投影时触发一次。
  applyCharacterControls(previewRuntime, entries)
  const nextSlots = { ...characterSlots.value }
  for (const entry of entries) {
    applyCharacterControlData(entry, node, nextSlots)
    const motion = characterMotions.value[entry.slot]
    if (motion && previewRuntime.characterSlots.get(entry.slot)?.characterId !== motion.characterId) {
      delete characterMotions.value[entry.slot]
    }
  }
  characterSlots.value = nextSlots
}

function getCharacterControlsForDialogue(dialogueNode: PreviewNode) {
  const inlineControls = Array.isArray(dialogueNode.data.characterControls) ? dialogueNode.data.characterControls : []
  const graph = activeRunner?.graph
  // 执行线上的角色控制节点已由 SceneRunner 执行。蓝图中随对白保存的副本不能重放。
  if (graph?.connections.some(connection => connection.to.nodeId === dialogueNode.id
    && normalizePort(connection.to.port) === 'execIn'
    && graph.nodeMap.get(connection.from.nodeId)?.type === 'CharacterControlNode')) return []
  if (inlineControls.length) return inlineControls
  const linkedControls = (graph?.connections || [])
    .filter((connection) => connection.to.nodeId === dialogueNode.id)
    .map((connection) => {
      const controlNode = graph?.nodeMap.get(connection.from.nodeId)
      if (!controlNode || controlNode.type !== 'CharacterControlNode') return null

      const targetPort = normalizePort(connection.to.port)
      if (!targetPort.startsWith('characterControl')) return null

      const slotFromPort = targetPort.replace('characterControl', '')
      return {
        ...controlNode.data,
        slot: controlNode.data.slot || slotFromPort || '1',
      }
    })
    .filter(Boolean)

  return linkedControls
}

function applyCharacterControlData(control: any, sourceNode: PreviewNode, nextSlots: Record<string, CharacterSlotState>) {
  const slot = String(control.slot || '1')
  const action = String(control.action || control.mode || 'show').toLowerCase()
  const actor = previewRuntime.characterSlots.get(slot)

  if (action === 'none') return
  if (['show', 'hide', 'exitleft', 'exitright', 'shakefallexit'].includes(action)) {
    activeExpressions.value = activeExpressions.value.filter(item => item.slot !== slot)
  }
  if (action === 'show' && slot !== '6' && !control.character && !control.sprite && !nextSlots[slot]) return

  if (action === 'expression') {
    if (actor && nextSlots[slot] && actor.expression && actor.expression !== 'default') {
      const profile = characterStore.characters.find(item => item.id === actor.characterId)
      const sprite = resolveCharacterSprite(profile, actor.expression)
      if (sprite) {
        actor.sprite = sprite
        nextSlots[slot] = { ...nextSlots[slot], sprite, spriteUrl: resolveAssetUrl(sprite, 'Characters') }
      }
    }
    showCharacterExpression(control, sourceNode)
    return
  }

  if (action === 'hide') {
    const hiddenSprite = nextSlots[slot]?.sprite || ''
    const hiddenSpriteUrl = hiddenSprite ? resolveAssetUrl(hiddenSprite, 'Characters') : ''
    if (sourceNode && hiddenSprite) {
      registerResourceTrace(createResourceTrace(sourceNode, 'character', `角色立绘 slot ${slot}`, 'characterControls.sprite', hiddenSprite, hiddenSpriteUrl))
    }
    delete nextSlots[slot]
    return
  }

  if (action === 'exitleft' || action === 'exitright' || action === 'shakefallexit') {
    const existing = nextSlots[slot]
    if (existing) {
      nextSlots[slot] = {
        ...existing,
        effect: action,
        duration: Number(control.duration || existing.duration || 0.6),
      }
      const leaving = nextSlots[slot]
      window.setTimeout(() => {
        if (toRaw(characterSlots.value[slot]) === leaving) {
          const updated = { ...characterSlots.value }
          delete updated[slot]
          characterSlots.value = updated
        }
      }, Math.max(0, leaving.duration ?? 0.6) * 1000)
    } else {
      delete nextSlots[slot]
    }
    return
  }

  if (!actor) return
  const character = actor.characterId
  const characterProfile = characterStore.characters.find(item => item.id === character || item.name === character || item.displayId === character)
  const sprite = slot === '6' ? '' : actor.sprite || resolveCharacterSprite(characterProfile, actor.expression)
  actor.sprite = sprite
  const spriteUrl = sprite ? resolveAssetUrl(sprite, 'Characters') : ''
  if (spriteUrl && sourceNode) {
    registerResourceTrace(createResourceTrace(sourceNode, 'character', `角色立绘 slot ${slot}`, 'characterControls.sprite', sprite, spriteUrl))
  }
  if (control.sfx && sourceNode) {
    playSfx(String(control.sfx), 0.9, createResourceTrace(sourceNode, 'sfx', `角色音效 slot ${slot}`, 'characterControls.sfx', String(control.sfx), resolveAssetUrl(String(control.sfx), 'Sfx')))
  }
  const targetPosition = actor.position
  const origin = action === 'move' ? visibleCharacters.value.find(item => item.character === character) : undefined
  const fromPosition = String(control.fromPosition || origin?.position || '')
  const shouldMove = action === 'move' || control.animation === 'move'
  nextSlots[slot] = {
    slot,
    character,
    sprite,
    spriteUrl,
    position: targetPosition,
    fromPosition: shouldMove ? (fromPosition || nextSlots[slot]?.position || targetPosition) : '',
    animation: shouldMove ? 'move' : String(control.animation || 'fade'),
    easing: String(control.easing || 'easeOutCubic'),
    duration: Number(control.duration || 0.3),
    effect: ['rotate180', 'movereturn'].includes(action) ? action : '',
    anchorX: Number(characterProfile?.spriteAnchorX ?? 50),
    anchorY: Number(characterProfile?.spriteAnchorY ?? 100),
  }
}

function showCharacterExpression(control: any, sourceNode?: PreviewNode) {
  const slot = String(control.slot || '1')
  const preset = expressionStore.findExpression(String(control.expressionPreset || '').trim())
  const balloon = String(control.expressionBalloon || '').trim()
  const icon = String(control.expressionIcon || '').trim()
  if (!preset && !balloon && !icon) return

  const balloonUrl = balloon ? resolveAssetUrl(balloon, 'Emoji') : ''
  const iconUrl = icon ? resolveAssetUrl(icon, 'Emoji') : ''
  if (sourceNode && balloon) registerResourceTrace(createResourceTrace(sourceNode, 'background', `表情气泡 slot ${slot}`, 'characterControls.expressionBalloon', balloon, balloonUrl))
  if (sourceNode && icon) registerResourceTrace(createResourceTrace(sourceNode, 'background', `表情图像 slot ${slot}`, 'characterControls.expressionIcon', icon, iconUrl))

  const id = `${slot}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const expression: CharacterExpressionState = {
    id,
    slot,
    balloon,
    balloonUrl,
    icon,
    iconUrl,
    corner: String(control.expressionCorner || 'top-right'),
    duration: Math.max(0.1, Number(control.expressionDuration || preset?.duration || control.duration || 2)),
    scale: Math.max(0.2, Math.min(3, Number(control.expressionScale || 1))),
    fading: false,
    canvasWidth: Number(preset?.canvasWidth || 512),
    canvasHeight: Number(preset?.canvasHeight || 512),
    layers: (preset?.layers || []).map(layer => ({
      id: layer.id,
      name: layer.name,
      image: layer.image,
      imageUrl: resolveAssetUrl(layer.image, 'Emoji'),
      x: Number(layer.x ?? 50),
      y: Number(layer.y ?? 50),
      width: Number(layer.width ?? 70),
      height: Number(layer.height ?? 70),
      rotation: Number(layer.rotation || 0),
      opacity: Number(layer.opacity ?? 100),
      zIndex: Number(layer.zIndex || 0),
    })).sort((a, b) => a.zIndex - b.zIndex),
  }

  activeExpressions.value = activeExpressions.value.filter(item => item.slot !== slot).concat(expression)
  const fadeTimer = window.setTimeout(() => {
    activeExpressions.value = activeExpressions.value.map(item => item.id === id ? { ...item, fading: true } : item)
    const removeTimer = window.setTimeout(() => {
      activeExpressions.value = activeExpressions.value.filter(item => item.id !== id)
      expressionTimers.delete(id)
    }, 350)
    expressionTimers.set(id, removeTimer)
  }, expression.duration * 1000)
  expressionTimers.set(id, fadeTimer)
}

function clearExpressions() {
  expressionTimers.forEach(timer => window.clearTimeout(timer))
  expressionTimers.clear()
  activeExpressions.value = []
}

function playDialogueVoices(node: PreviewNode) {
  const voiceEntries = collectDialogueVoices(node)
  voiceEntries.forEach((voice) => {
    playVoice(voice.path, createResourceTrace(node, 'voice', `语音 ${voice.slot}`, voice.field, voice.path, resolveAssetUrl(voice.path, 'Voices')))
  })
}

function collectDialogueVoices(node: PreviewNode) {
  const entries: Array<{ slot: string; path: string; field: string }> = []
  const voiceCount = Math.max(0, Math.min(5, Number(node.data.voiceCount ?? 5) || 0))

  for (let index = 1; index <= voiceCount; index += 1) {
    const field = `voice${index}`
    const path = String(node.data[field] || '').trim()
    if (path) entries.push({ slot: String(index), path, field })
  }

  if (Array.isArray(node.data.voices)) {
    node.data.voices.slice(0, 5).forEach((voice: any, index: number) => {
      const path = String(voice?.path || voice || '').trim()
      if (path) entries.push({ slot: String(voice?.slot || index + 1), path, field: 'voices' })
    })
  }

  const legacyVoice = String(node.data.voice || '').trim()
  if (legacyVoice) entries.push({ slot: String(node.data.speakerSlot || '1'), path: legacyVoice, field: 'voice' })

  return entries
}

function setCharacterSlot(slot: string, data: Omit<CharacterSlotState, 'slot' | 'spriteUrl'>, sourceNode?: PreviewNode) {
  const spriteUrl = resolveAssetUrl(data.sprite, 'Characters')
  if (sourceNode) {
    registerResourceTrace(createResourceTrace(sourceNode, 'character', `角色立绘 slot ${slot}`, 'sprite', data.sprite, spriteUrl))
  }

  characterSlots.value = {
    ...characterSlots.value,
    [slot]: {
      slot,
      ...data,
      spriteUrl,
    },
  }
}

function getCharacterStyle(character: CharacterSlotState) {
  const motion = characterMotions.value[character.slot]
  const transform = motion?.characterId === character.character ? motion.transform : null
  const duration = Math.max(0, Number(character.duration ?? 0.3))
  const easing = EASING_CURVES[character.easing || 'easeOutCubic'] || EASING_CURVES.easeOutCubic
  const target = character.position || 'center'
  const from = character.fromPosition || ''
  const moving = Boolean(character.animation === 'move' && from && from !== target)
  const anchorX = Math.max(0, Math.min(100, Math.trunc(Number(character.anchorX ?? 50))))
  const anchorY = Math.max(0, Math.min(100, Math.trunc(Number(character.anchorY ?? 100))))

  return {
    '--character-left': POSITION_LEFT[target] || POSITION_LEFT.center,
    '--character-transform': POSITION_TRANSFORM[target] || POSITION_TRANSFORM.center,
    '--character-from-left': POSITION_LEFT[from] || POSITION_LEFT[target] || POSITION_LEFT.center,
    '--character-from-transform': POSITION_TRANSFORM[from] || POSITION_TRANSFORM[target] || POSITION_TRANSFORM.center,
    '--character-duration': `${duration}s`,
    '--character-easing': easing,
    '--character-anchor-x': `${anchorX}%`,
    '--character-anchor-y': `${anchorY}%`,
    left: POSITION_LEFT[target] || POSITION_LEFT.center,
    right: 'auto',
    transform: POSITION_TRANSFORM[target] || POSITION_TRANSFORM.center,
    animation: transform ? 'none' : getCharacterAnimation(character, moving, duration, easing),
    ...(transform && motion ? {
      translate: `${transform.x}px ${transform.y}px`,
      scale: String(transform.scale),
      rotate: `${transform.rotation}deg`,
      opacity: transform.opacity,
      transition: ['translate', 'scale', 'rotate', 'opacity']
        .map(property => `${property} ${motion.durationMs}ms ${motion.easing}`).join(', '),
    } : {}),
  }
}

function getCharacterAnimation(character: CharacterSlotState, moving: boolean, duration: number, easing: string) {
  if (character.effect === 'rotate180') return `preview-character-rotate180 ${duration}s ${easing}`
  if (character.effect === 'movereturn') return `preview-character-move-return ${duration}s ${easing}`
  if (character.effect === 'exitleft') return `preview-character-exit-left ${duration}s ${easing} forwards`
  if (character.effect === 'exitright') return `preview-character-exit-right ${duration}s ${easing} forwards`
  if (character.effect === 'shakefallexit') return `preview-character-shake-fall ${duration}s ${easing} forwards`
  return moving ? `preview-character-move ${duration}s ${easing}` : undefined
}

function getCharacterClass(character: CharacterSlotState) {
  return [
    `preview-character-${character.position}`,
    `preview-character-${character.animation}`,
    character.effect ? `preview-character-effect-${character.effect}` : '',
  ]
}

function getExpressionStyle(expression: CharacterExpressionState) {
  const character = characterSlots.value[expression.slot]
  const position = character?.position || 'center'
  const baseSize = Math.min(viewport.value.width, viewport.value.height) * 0.14 * Math.max(0.2, Math.min(3, Number(expression.scale || 1)))
  const aspectRatio = Math.max(0.1, Number(expression.canvasWidth || 512) / Math.max(1, Number(expression.canvasHeight || 512)))
  return {
    '--expression-left': POSITION_LEFT[position] || POSITION_LEFT.center,
    '--expression-transform': POSITION_TRANSFORM[position] || POSITION_TRANSFORM.center,
    '--expression-size': `${baseSize}px`,
    '--expression-aspect-ratio': `${aspectRatio}`,
    '--expression-opacity': expression.fading ? 0 : 1,
  }
}

function getExpressionLayerStyle(layer: CharacterExpressionState['layers'][number]) {
  return {
    left: `${layer.x}%`,
    top: `${layer.y}%`,
    width: `${layer.width}%`,
    height: `${layer.height}%`,
    opacity: layer.opacity / 100,
    zIndex: layer.zIndex,
    transform: `translate(-50%, -50%) rotate(${layer.rotation}deg)`,
  }
}

function getCharacterDisplayInfo(characterId: string) {
  const id = String(characterId || '').trim()
  if (!id) return { name: '', affiliation: '' }

  const character = characterStore.characters.find(item => item.id === id || item.name === id || item.displayId === id)
  return {
    name: character?.displayId || character?.name || id,
    affiliation: character?.affiliation || '',
  }
}

function advanceFromStage() {
  if (previewEnded.value) return
  if (inputWait.value && inputWait.value.mode !== 'key') {
    resolveInputWait()
    return
  }
  if (choices.value.length > 0) return
  if (dialogueVisible.value) advancePreview()
}

function restorePreviewFocus() {
  const target = previouslyFocusedElement
  previouslyFocusedElement = null
  if (target && target.isConnected) target.focus()
}

function getActivePreviewDialog(): HTMLElement | null {
  return stageModalVisible.value ? recordingDialogRef.value : dialogRef.value
}

function getPreviewFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )).filter(element => element.offsetParent !== null)
}

function trapPreviewTab(event: KeyboardEvent) {
  const container = getActivePreviewDialog()
  if (!container) return

  const focusable = getPreviewFocusableElements(container)
  if (focusable.length === 0) {
    event.preventDefault()
    container.focus()
    return
  }

  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = document.activeElement as HTMLElement | null

  if (!active || active === container || !container.contains(active)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
    return
  }

  if (event.shiftKey && active === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}

function handlePreviewKeydown(event: KeyboardEvent) {
  if (!props.visible) return

  if (event.key === 'Tab') {
    trapPreviewTab(event)
    return
  }

  if (event.key === 'Escape') {
    // 录制模式启动器是预览内的二级对话框，Esc 先关它。
    if (stageModalVisible.value) {
      event.preventDefault()
      closeStageModal()
      return
    }
    // 输入等待模式沿用原有按键语义：Esc 不关闭整个预览，避免打断等待。
    if (inputWait.value) return
    event.preventDefault()
    closePreview()
    return
  }

  const target = event.target as HTMLElement | null
  const tagName = target?.tagName?.toLowerCase()
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target?.isContentEditable) return

  if (inputWait.value && inputWait.value.mode !== 'click' && !['Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
    event.preventDefault()
    resolveInputWait()
    return
  }

  if (event.key !== ' ' && event.key !== 'Spacebar' && event.key !== 'Enter') return
  if (target?.closest('button')) return
  event.preventDefault()
  if (movie.value && !movie.value.loop) {
    skipMovie()
    return
  }
  advanceFromStage()
}

async function processResourceNode(node: PreviewNode) {
  // 资源预载：提前拉取资源进入 HTTP 缓存，减少后续演出中的加载停顿
  const kind = String(node.data.resourceType || 'image').trim()
  const path = String(node.data.resourcePath || '').trim()
  if (!path) return

  const category = kind === 'bgm' || kind === 'audio' ? 'Musics'
    : kind === 'voice' ? 'Voices'
      : kind === 'scene' ? 'Backgrounds'
        : 'Backgrounds'
  const url = resolveAssetUrl(path, category)
  registerResourceTrace(createResourceTrace(node, 'background', `预载 ${kind}`, 'resourcePath', path, url))
  try {
    await fetch(url, { cache: 'force-cache' })
    console.debug('[PreviewPopup] 资源预载完成', { path, url })
  } catch (error) {
    console.warn('[PreviewPopup] 资源预载失败（不阻塞播放）', { path, url, error })
  }
}

function advancePreview() {
  if (inputWait.value) {
    if (inputWait.value.mode !== 'key') resolveInputWait()
    return
  }
  if (previewEnded.value || !continueDialogue) return
  if (!textComplete.value) {
    completeTypewriter()
    return
  }
  continueDialogue()
}

function selectChoice(choice: PreviewChoice) {
  if (choice.available) chooseOption?.(choice.index)
}

function toBoolean(value: unknown, fallback = false) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0

  const normalized = String(value ?? '').trim().toLowerCase()
  if (!normalized) return fallback
  if (['true', '1', 'yes', 'y', 'on'].includes(normalized)) return true
  if (['false', '0', 'no', 'n', 'off'].includes(normalized)) return false

  return fallback
}

function normalizePort(port: unknown) {
  const name = String(port || '').trim()
  if (name === 'exec_out') return 'execOut'
  if (name === 'exec_in') return 'execIn'
  if (name === '→') return 'execOut'
  return name
}

function pauseWithError(message: string, detail?: unknown) {
  choices.value = []
  dialogueVisible.value = false
  statusMessage.value = message
  previewEnded.value = false
  console.error(`[PreviewPopup] ${message}`, detail)
}

function setBackground(path: string, trace?: PreviewResourceTrace) {
  const url = trace?.resolvedUrl || resolveAssetUrl(path, 'Backgrounds')
  currentBackground.value = {
    url,
    type: isVideoAsset(path) ? 'video' : 'image',
  }
  registerResourceTrace(trace)
  if (path) console.debug('[PreviewPopup] 设置背景资源', { path, url })
}

function isVideoAsset(path: string) {
  const extension = path.split(/[?#]/)[0].toLowerCase().match(/\.[^.\/\\]+$/)?.[0] || ''
  return VIDEO_ASSET_EXTENSIONS.has(extension)
}

function playBgm(path: string, volume: number, loop: boolean, trace?: PreviewResourceTrace) {
  if (!bgmAudio.value || !path) return
  const url = trace?.resolvedUrl || resolveAssetUrl(path, 'Musics')
  registerResourceTrace(trace)
  bgmAudio.value.src = url
  bgmAudio.value.volume = Math.max(0, Math.min(1, volume))
  bgmAudio.value.loop = loop
  bgmAudio.value.play().catch((error) => {
    console.warn('[PreviewPopup] BGM 播放失败:', { path, url, loop, error })
  })
}

async function logMediaError(type: string, url: string) {
  const trace = resourceTraceByUrl.value[url]
  const backend = await readPreviewErrorResponse(url)
  const message = `${type}加载失败：${trace?.rawPath || url}`
  statusMessage.value = trace
    ? `${message}\n节点 ${trace.nodeType} (${trace.nodeId}) · 字段 ${trace.field}\nURL: ${url}${backend ? `\n后端: ${backend}` : ''}`
    : `${message}${backend ? `\n后端: ${backend}` : ''}`

  console.warn(`[PreviewPopup] ${type}加载失败`, { url, trace, backend })
}

function playSfx(path: string, volume: number, trace?: PreviewResourceTrace) {
  if (!path) return
  const audio = new Audio(trace?.resolvedUrl || resolveAssetUrl(path, 'Sfx'))
  registerResourceTrace(trace)
  audio.volume = Math.max(0, Math.min(1, volume))
  audio.play().catch((error) => {
    reportAudioPlaybackError('音效', path, audio.src, error)
  })
}

function playVoice(path: string, trace?: PreviewResourceTrace) {
  if (!path) return
  const audio = new Audio(trace?.resolvedUrl || resolveAssetUrl(path, 'Voices'))
  registerResourceTrace(trace)
  audio.volume = 1
  audio.play().catch((error) => {
    reportAudioPlaybackError('语音', path, audio.src, error)
  })
}

function createResourceTrace(node: PreviewNode, kind: PreviewResourceKind, label: string, field: string, rawPath: string, resolvedUrl: string): PreviewResourceTrace {
  return {
    kind,
    label,
    nodeId: node.id,
    nodeType: node.type,
    field,
    rawPath,
    resolvedUrl,
  }
}

function registerResourceTrace(trace?: PreviewResourceTrace) {
  if (!trace?.resolvedUrl) return
  resourceTraceByUrl.value = {
    ...resourceTraceByUrl.value,
    [trace.resolvedUrl]: trace,
  }
}

async function readPreviewErrorResponse(url: string) {
  if (!url || url.startsWith('data:') || url.startsWith('blob:')) return ''

  try {
    const response = await fetch(url, { method: 'GET', cache: 'no-store' })
    if (response.ok) return ''

    const contentType = response.headers.get('content-type') || ''
    if (contentType.includes('application/json')) {
      const body = await response.json().catch(() => null)
      return body?.error || body?.message || `${response.status} ${response.statusText}`
    }

    return `${response.status} ${response.statusText}`
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

function reportAudioPlaybackError(type: string, path: string, url: string, error: unknown) {
  const trace = resourceTraceByUrl.value[url]
  statusMessage.value = `${type}播放失败：${path}\n${trace ? `节点 ${trace.nodeType} (${trace.nodeId}) · 字段 ${trace.field}\n` : ''}URL: ${url}`
  console.warn(`[PreviewPopup] ${type}播放失败`, { path, url, trace, error })
}

function stopAudio() {
  if (!bgmAudio.value) return
  bgmAudio.value.pause()
  bgmAudio.value.removeAttribute('src')
  bgmAudio.value.load()
}

function showEnd() {
  choices.value = []
  previewEnded.value = true
  speaker.value = ''
  speakerAffiliation.value = ''
  fullDialogueText.value = '— 预览结束 —'
  dialogueText.value = '— 预览结束 —'
  // 打字机渲染按可见字符数截取，不设置会让结束文案渲染为空白
  visibleTextLength.value = countDialogueVisibleCharacters(fullDialogueText.value)
  textComplete.value = true
  dialogueVisible.value = true
  statusMessage.value = ''
}

function closePreview() {
  emit('close')
}
</script>

<style scoped>
.preview-popup-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483647 !important;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.72);
  box-sizing: border-box;
  isolation: isolate !important;
  color-scheme: dark !important;
  font-family: Gadugi, "Segoe UI", sans-serif !important;
}

.preview-popup-overlay,
.preview-popup-overlay * {
  box-sizing: border-box !important;
  font-synthesis: none !important;
  text-rendering: geometricPrecision !important;
}

.preview-popup-dialog {
  width: min(100%, calc(100vw - 48px));
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--vn-bg);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.45);
  color: var(--vn-text) !important;
  forced-color-adjust: none !important;
  isolation: isolate !important;
}

.preview-popup-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  background: var(--vn-surface);
  border-bottom: 1px solid var(--vn-border);
}

.preview-popup-header h3 {
  margin: 0;
  color: var(--vn-text);
  font-size: 15px;
}

.preview-popup-header p {
  margin: 4px 0 0;
  color: var(--vn-text-muted);
  font-size: 12px;
}

.preview-popup-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.preview-resolution-picker {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--vn-text);
  font-size: 12px;
  white-space: nowrap;
}

.preview-resolution-picker select {
  min-width: 132px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  padding: 6px 28px 6px 10px;
  background: var(--vn-surface);
  color: var(--vn-text);
  cursor: pointer;
}

.preview-popup-window-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--vn-text);
  font-size: 12px;
  white-space: nowrap;
}

.preview-popup-actions button {
  border: 1px solid var(--vn-border);
  border-radius: 0;
  padding: 6px 10px;
  background: var(--vn-surface);
  color: var(--vn-text-muted);
  cursor: pointer;
}

.preview-popup-actions button:hover {
  background: var(--vn-accent);
  color: var(--md-sys-color-on-primary);
}

.preview-popup-close {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0 !important;
}

.preview-popup-body {
  min-height: 0;
  padding: 16px;
  overflow: auto;
  background: var(--vn-bg);
}

.preview-stage-shell {
  width: 100%;
  margin: 0 auto;
  background: #000000 !important;
  overflow: hidden !important;
  forced-color-adjust: none !important;
  isolation: isolate !important;
}

.preview-stage {
  position: relative;
  transform-origin: top left;
  scale: min(calc((100vw - 80px) / var(--preview-width, 1280)), calc((100vh - 150px) / var(--preview-height, 720)), 1);
  overflow: hidden !important;
  background: #050505 !important;
  color: var(--vn-text) !important;
  cursor: pointer !important;
  font-family: Gadugi, "Segoe UI", sans-serif !important;
  forced-color-adjust: none !important;
  isolation: isolate !important;
  contain: layout paint style !important;
}

.preview-stage:fullscreen {
  width: 100vw !important;
  height: 100vh !important;
  scale: 1 !important;
  transform: none !important;
  background: #000000 !important;
}

.preview-stage:fullscreen .preview-continue-indicator {
  display: none !important;
}

.preview-recording-modal {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.82);
  color: #ffffff;
  font-family: Gadugi, "Segoe UI", sans-serif;
}

.preview-recording-launcher {
  width: min(420px, calc(100vw - 40px));
  padding: 28px;
  text-align: center;
  background: rgba(17, 24, 39, 0.96);
  border: 1px solid rgba(148, 163, 184, 0.32);
  border-radius: 0;
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.5);
}

.preview-recording-launcher h3 {
  margin: 0 0 8px;
  font-size: 20px;
}

.preview-recording-launcher p {
  margin: 0 0 22px;
  color: var(--vn-text-muted);
  font-size: 13px;
}

.preview-recording-play,
.preview-recording-cancel {
  width: 100%;
  border: 0;
  border-radius: 0;
  padding: 12px 16px;
  cursor: pointer;
  font-size: 15px;
}

.preview-recording-play {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: var(--vn-accent);
  color: #ffffff;
  font-weight: 700;
}

.preview-recording-play:hover {
  background: #1d4ed8;
}

.preview-recording-cancel {
  margin-top: 10px;
  background: #334155;
  color: var(--vn-text);
}

.preview-recording-cancel:hover {
  background: var(--vn-surface-muted);
}

.preview-stage,
.preview-stage * {
  scrollbar-color: auto !important;
  caret-color: auto !important;
  accent-color: auto !important;
}

.preview-stage button,
.preview-stage input,
.preview-stage textarea,
.preview-stage select {
  font: inherit !important;
}

.preview-stage,
.preview-stage * {
  user-select: none !important;
  -webkit-user-select: none !important;
}

.preview-background,
.preview-background-placeholder {
  position: absolute !important;
  inset: 0 !important;
  width: 100% !important;
  height: 100% !important;
  object-fit: cover !important;
  opacity: 1 !important;
  mix-blend-mode: normal !important;
  filter: none !important;
}

.preview-movie {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
  z-index: 89;
}

.preview-background-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at center, #263545 0%, var(--vn-bg) 62%, #020617 100%);
  color: rgba(255, 255, 255, 0.22);
  font-size: 52px;
  letter-spacing: 0.08em;
}

.preview-characters {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.preview-character {
  position: absolute !important;
  bottom: -18% !important;
  left: var(--character-left, 50%) !important;
  max-height: 112% !important;
  max-width: 52% !important;
  object-fit: contain !important;
  opacity: 1 !important;
  mix-blend-mode: normal !important;
  filter: drop-shadow(0 18px 28px rgba(0, 0, 0, 0.45)) !important;
  transform: var(--character-transform, translateX(-50%)) !important;
  transform-origin: var(--character-anchor-x, 50%) var(--character-anchor-y, 100%) !important;
  transition: left var(--character-duration, 0.3s) var(--character-easing, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--character-duration, 0.3s) var(--character-easing, cubic-bezier(0.22, 1, 0.36, 1)) !important;
}

.preview-character-left {
  left: 10% !important;
  transform: none !important;
}

.preview-character-center {
  left: 50% !important;
  transform: translateX(-50%) !important;
}

.preview-character-right {
  left: 60% !important;
  right: auto !important;
  transform: none !important;
}

.preview-character-move {
  animation: preview-character-move var(--character-duration, 0.3s) var(--character-easing, cubic-bezier(0.22, 1, 0.36, 1));
}

@keyframes preview-character-move {
  from {
    left: var(--character-from-left, 50%);
    transform: var(--character-from-transform, translateX(-50%));
  }
  to {
    left: var(--character-left, 50%);
    transform: var(--character-transform, translateX(-50%));
  }
}

@keyframes preview-character-rotate180 {
  from { rotate: 0deg; }
  to { rotate: 180deg; }
}

@keyframes preview-character-move-return {
  0%, 100% { translate: 0 0; }
  25% { translate: -5% 0; }
  50% { translate: 5% 0; }
  75% { translate: -2% 0; }
}

@keyframes preview-character-exit-left {
  to { translate: -130vw 0; opacity: 0; }
}

@keyframes preview-character-exit-right {
  to { translate: 130vw 0; opacity: 0; }
}

@keyframes preview-character-shake-fall {
  0% { translate: 0 0; rotate: 0deg; opacity: 1; }
  15% { translate: -2.5% 0; rotate: -2deg; }
  30% { translate: 2.5% 0; rotate: 2deg; }
  45% { translate: -2% 0; rotate: -3deg; }
  62% { translate: 1.5% 0; rotate: 8deg; }
  100% { translate: 0 145%; rotate: 90deg; opacity: 0; }
}

.preview-character-expression {
  position: absolute;
  top: 12% !important;
  left: var(--expression-left, 50%) !important;
  width: var(--expression-size, calc(var(--preview-width, 1920) * 150px / 1920));
  aspect-ratio: var(--expression-aspect-ratio, 1);
  transform: var(--expression-transform, translateX(-50%));
  opacity: var(--expression-opacity, 1);
  pointer-events: none;
  transition: opacity 350ms ease;
  animation: preview-expression-pop 180ms ease-out;
}

.preview-expression-top-left {
  translate: -48% 0;
}

.preview-expression-top-right {
  translate: 48% 0;
}

.preview-expression-balloon,
.preview-expression-icon,
.preview-expression-layer {
  position: absolute;
  object-fit: contain;
  filter: drop-shadow(0 8px 14px rgba(0, 0, 0, 0.34));
}

.preview-expression-balloon,
.preview-expression-icon {
  inset: 0;
  width: 100%;
  height: 100%;
}

.preview-expression-layer {
  transform-origin: center;
  max-width: none !important;
  max-height: none !important;
}

.preview-expression-icon {
  inset: 24%;
  width: 52%;
  height: 52%;
  margin: auto;
}

@keyframes preview-expression-pop {
  from { scale: 0.72; opacity: 0; }
  to { scale: 1; opacity: 1; }
}

.preview-character-fade,
.preview-character-pop {
  animation: preview-character-in 180ms ease-out;
}

.preview-dialogue {
  position: absolute !important;
  inset: 0 !important;
  padding: 0 !important;
  box-sizing: border-box !important;
  background: linear-gradient(180deg, rgba(7, 10, 18, 0) 0%, rgba(7, 10, 18, 0.16) 48%, rgba(8, 12, 20, 0.72) 77%, rgba(8, 12, 20, 0.9) 100%) !important;
  pointer-events: auto !important;
  color: var(--vn-text) !important;
  opacity: 1 !important;
  mix-blend-mode: normal !important;
  filter: none !important;
}

.preview-speaker-row {
  position: absolute !important;
  left: 9.74% !important;
  top: 72.13% !important;
  display: flex !important;
  align-items: baseline !important;
  gap: clamp(28px, 1.8vw, 44px) !important;
  white-space: nowrap !important;
}

.preview-speaker {
  color: var(--vn-text) !important;
  font-family: "Franklin Gothic Demi", "Franklin Gothic Medium", Gadugi, "Segoe UI", sans-serif !important;
  font-size: calc(var(--preview-width, 1920) * 67.54px / 1920) !important;
  font-weight: 700 !important;
  letter-spacing: 0.01em !important;
  line-height: 1 !important;
  -webkit-text-stroke: calc(var(--preview-width, 1920) * 2px / 1920) #00204c !important;
  paint-order: stroke fill !important;
  text-shadow: 0 3px 8px rgba(0, 32, 76, 0.42) !important;
}

.preview-affiliation {
  color: #7accf9 !important;
  font-family: "Franklin Gothic Demi", "Franklin Gothic Medium", Gadugi, "Segoe UI", sans-serif !important;
  font-size: calc(var(--preview-width, 1920) * 47.36px / 1920) !important;
  font-weight: 700 !important;
  line-height: 1 !important;
  -webkit-text-stroke: calc(var(--preview-width, 1920) * 2px / 1920) #00204c !important;
  paint-order: stroke fill !important;
  text-shadow: 0 3px 8px rgba(0, 32, 76, 0.38) !important;
}

.preview-dialogue-line {
  position: absolute !important;
  left: 9.38% !important;
  right: 8.8% !important;
  top: 79.44% !important;
  height: 2px !important;
  background: var(--vn-text) !important;
  opacity: 1 !important;
}

.preview-text {
  position: absolute !important;
  left: 9.79% !important;
  right: 9.2% !important;
  top: 82.2% !important;
  white-space: pre-wrap !important;
  color: rgba(255, 255, 255, 0.94) !important;
  font-family: Gadugi, "Segoe UI", sans-serif !important;
  font-size: calc(var(--preview-width, 1920) * 46.9px / 1920) !important;
  font-weight: 400 !important;
  line-height: 1.32 !important;
  text-shadow: 0 3px 8px rgba(0, 0, 0, 0.5) !important;
}

.preview-text :deep(p) {
  margin: 0 !important;
  color: inherit !important;
  font: inherit !important;
  line-height: inherit !important;
}

.preview-text :deep(*) {
  color: inherit !important;
  line-height: inherit !important;
}

.preview-text :deep(p + p) {
  margin-top: 0.35em !important;
}

.preview-text :deep(h1),
.preview-text :deep(h2),
.preview-text :deep(h3),
.preview-text :deep(h4),
.preview-text :deep(h5),
.preview-text :deep(h6) {
  margin: 0 0 0.16em !important;
  color: var(--vn-text) !important;
  font-family: inherit !important;
  font-weight: 700 !important;
  line-height: 1.08 !important;
}

.preview-text :deep(h1) { font-size: 1.28em !important; }
.preview-text :deep(h2) { font-size: 1.18em !important; }
.preview-text :deep(h3),
.preview-text :deep(h4),
.preview-text :deep(h5),
.preview-text :deep(h6) { font-size: 1.08em !important; }

.preview-text :deep(strong) {
  color: inherit !important;
  font-family: inherit !important;
  font-size: inherit !important;
  font-weight: 700 !important;
  line-height: inherit !important;
}

.preview-text :deep(em) {
  color: inherit !important;
  font-family: inherit !important;
  font-size: inherit !important;
  font-style: oblique 12deg !important;
  font-synthesis: style !important;
  font-synthesis-style: auto !important;
  line-height: inherit !important;
  display: inline-block !important;
  transform: skewX(-9deg) !important;
  transform-origin: left bottom !important;
}

.preview-text :deep(i) {
  color: inherit !important;
  font-family: inherit !important;
  font-size: inherit !important;
  font-style: oblique 12deg !important;
  font-synthesis: style !important;
  font-synthesis-style: auto !important;
  line-height: inherit !important;
  display: inline-block !important;
  transform: skewX(-9deg) !important;
  transform-origin: left bottom !important;
}

.preview-text :deep(em::after),
.preview-text :deep(i::after) {
  content: "" !important;
  display: inline-block !important;
  width: 0.14em !important;
}

.preview-text :deep(ruby) {
  color: inherit !important;
  font: inherit !important;
  ruby-position: over !important;
  ruby-align: center !important;
  text-emphasis: none !important;
}

.preview-text :deep(rt) {
  color: inherit !important;
  font-family: inherit !important;
  font-size: 0.44em !important;
  font-weight: 600 !important;
  line-height: 1 !important;
  text-align: center !important;
  text-shadow: inherit !important;
}

.preview-text :deep(rp) {
  display: none !important;
}

.preview-text :deep(.dialog-inside),
:global(#app .preview-popup-overlay .preview-text .dialog-inside) {
  display: inline !important;
  background-color: #000000FF !important;
  color: #FFFFFF00 !important;
  -webkit-text-fill-color: #FFFFFF00 !important;
  text-shadow: none !important;
  text-decoration-color: transparent !important;
  transition: background-color 0.5s, color 0.5s, -webkit-text-fill-color 0.5s !important;
}

.preview-text :deep(.dialog-inside *),
:global(#app .preview-popup-overlay .preview-text .dialog-inside *) {
  background: transparent !important;
  color: currentColor !important;
  -webkit-text-fill-color: currentColor !important;
  text-shadow: inherit !important;
  text-decoration-color: currentColor !important;
}

.preview-text :deep(.dialog-inside:hover),
:global(#app .preview-popup-overlay .preview-text .dialog-inside:hover) {
  background-color: #00000000 !important;
  color: #FFFFFFFF !important;
  -webkit-text-fill-color: #FFFFFFFF !important;
  text-decoration-color: currentColor !important;
}

.preview-text :deep(.dialog-inside:not(:hover)),
:global(#app .preview-popup-overlay .preview-text .dialog-inside:not(:hover)) {
  background-color: #000000FF !important;
  color: #FFFFFF00 !important;
  -webkit-text-fill-color: #FFFFFF00 !important;
}

:global(html body #app #app .preview-popup-overlay .preview-text .dialog-inside),
:global(html body #app #app .preview-popup-overlay .preview-text .dialog-inside:not(:hover)) {
  background-color: #000000FF !important;
  color: #FFFFFF00 !important;
  -webkit-text-fill-color: #FFFFFF00 !important;
  text-shadow: none !important;
  text-decoration-color: transparent !important;
  transition: background-color 0.5s, color 0.5s, -webkit-text-fill-color 0.5s !important;
}

:global(html body #app #app .preview-popup-overlay .preview-text .dialog-inside *),
:global(html body #app #app .preview-popup-overlay .preview-text .dialog-inside:not(:hover) *) {
  color: #FFFFFF00 !important;
  -webkit-text-fill-color: #FFFFFF00 !important;
  text-shadow: none !important;
  text-decoration-color: transparent !important;
}

:global(html body #app #app .preview-popup-overlay .preview-text .dialog-inside:hover) {
  background-color: #00000000 !important;
  color: #FFFFFFFF !important;
  -webkit-text-fill-color: #FFFFFFFF !important;
  text-decoration-color: currentColor !important;
}

:global(html body #app #app .preview-popup-overlay .preview-text .dialog-inside:hover *) {
  color: #FFFFFFFF !important;
  -webkit-text-fill-color: #FFFFFFFF !important;
  text-decoration-color: currentColor !important;
}

.preview-text :deep(del),
.preview-text :deep(s) {
  color: inherit !important;
  font: inherit !important;
  text-decoration: line-through !important;
  text-decoration-thickness: 0.08em !important;
}

.preview-text :deep(u),
.preview-text :deep(ins) {
  color: inherit !important;
  font: inherit !important;
  text-decoration: underline !important;
  text-underline-offset: 0.12em !important;
}

.preview-text :deep(mark) {
  padding: 0 0.12em !important;
  border-radius: 0.12em !important;
  background: rgba(122, 204, 249, 0.34) !important;
  color: var(--vn-text) !important;
  font: inherit !important;
}

.preview-text :deep(a) {
  color: #7accf9 !important;
  font: inherit !important;
  text-decoration: underline !important;
}

.preview-text :deep(code) {
  padding: 0 0.18em !important;
  border-radius: 0.18em !important;
  background: rgba(0, 32, 76, 0.45) !important;
  color: inherit !important;
  font-family: Consolas, "Courier New", monospace !important;
  font-size: 0.88em !important;
}

.preview-text :deep(pre) {
  margin: 0 !important;
  padding: 0.26em 0.42em !important;
  border-radius: 0.2em !important;
  background: rgba(0, 32, 76, 0.52) !important;
  color: inherit !important;
  font-family: Consolas, "Courier New", monospace !important;
  font-size: 0.86em !important;
  line-height: 1.2 !important;
  white-space: pre-wrap !important;
}

.preview-text :deep(pre code) {
  padding: 0 !important;
  background: transparent !important;
  border-radius: 0 !important;
  font: inherit !important;
}

.preview-text :deep(ul),
.preview-text :deep(ol) {
  margin: 0 !important;
  padding-left: 1.2em !important;
  color: inherit !important;
  font: inherit !important;
}

.preview-text :deep(li) {
  margin: 0 !important;
  color: inherit !important;
  font: inherit !important;
}

.preview-text :deep(hr) {
  height: 0.06em !important;
  margin: 0.18em 0 !important;
  border: 0 !important;
  background: var(--vn-hover-strong) !important;
}

.preview-text :deep(table) {
  border-collapse: collapse !important;
  color: inherit !important;
  font: inherit !important;
}

.preview-text :deep(th),
.preview-text :deep(td) {
  padding: 0.08em 0.32em !important;
  border: 0.04em solid rgba(255, 255, 255, 0.58) !important;
  color: inherit !important;
  font: inherit !important;
}

.preview-text :deep(blockquote) {
  margin: 0 !important;
  padding-left: 0.5em !important;
  border-left: 0.12em solid rgba(122, 204, 249, 0.8) !important;
  color: inherit !important;
  font: inherit !important;
}

.preview-continue-indicator {
  position: absolute !important;
  left: 92.55% !important;
  top: 92.41% !important;
  width: calc(var(--preview-width, 1920) * 27px / 1920) !important;
  height: calc(var(--preview-width, 1920) * 18px / 1920) !important;
  border-radius: 3px !important;
  background: #4ac4dd !important;
  clip-path: polygon(0 0, 100% 0, 50% 100%) !important;
  filter: drop-shadow(0 3px 5px rgba(0, 0, 0, 0.38)) !important;
  animation: preview-small-rectangle-float 1.05s ease-in-out infinite !important;
}

.preview-choices {
  position: absolute;
  left: 50%;
  top: 29%;
  display: flex;
  width: min(74%, calc(var(--preview-width, 1920) * 1180px / 1920));
  flex-direction: column;
  gap: calc(var(--preview-width, 1920) * 22px / 1920);
  transform: translateX(-50%);
  z-index: 8;
}

.preview-choices button {
  position: relative;
  min-height: calc(var(--preview-width, 1920) * 95px / 1920);
  padding: calc(var(--preview-width, 1920) * 18px / 1920) calc(var(--preview-width, 1920) * 72px / 1920);
  border: 0;
  border-radius: 0;
  background: #e9f6ff;
  box-shadow: 0 calc(var(--preview-width, 1920) * 10px / 1920) calc(var(--preview-width, 1920) * 24px / 1920) rgba(0, 32, 76, 0.22);
  color: #000000 !important;
  font-family: "Franklin Gothic Demi", "Franklin Gothic Medium", Gadugi, "Segoe UI", sans-serif !important;
  font-size: calc(var(--preview-width, 1920) * 37px / 1920);
  font-weight: 700;
  letter-spacing: 0.03em;
  text-align: center;
  text-shadow: none;
  cursor: pointer;
  transform-origin: center;
  transition: filter 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease;
  overflow: hidden;
}

.preview-choices button::before,
.preview-choices button::after {
  display: none;
}

.preview-choices button::before {
  background:
    linear-gradient(120deg, rgba(22, 74, 124, 0.22), transparent 18% 82%, rgba(22, 74, 124, 0.24)),
    repeating-linear-gradient(120deg, rgba(110, 166, 222, 0.24) 0 74px, rgba(255, 255, 255, 0.18) 74px 150px, rgba(91, 144, 199, 0.18) 150px 232px);
  opacity: 0.9;
  mix-blend-mode: multiply;
}

.preview-choices button::after {
  inset: calc(var(--preview-width, 1920) * 6px / 1920) calc(var(--preview-width, 1920) * 12px / 1920);
  border-top: calc(var(--preview-width, 1920) * 2px / 1920) solid rgba(255, 255, 255, 0.92);
  border-bottom: calc(var(--preview-width, 1920) * 2px / 1920) solid rgba(123, 191, 246, 0.58);
  clip-path: polygon(5.2% 0, 94.8% 0, 100% 50%, 94.8% 100%, 5.2% 100%, 0 50%);
}

.preview-choices button:hover:not(:disabled) {
  filter: brightness(1.08) saturate(1.08);
  transform: scale(1.018);
  box-shadow: 0 calc(var(--preview-width, 1920) * 12px / 1920) calc(var(--preview-width, 1920) * 30px / 1920) rgba(0, 83, 160, 0.28);
}

.preview-choices button:disabled {
  cursor: default;
}

.preview-choice-selected {
  animation: preview-choice-press 320ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.preview-status {
  position: absolute;
  left: 50%;
  top: 48px;
  transform: translateX(-50%);
  padding: 12px 18px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.52);
  color: #ffffff;
  font-size: 22px;
}

.preview-input-wait {
  position: absolute;
  left: 50%;
  bottom: 12%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 14px 26px;
  border: 1px solid var(--vn-border);
  border-radius: 16px;
  background: rgba(10, 12, 18, 0.72);
  backdrop-filter: blur(6px);
  color: #f8fafc;
  z-index: 90;
  pointer-events: none;
}

.preview-input-wait-prompt {
  font-size: 24px;
  line-height: 1.4;
}

.preview-input-wait-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  color: rgba(226, 232, 240, 0.72);
  animation: preview-input-hint-pulse 1.6s ease-in-out infinite;
}

@keyframes preview-input-hint-pulse {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}

.preview-fade-screen-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 100;
  opacity: 0;
}

.preview-fade-screen-overlay.active {
  transition: opacity var(--fade-duration, 500ms) ease;
}

.preview-camera-shake {
  animation: camera-shake 0.08s infinite;
}

@keyframes camera-shake {
  0% { transform: translate(var(--shake-intensity, 8px), calc(-1 * var(--shake-intensity, 8px))); }
  25% { transform: translate(calc(-1 * var(--shake-intensity, 8px)), var(--shake-intensity, 8px)); }
  50% { transform: translate(var(--shake-intensity, 8px), var(--shake-intensity, 8px)); }
  75% { transform: translate(calc(-1 * var(--shake-intensity, 8px)), calc(-1 * var(--shake-intensity, 8px))); }
  100% { transform: translate(var(--shake-intensity, 8px), calc(-1 * var(--shake-intensity, 8px))); }
}

.preview-popup-fade-enter-active,
.preview-popup-fade-leave-active {
  transition: opacity 0.16s ease;
}

.preview-popup-fade-enter-from,
.preview-popup-fade-leave-to {
  opacity: 0;
}

@keyframes preview-character-in {
  from {
    opacity: 0;
    translate: 0 18px;
  }
  to {
    opacity: 1;
    translate: 0 0;
  }
}

@keyframes preview-small-rectangle-float {
  0%, 100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-10px);
  }
}

@keyframes preview-choice-press {
  0% {
    transform: scale(1);
    filter: brightness(1) saturate(1);
  }
  44% {
    transform: scale(0.94);
    filter: brightness(1.16) saturate(1.16);
  }
  100% {
    transform: scale(1.04);
    filter: brightness(1.1) saturate(1.08);
  }
}
</style>
