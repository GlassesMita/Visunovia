<template>
  <div class="console-panel" @click="closeContextMenu">
    <div class="panel-header">
      <div class="header-left">
        <h3>{{ t('panels.console') }}</h3>
        <span v-if="logs.length > 0" class="log-count">{{ logs.length }}</span>
      </div>
      <div class="header-right">
        <div class="filter-group">
          <button 
            v-for="level in logLevels"
            :key="level.type"
            :class="['filter-btn', level.type, { active: !disabledLevels.has(level.type) }]"
            :title="level.label"
            @click="toggleLevel(level.type)"
          >
            <component :is="level.icon" :size="13" />
          </button>
        </div>
        <button v-if="!standalone" class="console-action-btn" title="在新窗口打开" @click="openConsoleWindow">
          <ExternalLink :size="14" />
        </button>
        <button class="console-action-btn" title="复制选中内容；无选区时复制全部可见日志" @click="copyLogs">
          <Copy :size="14" />
        </button>
        <button class="console-action-btn" :title="t('console.clear')" @click="clearLogs">
          <Trash2 :size="14" />
        </button>
      </div>
    </div>
    <div class="panel-content" ref="consoleContentRef">
      <div 
        v-for="(log, index) in filteredLogs" 
        :key="index"
        class="log-entry"
        :class="[log.level, { 'context-target': contextMenu?.log === log }]"
        @contextmenu.prevent.stop="openContextMenu($event, log)"
      >
        <span class="log-level-icon"><component :is="getLevelIcon(log.level)" :size="13" /></span>
        <span class="timestamp">{{ formatTime(log.timestamp) }}</span>
        <span class="source">{{ log.source }}</span>
        <span class="message">{{ log.message }}</span>
      </div>
      
      <div v-if="filteredLogs.length === 0" class="empty-state">
        <p>{{ t('console.noLogs') || 'No logs' }}</p>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="contextMenu"
        ref="contextMenuRef"
        class="console-context-menu"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
        role="menu"
        @click.stop
        @contextmenu.prevent
      >
        <button type="button" role="menuitem" :disabled="!contextMenu.selectedText" @click="copySelectedText">
          <Copy :size="14" />
          <span>复制选中内容</span>
        </button>
        <button type="button" role="menuitem" :disabled="logs.length === 0" @click="copyAllLogs">
          <Copy :size="14" />
          <span>复制全部控制台内容</span>
        </button>
        <div class="context-menu-divider"></div>
        <button type="button" role="menuitem" @click="copyContextEntry">
          <Copy :size="14" />
          <span>复制当前条目</span>
        </button>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onBeforeUnmount, onMounted, watch } from 'vue'
import { AlertTriangle, Bug, CheckCircle, Copy, ExternalLink, Info, Trash2, XCircle } from 'lucide-vue-next'
import { useLocalization } from '@/composables/useLocalization'
import { useEditorConsole } from '@/services/editorConsole'
import { resolveAppRoute } from '@/utils/appRoutes'
import type { EditorConsoleEntry } from '@/api/backendProvider'

type LogLevel = EditorConsoleEntry['level']

defineProps<{ standalone?: boolean }>()

const { t } = useLocalization()
const { entries: logs, clear: clearLogs } = useEditorConsole()
const consoleContentRef = ref<HTMLElement | null>(null)
const contextMenuRef = ref<HTMLElement | null>(null)
const disabledLevels = ref(new Set<LogLevel>())
const contextMenu = ref<{
  x: number
  y: number
  log: EditorConsoleEntry
  selectedText: string
} | null>(null)

const logLevels = [
  { type: 'debug' as LogLevel, icon: Bug, label: 'Debug' },
  { type: 'info' as LogLevel, icon: Info, label: 'Info' },
  { type: 'warning' as LogLevel, icon: AlertTriangle, label: 'Warning' },
  { type: 'error' as LogLevel, icon: XCircle, label: 'Error' },
  { type: 'success' as LogLevel, icon: CheckCircle, label: 'Success' },
]

