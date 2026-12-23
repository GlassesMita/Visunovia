<template>
  <div
    ref="rootRef"
    class="native-free-select"
    :class="{ open: isOpen, disabled }"
    :title="title || selectedLabel"
    role="listbox"
    :aria-disabled="disabled ? 'true' : 'false'"
    :tabindex="disabled ? -1 : 0"
    @click="toggleOpen"
    @keydown="handleKeydown"
  >
    <div class="native-free-select__value">
      <span>{{ selectedLabel }}</span>
      <ChevronDown class="native-free-select__arrow" :size="12" aria-hidden="true" />
    </div>
    <div v-if="isOpen" class="native-free-select__dropdown">
      <div
        v-for="option in options"
        :key="option.value"
        class="native-free-select__option"
        :class="{ selected: option.value === modelValue, disabled: option.disabled }"
        role="option"
        :aria-selected="option.value === modelValue ? 'true' : 'false'"
        @click.stop="selectOption(option)"
      >
        {{ option.label }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { isComposingKey } from '@/utils/editorShortcuts'

export interface NativeFreeSelectOption {
  value: string
  label: string
  disabled?: boolean
}

const props = withDefaults(defineProps<{
  modelValue: string
  options: NativeFreeSelectOption[]
  disabled?: boolean
  placeholder?: string
  title?: string
}>(), {
  disabled: false,
  placeholder: '',
  title: '',
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'change', value: string): void
}>()

const rootRef = ref<HTMLElement | null>(null)
const isOpen = ref(false)

const selectedLabel = computed(() => {
  const selected = props.options.find(option => option.value === props.modelValue)
  return selected?.label || props.placeholder || props.modelValue || ''
})

watch(() => props.disabled, (disabled) => {
  if (disabled) closeDropdown()
})

function addOutsideListener() {
  document.addEventListener('pointerdown', handleOutsidePointerDown, true)
}

function removeOutsideListener() {
  document.removeEventListener('pointerdown', handleOutsidePointerDown, true)
}

function openDropdown() {
  if (props.disabled) return
  isOpen.value = true
  addOutsideListener()
}

function closeDropdown() {
  isOpen.value = false
  removeOutsideListener()
}

function toggleOpen() {
  if (props.disabled) return
  isOpen.value ? closeDropdown() : openDropdown()
}

function handleOutsidePointerDown(event: PointerEvent) {
  if (!rootRef.value?.contains(event.target as Node)) {
    closeDropdown()
  }
}

function selectOption(option: NativeFreeSelectOption) {
  if (props.disabled || option.disabled) return
  emit('update:modelValue', option.value)
  emit('change', option.value)
  closeDropdown()
}

function moveSelection(direction: 1 | -1) {
  const enabledOptions = props.options.filter(option => !option.disabled)
  if (enabledOptions.length === 0) return

  const currentIndex = enabledOptions.findIndex(option => option.value === props.modelValue)
  const nextIndex = currentIndex < 0
    ? 0
    : (currentIndex + direction + enabledOptions.length) % enabledOptions.length
  selectOption(enabledOptions[nextIndex])
}

function handleKeydown(event: KeyboardEvent) {
  if (props.disabled || isComposingKey(event) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  if (event.repeat && !event.key.startsWith('Arrow')) return

  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    toggleOpen()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    closeDropdown()
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!isOpen.value) openDropdown()
    moveSelection(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (!isOpen.value) openDropdown()
    moveSelection(-1)
  }
}

onBeforeUnmount(removeOutsideListener)
</script>

<style scoped>
.native-free-select {
  position: relative;
  display: block;
  width: 100%;
  min-width: 0;
  background: var(--vn-control-bg);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  color: var(--vn-text);
  cursor: pointer;
  user-select: none;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.38);
  transition: border-color 0.1s ease, background-color 0.1s ease;
}

.native-free-select:hover:not(.disabled) {
  border-color: var(--vn-border-strong);
}

.native-free-select.disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.native-free-select:focus,
.native-free-select.open {
  outline: none;
  border-color: var(--vn-focus-ring, var(--vn-accent));
}

.native-free-select__value {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 22px;
  padding: 2px 7px;
  gap: 8px;
  font-size: 12px;
}

.native-free-select__value span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.native-free-select__arrow {
  flex: 0 0 auto;
  color: var(--vn-text-muted);
}

.native-free-select__dropdown {
  position: absolute;
  z-index: 10020;
  top: calc(100% + 1px);
  left: -1px;
  right: -1px;
  max-height: 220px;
  overflow-y: auto;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border-strong);
  border-radius: 0;
  box-shadow: var(--vn-shadow-2);
  padding: 2px 0;
}

.native-free-select__option {
  padding: 4px 8px;
  color: var(--vn-text);
  background: transparent;
  cursor: pointer;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.native-free-select__option:hover {
  background: var(--vn-hover-strong);
  color: var(--vn-text);
}

.native-free-select__option.selected {
  background: var(--vn-selection);
  color: var(--vn-selection-text, var(--vn-text));
  box-shadow: inset 2px 0 0 var(--vn-focus-ring, var(--vn-accent));
}

.native-free-select__option.disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
