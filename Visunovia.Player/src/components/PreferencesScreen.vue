<template>
  <section class="vn-screen vn-modal" data-testid="prefs-screen">
    <h2 data-vn-element="overlay-title">{{ playerText('settings') }}</h2>
    <div class="vn-prefs" data-vn-element="prefs-fields">
      <label class="vn-pref">
        <span>{{ playerText('language') }}</span>
        <select :value="game.language" data-testid="player-language" @change="onLanguage">
          <option v-for="code in game.languages" :key="code" :value="code">{{ languageName(code) }}</option>
        </select>
      </label>
      <label class="vn-pref">
        <span>{{ playerText('textSpeed') }}</span>
        <input type="range" min="0" max="61" :value="61 - game.prefs.textSpeed" @input="onTextSpeed">
        <em>{{ game.prefs.textSpeed === 0 ? playerText('instant') : playerText('textSpeedUnit', { speed: game.prefs.textSpeed }) }}</em>
      </label>
      <label class="vn-pref">
        <span>{{ playerText('autoSpeed') }}</span>
        <input type="range" min="400" max="4000" step="100" :value="game.prefs.autoSpeed" @input="onAutoSpeed">
        <em>{{ (game.prefs.autoSpeed / 1000).toFixed(1) }}s</em>
      </label>
      <label class="vn-pref">
        <span>{{ playerText('bgmVolume') }}</span>
        <input type="range" min="0" max="100" :value="Math.round(game.prefs.bgmVolume * 100)" @input="gameClient.setPrefs({ bgmVolume: number($event) / 100 })">
        <em>{{ Math.round(game.prefs.bgmVolume * 100) }}%</em>
      </label>
      <label class="vn-pref">
        <span>{{ playerText('sfxVolume') }}</span>
        <input type="range" min="0" max="100" :value="Math.round(game.prefs.sfxVolume * 100)" @input="gameClient.setPrefs({ sfxVolume: number($event) / 100 })">
        <em>{{ Math.round(game.prefs.sfxVolume * 100) }}%</em>
      </label>
      <label class="vn-pref">
        <span>{{ playerText('voiceVolume') }}</span>
        <input type="range" min="0" max="100" :value="Math.round(game.prefs.voiceVolume * 100)" @input="gameClient.setPrefs({ voiceVolume: number($event) / 100 })">
        <em>{{ Math.round(game.prefs.voiceVolume * 100) }}%</em>
      </label>
      <label class="vn-pref">
        <span>{{ playerText('skipUnread') }}</span>
        <input type="checkbox" :checked="game.prefs.skipUnread" @change="gameClient.setPrefs({ skipUnread: checked($event) })">
      </label>
      <label class="vn-pref">
        <span>{{ playerText('selfVoicing') }}</span>
        <input type="checkbox" :checked="game.prefs.selfVoicing" :disabled="!gameClient.canSelfVoice" @change="setSelfVoicing">
      </label>
      <label class="vn-pref">
        <span>{{ playerText('window') }}</span>
        <span class="vn-pref-actions">
          <button class="vn-button" @click="gameClient.toggleFullscreen()">{{ playerText('fullscreen') }}</button>
        </span>
        <em />
      </label>
    </div>
    <div class="vn-pref-footer" data-vn-element="prefs-footer">
      <button v-if="game.screen === 'stage'" class="vn-menu-button" @click="gameClient.returnToTitle()">{{ playerText('returnToTitle') }}</button>
      <button class="vn-button vn-close" data-vn-element="overlay-close" @click="emit('close')">{{ playerText('return') }}</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { game } from '../state/gameState'
import { languageName, playerText } from '../state/localization'
import { gameClient } from '../runtime/gameSession'

const emit = defineEmits<{ (event: 'close'): void }>()

async function onLanguage(event: Event) {
  const select = event.target as HTMLSelectElement
  await gameClient.setLanguage(select.value)
  select.value = game.language
}

function checked(event: Event) {
  return (event.target as HTMLInputElement).checked
}

function setSelfVoicing(event: Event) {
  gameClient.setPrefs({ selfVoicing: checked(event) })
  gameClient.announce(playerText('selfVoicing'))
}

function number(event: Event) {
  return Number((event.target as HTMLInputElement).value)
}

function onTextSpeed(event: Event) {
  gameClient.setPrefs({ textSpeed: 61 - number(event) })
}

function onAutoSpeed(event: Event) {
  gameClient.setPrefs({ autoSpeed: number(event) })
}
</script>
