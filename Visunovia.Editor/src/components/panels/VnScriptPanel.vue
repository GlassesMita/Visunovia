<template>
  <div class="vnscript-panel">
    <aside class="vnscript-list">
      <header class="vnscript-list-head">
        <span>VNScript</span>
        <button type="button" class="icon-button" title="新建脚本" :disabled="busy" @click="startCreate">＋</button>
        <button type="button" class="icon-button" title="刷新列表" :disabled="busy" @click="refresh()">⟳</button>
        <button type="button" class="icon-button" title="重新加载宿主" :disabled="busy || !executionEnabled" @click="reloadHost">↻</button>
      </header>

      <div v-if="creating" class="vnscript-create">
        <input
          ref="nameInput"
          v-model="newName"
          class="create-input"
          placeholder="脚本名，回车确认"
          @keydown.enter="!isComposingKey($event) && !$event.repeat && !busy && confirmCreate()"
          @keydown.esc="!isComposingKey($event) && (creating = false)"
        />
      </div>

      <ul class="vnscript-items">
        <li
          v-for="entry in entries"
          :key="entry.id"
          class="vnscript-item"
          :class="{ active: entry.id === selectedId, unloaded: !entry.loaded }"
          :title="entry.path"
          @click="select(entry.id)"
        >
          <span class="dot" :class="entry.loaded ? 'ok' : 'warn'" />
          <span class="name">{{ entry.id }}</span>
          <span class="meta">{{ entry.type || '未加载' }}</span>
        </li>
      </ul>

      <p v-if="entries.length === 0" class="vnscript-empty">
        还没有 .vnscript——点 ＋ 新建一个 C# 脚本。
      </p>

      <footer class="vnscript-host">
        <span class="host-state" :class="hostOnline ? 'ok' : 'warn'">
          {{ hostOnline ? '宿主运行中' : '宿主未运行' }}
        </span>
        <span class="rid">{{ rid }}</span>
      </footer>
    </aside>

    <section class="vnscript-main">
      <header class="vnscript-toolbar">
        <button
          type="button"
          class="tab"
          :class="{ active: tab === 'code' }"
          @click="switchTab('code')"
        >代码</button>
        <button
          type="button"
          class="tab"
          :class="{ active: tab === 'inspector' }"
          @click="switchTab('inspector')"
        >检查器</button>

        <span class="current" :title="selectedPath">{{ selectedId || '未选择脚本' }}</span>
        <span v-if="dirty" class="dirty">未保存</span>
        <span class="spacer" />

        <button type="button" class="action" :disabled="busy || compiling || !bundleAvailable" @click="toggleExecution">
          {{ executionEnabled ? '停用脚本执行' : '启用脚本执行' }}
        </button>
        <button type="button" class="action" :disabled="!selectedId || busy || compiling || dirty" :title="dirty ? '请先保存并编译修改' : shortcutLabel('Ctrl+Shift+B')" @click="compile">
          {{ compiling ? '编译中…' : '编译' }}
        </button>
        <button
          type="button"
          class="action primary"
          :disabled="!selectedId || !dirty || busy || compiling"
          :title="shortcutLabel('Ctrl+S')"
          @click="save"
        >保存并编译</button>
      </header>

      <p v-if="loadError" class="vnscript-error">
        {{ loadError.message }}
        <code>{{ loadError.code }}</code>
      </p>
      <p v-else-if="tab === 'code' && error" class="vnscript-error" role="alert">{{ error }}</p>
      <p v-else-if="statusMessage" class="vnscript-status">{{ statusMessage }}</p>

      <div v-show="tab === 'code'" ref="editorHost" class="vnscript-editor" />

      <template v-if="tab === 'inspector'">
        <VnScriptInspector
          v-if="schema"
          :schema="schema"
          :busy="busy"
          :error="error"
          @patch="applyPatch"
          @pick-asset="pickAsset"
        />
        <div v-else class="vnscript-placeholder">
          <p>{{ error || (!executionEnabled ? '请先启用脚本执行，再查看检查器字段。' : '选择左侧脚本查看字段') }}</p>
        </div>
      </template>

      <ul v-if="tab === 'code' && diagnostics.length" class="vnscript-diagnostics">
        <li
          v-for="(item, index) in diagnostics"
          :key="`${item.file}:${item.line}:${item.column}:${index}`"
          :class="item.severity"
        >
          <span class="loc">{{ item.file }}:{{ item.line }}:{{ item.column }}</span>
          <span class="code">{{ item.id }}</span>
          <span class="msg">{{ item.message }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as monaco from 'monaco-editor'
import { vnScriptApi } from '@/api'
import type { VnScriptDiagnostic, VnScriptEntry, VnScriptListResult, VnScriptSchema, VnScriptValue } from '@/api'
import { ASSET_KINDS } from '@/script/vnscriptInspector.mjs'
import { applyVnScriptMarkers, registerVnScriptLanguage, VNSCRIPT_LANGUAGE_ID } from '@/script/vnscriptMonaco'
import { registerScriptWorkspaceCommands, type ScriptWorkspaceCommand } from '@/script/workspaceCommands'
import { isComposingKey, matchesShortcut, shortcutLabel } from '@/utils/editorShortcuts'
import VnScriptInspector from './VnScriptInspector.vue'

const entries = ref<VnScriptEntry[]>([])
const selectedId = ref('')
const schema = ref<VnScriptSchema | null>(null)
const busy = ref(false)
const compiling = ref(false)
const formatting = ref(false)
const error = ref('')
const loadError = ref<{ code: string; message: string } | null>(null)
const statusMessage = ref('')
const diagnostics = ref<VnScriptDiagnostic[]>([])
const rid = ref('')
const hostOnline = ref(false)
const executionEnabled = ref(false)
const bundleAvailable = ref(false)
const tab = ref<'code' | 'inspector'>('code')
const dirty = ref(false)
const creating = ref(false)
const newName = ref('')
const nameInput = ref<HTMLInputElement | null>(null)
const editorHost = ref<HTMLElement | null>(null)
const editorVersion = ref(0)

let editor: monaco.editor.IStandaloneCodeEditor | null = null
let model: monaco.editor.ITextModel | null = null
let savedVersion = 0
let unregisterWorkspaceCommands: (() => void) | undefined
// 程序化 setValue 会触发 onDidChangeModelContent，别把它当成用户编辑
let suppressChange = false
// 编辑器窗口先于工程加载完成：面板挂载时可能还没有工程，重试几次等它
let projectRetries = 0
let retryTimer: number | undefined

const selectedPath = computed(() => {
  const entry = entries.value.find((item) => item.id === selectedId.value)
  return entry?.path || ''
})

function setStatus(message: string) {
  statusMessage.value = message
  window.setTimeout(() => {
    if (statusMessage.value === message) statusMessage.value = ''
  }, 4000)
}

/** 后端失败统一成 { code, message }；Electron IPC 与 HTTP 两种抛法都兼容 */
function normalizeFailure(cause: unknown): { code: string; message: string; retryable: boolean } {
  const anyCause = cause as
    | { status?: number; code?: string; message?: string; response?: { status?: number; data?: { code?: string; error?: string } } }
    | undefined
  const status = anyCause?.response?.status ?? anyCause?.status
  const data = anyCause?.response?.data
  const code = data?.code || anyCause?.code
  const message = data?.error || String(anyCause?.message || cause)

  if (code === 'PROJECT_NOT_OPEN' || status === 400 || message.includes('没有打开的项目')) {
    return { code: 'PROJECT_NOT_OPEN', message, retryable: true }
  }
  return { code: code || 'VNSCRIPT_UNREACHABLE', message, retryable: false }
}

/** 面板挂载早于工程打开：PROJECT_NOT_OPEN 时退避重试，别把错误钉死 */
function scheduleProjectRetry() {
  if (projectRetries >= 8 || retryTimer !== undefined) return
  projectRetries += 1
  retryTimer = window.setTimeout(() => {
    retryTimer = undefined
    void refresh(false)
  }, 1200)
}

function clearProjectRetry() {
  if (retryTimer !== undefined) {
    window.clearTimeout(retryTimer)
    retryTimer = undefined
  }
}

async function refresh(resetRetries = true) {
  if (resetRetries) projectRetries = 0
  busy.value = true
  try {
    const response = await vnScriptApi.list()
    if (!response.success) {
      loadError.value = { code: (response as any).code || 'VNSCRIPT_ERROR', message: response.error || '读取失败' }
      return
    }
    applyList(response.data)

    if (entries.value.length > 0 && !entries.value.some((entry) => entry.id === selectedId.value)) {
      await select(entries.value[0].id)
    } else if (selectedId.value) {
      await loadSchema(selectedId.value)
    }
  } catch (cause) {
    const failure = normalizeFailure(cause)
    if (failure.retryable && projectRetries < 8) {
      scheduleProjectRetry()
      return
    }
    loadError.value = { code: failure.code, message: failure.message }
  } finally {
    busy.value = false
  }
}

async function select(id: string) {
  if (dirty.value && selectedId.value && selectedId.value !== id) {
    setStatus('当前脚本有未保存修改，先 ' + shortcutLabel('Ctrl+S') + ' 保存再切换')
    return
  }
  selectedId.value = id
  error.value = ''
  diagnostics.value = []
  await loadContent(id)
  await loadSchema(id)
}

async function loadContent(id: string) {
  // 后台刷新（重试、列表变更）可能排在用户输入之后：绝不能用磁盘内容覆盖未保存的编辑
  if (dirty.value && model && model.getValue().trim().length > 0) return
  try {
    const response = await vnScriptApi.readScript(id)
    if (!response.success || !response.data) {
      error.value = response.error || '读取脚本失败'
      return
    }
    if (!model || selectedId.value !== id || dirty.value) return
    suppressChange = true
    model.setValue(response.data.content)
    suppressChange = false
    savedVersion = model.getAlternativeVersionId()
    dirty.value = false
    if (model) applyVnScriptMarkers(monaco, model, [])
  } catch (cause) {
    error.value = String((cause as Error)?.message || cause)
  }
}

async function loadSchema(id: string) {
  if (!executionEnabled.value || tab.value !== 'inspector') {
    schema.value = null
    return
  }
  busy.value = true
  try {
    const response = await vnScriptApi.schema(id)
    if (response.success && response.data) {
      schema.value = response.data
      hostOnline.value = true
    } else {
      schema.value = null
      error.value = (response as any).code
        ? `${response.error}（${(response as any).code}）`
        : response.error || '无法读取脚本'
    }
  } catch (cause) {
    schema.value = null
    const failure = normalizeFailure(cause)
    error.value = failure.message
    if (failure.code === 'VNSCRIPT_BUNDLE_CHANGED' || failure.code === 'VNSCRIPT_EXECUTION_DISABLED') {
      await refreshEntries()
    }
  } finally {
    busy.value = false
  }
}

async function save() {
  const id = selectedId.value
  const currentModel = model
  if (!id || !currentModel || busy.value || compiling.value || !dirty.value) return
  const version = currentModel.getAlternativeVersionId()
  busy.value = true
  try {
    const written = await vnScriptApi.writeScript(id, currentModel.getValue())
    if (!written.success) {
      error.value = written.error || '保存失败'
      return
    }
    if (model === currentModel && selectedId.value === id) {
      savedVersion = version
      dirty.value = currentModel.getAlternativeVersionId() !== savedVersion
    }
    await compile()
  } catch (cause) {
    error.value = normalizeFailure(cause).message
  } finally {
    busy.value = false
  }
}

async function formatCode() {
  const currentEditor = editor
  const currentModel = model
  const id = selectedId.value
  if (!currentEditor || !currentModel || !canRunWorkspaceCommand('format')) return

  const version = currentModel.getVersionId()
  const source = currentModel.getValue()
  const stillCurrent = () => editor === currentEditor && model === currentModel
    && selectedId.value === id && tab.value === 'code' && currentModel.getVersionId() === version

  formatting.value = true
  error.value = ''
  try {
    const response = await vnScriptApi.format(source)
    if (!stillCurrent()) return
    if (!response.success || typeof response.data?.content !== 'string') {
      error.value = response.error || '格式化失败'
      return
    }
    if (response.data.content === source) {
      setStatus('代码格式已符合规范')
      return
    }

    currentEditor.pushUndoStop()
    currentEditor.executeEdits('vnscript-format', [{ range: currentModel.getFullModelRange(), text: response.data.content }])
    currentEditor.pushUndoStop()
    diagnostics.value = []
    applyVnScriptMarkers(monaco, currentModel, [])
    setStatus('已格式化代码，修改尚未保存')
  } catch (cause) {
    if (stillCurrent()) error.value = normalizeFailure(cause).message
  } finally {
    formatting.value = false
  }
}

function canRunWorkspaceCommand(command: ScriptWorkspaceCommand) {
  if (!model || !editor || !selectedId.value || editorVersion.value === 0) return false
  if (command === 'save') return dirty.value && !busy.value && !compiling.value
  if (tab.value !== 'code') return false
  if (command === 'undo') return model.canUndo()
  if (command === 'redo') return model.canRedo()
  if (command === 'format') return !formatting.value && !busy.value && !compiling.value && model.getValue().trim().length > 0
  return true
}

async function runWorkspaceCommand(command: ScriptWorkspaceCommand) {
  if (!editor || !model || !canRunWorkspaceCommand(command)) return
  if (command === 'save') return save()
  if (command === 'format') return formatCode()

  editor.focus()
  if (command === 'selectAll') editor.setSelection(model.getFullModelRange())
  else await model[command]()
}

async function compile() {
  if (compiling.value) return
  compiling.value = true
  error.value = ''
  try {
    const response = await vnScriptApi.compile()
    if (!response.success) {
      error.value = response.error || '编译失败'
      diagnostics.value = []
      return
    }
    const result = response.data
    diagnostics.value = result?.diagnostics || []
    if (model) applyVnScriptMarkers(monaco, model, diagnostics.value)
    await refreshEntries()

    if (result?.compiled) {
      setStatus(`编译通过：${result.files ?? 0} 个文件，${result.errors} 错误 / ${result.warnings} 警告，${result.elapsedMs} ms`)
    } else {
      statusMessage.value = `编译失败：${result?.errors ?? 0} 个错误 / ${result?.warnings ?? 0} 个警告`
    }
  } catch (cause) {
    error.value = String((cause as Error)?.message || cause)
  } finally {
    compiling.value = false
  }
}

/** 编译后只刷新列表状态，不重放编辑器内容（会打断光标） */
async function refreshEntries() {
  const response = await vnScriptApi.list()
  if (!response.success || !response.data) return
  applyList(response.data)
}

function applyList(data: VnScriptListResult | undefined) {
  entries.value = data?.scripts || []
  rid.value = data?.rid || ''
  bundleAvailable.value = Boolean(data?.bundle)
  hostOnline.value = Boolean(data?.host?.running)
  executionEnabled.value = Boolean(data?.executionEnabled)
  if (!executionEnabled.value) schema.value = null
  loadError.value = null
}

async function toggleExecution() {
  busy.value = true
  error.value = ''
  try {
    const result = await vnScriptApi.setExecution(!executionEnabled.value)
    await refreshEntries()
    if (result.error) {
      loadError.value = { code: 'VNSCRIPT_EXECUTION', message: result.error }
    } else if (result.enabled && selectedId.value) {
      await loadSchema(selectedId.value)
    }
  } catch (cause) {
    loadError.value = normalizeFailure(cause)
  } finally {
    busy.value = false
  }
}

async function applyPatch(values: Record<string, VnScriptValue>) {
  if (!selectedId.value) return
  busy.value = true
  try {
    const response = await vnScriptApi.setValues(selectedId.value, values)
    if (!response.success) {
      error.value = response.error || '写入失败'
      return
    }
    const result = response.data
    const rejected = result?.errors || []
    if (rejected.length > 0) {
      error.value = rejected.map((item) => `${item.name}：${item.message}`).join('；')
    } else {
      error.value = ''
      setStatus(`已应用 ${result?.applied.length ?? 0} 项${result?.clamped?.length ? `，钳制 ${result.clamped.join('、')}` : ''}`)
    }
    await loadSchema(selectedId.value)
  } finally {
    busy.value = false
  }
}

async function pickAsset(payload: { field: string; kind: string | null }) {
  if (!selectedId.value) return
  const extensions = (ASSET_KINDS as Record<string, string[] | null>)[payload.kind || 'file'] || null
  const bridge = (window as any).visunoviaDesktop
  if (!bridge?.openDialog) {
    setStatus('当前环境没有文件对话框，请直接输入路径')
    return
  }

  const picked = await bridge.openDialog({
    kind: 'file',
    title: `选择${payload.kind || ''}资产`,
    extensions: extensions?.map((extension) => extension.replace('.', '')) || [],
  })
  if (!picked) return

  await applyPatch({ [payload.field]: toProjectRelative(String(picked)) })
}

/** 绝对路径 → 项目相对路径；不在 Assets/ 下就保留原样（宿主只校验扩展名）。 */
function toProjectRelative(absolute: string): string {
  const normalized = absolute.replace(/\\/g, '/')
  const index = normalized.indexOf('/Assets/')
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

async function reloadHost() {
  busy.value = true
  try {
    await vnScriptApi.reload()
    setStatus('宿主已重新加载')
    await refresh()
  } catch (cause) {
    const failure = normalizeFailure(cause)
    await refreshEntries()
    loadError.value = failure
  } finally {
    busy.value = false
  }
}

function startCreate() {
  creating.value = true
  newName.value = ''
  void nextTick(() => nameInput.value?.focus())
}

async function confirmCreate() {
  const name = newName.value.trim()
  if (!name) {
    creating.value = false
    return
  }
  busy.value = true
  try {
    const response = await vnScriptApi.createScript(name)
    if (!response.success) {
      error.value = response.error || '新建失败'
      return
    }
    creating.value = false
    newName.value = ''
    await refresh()
    if (response.data?.id) await select(response.data.id)
  } finally {
    busy.value = false
  }
}

function switchTab(next: 'code' | 'inspector') {
  tab.value = next
  if (next === 'inspector' && selectedId.value) void loadSchema(selectedId.value)
}

function resolveVnScriptMonacoTheme() {
  return document.documentElement.dataset.vnThemeMode === 'light' ? 'vs' : 'vs-dark'
}

function syncVnScriptMonacoTheme() {
  monaco.editor.setTheme(resolveVnScriptMonacoTheme())
}

function initEditor() {
  if (!editorHost.value) return
  registerVnScriptLanguage(monaco)
  model = monaco.editor.createModel('', VNSCRIPT_LANGUAGE_ID)
  editor = monaco.editor.create(editorHost.value, {
    model,
    theme: resolveVnScriptMonacoTheme(),
    fontSize: 12,
    tabSize: 4,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    automaticLayout: true,
    renderWhitespace: 'selection',
  })

  editor.onDidChangeModelContent(() => {
    if (!model) return
    editorVersion.value = model.getVersionId()
    if (!suppressChange) dirty.value = model.getAlternativeVersionId() !== savedVersion
  })
  editorVersion.value = model.getVersionId()

}

// Chromium 把 Ctrl+S 当「保存网页」在浏览器层吃掉，Monaco 的绑定可能收不到：
// 在窗口的捕获阶段先兜住，但只在脚本编辑器有焦点时生效，别抢其它面板的快捷键。
function onWindowKeydown(event: KeyboardEvent) {
  if (!editor?.hasTextFocus() || tab.value !== 'code') return
  if (matchesShortcut(event, 'Shift+Alt+F')) {
    event.preventDefault()
    event.stopPropagation()
    void runWorkspaceCommand('format')
    return
  }
  if (matchesShortcut(event, 'Ctrl+S')) {
    event.preventDefault()
    event.stopPropagation()
    void save()
  } else if (matchesShortcut(event, 'Ctrl+Shift+B')) {
    event.preventDefault()
    event.stopPropagation()
    if (dirty.value) setStatus('请先按 ' + shortcutLabel('Ctrl+S') + ' 保存并编译修改')
    else void compile()
  }
}

watch(tab, (value) => {
  if (value === 'code') editor?.layout()
})

onMounted(async () => {
  initEditor()
  unregisterWorkspaceCommands = registerScriptWorkspaceCommands('vnscript', {
    canRun: canRunWorkspaceCommand,
    run: runWorkspaceCommand,
    dirtyVersion: () => dirty.value ? selectedId.value + ':' + editorVersion.value : '',
    saveAll: save,
  })
  window.addEventListener('keydown', onWindowKeydown, true)
  window.addEventListener('visunovia:theme-applied', syncVnScriptMonacoTheme)
  await refresh()
})

onBeforeUnmount(() => {
  unregisterWorkspaceCommands?.()
  window.removeEventListener('keydown', onWindowKeydown, true)
  window.removeEventListener('visunovia:theme-applied', syncVnScriptMonacoTheme)
  clearProjectRetry()
  editor?.dispose()
  model?.dispose()
  editor = null
  model = null
})
</script>

<style scoped>
.vnscript-panel {
  display: grid;
  grid-template-columns: minmax(140px, 22%) 1fr;
  height: 100%;
  min-height: 0;
  font-size: 12px;
  background: var(--vn-bg-elevated);
  color: var(--vn-text);
}

.vnscript-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--vn-border);
}

