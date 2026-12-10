<template>
  <section class="vn-screen vn-modal vn-gamemenu" data-testid="gamemenu">
    <h2 data-vn-element="overlay-title">{{ playerText('gameMenu') }}</h2>
    <nav class="vn-title-menu" data-vn-element="game-menu">
      <button class="vn-menu-button" @click="gameClient.openOverlay('history')">{{ playerText('history') }}</button>
      <button v-if="game.manifest?.gallery?.length" class="vn-menu-button" @click="gameClient.openOverlay('gallery')">{{ playerText('gallery') }}</button>
      <button class="vn-menu-button" @click="gameClient.openOverlay('save')">{{ playerText('saveProgress') }}</button>
      <button class="vn-menu-button" @click="gameClient.openOverlay('load')">{{ playerText('loadProgress') }}</button>
      <button class="vn-menu-button" @click="gameClient.openOverlay('prefs')">{{ playerText('settings') }}</button>
      <button class="vn-menu-button" @click="gameClient.returnToTitle()">{{ playerText('returnToTitle') }}</button>
      <button class="vn-menu-button" @click="gameClient.quitApp()">{{ playerText('quit') }}</button>
    </nav>
    <button class="vn-button vn-close" data-vn-element="overlay-close" @click="emit('close')">{{ playerText('returnToGame') }}</button>
  </section>
</template>

<script setup lang="ts">
import { gameClient } from '../runtime/gameSession'
import { game } from '../state/gameState'
import { playerText } from '../state/localization'

const emit = defineEmits<{ (event: 'close'): void }>()
</script>
