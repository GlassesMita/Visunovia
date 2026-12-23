<template>
  <main class="player-interface-editor">
    <header class="editor-toolbar">
      <div class="editor-title">
        <h1>{{ tr('Player 界面编辑器', 'Player Interface Editor') }}</h1>
        <span v-if="projectName" class="project-name" :title="projectName">{{ projectName }}</span>
      </div>
      <div class="toolbar-actions">
        <button type="button" :disabled="!canUndo" @click="undo">{{ tr('撤销', 'Undo') }}</button>
        <button type="button" :disabled="!canRedo" @click="redo">{{ tr('重做', 'Redo') }}</button>
        <button type="button" class="save-button" :disabled="!loaded || saving || !dirty || !!drag || !!oversizedSource" @click="save">
          {{ saving ? tr('正在保存…', 'Saving…') : tr('保存到项目', 'Save to project') }}
        </button>
      </div>
    </header>

    <div v-if="!loaded" class="empty-workspace">
      <p>{{ error || tr('正在读取项目界面…', 'Loading the project interface…') }}</p>
      <button v-if="error" type="button" @click="load">{{ tr('重试', 'Retry') }}</button>
    </div>

    <div v-else class="editor-workspace">
      <aside class="layer-panel" :aria-label="tr('界面结构', 'Interface structure')">
        <div class="panel-block">
          <h2>{{ tr('画面', 'Screens') }}</h2>
          <nav class="screen-list" :aria-label="tr('预览画面', 'Preview screens')">
            <button v-for="item in screens" :key="item.id" type="button" :aria-pressed="item.id === screen" @click="setScreen(item.id)">
              {{ tr(item.zh, item.en) }}
            </button>
          </nav>
        </div>
        <div class="panel-block layers-block">
          <h2>{{ tr('元素', 'Elements') }}</h2>
          <nav class="element-list" :aria-label="tr('可编辑元素', 'Editable elements')">
            <button v-for="item in screenElements" :key="item.id" type="button" :aria-pressed="selected === item.id" @click="selected = item.id">
              <span class="element-label">{{ item.label }}</span>
              <svg v-if="documentModel.elements[item.id]?.hidden" aria-hidden="true" viewBox="0 0 16 16" fill="none" width="15" height="15" stroke="currentColor" stroke-width="1.3">
                <path d="M2 2l12 12M6 4.3a7 7 0 0 1 8.5 3.7 8.4 8.4 0 0 1-2 2.3M4 5.3A9 9 0 0 0 1.5 8a7.6 7.6 0 0 0 8.7 3.8" />
              </svg>
            </button>
          </nav>
        </div>
      </aside>

      <section class="center-workspace" :aria-label="tr('Player 画布', 'Player canvas')">
        <div class="canvas-toolbar">
          <div class="mode-tabs" role="group" :aria-label="tr('编辑模式', 'Editing mode')">
            <button v-for="item in modes" :key="item.id" type="button" :aria-pressed="mode === item.id" @click="mode = item.id">
              {{ tr(item.zh, item.en) }}
            </button>
          </div>
          <div class="preview-actions">
            <label v-if="mode === 'visual'" class="resolution-field">
              <span class="sr-only">{{ tr('画布比例', 'Canvas aspect ratio') }}</span>
              <select v-model="aspectRatio">
                <option value="16/9">16:9</option>
                <option value="4/3">4:3</option>
                <option value="9/16">9:16</option>
              </select>
            </label>
            <button type="button" :disabled="!documentModel.script.trim() || documentModel.script.length > PLAYER_INTERFACE_SOURCE_LIMIT" @click="togglePreviewScript">
              {{ previewScripts ? tr('停止预览脚本', 'Stop preview script') : tr('运行预览脚本', 'Run preview script') }}
            </button>
          </div>
        </div>

        <div v-show="mode === 'visual'" ref="canvasArea" class="canvas-area">
          <div ref="canvas" class="canvas-frame" :style="canvasSize">
            <div class="canvas-render" inert aria-hidden="true">
              <PlayerInterfacePreview ref="preview" :design="documentModel" :screen="screen" :element="selected ?? undefined" :run-script="previewScripts" @script-error="setScriptError" @css-rejected="cssRejected = $event" @presentation-updated="requestMeasurement" />
            </div>
            <div class="canvas-interaction" @pointerdown="selectAtPointer" @pointermove="moveSelection" @pointerup="finishDrag" @pointercancel="cancelDrag" @lostpointercapture="cancelDrag">
              <div v-if="selectionStyle" class="selection-outline" :style="selectionStyle">
                <span v-if="selectedElement" class="selection-label">{{ selectedElement.label }}</span>
                <button type="button" class="resize-handle" :aria-label="tr('调整元素大小', 'Resize element')" @pointerdown.stop="startResize" @keydown="resizeWithKey"></button>
              </div>
            </div>
          </div>
        </div>

        <section v-if="mode === 'css' || mode === 'js'" class="source-workspace">
          <div v-if="mode === 'css'" class="source-hint">
            <p>{{ tr('用选择器定位 Player 界面元素，可设置布局、伪类和动画。预览会标出被隔离规则过滤的内容。', 'Target Player elements with selectors to customize layout, pseudo-classes and animations. The preview reports rules blocked by the isolation policy.') }}</p>
            <button v-if="selectedElement" type="button" @click="insertSelector">{{ tr('插入选中元素选择器', 'Insert selected selector') }}</button>
          </div>
          <div v-else class="source-hint">
            <p>
              {{ tr('用 state.screen 读取当前画面，通过 visunoviaUI 设置界面样式。', 'Read the current screen with state.screen and set presentation styles through visunoviaUI.') }}
              {{ tr('在 CSS 中用选择器匹配 moonlit 类名', 'Target the moonlit class in CSS with') }}
              <code>:scope.vn-design-moonlit</code>
            </p>
            <button type="button" @click="insertScriptExample">{{ tr('插入示例', 'Insert example') }}</button>
          </div>
          <ThemeSourceEditor v-if="mode === 'css'" :model-value="documentModel.css" language="css" label="Player CSS" @update:model-value="updateSource('css', $event)" />
          <ThemeSourceEditor v-else :model-value="documentModel.script" language="javascript" label="Player JavaScript" @update:model-value="updateSource('script', $event)" />
        </section>
      </section>

      <aside class="inspector-panel" :aria-label="tr('属性检查器', 'Properties inspector')">
        <div class="panel-block inspector-heading">
          <h2>{{ tr('属性', 'Properties') }}</h2>
          <template v-if="selectedElement">
            <strong>{{ selectedElement.label }}</strong>
            <code>{{ selectedElement.selector }}</code>
          </template>
        </div>
        <template v-if="selectedElement">
          <fieldset class="panel-block" :disabled="!!drag">
            <legend>{{ tr('位置和尺寸', 'Position and size') }}</legend>
            <div class="number-grid">
              <label v-for="field in availableGeometryFields" :key="field.key" class="number-field">
                <span>{{ tr(field.zh, field.en) }}</span>
                <span class="number-input">
                  <input :value="selectedStyle[field.key] ?? ''" type="number" :min="field.min" :max="field.max" :step="field.step" :placeholder="field.fallback" @change="updateNumber(field.key, $event)">
                  <span class="unit" aria-hidden="true">{{ field.unit }}</span>
                </span>
              </label>
            </div>
            <p v-if="selected === 'choice-button'" class="field-hint">{{ tr('尺寸应用到所有选项按钮。要移动按钮，请调整选项层。', 'Sizing applies to all choice buttons. Move the choices group to reposition them.') }}</p>
            <p v-else class="field-hint">{{ tr('拖动元素可移动，拖动右下角可缩放。百分比相对于定位容器，留空使用默认布局。', 'Drag to move, or drag the corner to resize. Percentages are relative to the positioning container. Blank fields use the default layout.') }}</p>
          </fieldset>

          <fieldset class="panel-block" :disabled="!!drag">
            <legend>{{ tr('外观', 'Appearance') }}</legend>
            <label class="check-field">
              <input :checked="!selectedStyle.hidden" type="checkbox" @change="updateVisibility">
              {{ tr('显示元素', 'Show element') }}
            </label>
            <div v-for="field in colorFields" :key="field.key" class="color-field">
              <label :for="`player-interface-${field.key}`">{{ tr(field.zh, field.en) }}</label>
              <input :id="`player-interface-${field.key}`" :value="colorInputValue(selectedStyle[field.key], field.fallback)" type="color" @change="updateColor(field.key, $event)">
              <button v-if="selectedStyle[field.key]" type="button" @click="patchSelected({ [field.key]: undefined })">{{ tr('默认', 'Default') }}</button>
            </div>
            <div class="number-grid">
              <label v-for="field in appearanceFields" :key="field.key" class="number-field">
                <span>{{ tr(field.zh, field.en) }}</span>
                <span class="number-input">
                  <input :value="selectedStyle[field.key] ?? ''" type="number" :min="field.min" :max="field.max" :step="field.step" :placeholder="field.fallback" @change="updateNumber(field.key, $event)">
                  <span class="unit" aria-hidden="true">{{ field.unit }}</span>
                </span>
              </label>
            </div>
          </fieldset>
        </template>
        <p v-else class="inspector-empty">{{ tr('从画布或元素列表中选择要编辑的元素。', 'Select an element on the canvas or in the list.') }}</p>
        <div class="panel-block reset-actions">
          <button v-if="selectedElement" type="button" :disabled="!hasSelectedStyle || !!drag" @click="resetElement">{{ tr('重置所选元素', 'Reset selected element') }}</button>
          <button type="button" :disabled="isDefault || !!drag" @click="resetDocument">{{ tr('恢复默认界面', 'Restore default interface') }}</button>
        </div>
      </aside>
    </div>

    <footer class="editor-status">
      <span v-if="oversizedSource" role="alert" class="status-error">{{ oversizedSource }} {{ tr('超出字符上限', 'exceeds the character limit') }} ({{ PLAYER_INTERFACE_SOURCE_LIMIT.toLocaleString() }})</span>
      <span v-else-if="error && loaded" role="alert" class="status-error">{{ error }}</span>
      <span v-else-if="scriptError" role="alert" class="status-error">{{ scriptError }}</span>
      <span v-else role="status">{{ statusText }}</span>
      <span v-if="cssRejected" class="status-warning">{{ tr('已过滤的 CSS 规则或声明', 'CSS rules or declarations filtered') }} ({{ cssRejected }})</span>
    </footer>
  </main>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { matchesShortcut } from '@/utils/editorShortcuts'
