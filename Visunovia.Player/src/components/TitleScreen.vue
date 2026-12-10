<template>
  <section
    class="vn-title"
    :class="{ 'vn-custom-title': layout }"
    :data-align="layout?.title.align"
    :data-position="layout?.title.position"
    :style="paletteStyle"
    data-testid="title-screen"
  >
    <div class="vn-title-background" data-vn-element="title-background" :style="backgroundStyle" />
    <div class="vn-title-body">
      <div class="vn-title-info">
        <h1 class="vn-title-name" data-vn-element="title-name" data-testid="game-title">{{ title }}</h1>
        <p class="vn-title-meta" data-vn-element="title-version">{{ layout?.title.subtitle || versionText }}</p>
      </div>
      <nav class="vn-title-menu" data-vn-element="title-menu">
        <button
          v-for="action in visibleActions"
          :key="action"
          type="button"
          class="vn-menu-button"
          :data-vn-element="`title-${action}`"
          :data-testid="action === 'start' ? 'start-button' : `title-${action}`"
          @click="actions[action].run"
        >{{ layout?.buttons[action].label || playerText(actions[action].label) }}</button>
      </nav>
    </div>
    <div v-if="showAbout" class="vn-about">
      <p>{{ companyText }}</p>
      <p>Visunovia Player · {{ playerText('formatVersion', { version: manifestVersion }) }}</p>
      <button class="vn-button" @click="showAbout = false">{{ playerText('close') }}</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { normalizePlayerUiLayout, PLAYER_TITLE_ACTIONS, type PlayerTitleAction } from '../runtime/playerLayout'
import { game } from '../state/gameState'
import { playerText } from '../state/localization'
import { gameClient } from '../runtime/gameSession'
import { assetUrl } from '../core/assets'

const props = defineProps<{ useLegacyLayout: boolean }>()
const showAbout = ref(false)
const layout = computed(() => props.useLegacyLayout ? normalizePlayerUiLayout(game.manifest?.theme?.layout) : null)
const actions = {
  start: { label: 'start', run: () => gameClient.startGame() },
  load: { label: 'loadProgress', run: () => gameClient.openOverlay('load') },
  settings: { label: 'settings', run: () => gameClient.openOverlay('prefs') },
  gallery: { label: 'gallery', run: () => gameClient.openOverlay('gallery') },
  about: { label: 'about', run: () => { showAbout.value = !showAbout.value } },
  quit: { label: 'quit', run: () => gameClient.quitApp() },
} as const satisfies Record<PlayerTitleAction, { label: Parameters<typeof playerText>[0]; run: () => unknown }>
const visibleActions = computed(() => PLAYER_TITLE_ACTIONS.filter(action =>
  (action !== 'gallery' || Boolean(game.manifest?.gallery?.length)) && layout.value?.buttons[action].visible !== false,
))
const paletteStyle = computed(() => {
  const palette = layout.value?.palette
  if (!palette) return
  return {
    '--vn-custom-title-bg': palette.background,
    '--vn-custom-title-text': palette.text,
    '--vn-custom-title-accent': palette.accent,
  }
})

const title = computed(() => layout.value?.title.heading || game.manifest?.title || 'Visunovia')
const versionText = computed(() => game.manifest ? `v${game.manifest.version}` : '')
const companyText = computed(() => game.manifest?.companyName || '')
// ENG-4：模板引用了未定义的 manifestVersion → 「关于」里显示「引擎格式 v」后为空
const manifestVersion = computed(() => game.manifest?.formatVersion ?? '—')

const backgroundStyle = computed(() => {
  if (!game.language) return {}
  const background = gameClient.runtime?.currentBackground
  if (background) return { '--vn-scene-background': `url("${assetUrl(background)}")` }
  return {}
})
</script>

<style scoped>
.vn-custom-title {
  color: var(--vn-custom-title-text);
  --vn-text: var(--vn-custom-title-text);
  --vn-text-dim: color-mix(in srgb, var(--vn-custom-title-text) 78%, var(--vn-custom-title-bg));
  --vn-accent: var(--vn-custom-title-accent);
  --vn-frame-soft: color-mix(in srgb, var(--vn-custom-title-bg) 82%, var(--vn-custom-title-accent));
}
.vn-custom-title .vn-title-background { background: var(--vn-custom-title-bg) center / cover; }
.vn-custom-title .vn-title-body {
  flex-direction: column;
  gap: clamp(12px, 4vh, 40px);
  max-height: 100%;
  overflow: auto;
  padding: 4vh 8vw;
  text-align: center;
}
.vn-custom-title[data-position="top"] { align-items: flex-start; }
.vn-custom-title[data-position="bottom"] { align-items: flex-end; }
.vn-custom-title[data-align="left"] .vn-title-body { align-items: flex-start; text-align: left; }
.vn-custom-title[data-align="right"] .vn-title-body { align-items: flex-end; text-align: right; }
.vn-custom-title .vn-menu-button { border-color: var(--vn-custom-title-accent); }
.vn-custom-title .vn-title-name { overflow-wrap: anywhere; }
</style>
