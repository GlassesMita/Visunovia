<script setup lang="ts">
import { X } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { getCurrentProject, getProjectScenes } from '@/api/projectApi'
import { useUIStore } from '@/stores/useUIStore'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useNodeOperations } from '@/composables/useNodeOperations'

const uiStore = useUIStore()
const editorStore = useEditorStore()
const nodeGraphStore = useNodeGraphStore()
const { saveSceneGraph } = useNodeOperations()

const sceneName = ref('')
const error = ref('')
const saving = ref(false)

const suggestedName = computed(() => {
  const current = nodeGraphStore.currentSceneId
    || editorStore.currentFileName.replace(/\.lor$/i, '')
  if (!current || current === 'Untitled') return 'start_copy'
  return `${current}_copy`
})

const canSubmit = computed(() => sceneName.value.trim().length > 0 && !saving.value)

watch(
  () => uiStore.showSceneSaveAs,
  (visible) => {
    if (!visible) return
    error.value = ''
    saving.value = false
    sceneName.value = suggestedName.value
  },
  { immediate: true },
)

function normalizeSceneName(value: string): string {
  return value.trim().replace(/\.lor$/i, '').replace(/[\\/:*?"<>|]/g, '')
}

async function submit() {
  if (!canSubmit.value) return
  const sceneId = normalizeSceneName(sceneName.value)
  if (!sceneId) {
    error.value = '场景名称不能为空，且不能包含路径分隔符。'
    return
  }

  saving.value = true
  error.value = ''
  try {
    const project = await getCurrentProject()
    const projectPath = project.data?.projectPath
    if (!projectPath) throw new Error('当前没有打开的项目')

    const scenes = await getProjectScenes(projectPath)
    if (scenes.some((scene) => scene.id.toLowerCase() === sceneId.toLowerCase())) {
      throw new Error(`场景“${sceneId}”已存在，请换一个名称。`)
    }

    const saved = await saveSceneGraph(sceneId, { copyFromSceneId: nodeGraphStore.currentSceneId ?? undefined })
    if (!saved) throw new Error(editorStore.error || '另存为失败')

    window.dispatchEvent(new CustomEvent('visunovia:scene-list-changed'))
    uiStore.refreshProjectTree()
    uiStore.closeSceneSaveAs()
  } catch (err) {
    error.value = err instanceof Error ? err.message : '另存为失败'
  } finally {
    saving.value = false
  }
}

function close() {
  if (saving.value) return
  uiStore.closeSceneSaveAs()
}
</script>

<template>
  <Teleport to="body">
    <Transition name="save-as-fade">
      <div v-if="uiStore.showSceneSaveAs" class="save-as-overlay" @click.self="close">
        <section class="save-as-dialog" role="dialog" aria-modal="true" aria-labelledby="save-as-title">
          <header class="save-as-header">
            <div>
              <h3 id="save-as-title">场景另存为</h3>
              <p>把当前蓝图和场景中已保存的剧本另存为新场景。</p>
            </div>
            <button class="icon-button" type="button" aria-label="关闭" @click="close"><X :size="16" aria-hidden="true" /></button>
          </header>

          <form class="save-as-body" @submit.prevent="submit">
            <label for="save-as-name">新场景名称</label>
            <input
              id="save-as-name"
              v-model="sceneName"
              type="text"
              autofocus
              spellcheck="false"
              placeholder="例如 chapter_02"
              :disabled="saving"
            />
            <p class="hint">会创建 Scripts/Main/&lt;名称&gt;.lor。</p>
            <p v-if="error" class="error">{{ error }}</p>

            <div class="actions">
              <button type="button" :disabled="saving" @click="close">取消</button>
              <button type="submit" class="primary" :disabled="!canSubmit">
                {{ saving ? '保存中…' : '另存为' }}
              </button>
            </div>
          </form>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.save-as-overlay {
  position: fixed;
  inset: 0;
  z-index: 10030;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--vn-scrim);
  backdrop-filter: blur(5px);
}

.save-as-dialog {
  width: 480px;
  max-width: calc(100vw - 40px);
  background: var(--vn-surface);
  border: 1px solid #3a3a48;
  border-radius: 0;
  color: var(--vn-text);
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.55);
  overflow: hidden;
}

.save-as-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 18px 20px;
  background: var(--vn-bg);
  border-bottom: 1px solid #333344;
}

.save-as-header h3 {
  margin: 0;
  font-size: 17px;
}

.save-as-header p {
  margin: 5px 0 0;
  color: var(--vn-text-muted);
  font-size: 12px;
  line-height: 1.5;
}

.icon-button {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--vn-text);
  cursor: pointer;
}

.icon-button:hover {
  background: var(--vn-hover-strong);
}

.save-as-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 18px 20px 20px;
}

.save-as-body label {
  font-size: 12px;
  color: #b7bcc7;
}

.save-as-body input {
  height: 36px;
  border: 1px solid var(--vn-surface-muted);
  border-radius: 0;
  background: var(--vn-bg);
  color: #f2f2f2;
  padding: 0 11px;
  font: inherit;
}

.save-as-body input:focus {
  outline: 2px solid #7c5cff;
  outline-offset: 1px;
}

.hint {
  margin: 0;
  color: #8b93a3;
  font-size: 11px;
  line-height: 1.5;
}

.error {
  margin: 4px 0 0;
  color: var(--vn-danger);
  font-size: 12px;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 12px;
}

.actions button {
  min-width: 84px;
  height: 34px;
  border: 1px solid var(--vn-surface-muted);
  border-radius: 0;
  background: #262636;
  color: var(--vn-text);
  cursor: pointer;
}

.actions button.primary {
  background: #6d4aff;
  border-color: #6d4aff;
}

.actions button:disabled {
  opacity: 0.55;
  cursor: default;
}

.save-as-fade-enter-active,
.save-as-fade-leave-active {
  transition: opacity 0.16s ease;
}

.save-as-fade-enter-from,
.save-as-fade-leave-to {
  opacity: 0;
}
</style>
