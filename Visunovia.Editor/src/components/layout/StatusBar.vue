<template>
  <div class="status-bar">
    <div class="status-left">
      <span v-if="editorStore.isModified" class="status-item modified">
        <Circle :size="8" fill="currentColor" aria-hidden="true" />
        {{ t('common.modified') || 'Modified' }}
      </span>
      <span class="status-item">{{ statusMessage }}</span>
      <span v-if="displayError" class="status-item error" :title="displayError">
        <TriangleAlert :size="13" aria-hidden="true" />
        {{ displayError }}
      </span>
    </div>
    <div class="status-right">
      <span class="status-item" title="Node count">
        <Workflow :size="13" aria-hidden="true" />
        {{ nodeCount }} {{ t('common.nodes') || 'nodes' }}
      </span>
      <span v-if="connectionCount > 0" class="status-item" title="Connection count">
        <Link2 :size="13" aria-hidden="true" />
        {{ connectionCount }}
      </span>
      <button type="button" class="status-item language" :title="t('settings.language')" @click="toggleLanguage">
        <Languages :size="13" aria-hidden="true" />
        {{ currentLanguageLabel }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { AlertTriangle as TriangleAlert, Circle, Languages, Link2, Workflow } from 'lucide-vue-next'
import { useLocalization } from '@/composables/useLocalization'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useEditorStore } from '@/stores/useEditorStore'

const { t, currentLanguage, changeLanguage } = useLocalization()
const nodeGraphStore = useNodeGraphStore()
const editorStore = useEditorStore()

const statusMessage = computed(() => {
  if (editorStore.isLoading) return t('app.loading') || 'Loading...'
  if (displayError.value) return ''
  return t('status.ready') || 'Ready'
})

// 保存失败/场景冲突/加载不完整不一定写进 editorStore.error（自动保存走 store 内部），
// 状态栏统一兜住，避免"界面看起来一切正常，实际没存上"。
const displayError = computed(() => {
  if (editorStore.error) return editorStore.error
  if (nodeGraphStore.loadIncomplete) return nodeGraphStore.incompleteReason || '场景加载不完整，保存已禁用'
  return nodeGraphStore.saveError || ''
})

const currentLanguageLabel = computed(() => {
  const lang = currentLanguage.value
  return lang.startsWith('zh') ? '中文' : lang.startsWith('ja') ? '日本語' : 'EN'
})

const nodeCount = computed(() => nodeGraphStore.nodeCount)
const connectionCount = computed(() => nodeGraphStore.connectionCount)

async function toggleLanguage() {
  const current = currentLanguage.value
  const newLang = current.startsWith('zh') ? 'en-US' : 'zh-CN'
  await changeLanguage(newLang)
}
</script>

<style scoped>
.status-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  height: 100%;
  gap: 8px;
  padding: 0 6px 0 10px;
  background: var(--vn-panel-header);
  color: var(--vn-text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  flex: 1;
  min-width: 0;
}

.status-left,
.status-right {
  display: flex;
  align-items: center;
  height: 100%;
}

.status-left {
  min-width: 0;
  gap: 10px;
}

.status-right {
  flex-shrink: 0;
}

.status-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.status-item:empty {
  display: none;
}

.status-right .status-item {
  height: 100%;
  padding: 0 9px;
  border-inline-start: 1px solid var(--vn-divider, var(--vn-border));
}

.status-item.modified {
  color: var(--vn-warning);
  font-weight: 600;
}

.status-item.error {
  color: var(--vn-danger);
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-item.error svg {
  display: inline-block;
  margin-inline-end: 4px;
  vertical-align: text-bottom;
}

.status-item.language {
  cursor: pointer;
  background: transparent;
  color: var(--vn-text-soft);
  font-weight: 500;
  transition: background-color 0.1s ease, color 0.1s ease;
}

.status-item.language:hover {
  background: var(--vn-hover-strong);
  color: var(--vn-text);
}
</style>