import { getCurrentProject, getProjectPlayerInterface, saveProjectPlayerInterface } from '@/api/projectApi'
import { useLocalization } from '@/composables/useLocalization'
import PlayerInterfacePreview from '@/components/PlayerInterfacePreview.vue'
import {
  PLAYER_INTERFACE_SOURCE_LIMIT,
  emptyPlayerInterface,
  playerInterfaceElements,
  type PlayerInterfaceDocument,
  type PlayerInterfaceElement,
  type PlayerInterfaceElementStyle,
  type PlayerInterfaceScreen,
} from '../../../Visunovia.Shared/playerInterface'

const ThemeSourceEditor = defineAsyncComponent(() => import('@/components/ThemeSourceEditor.vue'))
const { t, currentLanguage } = useLocalization()

function tr(zh: string, en: string) {
  return t(zh, currentLanguage.value.startsWith('zh') ? zh : en)
}

const screens = [
  { id: 'title', zh: '主菜单', en: 'Main menu' },
  { id: 'stage', zh: '剧情舞台', en: 'Story stage' },
  { id: 'save', zh: '存档', en: 'Save' },
  { id: 'load', zh: '读档', en: 'Load' },
  { id: 'history', zh: '对话历史', en: 'History' },
  { id: 'prefs', zh: '设置', en: 'Settings' },
  { id: 'gamemenu', zh: '游戏菜单', en: 'Game menu' },
  { id: 'gallery', zh: '鉴赏模式', en: 'Gallery' },
  { id: 'end', zh: '结束画面', en: 'End screen' },
] as const
const modes = [
  { id: 'visual', zh: '可视化', en: 'Visual' },
  { id: 'css', zh: 'CSS', en: 'CSS' },
  { id: 'js', zh: 'JavaScript', en: 'JavaScript' },
] as const

