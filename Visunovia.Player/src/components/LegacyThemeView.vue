<template>
  <div ref="root" class="vn-custom-theme" @click="dispatchAction" @keydown="handleKeydown" />
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { isLegacyThemeAction, type LegacyThemeAction, type LegacyThemeMarkup } from '../utils/legacyThemeMarkup'
import { mountPlayerInterfaceStyles } from '../../../Visunovia.Shared/playerInterfaceRuntime'

const props = defineProps<{ markup: LegacyThemeMarkup }>()
const emit = defineEmits<{ action: [action: LegacyThemeAction] }>()
const root = ref<HTMLElement | null>(null)

watch([root, () => props.markup], ([element, markup], _previous, cleanup) => {
  if (!element) return
  element.replaceChildren(markup.fragment.cloneNode(true))
  const styles = mountPlayerInterfaceStyles(element, markup.css)
  cleanup(styles.dispose)
}, { flush: 'post' })

function dispatchAction(event: MouseEvent | KeyboardEvent) {
  const target = event.target
  if (!(target instanceof Element)) return
  const element = target.closest<HTMLElement>('[data-vn-action]')
  if (!element || !root.value?.contains(element)) return
  if (element instanceof HTMLButtonElement && (element.disabled || event instanceof KeyboardEvent)) return

  const action = element.dataset.vnAction
  if (!isLegacyThemeAction(action)) return
  event.preventDefault()
  if (event instanceof KeyboardEvent) event.stopPropagation()
  emit('action', action)
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ' ') dispatchAction(event)
}
</script>
