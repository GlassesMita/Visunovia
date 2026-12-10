<template>
  <section class="vn-screen vn-modal" data-testid="saveload-screen">
    <h2 data-vn-element="overlay-title">{{ playerText(mode === 'save' ? 'save' : 'load') }}</h2>

    <!-- S-1：自动存档单独一行，只能读不能手写，避免被玩家误覆盖 -->
    <div v-if="autoSummary" class="vn-slot vn-slot-auto" data-vn-element="autosave-slot" data-testid="save-slot-auto">
      <div class="vn-slot-info">
        <p class="vn-slot-name">{{ playerText('autosave') }}</p>
        <p class="vn-slot-meta">{{ formatTime(autoSummary.savedAt) }}</p>
      </div>
      <div class="vn-slot-actions">
        <button class="vn-button" @click="load(AUTO_SLOT)">{{ playerText('loadSlot') }}</button>
      </div>
    </div>

    <div class="vn-slot-grid" data-vn-element="save-grid">
      <div
        v-for="slot in slots"
        :key="slot.slot"
        class="vn-slot"
        data-testid="save-slot"
        :class="{ empty: !summaryOf(slot.slot) }"
      >
        <div class="vn-slot-info">
          <p class="vn-slot-name">{{ summaryOf(slot.slot)?.name || playerText('emptySlot', { slot: slot.slot }) }}</p>
          <p class="vn-slot-meta">{{ formatTime(summaryOf(slot.slot)?.savedAt) }}</p>
        </div>
        <div class="vn-slot-actions">
          <button v-if="mode === 'save'" class="vn-button" @click="save(slot.slot)">{{ playerText('saveSlot') }}</button>
          <button v-if="mode === 'load'" class="vn-button" :disabled="!summaryOf(slot.slot)" @click="load(slot.slot)">{{ playerText('loadSlot') }}</button>
          <!-- BUG-SAVE-DEL-1：删除存档是破坏性操作，旧实现点一下就没了；改成二次确认 -->
          <button
            v-if="summaryOf(slot.slot)"
            class="vn-button danger"
            :class="{ confirming: pendingDelete === slot.slot }"
            @click="requestDelete(slot.slot)"
          >{{ playerText(pendingDelete === slot.slot ? 'confirmDelete' : 'delete') }}</button>
        </div>
      </div>
    </div>
    <button class="vn-button vn-close" data-vn-element="overlay-close" @click="emit('close')">{{ playerText('return') }}</button>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { AUTOSAVE_SLOT, gameClient } from '../runtime/gameSession'
import type { SaveSummary } from '../core/api'
import { playerText } from '../state/localization'

const props = defineProps<{ mode: 'save' | 'load'; preview?: boolean }>()
const emit = defineEmits<{ (event: 'close'): void }>()

const AUTO_SLOT = AUTOSAVE_SLOT
const slots = Array.from({ length: 6 }, (_, index) => ({ slot: String(index + 1) }))
const summaries = ref<SaveSummary[]>(props.preview ? [
  { slot: AUTO_SLOT, name: '', chapter: '', sceneId: '', savedAt: null },
  { slot: '1', name: playerText('autosave'), chapter: '', sceneId: '', savedAt: null },
] : [])
const pendingDelete = ref('')
let pendingTimer: ReturnType<typeof setTimeout> | null = null

const autoSummary = computed(() => summaries.value.find((summary) => summary.slot === AUTO_SLOT))

function summaryOf(slot: string) {
  return summaries.value.find((summary) => summary.slot === slot)
}

function formatTime(value?: string | null) {
  return value ? new Date(String(value)).toLocaleString() : '—'
}

async function refresh() {
  if (props.preview) return
  summaries.value = await gameClient.listSaves()
}

async function save(slot: string) {
  await gameClient.saveToSlot(slot)
  await refresh()
}

async function load(slot: string) {
  if (await gameClient.loadFromSlot(slot)) emit('close')
}

function clearPendingDelete() {
  if (pendingTimer) clearTimeout(pendingTimer)
  pendingTimer = null
  pendingDelete.value = ''
}

/** 第一次点击只进入「待确认」，5 秒无操作自动取消 */
function requestDelete(slot: string) {
  if (pendingDelete.value === slot) {
    void remove(slot)
    return
  }
  clearPendingDelete()
  pendingDelete.value = slot
  pendingTimer = setTimeout(clearPendingDelete, 5000)
}

async function remove(slot: string) {
  clearPendingDelete()
  await gameClient.deleteSlot(slot)
  await refresh()
}

onMounted(refresh)
onBeforeUnmount(clearPendingDelete)
</script>
