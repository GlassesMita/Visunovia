<template>
  <main ref="interfaceRoot" class="vn-root" data-vn-player-interface :data-vn-screen="game.overlay || game.screen"
    :class="[themeClass, customInterfaceClass, { 'vn-ui-hidden': game.uiHidden && game.screen === 'stage' }]" @focusin="onFocus">
    <component :is="'style'" v-if="layoutCss">{{ layoutCss }}</component>
    <template v-if="legacyMarkup">
      <LegacyThemeView :markup="legacyMarkup" @action="onLegacyAction" />
      <button v-if="!legacyHasStart" class="vn-menu-button vn-legacy-start" @click="onLegacyAction('startGame')">
        {{ playerText('start') }}
      </button>
    </template>

    <template v-else>
      <section v-if="game.screen === 'boot'" class="vn-boot" data-testid="boot-screen">
        <template v-if="game.bootError">
          <h1>{{ playerText('bootFailed') }}</h1>
          <p class="vn-boot-error">{{ game.bootError }}</p>
          <button class="vn-button" @click="reload">{{ playerText('retry') }}</button>
        </template>
        <template v-else>
          <p class="vn-boot-loading">Visunovia Player</p>
          <p class="vn-boot-sub">{{ playerText('loading') }}</p>
        </template>
      </section>

      <TitleScreen v-else-if="game.screen === 'title'" :use-legacy-layout="!preview && !game.playerInterface" />
      <StageView v-else-if="game.screen === 'stage'" :theme-class="themeClass" />
      <EndScreen v-else-if="game.screen === 'end'" />
    </template>

    <transition name="vn-fade">
      <div v-if="game.fade.active" class="vn-fade-overlay" :style="{ background: game.fade.color, opacity: game.fade.mode === 'out' ? 1 : 0 }" />
    </transition>

    <!-- S-2：读档失败/版本不兼容等一次性提示（旧行为是静默失败，玩家以为按钮坏了） -->
    <transition name="vn-fade">
      <div v-if="game.notice" class="vn-notice" data-testid="player-notice" role="status" @click="gameClient.dismissNotice()">
        {{ game.notice }}
      </div>
    </transition>

    <SaveLoadScreen v-if="game.overlay === 'save' || game.overlay === 'load'" :mode="game.overlay" :preview="preview" @close="gameClient.closeOverlay()" />
    <HistoryScreen v-else-if="game.overlay === 'history'" @close="gameClient.closeOverlay()" />
    <GalleryScreen v-else-if="game.overlay === 'gallery'" :preview="preview" @close="gameClient.closeOverlay()" />
    <PreferencesScreen v-else-if="game.overlay === 'prefs'" @close="gameClient.closeOverlay()" />
    <GameMenu v-else-if="game.overlay === 'gamemenu'" @close="gameClient.closeOverlay()" />
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { game } from './state/gameState'
import { playerText } from './state/localization'
import { themeClass } from './services/theme'
import { gameClient } from './runtime/gameSession'
import TitleScreen from './components/TitleScreen.vue'
import StageView from './components/StageView.vue'
import EndScreen from './components/EndScreen.vue'
import SaveLoadScreen from './components/SaveLoadScreen.vue'
import HistoryScreen from './components/HistoryScreen.vue'
import GalleryScreen from './components/GalleryScreen.vue'
import PreferencesScreen from './components/PreferencesScreen.vue'
import GameMenu from './components/GameMenu.vue'
import LegacyThemeView from './components/LegacyThemeView.vue'
import { assetUrl } from './core/assets'
import { parseLegacyThemeMarkup, type LegacyThemeAction } from './utils/legacyThemeMarkup'
import { playerInterfaceLayoutCss, type PlayerInterfaceDocument } from '../../Visunovia.Shared/playerInterface'
import { createPlayerInterfaceScript, mountPlayerInterfaceStyles } from '../../Visunovia.Shared/playerInterfaceRuntime'

const props = withDefaults(defineProps<{
  preview?: boolean
  design?: PlayerInterfaceDocument
  runScript?: boolean
}>(), { preview: false, runScript: true })
const emit = defineEmits<{
  'script-error': [message: string]
  'css-rejected': [count: number]
  'presentation-updated': []
}>()

const interfaceRoot = ref<HTMLElement | null>(null)
const legacyMarkup = computed(() => !props.preview && game.screen === 'title' && !game.playerInterface && game.customThemeHtml
  ? parseLegacyThemeMarkup(game.customThemeHtml, assetUrl)
  : null)