const geometryFields = [
  { key: 'x', zh: '横坐标', en: 'X position', unit: '%', min: -100, max: 200, step: 0.1, fallback: '—' },
  { key: 'y', zh: '纵坐标', en: 'Y position', unit: '%', min: -100, max: 200, step: 0.1, fallback: '—' },
  { key: 'width', zh: '宽度', en: 'Width', unit: '%', min: 0, max: 200, step: 0.1, fallback: '—' },
  { key: 'height', zh: '高度', en: 'Height', unit: '%', min: 0, max: 200, step: 0.1, fallback: '—' },
] as const
const appearanceFields = [
  { key: 'fontSize', zh: '字号', en: 'Font size', unit: 'px', min: 1, max: 200, step: 1, fallback: '—' },
  { key: 'borderRadius', zh: '圆角', en: 'Corners', unit: 'px', min: 0, max: 200, step: 1, fallback: '—' },
  { key: 'opacity', zh: '不透明度', en: 'Opacity', unit: '%', min: 0, max: 100, step: 1, fallback: '100' },
] as const
const colorFields = [
  { key: 'color', zh: '文字颜色', en: 'Text color', fallback: '#ffffff' },
  { key: 'background', zh: '背景颜色', en: 'Background color', fallback: '#242024' },
] as const

type NumberField = typeof geometryFields[number]['key'] | typeof appearanceFields[number]['key']
type ColorField = typeof colorFields[number]['key']
type Source = 'css' | 'script'
type Bounds = { left: number; top: number; width: number; height: number }
type Drag = {
  target: HTMLElement
  pointerId: number
  id: PlayerInterfaceElement
  operation: 'move' | 'resize'
  startX: number
  startY: number
  initialDocument: PlayerInterfaceDocument
  bounds: Bounds
  reference: Bounds
}

