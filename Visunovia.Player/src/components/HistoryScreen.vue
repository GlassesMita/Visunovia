<template>
  <section class="vn-screen vn-modal vn-history-screen" data-testid="history-screen">
    <h2 data-vn-element="overlay-title">{{ playerText('history') }}</h2>
    <div class="vn-history-list" data-vn-element="history-list">
      <p v-if="game.historyView.length === 0" class="vn-history-empty">{{ playerText('emptyHistory') }}</p>
      <div
        v-for="(entry, index) in game.historyView"
        :key="index"
        class="vn-history-entry"
        :class="{ 'vn-history-narration': !entry.speaker }"
        data-testid="history-entry"
      >
        <div v-if="entry.speaker" class="vn-history-actor">
          <span
            v-if="avatarUrl(entry.speaker)"
            class="vn-history-avatar"
            :style="avatarStyle(entry.speaker)"
            aria-hidden="true"
          ><img :src="avatarUrl(entry.speaker)" alt="" /></span>
          <span class="vn-history-speaker">{{ entry.speaker }}</span>
        </div>
        <!-- N-1：历史里的对白同样是富文本，否则回看会看到一堆裸标记 -->
        <span class="vn-history-text" v-html="renderRichText(entry.text).html" />
        <button
          v-if="entry.voices?.length || game.prefs.selfVoicing"
          class="vn-button vn-history-voice"
          data-testid="replay-voice"
          @click="entry.voices?.length ? gameClient.replayVoice(entry.voices) : gameClient.announceLine(entry.speaker, entry.text)"
        >{{ playerText('replayVoice') }}</button>
      </div>
    </div>
    <button class="vn-button vn-close" data-vn-element="overlay-close" @click="emit('close')">{{ playerText('return') }}</button>
  </section>
</template>

<script setup lang="ts">
import { game } from '../state/gameState'
import { playerText } from '../state/localization'
import { gameClient } from '../runtime/gameSession'
import { assetUrl } from '../core/assets'
import { renderRichText } from '../utils/richText.mjs'

const emit = defineEmits<{ (event: 'close'): void }>()

function avatarUrl(speaker: string): string {
  const path = gameClient.characterAvatar(speaker)
  return path ? assetUrl(path) : ''
}

function avatarStyle(speaker: string) {
  const color = gameClient.characterColor(speaker)
  return color ? { '--vn-history-actor-color': color } : {}
}
</script>
