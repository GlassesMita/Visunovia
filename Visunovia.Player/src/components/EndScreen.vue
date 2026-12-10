<template>
  <section class="vn-screen" :class="{ 'vn-custom-ending': layout }" :style="paletteStyle" data-testid="end-screen">
    <h1 data-vn-element="end-heading">{{ layout?.ending.heading || playerText('end') }}</h1>
    <p class="vn-end-title" data-vn-element="end-title">{{ game.manifest?.title }}</p>
    <div class="vn-end-actions" data-vn-element="end-actions">
      <button class="vn-menu-button" data-testid="end-to-title" @click="gameClient.returnToTitle()">{{ layout?.ending.returnLabel || playerText('returnToTitle') }}</button>
      <button v-if="layout?.ending.showQuit !== false" class="vn-menu-button" @click="gameClient.quitApp()">{{ layout?.ending.quitLabel || playerText('quit') }}</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { normalizePlayerUiLayout } from '../runtime/playerLayout'
import { game } from '../state/gameState'
import { playerText } from '../state/localization'
import { gameClient } from '../runtime/gameSession'

const layout = computed(() => normalizePlayerUiLayout(game.manifest?.theme?.layout))
const paletteStyle = computed(() => {
  const palette = layout.value?.palette
  if (!palette) return
  return {
    backgroundColor: palette.background,
    '--vn-text': palette.text,
    '--vn-accent': palette.accent,
    '--vn-frame-soft': `color-mix(in srgb, ${palette.background} 82%, ${palette.accent})`,
  }
})
</script>

<style scoped>
.vn-custom-ending { color: var(--vn-text); }
.vn-custom-ending .vn-menu-button { border-color: var(--vn-accent); }
</style>