.vnscript-list-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  font-weight: 600;
  border-bottom: 1px solid var(--vn-border);
  background: var(--vn-header-bg);
}

.vnscript-list-head span {
  flex: 1;
}

.icon-button {
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  opacity: 0.7;
}

.icon-button:hover:not(:disabled) {
  opacity: 1;
}

.vnscript-create {
  padding: 4px 6px;
  border-bottom: 1px solid var(--vn-border);
}

.create-input {
  width: 100%;
  box-sizing: border-box;
  padding: 3px 6px;
  border: 1px solid var(--vn-border);
  background: var(--vn-bg-elevated);
  color: inherit;
  font-size: 12px;
}

.vnscript-items {
  flex: 1;
  margin: 0;
  padding: 3px 0;
  overflow: auto;
  list-style: none;
}

.vnscript-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  padding: 3px 8px;
  cursor: pointer;
}

.vnscript-item:hover {
  background: var(--vn-hover);
}

.vnscript-item.active {
  background: var(--vn-selection);
  box-shadow: inset 2px 0 var(--vn-accent);
}

.vnscript-item.unloaded .name {
  opacity: 0.6;
}

.vnscript-item .name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vnscript-item .meta {
  font-size: 10px;
  opacity: 0.5;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.dot.ok {
  background: var(--vn-success);
}

.dot.warn {
  background: var(--vn-warning);
}

.vnscript-empty {
  padding: 12px;
  opacity: 0.55;
  line-height: 1.5;
}

.vnscript-host {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 8px;
  border-top: 1px solid var(--vn-border);
  font-size: 11px;
  opacity: 0.75;
}

.host-state.ok {
  color: var(--vn-success);
}

.host-state.warn {
  color: var(--vn-warning);
}

.vnscript-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.vnscript-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--vn-border);
  background: var(--vn-header-bg);
}

