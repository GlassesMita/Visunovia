<template>
  <div ref="host" class="theme-source-editor" :aria-label="label"></div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as monaco from 'monaco-editor'

const props = defineProps<{ modelValue: string; language: 'css' | 'javascript'; label: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const host = ref<HTMLElement | null>(null)
let editor: monaco.editor.IStandaloneCodeEditor | null = null
let applyingExternalValue = false

function resolveThemeSourceMonacoTheme() {
  return document.documentElement.dataset.vnThemeMode === 'light' ? 'vs' : 'vs-dark'
}

function syncThemeSourceMonacoTheme() {
  monaco.editor.setTheme(resolveThemeSourceMonacoTheme())
}

onMounted(() => {
  if (!host.value) return
  editor = monaco.editor.create(host.value, {
    value: props.modelValue,
    language: props.language,
    theme: resolveThemeSourceMonacoTheme(),
    fontFamily: '"Cascadia Code", "Microsoft YaHei UI", Consolas, monospace',
    fontSize: 13,
    tabSize: 2,
    automaticLayout: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    wordWrap: 'on',
  })
  editor.onDidChangeModelContent(() => {
    if (!applyingExternalValue) emit('update:modelValue', editor?.getValue() || '')
  })
  window.addEventListener('visunovia:theme-applied', syncThemeSourceMonacoTheme)
})

watch(() => props.modelValue, (value) => {
  if (!editor || value === editor.getValue()) return
  applyingExternalValue = true
  editor.setValue(value)
  applyingExternalValue = false
})

onBeforeUnmount(() => {
  window.removeEventListener('visunovia:theme-applied', syncThemeSourceMonacoTheme)
  editor?.dispose()
})
</script>

<style scoped>
.theme-source-editor {
  min-height: 420px;
  height: calc(100vh - 190px);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  overflow: hidden;
}
</style>