const legacyHasStart = computed(() => Boolean(
  legacyMarkup.value?.fragment.querySelector('[data-vn-action="startGame"]:not([disabled]):not([hidden])'),
))
const interfaceDesign = computed(() => props.preview ? props.design : game.playerInterface)
const interfaceResult = shallowRef<{ className: string; styles: { id: string; styles: unknown }[] }>()
const customInterfaceClass = computed(() => interfaceResult.value?.className ? `vn-design-${interfaceResult.value.className}` : '')
const layoutCss = computed(() => {
  const base = interfaceDesign.value?.elements
  return base ? playerInterfaceLayoutCss(base, interfaceResult.value?.styles) : ''
})
const publicState = computed(() => ({
  screen: game.screen,
  overlay: game.overlay,
  hasChoices: game.choices.length > 0,
  inputPending: Boolean(game.inputPrompt),
  typing: game.dialogue.typing,
  uiHidden: game.uiHidden,
  auto: game.autoMode,
  skip: game.skipMode,
}))
let activeScript: ReturnType<typeof createPlayerInterfaceScript> | undefined

watch([interfaceRoot, () => interfaceDesign.value?.css], ([root, css], _previous, cleanup) => {
  if (!root || !css) {
    emit('css-rejected', 0)
    return
  }
  const styles = mountPlayerInterfaceStyles(root, css)
  emit('css-rejected', styles.supported ? styles.rejected : 1)
  cleanup(() => styles.dispose())
  emit('presentation-updated')
}, { flush: 'post' })

watch(() => props.runScript ? interfaceDesign.value?.script : '', (code, _previous, cleanup) => {
  interfaceResult.value = undefined
  if (!code?.trim()) return
  activeScript = createPlayerInterfaceScript(code, (update) => {
    interfaceResult.value = update
  }, (message) => {
    interfaceResult.value = undefined
    emit('script-error', String(message))
    if (!props.preview) console.warn('[Visunovia Player] 界面脚本:', message)
  })
  activeScript.update(publicState.value)
  cleanup(() => {
    activeScript?.dispose()
    activeScript = undefined
  })
}, { immediate: true, flush: 'post' })
watch(publicState, state => activeScript?.update(state), { flush: 'post' })
watch([layoutCss, customInterfaceClass], () => emit('presentation-updated'), { flush: 'post' })

let heldSkip = false

function onLegacyAction(action: LegacyThemeAction) {
  switch (action) {
    case 'startGame':
      if (game.screen === 'title' && !game.overlay) void gameClient.startGame()
      break
    case 'returnToTitle':
      gameClient.returnToTitle()
      break
    case 'advance':
      gameClient.advance()
      break
    case 'closeOverlay':
      gameClient.closeOverlay()
      break
    default:
      gameClient.openOverlay(action)
  }
}

function reload() {
  window.location.reload()
}

function onKeyDown(event: KeyboardEvent) {
  if (game.screen === 'stage' && (event.key === 'Escape' || event.key === 'ContextMenu')) {
    event.preventDefault()
    if (game.overlay) gameClient.closeOverlay()
    else gameClient.openOverlay('gamemenu')
    return
  }
  if (game.overlay) {
    if (event.key === 'Escape') gameClient.closeOverlay()
    return
  }
  if (game.screen !== 'stage') return
  if (event.key === 'Control' && !event.repeat) {
    heldSkip = !game.skipMode
    if (heldSkip) gameClient.setSkip(true)
    return
  }
  const target = event.target
  if (target instanceof HTMLElement && target.closest('input, select, textarea, [contenteditable]')) return
  switch (event.key) {
    case 'PageUp':
      // N-2：回退一句
      event.preventDefault()
      void gameClient.rollback()
      break
    case ' ':
    case 'Enter':
      if (target instanceof HTMLElement && target.closest('button, a')) return
      event.preventDefault()
      gameClient.advance()
      break
    case 'z':
    case 'Z':
      event.preventDefault()
      gameClient.advance()
      break
    case 'h':
    case 'H':
      gameClient.toggleUiHidden()
      break
    case 'a':
    case 'A':
      gameClient.toggleAuto()
      break
    case 's':
    case 'S':
      if (!event.repeat) gameClient.toggleSkip()
      break
    case 'v':
    case 'V':
      if (!event.repeat && gameClient.canSelfVoice) {
        gameClient.setPrefs({ selfVoicing: !game.prefs.selfVoicing })
        gameClient.announceLine(game.dialogue.speaker, game.dialogue.text)
      }
      break
    default:
      break
  }
}

function onKeyUp(event: KeyboardEvent) {
  if (event.key === 'Control') stopHeldSkip()
}

function stopHeldSkip() {
  if (heldSkip) gameClient.setSkip(false)
  heldSkip = false
}

function onFocus(event: FocusEvent) {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const control = target.closest('button, a, input, select')
  if (!control) return
  const label = control.getAttribute('aria-label') || control.closest('label')?.textContent || control.textContent
  if (label) gameClient.announce(label.trim())
}

onMounted(async () => {
  if (props.preview) return
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', stopHeldSkip)
  window.addEventListener('beforeunload', flushOnExit)
  await gameClient.boot()
})

onBeforeUnmount(() => {
  if (props.preview) return
  gameClient.disposeLegacyTheme()
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', stopHeldSkip)
  window.removeEventListener('beforeunload', flushOnExit)
})

// N-4：关窗口/刷新前把待写的持久值刷盘
function flushOnExit() {
  void gameClient.flushPersistent()
}
</script>
