<template>
  <div ref="host" class="csharp-script-editor" aria-label="C# custom event script"></div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as monaco from 'monaco-editor'

const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const host = ref<HTMLElement | null>(null)
let editor: monaco.editor.IStandaloneCodeEditor | null = null
let applyingExternalValue = false

onMounted(() => {
  if (!host.value) return
  editor = monaco.editor.create(host.value, {
    value: props.modelValue || '',
    language: 'csharp',
    theme: 'vs-dark',
    fontFamily: '"Cascadia Code", "Microsoft YaHei UI", "Noto Sans CJK SC", Consolas, monospace',
    fontSize: 13,
    tabSize: 4,
    insertSpaces: true,
    wordWrap: 'on',
    automaticLayout: true,
    minimap: { enabled: true },
    lineNumbersMinChars: 3,
    scrollBeyondLastLine: false,
    roundedSelection: false,
    renderWhitespace: 'selection',
    suggestOnTriggerCharacters: true,
    quickSuggestions: true,
    bracketPairColorization: { enabled: true },
  })
  editor.onDidChangeModelContent(() => {
    if (!applyingExternalValue) emit('update:modelValue', editor?.getValue() || '')
  })
})

watch(() => props.modelValue, (value) => {
  if (!editor || value === editor.getValue()) return
  applyingExternalValue = true
  editor.setValue(value || '')
  applyingExternalValue = false
})

onBeforeUnmount(() => {
  editor?.getModel()?.dispose()
  editor?.dispose()
  editor = null
})
</script>

<style scoped>
.csharp-script-editor {
  height: 320px;
  min-height: 220px;
  border: 1px solid var(--md-sys-color-outline-variant, #79747e);
  border-radius: 0;
  overflow: hidden;
}
</style>