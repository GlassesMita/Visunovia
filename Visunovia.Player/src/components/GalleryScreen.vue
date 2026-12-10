<template>
  <section class="vn-screen vn-modal" data-testid="gallery-screen">
    <h2 data-vn-element="overlay-title">{{ playerText('gallery') }}</h2>
    <figure v-if="selected" class="gallery-preview">
      <img :src="assetUrl(selected.image)" :alt="selected.title" />
      <figcaption>{{ selected.title }}</figcaption>
    </figure>
    <div v-else class="gallery-list" data-vn-element="gallery-list">
      <button
        v-for="entry in entries"
        :key="entry.id"
        type="button"
        class="vn-button gallery-card"
        :disabled="!entry.unlocked"
        @click="selected = entry"
      >
        <img v-if="entry.unlocked" :src="assetUrl(entry.image)" alt="" loading="lazy" />
        <span>{{ entry.unlocked ? entry.title : playerText('galleryLocked') }}</span>
      </button>
    </div>
    <button class="vn-button vn-close" data-vn-element="overlay-close" @click="selected ? selected = null : emit('close')">{{ playerText('return') }}</button>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { assetUrl } from '../core/assets'
import type { GalleryEntry } from '../core/api'
import { gameClient } from '../runtime/gameSession'
import { game } from '../state/gameState'
import { playerText } from '../state/localization'

const props = defineProps<{ preview?: boolean }>()
const emit = defineEmits<{ (event: 'close'): void }>()
const selected = ref<GalleryEntry | null>(null)
const entries = computed(() => (game.manifest?.gallery ?? []).map((entry) => ({
  ...entry,
  unlocked: !props.preview && gameClient.isGalleryUnlocked(entry.unlockKey),
})))
</script>
