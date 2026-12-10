<template>
  <div ref="previewHost" class="player-interface-preview" inert>
    <Teleport v-if="mountPoint" :to="mountPoint">
      <PlayerApp
        preview
        :design="design"
        :run-script="runScript"
        @script-error="emit('script-error', $event)"
        @css-rejected="emit('css-rejected', $event)"
        @presentation-updated="emit('presentation-updated')"
      />
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref, shallowRef, watch } from 'vue'
import PlayerApp from '../../../Visunovia.Player/src/App.vue'
import playerCss from '../../../Visunovia.Player/src/style.css?inline'
import { game } from '../../../Visunovia.Player/src/state/gameState'
import {
  isPlayerInterfaceElement,
  type PlayerInterfaceDocument,
  type PlayerInterfaceElement,
  type PlayerInterfaceScreen,
} from '../../../Visunovia.Shared/playerInterface'

const props = defineProps<{
  design: PlayerInterfaceDocument
  screen: PlayerInterfaceScreen
  element?: PlayerInterfaceElement
  runScript?: boolean
}>()
const emit = defineEmits<{
  'script-error': [message: string]
  'css-rejected': [count: number]
  'presentation-updated': []
}>()
const previewHost = ref<HTMLElement | null>(null)
const mountPoint = shallowRef<HTMLElement | null>(null)

onMounted(() => {
  if (!previewHost.value) return
  // Player's default stylesheet belongs to this preview and must not restyle the editor.
  const shadow = previewHost.value.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = playerCss
    .replace(':root', ':host')
    .replace(/([\d.]+)vw\b/g, '$1cqw')
    .replace(/([\d.]+)vh\b/g, '$1cqh') + `
    .surface { position: absolute; inset: 0; overflow: hidden; container-type: size;
      background: var(--vn-stage-background); color: var(--vn-text); font-family: var(--vn-font); }
    .surface .vn-root { position: absolute; }
    .surface .vn-background { background: linear-gradient(145deg, #1b293b, #162133 54%, #2d2744); }
  `
  const surface = document.createElement('div')
  surface.className = 'surface'
  shadow.append(style, surface)
  mountPoint.value = surface
})

const sampleDialogue = '这一刻，她终于听见了海浪声。'
const sampleChoices = [
  { index: 0, text: '沿着海岸继续往前', available: true },
  { index: 1, text: '回到灯塔', available: true },
]
const choiceElements = ['choices', 'choice-button', 'choice-timer']
const sampleGallery = [
  { id: 'coast', title: '海岸', image: '', unlockKey: 'gallery.coast' },
  { id: 'lighthouse', title: '灯塔', image: '', unlockKey: 'gallery.lighthouse' },
]

watch(() => [props.screen, props.element] as const, ([screen, element]) => {
  const hasOverlay = screen !== 'title' && screen !== 'stage' && screen !== 'end'
  const previewChoices = screen === 'stage' && !!element && choiceElements.includes(element)
  game.manifest = {
    title: '海岸来信', version: '1.0', formatVersion: 1, packageId: 'interface-preview',
    versionCode: '1', companyName: 'Visunovia', rating: { system: '', value: '' },
    entryScene: null, scenes: [], theme: { css: '', js: '', html: '' }, assemblies: [], gallery: sampleGallery,
  }
  game.screen = hasOverlay ? 'stage' : screen
  game.overlay = hasOverlay ? screen : ''
  game.dialogue = { speaker: '林澄', text: sampleDialogue, typedCount: 0, visible: true, typing: false }
  game.choices = previewChoices ? sampleChoices : []
  game.choiceCountdown = previewChoices ? 8 : 0
  game.inputPrompt = screen === 'stage' && element === 'input-prompt' ? '按下按钮继续' : ''
  game.historyView = [
    { speaker: '林澄', text: '你还记得来时的那条路吗？' },
    { speaker: '林澄', text: sampleDialogue },
  ]
  game.languages = ['zh-CN', 'en-US', 'ja-JP', 'zh-TW']
}, { immediate: true })

function getElement(id: PlayerInterfaceElement): HTMLElement | null {
  if (!isPlayerInterfaceElement(id)) return null
  return mountPoint.value?.querySelector<HTMLElement>(`[data-vn-element="${id}"]`) ?? null
}

defineExpose({ getElement })
</script>

<style scoped>
.player-interface-preview {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  isolation: isolate;
  contain: strict;
}
</style>