const mode = ref<typeof modes[number]['id']>('visual')
const screen = ref<PlayerInterfaceScreen>('title')
const selected = ref<PlayerInterfaceElement | null>(null)
const aspectRatio = ref('16/9')
const canvasArea = ref<HTMLElement | null>(null)
const canvas = ref<HTMLElement | null>(null)
const preview = ref<InstanceType<typeof PlayerInterfacePreview> | null>(null)
const areaSize = shallowRef({ width: 0, height: 0 })
const selection = shallowRef<Bounds | null>(null)
const drag = shallowRef<Drag | null>(null)
const documentModel = shallowRef<PlayerInterfaceDocument>(emptyPlayerInterface())
const past = shallowRef<PlayerInterfaceDocument[]>([])
const future = shallowRef<PlayerInterfaceDocument[]>([])
const saved = shallowRef<PlayerInterfaceDocument>(documentModel.value)
const loaded = ref(false)
const saving = ref(false)
const error = ref('')
const scriptError = ref('')
const cssRejected = ref(0)
const saveMessage = ref('')
const previewScripts = ref(false)
const projectName = ref('')
let projectPath: string | undefined
let observer: ResizeObserver | undefined
let measureFrame = 0
let sourceEdit: { field: Source; time: number } | undefined

const dirty = computed(() => JSON.stringify(documentModel.value) !== JSON.stringify(saved.value))
const screenElements = computed(() => playerInterfaceElements[screen.value].map(item => ({
  ...item,
  label: tr(item.label, item.id.replace(/(?:^|-)([a-z])/g, (_match, first: string) => ` ${first.toUpperCase()}`).trim()),
  selector: `[data-vn-element="${item.id}"]`,
})))
const selectedElement = computed(() => screenElements.value.find(item => item.id === selected.value))
const selectedStyle = computed(() => selected.value ? documentModel.value.elements[selected.value] ?? {} : {})
const availableGeometryFields = computed(() => selected.value === 'choice-button' ? geometryFields.slice(2) : geometryFields)
const hasSelectedStyle = computed(() => Object.keys(selectedStyle.value).length > 0)
const isDefault = computed(() => !documentModel.value.css && !documentModel.value.script && !Object.keys(documentModel.value.elements).length)
const canUndo = computed(() => !drag.value && past.value.length > 0)
const canRedo = computed(() => !drag.value && future.value.length > 0)
const oversizedSource = computed(() => {
  if (documentModel.value.css.length > PLAYER_INTERFACE_SOURCE_LIMIT) return 'CSS'
  if (documentModel.value.script.length > PLAYER_INTERFACE_SOURCE_LIMIT) return 'JavaScript'
  return ''
})

const canvasSize = computed(() => {
  const [horizontal, vertical] = aspectRatio.value.split('/').map(Number)
  const ratio = horizontal / vertical
  const width = Math.floor(Math.max(0, Math.min(areaSize.value.width, areaSize.value.height * ratio)))
  return { width: `${width}px`, height: `${Math.floor(width / ratio)}px` }
})