const filteredLogs = computed(() => 
  logs.value.filter(log => !disabledLevels.value.has(log.level))
)

watch(() => logs.value.length, () => {
  nextTick(() => {
    if (consoleContentRef.value) {
      consoleContentRef.value.scrollTop = consoleContentRef.value.scrollHeight
    }
  })
})

function toggleLevel(level: LogLevel) {
  if (disabledLevels.value.has(level)) {
    disabledLevels.value.delete(level)
  } else {
    disabledLevels.value.add(level)
  }
}

function getLevelIcon(level: LogLevel) {
  const icons = {
    debug: Bug,
    info: Info,
    warning: AlertTriangle,
    error: XCircle,
    success: CheckCircle,
  }
  return icons[level]
}

function formatTime(timestamp: string): string {
  return new Date(timestamp).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function openConsoleWindow() {
  window.open(resolveAppRoute('/Console'), 'VisunoviaConsole', 'width=960,height=600,scrollbars=no,resizable=yes')
}

function getSelectedConsoleText() {
  const selection = window.getSelection()
  return selection && consoleContentRef.value?.contains(selection.anchorNode)
    ? selection.toString().trim()
    : ''
}

function formatLog(log: EditorConsoleEntry) {
  return `[${formatTime(log.timestamp)}] [${log.level.toUpperCase()}] [${log.source}] ${log.message}`
}

async function copyLogs() {
  const text = getSelectedConsoleText() || filteredLogs.value.map(formatLog).join('\n')
  await writeClipboard(text)
}

async function copySelectedText() {
  await writeClipboard(contextMenu.value?.selectedText || '')
  closeContextMenu()
}

async function copyAllLogs() {
  await writeClipboard(logs.value.map(formatLog).join('\n'))
  closeContextMenu()
}

async function copyContextEntry() {
  if (contextMenu.value) await writeClipboard(formatLog(contextMenu.value.log))
  closeContextMenu()
}

function openContextMenu(event: MouseEvent, log: EditorConsoleEntry) {
  const menuWidth = 230
  const menuHeight = 126
  contextMenu.value = {
    x: Math.max(6, Math.min(event.clientX, window.innerWidth - menuWidth - 6)),
    y: Math.max(6, Math.min(event.clientY, window.innerHeight - menuHeight - 6)),
    log,
    selectedText: getSelectedConsoleText(),
  }
}

function closeContextMenu() {
  contextMenu.value = null
}

function handleContextMenuKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') closeContextMenu()
}

async function writeClipboard(text: string) {

  if (!text) return

  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const textArea = document.createElement('textarea')
    textArea.value = text
    textArea.style.position = 'fixed'
    textArea.style.opacity = '0'
    document.body.appendChild(textArea)
    textArea.select()
    document.execCommand('copy')
    textArea.remove()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleContextMenuKeydown)
  window.addEventListener('blur', closeContextMenu)
  window.addEventListener('resize', closeContextMenu)
  consoleContentRef.value?.addEventListener('scroll', closeContextMenu)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleContextMenuKeydown)
  window.removeEventListener('blur', closeContextMenu)
  window.removeEventListener('resize', closeContextMenu)
  consoleContentRef.value?.removeEventListener('scroll', closeContextMenu)
})
</script>

<style scoped>
.console-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--vn-bg-elevated);
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  min-height: 28px;
  padding: 2px 8px;
  border-bottom: 1px solid var(--vn-divider, var(--vn-border));
  background: var(--vn-panel-header);
  flex-shrink: 0;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.header-left h3 {
  margin: 0;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--vn-text-soft);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.log-count {
  padding: 0 5px;
  border: 1px solid var(--vn-border);
  background: var(--vn-surface-sunken);
  font-size: 10px;
  font-family: var(--vn-font-mono, Consolas, monospace);
  font-variant-numeric: tabular-nums;
  color: var(--vn-text-muted);
  line-height: 16px;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 5px;
}