.tab {
  border: none;
  background: transparent;
  color: inherit;
  padding: 3px 8px;
  cursor: pointer;
  opacity: 0.65;
}

.tab.active {
  opacity: 1;
  background: var(--vn-selection);
  box-shadow: inset 0 -2px var(--vn-accent);
}

.current {
  max-width: 30%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.75;
}

.dirty {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--vn-warning);
  font-size: 11px;
}

.dirty::before {
  content: '';
  width: 5px;
  height: 5px;
  background: currentColor;
}

.spacer {
  flex: 1;
}

.action {
  border: 1px solid var(--vn-border);
  background: transparent;
  color: inherit;
  padding: 3px 10px;
  cursor: pointer;
  font-size: 11px;
}

.action.primary {
  border-color: var(--vn-accent);
  background: var(--vn-selection);
}

.action:disabled {
  opacity: 0.4;
  cursor: default;
}

.vnscript-editor {
  flex: 1;
  min-height: 120px;
  overflow: hidden;
}

.vnscript-error {
  margin: 6px 8px;
  padding: 6px 8px;
  background: color-mix(in srgb, var(--vn-danger) 22%, transparent);
  color: var(--vn-danger);
}

.vnscript-error code {
  margin-left: 6px;
  font-size: 10px;
  opacity: 0.8;
}

.vnscript-status {
  margin: 6px 8px;
  padding: 5px 8px;
  background: var(--vn-bg-elevated);
  opacity: 0.85;
}

.vnscript-placeholder {
  padding: 32px 8px;
  text-align: center;
  opacity: 0.55;
}

.vnscript-diagnostics {
  max-height: 30%;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
  border-top: 1px solid var(--vn-border);
  background: var(--vn-bg-elevated);
}

.vnscript-diagnostics li {
  display: flex;
  gap: 8px;
  padding: 3px 8px;
  border-left: 2px solid transparent;
  font-size: 11px;
  line-height: 1.5;
}

.vnscript-diagnostics li.error {
  border-left-color: var(--vn-danger);
}

.vnscript-diagnostics li.warning {
  border-left-color: var(--vn-warning);
}

.vnscript-diagnostics .loc {
  flex: 0 0 auto;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.65;
}

.vnscript-diagnostics .code {
  flex: 0 0 auto;
  font-family: ui-monospace, monospace;
  opacity: 0.8;
}

.vnscript-diagnostics .msg {
  flex: 1;
  min-width: 0;
}
</style>
