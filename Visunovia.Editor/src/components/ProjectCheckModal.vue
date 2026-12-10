<template>
  <Transition name="project-check-fade">
    <div
      v-if="uiStore.showProjectCheck"
      class="project-check-overlay"
      data-testid="project-check-overlay"
      @click.self="uiStore.closeProjectCheck()"
    >
      <section class="project-check-panel" role="dialog" aria-modal="true" aria-labelledby="project-check-title">
        <header class="project-check-header">
          <div>
            <h2 id="project-check-title">{{ t('projectCheck.title', '项目检查') }}</h2>
            <p class="project-check-subtitle">
              {{ t('projectCheck.description', '静态检查所有场景的连线结构与变量使用，不改动任何文件。') }}
            </p>
          </div>
          <button class="icon-button" type="button" :aria-label="t('projectCheck.close', '关闭')" @click="uiStore.closeProjectCheck()"><X :size="16" aria-hidden="true" /></button>
        </header>

        <div class="project-check-toolbar">
          <button class="primary-button" type="button" :disabled="isRunning" @click="runCheck">
            {{ isRunning ? t('projectCheck.running', '检查中…') : t('projectCheck.run', '重新检查') }}
          </button>
          <nav class="project-check-tabs">
            <button
              type="button"
              class="project-check-tab"
              :class="{ active: activeTab === 'issues' }"
              data-testid="project-check-tab-issues"
              @click="activeTab = 'issues'"
            >
              {{ t('projectCheck.tabIssues', '问题') }}
              <span class="project-check-badge" :class="{ danger: result.errorCount > 0 }">{{ result.issues.length }}</span>
            </button>
            <button
              type="button"
              class="project-check-tab"
              :class="{ active: activeTab === 'variables' }"
              data-testid="project-check-tab-variables"
              @click="activeTab = 'variables'"
            >
              {{ t('projectCheck.tabVariables', '变量') }}
              <span class="project-check-badge">{{ variables.length }}</span>
            </button>
          </nav>
          <span v-if="loadError" class="project-check-error">{{ loadError }}</span>
        </div>

        <div v-if="activeTab === 'issues'" class="project-check-body">
          <p v-if="result.issues.length === 0" class="project-check-empty" data-testid="project-check-empty">
            {{ t('projectCheck.noIssues', '没有发现结构问题。') }}
          </p>
          <ul v-else class="project-check-list">
            <li
              v-for="(issue, index) in result.issues"
              :key="`${issue.code}-${issue.sceneId}-${issue.nodeId || ''}-${index}`"
              class="project-check-item"
              :class="issue.severity"
              :data-code="issue.code"
            >
              <div class="project-check-item-main">
                <span class="project-check-severity">{{ issue.severity === 'error' ? '错误' : '警告' }}</span>
                <span class="project-check-message">{{ issue.message }}</span>
              </div>
              <div class="project-check-item-meta">
                <code>{{ issue.code }}</code>
                <span>{{ issue.sceneId }}</span>
                <button
                  v-if="issue.sceneId"
                  type="button"
                  class="project-check-jump"
                  @click="jumpToScene(issue.sceneId)"
                >打开场景</button>
              </div>
            </li>
          </ul>
        </div>

        <div v-else class="project-check-body">
          <table v-if="variables.length > 0" class="project-check-table">
            <thead>
              <tr>
                <th>{{ t('projectCheck.variableName', '变量') }}</th>
                <th>{{ t('projectCheck.variableWrites', '写入') }}</th>
                <th>{{ t('projectCheck.variableReads', '读取') }}</th>
                <th>{{ t('projectCheck.variablePersistent', '持久') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="variable in variables" :key="variable.name" :data-variable="variable.name">
                <td><code>{{ variable.name }}</code></td>
                <td>{{ variable.writes.length }}</td>
                <td>{{ variable.reads.length }}</td>
                <td>
                  <span v-if="variable.persistent" class="project-check-tag">{{ t('projectCheck.persistentYes', '跨周目') }}</span>
                  <span v-else class="project-check-tag muted">{{ t('projectCheck.persistentNo', '本周目') }}</span>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else class="project-check-empty">{{ t('projectCheck.noVariables', '项目里还没有用到变量。') }}</p>
        </div>
      </section>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { X } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useUIStore } from '@/stores/useUIStore'
import { useCharacterStore } from '@/stores/useCharacterStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useNodeOperations } from '@/composables/useNodeOperations'
import { resourceApi, sceneGraphApi } from '@/api'
import { useLocalization } from '@/composables/useLocalization'
import { collectVariables, lintProject, type LintScene } from '@/graph/sceneLint.mjs'

const { t } = useLocalization()

const uiStore = useUIStore()
const characterStore = useCharacterStore()
const nodeGraphStore = useNodeGraphStore()
// 与场景管理器走同一条加载路径，避免这里另写一份「打开场景」逻辑
const { loadSceneGraph, saveSceneGraph } = useNodeOperations()

const activeTab = ref<'issues' | 'variables'>('issues')
const isRunning = ref(false)
const loadError = ref('')
const scenes = ref<LintScene[]>([])
const result = ref({ issues: [] as any[], errorCount: 0, warningCount: 0 })

const variables = computed(() => collectVariables(scenes.value))

async function loadScenes() {
  const list = await sceneGraphApi.list()
  // apiClient 返回 axios response；后端包装是 { success, data }，两种形态都兜住
  const payload = list?.data?.data ?? list?.data ?? []
  const ids: string[] = Array.isArray(payload) ? payload.map(String) : []
  const loaded: LintScene[] = []
  for (const id of ids) {
    try {
      const response = await sceneGraphApi.get(id)
      const graph = response?.data?.data ?? response?.data
      if (!graph) continue
      loaded.push({
        id,
        name: graph.name,
        nodes: Array.isArray(graph.nodes) ? graph.nodes : [],
        connections: Array.isArray(graph.connections) ? graph.connections : [],
      })
    } catch (error) {
      // 单个场景读失败不影响其它场景的检查结果
      loadError.value = `场景 ${id} 读取失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
  scenes.value = loaded
}

async function loadAssets() {
  try {
    const payload = await resourceApi.list()
    // 后端直接把扫描结果当 data 返回（没有 {success,data} 包裹），两种形态都兜住
    return (payload as any)?.data ?? payload ?? null
  } catch {
    // 资源清单读不到时跳过资源检查，不影响结构检查结果
    return null
  }
}

async function runCheck() {
  if (isRunning.value) return
  isRunning.value = true
  loadError.value = ''
  try {
    await loadScenes()
    result.value = lintProject(
      {
        scenes: scenes.value,
        characters: characterStore.characters.map((character) => character.id),
      },
      { assets: await loadAssets() },
    )
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error)
  } finally {
    isRunning.value = false
  }
}

async function jumpToScene(sceneId: string) {
  const currentSceneId = nodeGraphStore.currentSceneId
  // P1-5：切场景前先保存当前蓝图。旧实现直接 loadSceneGraph，30 秒自动保存
  // 窗口内的改动会被清图逻辑静默丢弃。
  if (nodeGraphStore.isDirty && !currentSceneId) {
    if (!window.confirm('当前蓝图尚未保存，继续打开其他场景会丢失这些改动。是否继续？')) return
  }
  if (nodeGraphStore.isDirty && currentSceneId && currentSceneId !== sceneId) {
    const saved = await saveSceneGraph(currentSceneId)
    if (!saved) {
      loadError.value = '当前场景保存失败，已取消跳转（请先处理保存错误）。'
      return
    }
  }
  if (currentSceneId === sceneId) {
    uiStore.closeProjectCheck()
    return
  }
  uiStore.closeProjectCheck()
  const loaded = await loadSceneGraph(sceneId)
  if (!loaded) loadError.value = `场景 ${sceneId} 打开失败，请查看控制台或重新加载。`
}

// 每次打开都重新检查：面板展示的必须是当前磁盘上的图，不能是上次的缓存
watch(() => uiStore.showProjectCheck, (open) => {
  if (open) void runCheck()
})
</script>

<style scoped>
.project-check-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(6, 8, 14, 0.6);
  backdrop-filter: blur(3px);
}

.project-check-panel {
  display: flex;
  flex-direction: column;
  width: min(760px, 92vw);
  max-height: 82vh;
  background: var(--panel-bg, var(--vn-bg));
  color: var(--text-primary, #e9edf3);
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
  border-radius: 0;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
  overflow: hidden;
}

.project-check-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px 10px;
  border-bottom: 1px solid var(--border-color, rgba(255, 255, 255, 0.08));
}

.project-check-header h2 {
  margin: 0;
  font-size: 16px;
}

.project-check-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  opacity: 0.7;
}

.project-check-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 20px;
}

.project-check-tabs {
  display: flex;
  gap: 6px;
}

.project-check-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  font-size: 12px;
  color: inherit;
  background: transparent;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 0;
  cursor: pointer;
}

.project-check-tab.active {
  background: rgba(76, 155, 255, 0.18);
  border-color: rgba(76, 155, 255, 0.6);
}

.project-check-badge {
  min-width: 18px;
  padding: 0 5px;
  font-size: 11px;
  line-height: 16px;
  text-align: center;
  background: var(--vn-hover-strong);
  border-radius: 0;
}

.project-check-badge.danger {
  background: rgba(255, 77, 79, 0.85);
  color: var(--vn-text);
}

.project-check-error {
  font-size: 12px;
  color: var(--vn-danger);
}

.project-check-body {
  flex: 1;
  min-height: 120px;
  padding: 0 20px 18px;
  overflow: auto;
}

.project-check-empty {
  padding: 28px 0;
  font-size: 13px;
  text-align: center;
  opacity: 0.65;
}

.project-check-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.project-check-item {
  padding: 9px 12px;
  margin-bottom: 8px;
  font-size: 13px;
  border-left: 3px solid rgba(255, 255, 255, 0.2);
  background: var(--vn-hover);
  border-radius: 0;
}

.project-check-item.error {
  border-left-color: #ff4d4f;
}

.project-check-item.warning {
  border-left-color: #faad14;
}

.project-check-item-main {
  display: flex;
  gap: 8px;
  align-items: baseline;
}

.project-check-severity {
  flex: none;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 0;
  background: var(--vn-hover-strong);
}

.project-check-item-meta {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-top: 5px;
  font-size: 11px;
  opacity: 0.72;
}

.project-check-jump {
  padding: 2px 8px;
  font-size: 11px;
  color: inherit;
  background: rgba(76, 155, 255, 0.18);
  border: 1px solid rgba(76, 155, 255, 0.5);
  border-radius: 0;
  cursor: pointer;
}

.project-check-table {
  width: 100%;
  font-size: 13px;
  border-collapse: collapse;
}

.project-check-table th,
.project-check-table td {
  padding: 7px 8px;
  text-align: left;
  border-bottom: 1px solid var(--vn-border);
}

.project-check-tag {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 0;
  background: rgba(82, 196, 26, 0.25);
}

.project-check-tag.muted {
  background: var(--vn-hover-strong);
}

.project-check-fade-enter-active,
.project-check-fade-leave-active {
  transition: opacity 0.15s ease;
}

.project-check-fade-enter-from,
.project-check-fade-leave-to {
  opacity: 0;
}
</style>