.filter-group {
  display: flex;
  gap: 1px;
  padding-inline-end: 6px;
  border-inline-end: 1px solid var(--vn-border);
}

.filter-btn {
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--vn-surface-sunken);
  border: 1px solid var(--vn-border);
  font-size: 11px;
  cursor: pointer;
  opacity: 0.42;
  transition: opacity 0.12s ease, background-color 0.12s ease, border-color 0.12s ease;
}

.filter-btn:hover {
  opacity: 0.8;
  border-color: var(--vn-border-strong);
}

.filter-btn.active {
  opacity: 1;
  border-color: var(--vn-border-strong);
  background: var(--vn-surface-muted);
}

.filter-btn.info.active { color: var(--vn-info); }
.filter-btn.debug.active { color: var(--vn-success); }
.filter-btn.warning.active { color: var(--vn-warning); }
.filter-btn.error.active { color: var(--vn-danger); }
.filter-btn.success.active { color: var(--vn-success); }

.console-action-btn {
  width: 24px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  color: var(--vn-text-muted);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}

.console-action-btn:hover {
  background: var(--vn-surface-muted);
  color: var(--vn-text);
  border-color: var(--vn-border-strong);
}

.panel-content {
  flex: 1;
  overflow-y: auto;
  background: var(--vn-bg-elevated);
  font-family: var(--vn-font-mono, 'Cascadia Mono', Consolas, monospace);
  font-size: 11px;
  line-height: 1.55;
  cursor: text;
  -webkit-user-select: text;
  user-select: text;
}

.panel-content * {
  -webkit-user-select: text;
  user-select: text;
}

.log-entry {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  min-height: 22px;
  padding: 2px 10px 2px 8px;
  border-inline-start: 2px solid transparent;
  color: var(--vn-text-soft);
  word-break: break-word;
}

.log-entry:nth-child(even) {
  background: color-mix(in oklab, var(--vn-text) 3%, transparent);
}

.log-entry:hover,
.log-entry.context-target {
  background: var(--vn-selection);
  color: var(--vn-selection-text, var(--vn-text));
  border-inline-start-color: var(--vn-focus-ring, var(--vn-accent));
}

.log-entry.info { color: var(--vn-text-soft); }
.log-entry.debug { color: var(--vn-success); }
.log-entry.success { color: var(--vn-success); }
.log-entry.warning { color: var(--vn-warning); border-inline-start-color: var(--vn-warning); }
.log-entry.error { color: var(--vn-danger); border-inline-start-color: var(--vn-danger); }

.log-level-icon {
  width: 14px;
  text-align: center;
  flex-shrink: 0;
  font-size: 10px;
}

.timestamp {
  color: var(--vn-text-muted);
  flex-shrink: 0;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.source {
  min-width: 88px;
  color: var(--vn-text-muted);
  flex-shrink: 0;
  font-size: 10px;
}

.message {
  flex: 1;
}

.empty-state {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--vn-text-muted);
  font-family: var(--vn-font-ui, sans-serif);
}

.console-context-menu {
  position: fixed;
  z-index: 10000;
  width: 230px;
  padding: 3px;
  border: 1px solid var(--vn-border-strong);
  background: var(--vn-surface);
  box-shadow: var(--vn-shadow-2);
  color: var(--vn-text);
  -webkit-user-select: none;
  user-select: none;
}

.console-context-menu button {
  width: 100%;
  height: 26px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 9px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.console-context-menu button:hover:not(:disabled) {
  background: var(--vn-selection);
  color: var(--vn-selection-text, var(--vn-text));
}

.console-context-menu button:disabled {
  opacity: 0.4;
  cursor: default;
}

.context-menu-divider {
  height: 1px;
  margin: 3px 6px;
  background: var(--vn-border);
}
</style>