const selectionStyle = computed(() => {
  if (!selection.value) return undefined
  const { left, top, width, height } = selection.value
  return { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` }
})

const statusText = computed(() => dirty.value
  ? tr('有未保存的更改', 'Unsaved changes')
  : saveMessage.value || (loaded.value ? tr('界面已与项目同步', 'Interface is synced with the project') : ''))

function setScreen(nextScreen: PlayerInterfaceScreen) {
  screen.value = nextScreen
  selected.value = null
  scriptError.value = ''
}

function measureSelection() {
  measureFrame = 0
  const element = selected.value && preview.value?.getElement(selected.value)
  if (!canvas.value || !element || mode.value !== 'visual') {
    selection.value = null
    return
  }
  const frame = canvas.value.getBoundingClientRect()
  const bounds = element.getBoundingClientRect()
  selection.value = bounds.width > 0 && bounds.height > 0 ? {
    left: bounds.left - frame.left,
    top: bounds.top - frame.top,
    width: bounds.width,
    height: bounds.height,
  } : null
}

function requestMeasurement() {
  if (!measureFrame) measureFrame = requestAnimationFrame(measureSelection)
}

watch(canvasArea, (area, previous) => {
  if (previous) observer?.unobserve(previous)
  if (!area) return
  observer ??= new ResizeObserver(([entry]) => {
    if (entry.contentRect.width > 0) areaSize.value = { width: entry.contentRect.width, height: entry.contentRect.height }
  })
  observer.observe(area)
}, { flush: 'post' })

watch([selected, screen, mode, canvasSize, documentModel, previewScripts], requestMeasurement, { flush: 'post' })

function patchElement(model: PlayerInterfaceDocument, element: PlayerInterfaceElement, patch: PlayerInterfaceElementStyle): PlayerInterfaceDocument {
  const next = { ...model.elements[element], ...patch }
  for (const key of Object.keys(next) as (keyof PlayerInterfaceElementStyle)[]) {
    if (next[key] === undefined) delete next[key]
  }
  const elements = { ...model.elements }
  if (Object.keys(next).length) elements[element] = next
  else delete elements[element]
  return { ...model, elements }
}

function remember(previous: PlayerInterfaceDocument) {
  past.value = [...past.value.slice(-49), previous]
  future.value = []
}

function setDocument(next: PlayerInterfaceDocument, group?: Source) {
  const previous = documentModel.value
  if (JSON.stringify(previous) === JSON.stringify(next)) return
  const timestamp = Date.now()
  if (!group || sourceEdit?.field !== group || timestamp - sourceEdit.time > 750) remember(previous)
  sourceEdit = group ? { field: group, time: timestamp } : undefined
  documentModel.value = next
  error.value = ''
  saveMessage.value = ''
}

function patchSelected(patch: PlayerInterfaceElementStyle) {
  if (selected.value) setDocument(patchElement(documentModel.value, selected.value, patch))
}

function resetElement() {
  if (!selected.value) return
  const elements = { ...documentModel.value.elements }
  delete elements[selected.value]
  setDocument({ ...documentModel.value, elements })
}

function resetDocument() {
  previewScripts.value = false
  scriptError.value = ''
  setDocument(emptyPlayerInterface())
}

function resetSourceSession(next: PlayerInterfaceDocument) {
  if (next.script !== documentModel.value.script) {
    previewScripts.value = false
    scriptError.value = ''
  }
  sourceEdit = undefined
  documentModel.value = next
}

function undo() {
  const previous = past.value[past.value.length - 1]
  if (!canUndo.value || !previous) return
  future.value = [documentModel.value, ...future.value]
  past.value = past.value.slice(0, -1)
  resetSourceSession(previous)
}

function redo() {
  const next = future.value[0]
  if (!canRedo.value || !next) return
  past.value = [...past.value, documentModel.value]
  future.value = future.value.slice(1)
  resetSourceSession(next)
}

function updateVisibility(event: Event) {
  patchSelected({ hidden: (event.target as HTMLInputElement).checked ? undefined : true })
}

function updateNumber(key: NumberField, event: Event) {
  const input = event.target as HTMLInputElement
  const value = input.value === '' ? undefined : boundedNumber(key, input.valueAsNumber)
  if (value !== undefined) input.value = String(value)
  if (key === 'x' || key === 'y') {
    if (value === undefined) {
      patchSelected({ x: undefined, y: undefined })
      return
    }
    const element = selected.value && preview.value?.getElement(selected.value)
    const bounds = element ? element.getBoundingClientRect() : null
    const geometry: PlayerInterfaceElementStyle = element && bounds?.width && bounds.height ? measuredGeometry(bounds, referenceBounds(element)) : {}
    patchSelected({
      x: selectedStyle.value.x ?? geometry.x ?? 0,
      y: selectedStyle.value.y ?? geometry.y ?? 0,
      width: selectedStyle.value.width ?? geometry.width,
      height: selectedStyle.value.height ?? geometry.height,
      [key]: value,
    })
    return
  }
  patchSelected({ [key]: value })
}

function boundedNumber(key: NumberField, value: number) {
  if (!Number.isFinite(value)) return undefined
  const field = [...geometryFields, ...appearanceFields].find(item => item.key === key)!
  const rounded = field.step === 1 ? Math.round(value) : Math.round(value * 10) / 10
  return Math.min(field.max, Math.max(field.min, rounded))
}

function updateColor(key: ColorField, event: Event) {
  patchSelected({ [key]: (event.target as HTMLInputElement).value })
}

function colorInputValue(value: string | undefined, fallback: string) {
  if (!value || !value.startsWith('#')) return fallback
  if (value.length === 4 || value.length === 5) return '#' + Array.from(value.slice(1, 4), char => char.repeat(2)).join('')
  return value.slice(0, 7)
}

function updateSource(key: Source, content: string) {
  if (key === 'script') {
    previewScripts.value = false
    scriptError.value = ''
  }
  setDocument({ ...documentModel.value, [key]: content }, key)
}

function appendSource(key: Source, snippet: string) {
  sourceEdit = undefined
  const previous = documentModel.value[key].trimEnd()
  updateSource(key, `${previous ? `${previous}\n\n` : ''}${snippet}\n`)
}

function insertSelector() {
  if (selectedElement.value) appendSource('css', `${selectedElement.value.selector} {\n  /* … */\n}`)
}

function insertScriptExample() {
  appendSource('script', `if (state.screen === 'stage') {\n  visunoviaUI.setClass('moonlit');\n  visunoviaUI.setStyles('dialogue', { background: '#17243c' });\n}`)
}

function togglePreviewScript() {
  scriptError.value = ''
  previewScripts.value = !previewScripts.value
  if (previewScripts.value) mode.value = 'visual'
}

function setScriptError(message: string) {
  scriptError.value = message
}

function selectAtPointer(event: PointerEvent) {
  if (event.button !== 0) return
  const hit = screenElements.value.flatMap(({ id }) => {
    const element = preview.value?.getElement(id)
    if (!element) return []
    const { left, top, right, bottom, width, height } = element.getBoundingClientRect()
    if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) return []
    return [{ id, element, area: width * height }]
  }).sort((a, b) => a.area - b.area)[0]
  selected.value = hit?.id ?? null
  if (hit && hit.id !== 'choice-button') startDrag(event, hit.id, hit.element, 'move')
}

function referenceBounds(element: HTMLElement): Bounds {
  const box = element.offsetParent?.getBoundingClientRect() ?? canvas.value?.getBoundingClientRect()
  return { left: box?.left ?? 0, top: box?.top ?? 0, width: box?.width || 1, height: box?.height || 1 }
}

function measuredGeometry(bounds: Bounds, reference: Bounds) {
  return {
    x: boundedNumber('x', 100 * (bounds.left - reference.left) / reference.width),
    y: boundedNumber('y', 100 * (bounds.top - reference.top) / reference.height),
    width: boundedNumber('width', 100 * bounds.width / reference.width),
    height: boundedNumber('height', 100 * bounds.height / reference.height),
  }
}

function startDrag(event: PointerEvent, id: PlayerInterfaceElement, element: HTMLElement, operation: Drag['operation']) {
  if (drag.value) return
  const target = event.currentTarget as HTMLElement
  event.preventDefault()
  target.setPointerCapture(event.pointerId)
  drag.value = {
    target,
    id,
    operation,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    initialDocument: documentModel.value,
    bounds: element.getBoundingClientRect(),
    reference: referenceBounds(element),
  }
}

function startResize(event: PointerEvent) {
  if (event.button !== 0 || !selected.value) return
  const element = preview.value?.getElement(selected.value)
  if (element) startDrag(event, selected.value, element, 'resize')
}

function moveSelection(event: PointerEvent) {
  const active = drag.value
  if (!active || event.pointerId !== active.pointerId) return
  const deltaX = event.clientX - active.startX
  const deltaY = event.clientY - active.startY
  if (Math.abs(deltaX) < 2 && Math.abs(deltaY) < 2) {
    documentModel.value = active.initialDocument
    return
  }
  const { bounds, reference } = active
  if (active.operation === 'move') {
    const geometry = measuredGeometry(bounds, reference)
    const current = active.initialDocument.elements[active.id]
    const x = boundedNumber('x', 100 * (bounds.left + deltaX - reference.left) / reference.width)
    const y = boundedNumber('y', 100 * (bounds.top + deltaY - reference.top) / reference.height)
    documentModel.value = patchElement(active.initialDocument, active.id, {
      x, y,
      width: current?.width ?? geometry.width,
      height: current?.height ?? geometry.height,
    })
  } else {
    documentModel.value = patchElement(active.initialDocument, active.id, {
      width: boundedNumber('width', 100 * (bounds.width + deltaX) / reference.width),
      height: boundedNumber('height', 100 * (bounds.height + deltaY) / reference.height),
    })
  }
}

function releaseDrag(active: Drag) {
  drag.value = null
  if (active.target.hasPointerCapture(active.pointerId)) active.target.releasePointerCapture(active.pointerId)
}

function finishDrag(event: PointerEvent) {
  const active = drag.value
  if (!active || active.pointerId !== event.pointerId) return
  const next = documentModel.value
  releaseDrag(active)
  documentModel.value = active.initialDocument
  setDocument(next)
}

function cancelDrag(event?: PointerEvent) {
  const active = drag.value
  if (!active || (event && active.pointerId !== event.pointerId)) return
  documentModel.value = active.initialDocument
  releaseDrag(active)
}

function resizeWithKey(event: KeyboardEvent) {
  const element = selected.value && preview.value?.getElement(selected.value)
  if (!element) return
  const key = ({ ArrowRight: 'width', ArrowLeft: 'width', ArrowDown: 'height', ArrowUp: 'height' } as const)[event.key as 'ArrowRight' | 'ArrowLeft' | 'ArrowDown' | 'ArrowUp']
  if (!key) return
  event.preventDefault()
  const current = selectedStyle.value[key] ?? element.getBoundingClientRect()[key] / referenceBounds(element)[key] * 100
  const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
  patchSelected({ [key]: boundedNumber(key, current + direction * (event.shiftKey ? 5 : 1)) })
}

async function load() {
  error.value = ''
  try {
    const project = await getCurrentProject()
    if (!project.success || !project.data?.projectPath) {
      error.value = tr('请先在编辑器中打开一个项目。', 'Open a project in the editor first.')
      return
    }
    const value = await getProjectPlayerInterface(project.data.projectPath)
    projectPath = project.data.projectPath
    projectName.value = project.data.projectName
    documentModel.value = value
    saved.value = value
    loaded.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : tr('无法读取项目界面', 'Unable to load the project interface')
  }
}

async function save() {
  if (!loaded.value || !projectPath || saving.value || !dirty.value || drag.value || oversizedSource.value) return
  saving.value = true
  error.value = ''
  sourceEdit = undefined
  const snapshot = documentModel.value
  try {
    await saveProjectPlayerInterface(snapshot, projectPath)
    saved.value = snapshot
    saveMessage.value = tr('界面已保存到项目', 'Interface saved to the project')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : tr('无法保存项目界面', 'Unable to save the project interface')
  } finally {
    saving.value = false
  }
}

function keyboardShortcuts(event: KeyboardEvent) {
  if (matchesShortcut(event, 'Escape') && drag.value) {
    cancelDrag()
    return
  }
  if (matchesShortcut(event, 'Ctrl+S')) {
    event.preventDefault()
    void save()
    return
  }
  const target = event.target
  if (target instanceof HTMLElement && target.closest('input, select, textarea, [contenteditable], .monaco-editor')) return
  const shouldRedo = matchesShortcut(event, 'Ctrl+Y') || matchesShortcut(event, 'Ctrl+Shift+Z')
  if (shouldRedo || matchesShortcut(event, 'Ctrl+Z')) {
    event.preventDefault()
    if (shouldRedo) redo()
    else undo()
  }
}

function preventUnsavedExit(event: BeforeUnloadEvent) {
  if (dirty.value) {
    event.preventDefault()
    event.returnValue = ''
  }
}

onBeforeRouteLeave(() => !dirty.value || window.confirm(tr('离开并丢弃未保存的界面更改？', 'Leave and discard unsaved interface changes?')))

onMounted(() => {
  void load()
  window.addEventListener('keydown', keyboardShortcuts)
  window.addEventListener('beforeunload', preventUnsavedExit)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(measureFrame)
  window.removeEventListener('keydown', keyboardShortcuts)
  window.removeEventListener('beforeunload', preventUnsavedExit)
})
</script>

<style scoped>
.player-interface-editor {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  height: 100vh;
  overflow: auto;
  color: var(--vn-text);
  background: var(--vn-bg);
}

.player-interface-editor button,
.player-interface-editor select,
.player-interface-editor input[type='number'] {
  border: 1px solid var(--vn-border);
  border-radius: 0;
  color: inherit;
  background: var(--vn-control-bg);
  font: inherit;
}

.player-interface-editor button {
  padding: 6px 10px;
  cursor: pointer;
}

.player-interface-editor button:hover:not(:disabled),
.player-interface-editor button[aria-pressed='true'] {
  color: var(--vn-text);
  background: var(--vn-selection);
  border-color: var(--vn-accent);
}

.player-interface-editor button:disabled {
  cursor: default;
  opacity: 0.52;
}

.player-interface-editor :is(button, input, select):focus-visible {
  outline: 2px solid var(--vn-accent);
  outline-offset: 1px;
}

.editor-toolbar,
.canvas-toolbar,
.editor-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.editor-toolbar {
  padding: 12px 18px;
  background: var(--vn-bg-elevated);
  border-bottom: 1px solid var(--vn-border);
}

.editor-title,
.toolbar-actions,
.mode-tabs,
.preview-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.editor-title {
  min-width: 0;
  gap: 12px;
}

.editor-toolbar h1 {
  margin: 0;
  font-size: 1.13rem;
  white-space: nowrap;
}

.project-name {
  min-width: 0;
  padding-inline-start: 12px;
  border-inline-start: 1px solid var(--vn-border);
  color: var(--vn-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.editor-toolbar .save-button {
  color: var(--md-sys-color-on-primary);
  background: var(--vn-accent);
  border-color: var(--vn-accent);
  white-space: nowrap;
}

.editor-toolbar .save-button:hover:not(:disabled) {
  color: var(--md-sys-color-on-primary);
  background: color-mix(in srgb, var(--vn-accent) 88%, var(--vn-bg));
}

.editor-workspace {
  display: grid;
  grid-template-columns: minmax(132px, 180px) minmax(0, 1fr) minmax(218px, 258px);
  min-height: 0;
}

.layer-panel,
.inspector-panel {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  background: var(--vn-bg-elevated);
}

.layer-panel {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  overflow: hidden;
  border-right: 1px solid var(--vn-border);
}

.layers-block {
  min-height: 0;
  overflow: auto;
}

.inspector-panel { border-left: 1px solid var(--vn-border); }

.panel-block {
  min-width: 0;
  margin: 0;
  padding: 14px;
  border: 0;
  border-bottom: 1px solid var(--vn-border);
}

.panel-block h2,
.panel-block legend {
  margin: 0 0 9px;
  padding: 0;
  color: var(--vn-text-muted);
  font-size: 0.79rem;
  font-weight: 650;
}

fieldset.panel-block {
  padding-block-start: 6px;
}

.panel-block legend {
  position: relative;
  top: 8px;
}

.screen-list,
.element-list,
.reset-actions {
  display: grid;
  gap: 4px;
}

.screen-list button,
.element-list button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  min-height: 30px;
  text-align: start;
  border-color: transparent;
  background: transparent;
}

.element-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.element-list svg {
  flex: none;
  color: var(--vn-text-muted);
}

.center-workspace {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
}

.canvas-toolbar {
  min-height: 44px;
  padding: 6px 10px;
  background: var(--vn-bg-elevated);
  border-bottom: 1px solid var(--vn-border);
  flex-wrap: wrap;
}

.canvas-toolbar .mode-tabs button {
  border-color: transparent;
  background: transparent;
}

.canvas-toolbar .mode-tabs button[aria-pressed='true'] {
  background: var(--vn-selection);
  border-color: var(--vn-accent);
}

.canvas-toolbar select {
  box-sizing: border-box;
  max-width: 100%;
  padding: 6px;
  appearance: auto;
}

.canvas-area {
  display: grid;
  min-width: 0;
  min-height: 0;
  place-items: center;
  padding: clamp(8px, 2vw, 28px);
  overflow: hidden;
  background-color: var(--vn-canvas-bg);
  background-image: radial-gradient(var(--vn-canvas-grid) 1px, transparent 1px);
  background-size: 16px 16px;
}

.canvas-frame {
  position: relative;
  outline: 1px solid var(--vn-border-strong);
  background: #141419;
  box-shadow: var(--vn-shadow-2);
}

.canvas-render,
.canvas-interaction {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.canvas-interaction {
  isolation: isolate;
  touch-action: none;
  cursor: crosshair;
  user-select: none;
}

.selection-outline {
  position: absolute;
  outline: 1px solid #85c8ff;
  box-shadow: 0 0 0 1px #161d24;
  pointer-events: none;
}

.selection-label {
  position: absolute;
  inset: 0 auto auto 0;
  max-width: 100%;
  padding: 2px 5px;
  overflow: hidden;
  color: #0d2237;
  background: #85c8ff;
  font-size: 11px;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.selection-outline .resize-handle {
  position: absolute;
  inset: auto 0 0 auto;
  width: 13px;
  height: 13px;
  padding: 0;
  border: 1px solid #0d2237;
  border-radius: 0;
  background: #85c8ff;
  cursor: nwse-resize;
  pointer-events: auto;
}

.source-workspace {
  display: grid;
  grid-template-rows: auto minmax(160px, 1fr);
  gap: 10px;
  min-height: 0;
  padding: 10px;
  overflow: auto;
}

.source-hint {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.source-hint p {
  flex: 1 1 230px;
  margin: 0;
  color: var(--vn-text-muted);
}

.source-workspace :deep(.theme-source-editor) {
  height: 100%;
  min-height: 0;
  border-color: var(--vn-border);
}

.inspector-heading :is(strong, code) {
  display: block;
  margin-top: 4px;
}

.inspector-heading code {
  color: var(--vn-text-muted);
  font-size: 0.74rem;
  overflow-wrap: anywhere;
}

.number-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.number-field {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.number-input {
  position: relative;
}

.number-input input {
  box-sizing: border-box;
  width: 100%;
  height: 29px;
  padding: 4px 26px 4px 8px;
  appearance: textfield;
}

.number-input input::-webkit-inner-spin-button {
  appearance: none;
}

.number-input .unit {
  position: absolute;
  right: 8px;
  top: 50%;
  translate: 0 -50%;
  color: var(--vn-text-muted);
  pointer-events: none;
}

.color-field,
.check-field {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  margin-bottom: 8px;
}

.color-field label {
  flex: 1;
}

.check-field input[type='checkbox'] {
  appearance: auto;
  accent-color: var(--vn-accent);
  background-image: none;
}

.color-field input[type='color'] {
  width: 31px;
  padding: 1px 3px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  background: var(--vn-control-bg);
  cursor: pointer;
}

.color-field button {
  padding: 3px 6px;
  font-size: 0.76rem;
}

.field-hint,
.inspector-empty {
  margin: 10px 0 0;
  color: var(--vn-text-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}

.inspector-empty { padding: 0 14px 10px; }

.empty-workspace {
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 10px;
  padding: 18px;
  text-align: center;
  color: var(--vn-text-muted);
}

.editor-status {
  min-height: 28px;
  padding: 4px 14px;
  border-top: 1px solid var(--vn-border);
  background: var(--vn-bg-elevated);
  color: var(--vn-text-muted);
  overflow-wrap: anywhere;
  font-size: 0.78rem;
}

.status-error { color: var(--vn-danger); }
.status-warning { color: var(--vn-warning); }

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@media (max-width: 790px) {
  .player-interface-editor { grid-template-rows: auto minmax(min-content, 1fr) auto; }
  .editor-workspace { grid-template-columns: minmax(0, 1fr) minmax(190px, 225px); }
  .layer-panel {
    display: block;
    grid-column: 1 / -1;
    border-right: 0;
    border-bottom: 1px solid var(--vn-border);
  }
  .layer-panel .panel-block { padding: 8px 10px; }
  .screen-list, .element-list { display: flex; flex-wrap: wrap; }
  .center-workspace { min-height: 440px; }
}

@media (max-width: 590px) {
  .editor-toolbar { flex-wrap: wrap; }
  .editor-workspace { display: block; }
  .inspector-panel {
    border-left: 0;
    border-top: 1px solid var(--vn-border);
  }
}
</style>
