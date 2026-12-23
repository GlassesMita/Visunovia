<template>
  <div class="script-panel" data-testid="script-panel">
    <aside class="script-list" :aria-label="t('panels.script', '剧本')">
      <header class="script-list-header">
        <span>{{ t('script.files', '剧本文件') }}</span>
        <button type="button" class="script-icon-button" :title="t('script.new', '新建剧本')" :disabled="creating" @click="createScript">
          <Plus :size="14" aria-hidden="true" />
        </button>
        <button type="button" class="script-icon-button" :title="t('script.refresh', '刷新列表')" :disabled="loadingList" @click="refreshList()">
          <RefreshCw :size="14" aria-hidden="true" />
        </button>
      </header>

      <label v-if="scripts.length || fileFilter" class="script-list-filter">
        <Search :size="14" aria-hidden="true" />
        <input v-model="fileFilter" type="search" :aria-label="t('script.filterFiles', '筛选剧本')" :placeholder="t('script.filterFiles', '筛选剧本')" />
      </label>

      <ul v-if="filteredScripts.length" class="script-list-items">
        <li
          v-for="item in filteredScripts"
          :key="item.path"
          class="script-list-item"
          :class="{ active: item.path === currentPath }"
          :data-script="item.name"
        >
          <button
            type="button"
            class="script-list-open"
            :title="item.path"
            :aria-current="item.path === currentPath ? 'page' : undefined"
            :disabled="deletingPath === item.path"
            @click="openScript(item, true)"
          >
            <FileText :size="15" aria-hidden="true" />
            <span class="script-list-name">{{ item.name }}</span>
            <span v-if="isBuffered(item.path)" class="script-list-dirty" :title="t('script.dirty', '未保存')">
              <Circle :size="7" fill="currentColor" aria-hidden="true" />
            </span>
          </button>
          <template v-if="!item.sceneId && pendingDelete === item.path">
            <button
              type="button"
              class="script-list-remove confirm"
              :title="t('script.confirmDelete', '确认删除')"
              :disabled="saving || !!deletingPath"
              @click="removeScript(item)"
            >{{ t('script.confirm', '确认') }}</button>
            <button type="button" class="script-list-remove" :title="t('script.cancel', '取消')" @click="pendingDelete = ''">
              <X :size="13" aria-hidden="true" />
            </button>
          </template>
          <button v-else-if="!item.sceneId" type="button" class="script-list-remove" :title="t('script.delete', '删除')" :disabled="!!deletingPath" @click="pendingDelete = item.path">
            <Trash2 :size="13" aria-hidden="true" />
          </button>
        </li>
      </ul>

      <p v-else class="script-list-empty">
        {{ loadingList ? t('app.loading', '正在加载…') : fileFilter ? t('script.noMatchingFiles', '没有匹配的剧本') : t('script.emptyList', '还没有场景，点 ＋ 新建一个 .lor') }}
      </p>
    </aside>

    <section class="script-main">
      <div class="script-toolbar">
        <div class="script-current" :title="currentPath">
          <FileText v-if="currentPath" :size="15" aria-hidden="true" />
          <span class="script-current-name">{{ currentName || t('script.none', '未打开脚本') }}</span>
          <span v-if="dirty" class="script-dirty" :title="t('script.dirty', '未保存')">
            <Circle :size="7" fill="currentColor" aria-hidden="true" />
          </span>
        </div>
        <div class="script-action-group">
          <button type="button" class="script-button primary" :disabled="!canRunWorkspaceCommand('save')" :title="t('script.save', '保存') + ' (' + shortcutLabel('Ctrl+S') + ')'" @click="saveScript">
            <Save :size="15" aria-hidden="true" />{{ saving ? t('script.saving', '保存中…') : t('script.save', '保存') }}
          </button>
          <button type="button" class="script-button" :disabled="!currentPath || running || scriptReadOnly" :title="t('script.run', '试跑') + ' (' + shortcutLabel('Ctrl+Enter') + ')'" @click="runScript">
            <Play :size="15" aria-hidden="true" />{{ t('script.run', '试跑') }}
          </button>
        </div>
        <div v-if="linkedDraft && (linkedDraft.snapshot.sourceOutOfDate || linkedDraft.conflict)" class="script-action-group">
          <button type="button" class="script-button" :disabled="importing || saving" @click="refreshSourceFromBlueprint">
            <RefreshCw :size="15" aria-hidden="true" />{{ t('script.refreshFromBlueprint', '从蓝图更新剧本') }}
          </button>
        </div>
        <div v-else-if="currentPath && !linkedDraft" class="script-action-group script-transfer-actions">
          <input
            v-model="exportSceneId"
            class="script-export-id"
            :placeholder="t('script.exportIdPlaceholder', '场景 ID')"
            :aria-label="t('script.exportIdPlaceholder', '场景 ID')"
            :title="t('script.exportIdPlaceholder', '场景 ID')"
          />
          <button type="button" class="script-button" :disabled="!currentPath || exporting" @click="exportToScene">
            <FileOutput :size="15" aria-hidden="true" />{{ t('script.attachLegacy', '复制到 LOR 场景') }}
          </button>
        </div>
      </div>

      <div class="script-code-area">
        <div ref="editorHost" class="script-editor-host" @keydown.capture="handleEditorKeyDown" />
        <p v-if="!currentPath" class="script-editor-empty">{{ t('script.none', '未打开脚本') }}</p>
      </div>

      <section v-if="outputView" class="script-feedback">
        <ul v-if="outputView === 'issues' && diagnostics.length" class="script-issues" :aria-label="t('script.diagnostics', '诊断')">
          <li v-for="(issue, index) in diagnostics.slice(0, 200)" :key="issue.code + '-' + issue.line + '-' + index" :class="issue.severity">
            <button type="button" class="script-issue-entry" @click="revealLine(issue.line)">
              <component :is="issue.severity === 'error' ? CircleAlert : TriangleAlert" :size="14" aria-hidden="true" />
              <span class="script-issue-line">{{ issue.line }}</span>
              <span class="script-issue-message">{{ issue.message }}</span>
              <code>{{ issue.code }}</code>
            </button>
          </li>
        </ul>
        <div v-else-if="outputView === 'transcript'" class="script-transcript" :aria-label="t('script.output', '试跑输出')">
          <p v-if="!transcript.length" class="script-output-empty">{{ running ? t('app.loading', '正在加载…') : t('script.noOutput', '暂无试跑输出') }}</p>
          <ol v-else>
            <li v-for="(line, index) in transcript" :key="index" :class="line.kind">{{ line.text }}</li>
          </ol>
        </div>
        <p v-else class="script-output-empty">{{ t('script.noIssues', '没有诊断问题') }}</p>
      </section>

      <footer class="script-status">
        <div class="script-output-tabs">
          <button type="button" class="script-status-toggle" :aria-pressed="outputView === 'issues'" @click="toggleOutput('issues')">
            <component :is="errorCount > 0 ? CircleAlert : TriangleAlert" :class="{ 'status-error': errorCount > 0, 'status-warning': warningCount > 0 && errorCount === 0 }" :size="14" aria-hidden="true" />
            {{ t('script.issueSummary', '错误 {e} · 警告 {w}').replace('{e}', String(errorCount)).replace('{w}', String(warningCount)) }}
          </button>
          <button type="button" class="script-output-toggle" :aria-pressed="outputView === 'transcript'" :title="t('script.transcript', '试跑结果')" @click="toggleOutput('transcript')">
            <Terminal :size="14" aria-hidden="true" />{{ t('script.output', '试跑输出') }}
          </button>
          <button v-if="outputView" type="button" class="script-icon-button script-output-close" :aria-label="t('common.close', '关闭')" @click="outputView = null">
            <X :size="14" aria-hidden="true" />
          </button>
        </div>
        <span class="script-status-message" role="status" :title="statusMessage || statsLine">{{ statusMessage || statsLine }}</span>
        <span v-if="cursorPosition && currentPath" class="script-cursor">
          {{ t('script.cursor', '行 {line}，列 {column}').replace('{line}', String(cursorPosition.lineNumber)).replace('{column}', String(cursorPosition.column)) }}
        </span>
        <div
          v-if="languageMode"
          ref="languagePicker"
          class="script-language"
          @focusout="handleLanguagePickerFocusOut"
          @keydown.esc.stop.prevent="closeLanguagePicker(true)"
        >
          <button
            ref="languageToggle"
            type="button"
            class="script-language-toggle"
            data-testid="script-language-mode"
            :title="languagePickerLabel"
            :aria-label="languagePickerLabel + ' · ' + languageLabels[languageMode]"
            aria-haspopup="menu"
            :aria-expanded="languagePickerOpen"
            :aria-controls="languagePickerOpen ? languageMenuId : undefined"
            :disabled="scriptReadOnly"
            @click="toggleLanguagePicker"
          >
            {{ languageLabels[languageMode] }}
            <ChevronUp :size="12" aria-hidden="true" />
          </button>
          <div
            v-if="languagePickerOpen"
            :id="languageMenuId"
            class="script-language-menu"
            role="menu"
            :aria-label="languagePickerLabel"
            @keydown.up.stop.prevent="moveLanguagePickerFocus(-1)"
            @keydown.down.stop.prevent="moveLanguagePickerFocus(1)"
          >
            <button
              v-for="(label, language) in languageLabels"
              :key="language"
              type="button"
              class="script-language-option"
              role="menuitemradio"
              :aria-checked="language === languageMode"
              @click="switchLanguageMode(language)"
            >
              <Check :size="13" :class="{ 'script-language-unchecked': language !== languageMode }" aria-hidden="true" />
              {{ label }}
            </button>
          </div>
        </div>
      </footer>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, shallowRef, useId, watch } from 'vue'
import { onClickOutside } from '@vueuse/core'
import {
  AlertCircle as CircleAlert,
  AlertTriangle as TriangleAlert,
  Check,
  ChevronUp,
  Circle,
  FileOutput,
  FileText,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-vue-next'
import * as monaco from 'monaco-editor'
import { resourceApi, sceneVnsApi, scriptApi, type SceneVnsDocument, type SceneVnsEdit } from '@/api'
import { getCurrentProject, getProjectScenes } from '@/api/projectApi'
import { useNodeOperations } from '@/composables/useNodeOperations'
import { useCharacterStore } from '@/stores/useCharacterStore'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useUIStore } from '@/stores/useUIStore'
import { useLocalization } from '@/composables/useLocalization'
import { compileVns } from '@/script/vnsCompile.mjs'
import { decompileSceneGraph } from '@/script/vnsDecompile.mjs'
import { formatVns } from '@/script/vnsFormat.mjs'
import { formatSceneGraphLayout } from '@/graph/autoLayout'
import { registerScriptWorkspaceCommands, type ScriptWorkspaceCommand } from '@/script/workspaceCommands'
import { matchesShortcut, shortcutLabel } from '@/utils/editorShortcuts'
import { getVnsLanguage, getVnsLanguageEdit, VNS_TEMPLATE } from '@/script/vnsLanguage.mjs'
import {
  applyVnsMarkers,
  registerVnsLanguage,
  resolveVnsMonacoTheme,
  setVnsSymbolsProvider,
  VNS_LANGUAGE_ID,
} from '@/script/vnsMonaco'
import type { VnsCompletionSymbols } from '@/script/vnsMonaco'
import type { VnsDiagnostic, VnsLanguage } from '@/script/vnsLanguage.mjs'
// 试跑直接用共享核心的解释器：同一份引擎，剧本与蓝图的行为不会漂移
import { GameRuntime, normalizeSceneGraph, SceneRunner } from '@core'

const { t } = useLocalization()
const characterStore = useCharacterStore()
const graphStore = useNodeGraphStore()
const uiStore = useUIStore()
const { loadSceneGraph, writeSceneDocument } = useNodeOperations()

interface ScriptListItem {
  path: string
  name: string
  sceneId?: string
}

function sceneScript(sceneId: string): ScriptListItem {
  return { path: `Scripts/Main/${sceneId}.lor`, name: `${sceneId}.lor`, sceneId }
}

const scripts = ref<ScriptListItem[]>([])
const projectPath = ref('')
const currentPath = ref('')
const currentName = ref('')
const dirty = ref(false)
const loadingList = ref(false)
const creating = ref(false)
const saving = ref(false)
const running = ref(false)
const importing = ref(false)
const exporting = ref(false)
const pendingDelete = ref('')
const deletingPath = ref('')
const fileFilter = ref('')
const exportSceneId = ref('')
const statusMessage = ref('')
type OutputView = 'issues' | 'transcript'
const outputView = ref<OutputView | null>(null)
const diagnostics = ref<VnsDiagnostic[]>([])
const stats = ref<{ nodes: number; dialogues: number; choices: number; labels: number } | null>(null)
const transcript = ref<Array<{ kind: string; text: string }>>([])

/** 每份剧本独立保留文本模型、撤销记录及上次光标位置。 */
interface OpenScriptDocument {
  model: monaco.editor.ITextModel
  name: string
  savedVersion: number
  viewState: monaco.editor.ICodeEditorViewState | null
  linked?: LinkedSceneDraft
}

interface LinkedSceneDraft {
  snapshot: SceneVnsDocument
  baseSource: string
  canProject: boolean
  conflict: boolean
  refreshing: boolean
  replacedSource?: string
  layoutRequested: boolean
}

const documents = new Map<string, OpenScriptDocument>()
const projectSelections = new Map<string, string>()
const currentDocument = shallowRef<OpenScriptDocument | null>(null)
const bufferVersion = ref(0)
const cursorPosition = shallowRef<monaco.Position | null>(null)

let workspaceRequest = 0
let listRequest = 0
let openRequest = 0
let openingPath = ''

function isBuffered(path: string) {
  void bufferVersion.value
  return hasChanges(documents.get(documentKey(path)))
}

function hasChanges(document?: OpenScriptDocument) {
  return Boolean(document && (document.linked?.layoutRequested || document.linked?.refreshing
    || document.model.getAlternativeVersionId() !== document.savedVersion))
}

function dirtyVersion() {
  const drafts = [...documents].filter(([, document]) => hasChanges(document))
  return drafts.length ? JSON.stringify(drafts.map(([key, document]) => [key, document.model.getVersionId()])) : ''
}

async function saveAll() {
  const project = projectPath.value
  for (const item of [...scripts.value]) {
    if (project !== projectPath.value || saving.value || importing.value) return
    if (!isBuffered(item.path)) continue
    if (currentPath.value !== item.path) await openScript(item)
    if (project !== projectPath.value || currentPath.value !== item.path) return
    await saveScript()
    if (isBuffered(item.path)) return
  }
}

function documentKey(path: string) {
  return projectPath.value + '\u0000' + path
}

function updateDirtyState() {
  bufferVersion.value++
  dirty.value = isBuffered(currentPath.value)
}

function toggleOutput(view: OutputView) {
  outputView.value = outputView.value === view ? null : view
}

const editorHost = ref<HTMLElement | null>(null)
const editor = shallowRef<monaco.editor.IStandaloneCodeEditor | null>(null)
const model = computed(() => currentDocument.value?.model ?? null)
const linkedDraft = computed(() => {
  void bufferVersion.value
  return currentDocument.value?.linked
})
const scriptReadOnly = computed(() => {
  void bufferVersion.value
  const draft = linkedDraft.value
  return Boolean(draft && (draft.conflict || !draft.canProject || (draft.snapshot.sourceOutOfDate && !draft.refreshing)))
})
const languagePicker = ref<HTMLElement | null>(null)
const languageToggle = ref<HTMLButtonElement | null>(null)
const languagePickerOpen = ref(false)
const languageMenuId = useId()
const languageLabels: Record<VnsLanguage, string> = { en: 'English', 'zh-CN': '简体中文' }
const languagePickerLabel = computed(() => t('script.languageMode', '切换剧本语言模式'))
const languageMode = computed(() => {
  void bufferVersion.value
  return model.value ? getVnsLanguage(model.value.getValue()) : null
})
onClickOutside(languagePicker, () => closeLanguagePicker())

const assets = ref<Record<string, string[]>>({})

const filteredScripts = computed(() => {
  const query = fileFilter.value.trim().toLocaleLowerCase()
  return query ? scripts.value.filter((item) => item.name.toLocaleLowerCase().includes(query)) : scripts.value
})
const errorCount = computed(() => diagnostics.value.filter((item) => item.severity === 'error').length)
const warningCount = computed(() => diagnostics.value.filter((item) => item.severity === 'warning').length)
const statsLine = computed(() => {
  if (!stats.value) return ''
  return t('script.stats', '节点 {n} · 台词 {d} · 选择 {c} · 标记 {l}')
    .replace('{n}', String(stats.value.nodes))
    .replace('{d}', String(stats.value.dialogues))
    .replace('{c}', String(stats.value.choices))
    .replace('{l}', String(stats.value.labels))
})

// ---------------------------------------------------------------------------
// 符号：角色 / 标记 / 变量 / 资源，供补全使用
// ---------------------------------------------------------------------------
function currentSymbols(): VnsCompletionSymbols {
  const source = model.value?.getValue() || ''
  const roster = characterSymbols()
  const compiled = compileVns(source, { sceneId: 'symbols', characters: roster.characters })
  const labels: string[] = []
  const variables: string[] = []
  for (const node of compiled.graph.nodes) {
    if (node.type === 'LabelNode') labels.push(String(node.data.labelName || ''))
    if (node.type === 'LogicNode' && (node.data.subType === 'setVariable' || node.data.subType === 'setPersistent')) {
      variables.push(String(node.data.varName || ''))
    }
  }
  return {
    characters: roster.characters,
    labels: labels.filter(Boolean),
    variables: [...new Set(variables.filter(Boolean))],
    expressions: roster.expressions,
    assets: {
      backgrounds: assets.value.backgrounds || [],
      bgm: assets.value.bgm || [],
      sfx: assets.value.sfx || [],
      voices: assets.value.voice || [],
    },
    scenes: [],
  }
}

/** 角色表 → 补全符号：表情来自显式配置 + 立绘文件名约定 */
function characterSymbols() {
  const spriteName = (path: string) => {
    const file = String(path || '').split(/[\\/]/).pop() || ''
    return file.replace(/\.[^.]+$/, '')
  }
  const expressionPool = new Set<string>()
  const characters = characterStore.characters.map((character) => {
    const names = new Set<string>(Object.keys(character.expressions || {}).filter(Boolean))
    for (const sprite of character.sprites || []) {
      const base = spriteName(sprite)
      if (base) names.add(base)
    }
    const expressions = [...names]
    for (const name of expressions) expressionPool.add(name)
    return {
      id: character.displayId || character.id,
      name: character.displayId || character.id,
      expressions,
    }
  })
  return { characters, expressions: [...expressionPool] }
}

// ---------------------------------------------------------------------------
// 诊断
// ---------------------------------------------------------------------------
let diagnoseTimer: number | undefined

function diagnose() {
  if (!model.value) return
  const result = compileVns(model.value.getValue(), { sceneId: 'preview', characters: characterSymbols().characters })
  diagnostics.value = result.diagnostics
  stats.value = { nodes: result.stats.nodes, dialogues: result.stats.dialogues, choices: result.stats.choices, labels: result.stats.labels }
  applyVnsMarkers(monaco, model.value, result.diagnostics)
}

function scheduleDiagnose() {
  if (diagnoseTimer) window.clearTimeout(diagnoseTimer)
  diagnoseTimer = window.setTimeout(diagnose, 250)
}

function revealLine(line: number) {
  const instance = editor.value
  if (!instance) return
  instance.revealLineInCenter(line)
  instance.setPosition({ lineNumber: line, column: 1 })
  instance.focus()
}

// ---------------------------------------------------------------------------
// 文件操作
// ---------------------------------------------------------------------------
async function refreshList() {
  const request = ++listRequest
  const project = projectPath.value
  loadingList.value = true
  try {
    const [scenes, legacy] = await Promise.all([getProjectScenes(project), scriptApi.list()])
    if (request === listRequest && projectPath.value === project) {
      scripts.value = [...scenes.map(({ id }) => sceneScript(id)), ...(legacy.data?.scripts || [])]
    }
  } catch (error) {
    if (request === listRequest) statusMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (request === listRequest) loadingList.value = false
  }
}

async function refreshWorkspace() {
  const request = ++workspaceRequest
  try {
    const project = await getCurrentProject()
    if (request !== workspaceRequest) return
    const nextProject = project.data?.projectPath || ''
    const switchedProject = nextProject !== projectPath.value
    if (switchedProject) {
      projectPath.value = nextProject
      closeCurrentScript()
      scripts.value = []
      fileFilter.value = ''
      assets.value = {}
    }
    if (!nextProject) return

    if (switchedProject) {
      void resourceApi.list().then((result) => {
        if (projectPath.value === nextProject) assets.value = result as unknown as Record<string, string[]>
      }).catch(() => {})
    }
    await refreshList()
    if (request === workspaceRequest && !currentPath.value && !openingPath && scripts.value.length) {
      const previous = projectSelections.get(nextProject)
      const activeScene = scripts.value.find((item) => item.sceneId && item.sceneId === graphStore.currentSceneId)
      await openScript(activeScene ?? scripts.value.find((item) => item.path === previous) ?? scripts.value[0])
    }
  } catch (error) {
    if (request === workspaceRequest) statusMessage.value = error instanceof Error ? error.message : String(error)
  }
}

function projectSceneSource(snapshot: SceneVnsDocument, language?: VnsLanguage) {
  const result = decompileSceneGraph(snapshot.graph, { language })
  // 只有 error 级诊断才代表「无法用 VNS 表达」。warning（例如某个节点退化成注释、
  // 台词折行）不影响可编辑性：此前把任何诊断都当成不可表达，会导致含输入节点或
  // 自定义事件的场景被整份锁成只读，用户连普通台词都改不了。
  const blocking = result.diagnostics.filter((item) => item.severity === 'error')
  return { source: result.source, representable: blocking.length === 0 }
}

function initialSceneDraft(snapshot: SceneVnsDocument): LinkedSceneDraft {
  const projection = snapshot.content === null ? projectSceneSource(snapshot) : null
  return shallowReactive({
    snapshot,
    baseSource: snapshot.content ?? projection?.source ?? '',
    canProject: projection?.representable ?? true,
    conflict: false,
    refreshing: false,
    layoutRequested: false,
  })
}

function showLinkedSceneStatus(document: OpenScriptDocument) {
  const draft = document.linked
  if (draft?.conflict) {
    statusMessage.value = t('script.lorConflict', '场景已有更新，草稿已保留。可从蓝图更新剧本。')
  } else if (draft?.snapshot.sourceOutOfDate && !draft.refreshing) {
    statusMessage.value = t('script.lorSourceStale', '蓝图内容已更新，请先从蓝图更新剧本。')
  } else if (draft && !draft.canProject) {
    statusMessage.value = t('script.lorProjection', '此蓝图含有无法用 VNS 表达的节点，剧本为只读预览。')
  } else {
    statusMessage.value = ''
  }
}

async function ensureBlueprintScene(sceneId: string) {
  if (!graphStore.editor || graphStore.currentSceneId === sceneId) return true
  if (graphStore.isLoadingScene || !await useEditorStore().prepareSceneSwitch()) {
    statusMessage.value = t('script.lorSaveBlueprint', '请先保存蓝图或等场景载入完成。')
    return false
  }
  if (await loadSceneGraph(sceneId)) return true
  statusMessage.value = t('script.lorOpenFailed', '无法打开关联的蓝图场景。')
  return false
}

async function openScript(item: ScriptListItem, focus = false) {
  const { path, sceneId } = item
  const instance = editor.value
  if (!instance || !projectPath.value || deletingPath.value === path) return
  if (openingPath === path) return
  const request = ++openRequest
  openingPath = path
  try {
    if (sceneId && focus && !await ensureBlueprintScene(sceneId)) return
    if (request !== openRequest) return

    const key = documentKey(path)
    let document = documents.get(key)
    const snapshot = sceneId ? await sceneVnsApi.read(sceneId) : null
    if (request !== openRequest) return
    if (!document) {
      const linked = snapshot ? initialSceneDraft(snapshot) : undefined
      const content = linked ? linked.baseSource : (await scriptApi.read(path)).data?.content ?? ''
      if (request !== openRequest) return
      const scriptModel = monaco.editor.createModel(content, VNS_LANGUAGE_ID)
      scriptModel.updateOptions({ tabSize: 2, insertSpaces: true })
      document = {
        model: scriptModel,
        name: item.name,
        savedVersion: scriptModel.getAlternativeVersionId(),
        viewState: null,
        linked,
      }
      documents.set(key, document)
    } else if (snapshot && document.linked && document.linked.snapshot.revision !== snapshot.revision
      && !(saving.value && currentDocument.value === document)) {
      if (isBuffered(path)) {
        const previous = document.linked.snapshot
        const canKeepDraft = previous.content !== null && snapshot.content === previous.content
          && !previous.sourceOutOfDate && !snapshot.sourceOutOfDate
        if (canKeepDraft) document.linked.snapshot = snapshot
        document.linked.conflict = !canKeepDraft
      } else {
        const updated = initialSceneDraft(snapshot)
        document.linked = updated
        if (document.model.getValue() !== updated.baseSource) document.model.setValue(updated.baseSource)
        document.savedVersion = document.model.getAlternativeVersionId()
      }
    }

    if (currentDocument.value === document) {
      instance.updateOptions({ readOnly: scriptReadOnly.value })
      if (focus) instance.focus()
      updateDirtyState()
      showLinkedSceneStatus(document)
      diagnose()
      return
    }

    if (currentDocument.value) currentDocument.value.viewState = instance.saveViewState()
    currentPath.value = path
    currentName.value = document.name
    currentDocument.value = document
    projectSelections.set(projectPath.value, path)
    instance.setModel(document.model)
    instance.updateOptions({ readOnly: scriptReadOnly.value })
    if (document.viewState) instance.restoreViewState(document.viewState)
    cursorPosition.value = instance.getPosition()
    if (focus) instance.focus()
    updateDirtyState()
    transcript.value = []
    showLinkedSceneStatus(document)
    exportSceneId.value = `script-${document.name.replace(/\.vns$/i, '')}`
    diagnose()
  } catch (error) {
    if (request === openRequest) statusMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (request === openRequest) openingPath = ''
  }
}

function closeCurrentScript() {
  openRequest++
  openingPath = ''
  if (currentDocument.value) currentDocument.value.viewState = editor.value?.saveViewState() ?? null
  currentPath.value = ''
  currentName.value = ''
  currentDocument.value = null
  cursorPosition.value = null
  exportSceneId.value = ''
  diagnostics.value = []
  stats.value = null
  transcript.value = []
  outputView.value = null
  statusMessage.value = ''
  editor.value?.setModel(null)
  updateDirtyState()
}

async function createScript() {
  if (creating.value || saving.value || !projectPath.value) return
  if (graphStore.isLoadingScene || !await useEditorStore().prepareSceneSwitch()) {
    statusMessage.value = t('script.lorSaveBlueprint', '请先保存蓝图或等场景载入完成。')
    return
  }
  creating.value = true
  let index = 1
  const names = new Set(scripts.value.map((item) => item.name))
  while (names.has(`新剧本${index}.lor`)) index++
  const sceneId = `新剧本${index}`
  try {
    await createSceneFromSource(sceneId, VNS_TEMPLATE)
    fileFilter.value = ''
    uiStore.refreshProjectTree()
    await refreshList()
    await openScript(sceneScript(sceneId), true)
    statusMessage.value = t('script.created', '已新建脚本')
  } catch (error) {
    statusMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    creating.value = false
  }
}

async function saveScript() {
  const document = currentDocument.value
  const path = currentPath.value
  if (!path || !document || !canRunWorkspaceCommand('save')) return
  const savingProject = projectPath.value
  const version = document.model.getAlternativeVersionId()
  const content = document.model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true)
  saving.value = true
  try {
    if (document.linked) {
      const draft = document.linked
      const edit = prepareSceneSave(draft, content)
      if (!edit) {
        diagnose()
        outputView.value = 'issues'
        statusMessage.value = t('script.lorFixBeforeSave', '请先修复剧本错误，再保存场景。')
        return
      }
      const sceneId = draft.snapshot.sceneId
      const snapshot = await writeSceneDocument(sceneId, () => sceneVnsApi.write(sceneId, edit))
      draft.snapshot = snapshot
      if (snapshot.content !== null) draft.baseSource = snapshot.content
      draft.conflict = false
      draft.layoutRequested = false
      draft.refreshing = false
    } else {
      await scriptApi.write(path, content)
    }
    document.savedVersion = version
    updateDirtyState()
    if (currentDocument.value === document && !dirty.value) {
      showLinkedSceneStatus(document)
      if (!statusMessage.value) statusMessage.value = t('script.saved', '已保存')
    }
    if (projectPath.value === savingProject) await refreshList()
  } catch (error) {
    if (document.linked && (error as { status?: number } | null)?.status === 409) {
      document.linked.conflict = true
      if (currentDocument.value === document) showLinkedSceneStatus(document)
    } else if (currentDocument.value === document) {
      statusMessage.value = error instanceof Error ? error.message : String(error)
    }
  } finally {
    saving.value = false
  }
}

async function removeScript(item: ScriptListItem) {
  if (item.sceneId || saving.value || deletingPath.value) return
  const key = documentKey(item.path)
  const removingFrom = projectPath.value
  deletingPath.value = item.path
  if (openingPath === item.path) {
    openRequest++
    openingPath = ''
  }
  pendingDelete.value = ''
  try {
    await scriptApi.remove(item.path)
    if (projectPath.value === removingFrom) {
      scripts.value = scripts.value.filter((entry) => entry.path !== item.path)
      if (currentPath.value === item.path) closeCurrentScript()
      uiStore.refreshProjectTree()
    }
    documents.get(key)?.model.dispose()
    documents.delete(key)
    updateDirtyState()
  } catch (error) {
    statusMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    deletingPath.value = ''
  }
}

// ---------------------------------------------------------------------------
// 试跑：编译后用播放器引擎跑一遍，输出台词流（不写任何文件）
// ---------------------------------------------------------------------------
async function runScript() {
  if (!model.value || running.value || scriptReadOnly.value) return
  const sceneId = linkedDraft.value?.snapshot.sceneId ?? `script-${currentName.value}`
  const compiled = compileVns(model.value.getValue(), { sceneId, characters: characterSymbols().characters })
  if (compiled.errorCount > 0) {
    diagnose()
    outputView.value = 'issues'
    statusMessage.value = t('script.runBlocked', '脚本有错误，先修掉再试跑')
    return
  }
  running.value = true
  outputView.value = 'transcript'
  statusMessage.value = ''
  transcript.value = []
  const graph = normalizeSceneGraph(compiled.graph as any, sceneId)
  const runtime = new GameRuntime()
  const logs = transcript.value
  const stepLimit = 2000
  let steps = 0
  const driver = {
    showDialogue: async (entry: { speaker?: string; text?: string }) => {
      steps += 1
      logs.push({ kind: 'dialogue', text: entry.speaker ? `${entry.speaker}：${entry.text}` : String(entry.text || '') })
    },
    applyEvent: async (payload: Record<string, any>) => {
      steps += 1
      const detail = payload.imagePath || payload.bgmPath || payload.sfxPath || payload.voicePath || payload.characterId || payload.moviePath || ''
      logs.push({ kind: 'event', text: `【${payload.subType}】${detail}` })
    },
    showChoices: async (options: Array<{ index: number; text: string; available: boolean }>) => {
      steps += 1
      const available = options.filter((option) => option.available)
      logs.push({
        kind: 'choice',
        text: `【选择】${options.map((option) => (option.available ? option.text : `${option.text}（不可用）`)).join(' / ')} → 自动选「${available[0]?.text ?? '无'}」`,
      })
      return available[0]?.index ?? 1
    },
    delay: async (seconds: number) => {
      steps += 1
      logs.push({ kind: 'delay', text: `【等待 ${seconds} 秒】` })
    },
    setPersistent: (name: string, value: unknown) => runtime.setPersistent(name, value),
    waitInput: async () => {},
  }
  const runner = new SceneRunner({ graph, runtime, driver })
  // 防止「跳转成环」把面板卡死：引擎自己有步数上限，这里再兜一层
  const timer = window.setTimeout(() => runner.abort(), 8000)
  try {
    const outcome = await runner.run()
    if (outcome.kind === 'error') {
      logs.push({ kind: 'error', text: `[中断] ${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}` })
    } else if (outcome.kind === 'aborted') {
      logs.push({ kind: 'error', text: '[中断] 执行超时（可能有循环跳转），已停在当前节点' })
    } else if (outcome.kind === 'terminal') {
      logs.push({ kind: 'end', text: `【结束】${outcome.action}${outcome.sceneId ? ` → ${outcome.sceneId}` : ''}` })
    }
    if (steps >= stepLimit) logs.push({ kind: 'error', text: '[中断] 执行步数过多，可能有循环跳转' })
    const variableNames = Object.keys(runtime.variables)
    if (variableNames.length > 0) {
      logs.push({ kind: 'end', text: `【变量】${variableNames.map((name) => `${name}=${String(runtime.variables[name])}`).join('，')}` })
    }
  } finally {
    window.clearTimeout(timer)
    running.value = false
  }
}

// ---------------------------------------------------------------------------
// LOR 剧本和节点共用保存事务。仅修改布局时保留原有节点和连线。
// ---------------------------------------------------------------------------
function prepareSceneSave(draft: LinkedSceneDraft, content: string): SceneVnsEdit | null {
  const { snapshot } = draft
  const edit: SceneVnsEdit = { content, revision: snapshot.revision }
  const layoutOnly = !draft.canProject || (snapshot.sourceOutOfDate && !draft.refreshing)
  if (layoutOnly) edit.content = snapshot.content

  if (draft.refreshing) {
    if (content === draft.replacedSource && content !== draft.baseSource) return null
    edit.refreshSource = true
  }

  if (!layoutOnly && (!snapshot.graph || content !== draft.baseSource)) {
    const formatted = formatVns(content)
    if (formatted === null) return null
    if (!snapshot.graph || formatted !== formatVns(draft.baseSource)) {
      const compiled = compileVns(content, {
        sceneId: snapshot.sceneId,
        sceneName: snapshot.graph?.name || snapshot.sceneId,
        characters: characterSymbols().characters,
      })
      if (compiled.errorCount) return null
      edit.graph = draft.layoutRequested ? formatSceneGraphLayout(compiled.graph) : compiled.graph
      edit.relayout = draft.layoutRequested
      if (snapshot.content === null && snapshot.graph) edit.refreshSource = true
    }
  }

  if (!edit.graph && draft.layoutRequested && snapshot.graph) {
    const arranged = formatSceneGraphLayout(snapshot.graph)
    edit.positions = Object.fromEntries(arranged.nodes.map(({ id, position }) => [id, position]))
  }
  return edit
}

async function refreshSourceFromBlueprint() {
  const document = currentDocument.value
  const draft = document?.linked
  const instance = editor.value
  if (!document || !draft || !instance || saving.value || importing.value) return
  importing.value = true
  try {
    const snapshot = await sceneVnsApi.read(draft.snapshot.sceneId)
    if (currentDocument.value !== document) return
    const currentSource = document.model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true)
    const storedSource = !snapshot.sourceOutOfDate ? snapshot.content : null
    const projection = storedSource === null ? projectSceneSource(snapshot, getVnsLanguage(currentSource)) : null
    if (!snapshot.graph || (projection && !projection.representable)) {
      statusMessage.value = t('script.lorRefreshUnsupported', '当前蓝图无法完整转换为 VNS，已保留剧本文本。')
      return
    }
    const nextSource = storedSource ?? projection?.source ?? ''
    draft.snapshot = snapshot
    draft.baseSource = nextSource
    draft.canProject = true
    draft.conflict = false
    draft.refreshing = storedSource === null
    draft.replacedSource = currentSource
    instance.updateOptions({ readOnly: false })
    instance.pushUndoStop()
    instance.executeEdits('vns-scene-source', [{ range: document.model.getFullModelRange(), text: nextSource }])
    instance.pushUndoStop()
    instance.focus()
    if (storedSource !== null) document.savedVersion = document.model.getAlternativeVersionId()
    updateDirtyState()
    statusMessage.value = draft.refreshing ? t('script.lorRefreshDraft', '已根据蓝图更新剧本草稿。') : ''
  } catch (error) {
    statusMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    importing.value = false
  }
}

// ---------------------------------------------------------------------------
// 独立的旧 VNS 资产可复制到新 LOR 场景。
// ---------------------------------------------------------------------------
async function createSceneFromSource(sceneId: string, content: string) {
  const compiled = compileVns(content, { sceneId, sceneName: sceneId, characters: characterSymbols().characters })
  if (compiled.errorCount) throw new Error(t('script.lorFixBeforeSave', '请先修复剧本错误，再保存场景。'))
  return writeSceneDocument(sceneId, () => sceneVnsApi.write(sceneId, {
    content,
    revision: null,
    graph: formatSceneGraphLayout(compiled.graph),
  }))
}

async function exportToScene() {
  if (!model.value || !currentPath.value || linkedDraft.value || exporting.value) return
  const sceneId = exportSceneId.value.trim()
  if (!sceneId) {
    statusMessage.value = t('script.exportRequireSceneId', '先填一个场景 ID')
    return
  }
  if (graphStore.isLoadingScene || !await useEditorStore().prepareSceneSwitch()) {
    statusMessage.value = t('script.lorSaveBlueprint', '请先保存蓝图或等场景载入完成。')
    return
  }
  const content = model.value.getValue(monaco.editor.EndOfLinePreference.TextDefined, true)
  exporting.value = true
  try {
    const snapshot = await createSceneFromSource(sceneId, content)
    uiStore.refreshProjectTree()
    fileFilter.value = ''
    await refreshList()
    await openScript(sceneScript(snapshot.sceneId), true)
    statusMessage.value = t('script.lorCopied', '已复制到场景 {id}').replace('{id}', snapshot.sceneId)
  } catch (error) {
    statusMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    exporting.value = false
  }
}

function canRunWorkspaceCommand(command: ScriptWorkspaceCommand) {
  void bufferVersion.value
  if (!model.value || !editor.value) return false
  switch (command) {
    case 'save':
      return dirty.value && !saving.value && !importing.value && !linkedDraft.value?.conflict
        && deletingPath.value !== currentPath.value
    case 'format':
      return !saving.value && !importing.value && !linkedDraft.value?.conflict
    case 'undo':
      return model.value.canUndo()
    case 'redo':
      return model.value.canRedo()
    default:
      return true
  }
}

function handleEditorKeyDown(event: KeyboardEvent) {
  const action = matchesShortcut(event, 'Ctrl+S') ? saveScript
    : matchesShortcut(event, 'Ctrl+Enter') ? runScript
    : matchesShortcut(event, 'Shift+Alt+F') ? formatActiveScript : null
  if (!action) return
  event.preventDefault()
  event.stopPropagation()
  void action()
}

async function toggleLanguagePicker() {
  if (languagePickerOpen.value) {
    closeLanguagePicker()
    return
  }
  languagePickerOpen.value = true
  await nextTick()
  languagePicker.value?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]')?.focus()
}

function closeLanguagePicker(restoreFocus = false) {
  if (!languagePickerOpen.value) return
  languagePickerOpen.value = false
  if (restoreFocus) languageToggle.value?.focus()
}

function handleLanguagePickerFocusOut(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !languagePicker.value?.contains(event.relatedTarget)) {
    closeLanguagePicker()
  }
}

function moveLanguagePickerFocus(delta: number) {
  const options = languagePicker.value?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')
  if (!options?.length) return
  const current = Array.from(options).findIndex(option => option === document.activeElement)
  options[(current + delta + options.length) % options.length]?.focus()
}

function switchLanguageMode(language: VnsLanguage) {
  closeLanguagePicker()
  const instance = editor.value
  const scriptModel = model.value
  if (!instance || !scriptModel || scriptReadOnly.value) return
  const edit = getVnsLanguageEdit(scriptModel.getValue(), language)
  instance.focus()
  if (!edit) return

  const range = monaco.Range.fromPositions(scriptModel.getPositionAt(edit.start), scriptModel.getPositionAt(edit.end))
  instance.pushUndoStop()
  instance.executeEdits('vns-language', [{ range, text: edit.text, forceMoveMarkers: true }])
  instance.pushUndoStop()
}

function formatActiveScript() {
  const instance = editor.value
  const scriptModel = model.value
  if (!instance || !scriptModel || !canRunWorkspaceCommand('format')) return

  const source = scriptModel.getValue()
  const formatted = scriptReadOnly.value ? source : formatVns(source)
  if (formatted === null) {
    diagnose()
    outputView.value = 'issues'
    statusMessage.value = t('script.formatInvalid', '修复语法错误后再格式化')
    return
  }
  const draft = linkedDraft.value
  if (draft?.snapshot.graph) {
    const graph = draft.snapshot.graph
    const sourceChanged = !scriptReadOnly.value && source !== draft.baseSource
    if (sourceChanged || formatSceneGraphLayout(graph) !== graph) {
      draft.layoutRequested = true
      updateDirtyState()
      statusMessage.value = scriptReadOnly.value
        ? t('script.lorLayoutOnly', '已整理蓝图布局，保存后应用。')
        : t('script.lorFormatted', '已整理剧本与蓝图布局，保存后应用。')
    }
  }
  if (formatted === source) return

  const lines = formatted.split(/\r?\n/)
  const edits: monaco.editor.IIdentifiedSingleEditOperation[] = []
  const indentDelta = new Map<number, number>()
  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1
    const original = scriptModel.getLineContent(lineNumber)
    if (line === original) continue
    edits.push({ range: new monaco.Range(lineNumber, 1, lineNumber, original.length + 1), text: line })
    indentDelta.set(lineNumber, line.length - original.length)
  }

  const adjustColumn = (line: number, column: number) =>
    Math.max(1, Math.min(lines[line - 1].length + 1, column + (indentDelta.get(line) ?? 0)))
  const selections = instance.getSelections()?.map((selection) => new monaco.Selection(
    selection.selectionStartLineNumber,
    adjustColumn(selection.selectionStartLineNumber, selection.selectionStartColumn),
    selection.positionLineNumber,
    adjustColumn(selection.positionLineNumber, selection.positionColumn),
  ))
  instance.pushUndoStop()
  instance.executeEdits('vns-format', edits, selections)
  instance.pushUndoStop()
  if (!draft?.layoutRequested) statusMessage.value = t('script.formatted', '已格式化')
}

async function runWorkspaceCommand(command: ScriptWorkspaceCommand) {
  const instance = editor.value
  if (!instance || !canRunWorkspaceCommand(command)) return
  instance.focus()
  switch (command) {
    case 'save':
      await saveScript()
      break
    case 'undo':
    case 'redo':
      instance.trigger('script-workspace', command, null)
      break
    case 'selectAll':
      instance.trigger('script-workspace', 'editor.action.selectAll', null)
      break
    case 'format':
      formatActiveScript()
      break
  }
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------
let unregisterWorkspaceCommands: (() => void) | undefined

function syncScriptMonacoTheme() {
  monaco.editor.setTheme(resolveVnsMonacoTheme())
}

onMounted(() => {
  registerVnsLanguage(monaco)
  setVnsSymbolsProvider(currentSymbols)

  if (editorHost.value) {
    editor.value = monaco.editor.create(editorHost.value, {
      model: null,
      theme: resolveVnsMonacoTheme(),
      fontFamily: '"Cascadia Code", "Microsoft YaHei UI", "Noto Sans CJK SC", Consolas, monospace',
      fontSize: 14,
      lineHeight: 22,
      padding: { top: 6, bottom: 6 },
      tabSize: 2,
      insertSpaces: true,
      wordWrap: 'on',
      automaticLayout: true,
      minimap: { enabled: false },
      lineNumbersMinChars: 3,
      scrollBeyondLastLine: false,
      renderWhitespace: 'selection',
      suggestOnTriggerCharacters: true,
      quickSuggestions: { other: true, comments: false, strings: false },
      tabCompletion: 'on',
    })
    editor.value.onDidChangeModelContent(() => {
      updateDirtyState()
      scheduleDiagnose()
    })
    editor.value.onDidChangeCursorPosition((event) => {
      cursorPosition.value = event.position
    })
    unregisterWorkspaceCommands = registerScriptWorkspaceCommands('script', {
      canRun: canRunWorkspaceCommand,
      run: runWorkspaceCommand,
      dirtyVersion,
      saveAll,
      hasSceneDraft: ids => ids.some(id => isBuffered(sceneScript(id).path)),
    })
  }

  window.addEventListener('visunovia:project-changed', refreshWorkspace)
  window.addEventListener('visunovia:theme-applied', syncScriptMonacoTheme)
  void refreshWorkspace()
})

watch(() => uiStore.projectTreeRefreshToken, () => { void refreshWorkspace() })
watch(currentDocument, () => closeLanguagePicker())
watch(scriptReadOnly, (readOnly) => editor.value?.updateOptions({ readOnly }))
watch(() => graphStore.currentSceneId, (sceneId) => {
  if (sceneId && uiStore.dockLayout.center.activeTab === 'script') void openScript(sceneScript(sceneId))
})
watch(() => uiStore.dockLayout.center.activeTab, (tab) => {
  if (tab === 'script') {
    if (graphStore.currentSceneId) void openScript(sceneScript(graphStore.currentSceneId))
    void refreshWorkspace()
  } else {
    closeLanguagePicker()
  }
})

onBeforeUnmount(() => {
  workspaceRequest++
  listRequest++
  openRequest++
  if (diagnoseTimer) window.clearTimeout(diagnoseTimer)
  window.removeEventListener('visunovia:project-changed', refreshWorkspace)
  window.removeEventListener('visunovia:theme-applied', syncScriptMonacoTheme)
  unregisterWorkspaceCommands?.()
  editor.value?.dispose()
  for (const { model: scriptModel } of documents.values()) scriptModel.dispose()
  setVnsSymbolsProvider(() => ({}))
  editor.value = null
})
</script>

<style scoped>
.script-panel {
  display: flex;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--vn-text);
  background: var(--vn-bg-elevated);
  font-size: 12px;
}

.script-list {
  display: flex;
  flex: none;
  flex-direction: column;
  width: clamp(138px, 19%, 230px);
  min-width: 0;
  min-height: 0;
  border-inline-end: 1px solid var(--vn-border);
}

.script-list-header,
.script-toolbar {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 34px;
  padding: 3px 7px;
  border-bottom: 1px solid var(--vn-border);
  background: var(--vn-header-bg);
}

.script-list-header > span:first-child {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--vn-text-muted);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.script-icon-button {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 1px solid transparent;
  color: var(--vn-text-muted);
}

.script-icon-button:hover:not(:disabled) {
  border-color: var(--vn-border);
  color: var(--vn-text);
  background: var(--vn-hover);
}

.script-icon-button:disabled {
  opacity: 0.45;
}

.script-list-filter {
  display: flex;
  flex: none;
  align-items: center;
  gap: 5px;
  min-width: 0;
  margin: 5px 7px;
  padding: 2px 5px;
  border: 1px solid var(--vn-border);
  color: var(--vn-text-muted);
  background: var(--vn-control-bg);
}

.script-list-filter:focus-within {
  border-color: var(--vn-accent);
}

.script-list-filter svg {
  flex: none;
}

.script-list-filter input {
  min-width: 0;
  padding: 2px 0;
  border: 0;
  outline: 0;
  color: var(--vn-text);
  background: transparent;
}

.script-list-items {
  flex: 1;
  padding: 2px 0;
  overflow: auto;
}

.script-list-item {
  display: flex;
  align-items: center;
  gap: 1px;
  min-height: 27px;
  padding-inline-end: 3px;
}

.script-list-item:hover {
  background: var(--vn-hover);
}

.script-list-item.active {
  background: var(--vn-selection);
  box-shadow: inset 2px 0 var(--vn-accent);
}

.script-list-open {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 27px;
  padding: 3px 7px 3px 9px;
}

.script-list-open svg,
.script-list-dirty,
.script-dirty {
  flex: none;
}

.script-list-name,
.script-current-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.script-list-remove {
  padding: 2px 3px;
  color: var(--vn-text-muted);
  opacity: 0;
}

.script-list-item:hover .script-list-remove,
.script-list-item:focus-within .script-list-remove,
.script-list-remove.confirm {
  opacity: 1;
}

.script-list-remove.confirm {
  color: var(--vn-danger);
  border: 1px solid var(--vn-danger);
}

.script-list-dirty,
.script-dirty {
  color: var(--vn-warning);
}

.script-list-empty,
.script-output-empty {
  margin: 0;
  padding: 10px 8px;
  color: var(--vn-text-muted);
  font-size: 11px;
}

.script-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.script-toolbar {
  flex: none;
  flex-wrap: wrap;
  min-width: 0;
  gap: 4px 7px;
}

.script-current {
  display: flex;
  flex: 1 1 110px;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-weight: 600;
}

.script-current > svg {
  flex: none;
  color: var(--vn-text-muted);
}

.script-action-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
}

.script-transfer-actions {
  flex-basis: auto;
  padding-inline-start: 5px;
  border-inline-start: 1px solid var(--vn-border);
}

.script-button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 25px;
  padding: 2px 6px;
  border: 1px solid transparent;
  color: var(--vn-text);
  font-size: 11px;
  white-space: nowrap;
}

.script-button:hover:not(:disabled) {
  border-color: var(--vn-border-strong);
  background: var(--vn-hover);
}

.script-button.primary:not(:disabled) {
  border-color: var(--vn-border);
  background: var(--vn-selection);
}

.script-button:disabled {
  opacity: 0.45;
}

.script-export-id {
  width: 94px;
  min-height: 25px;
  padding: 2px 5px;
  font-size: 11px;
}

.script-code-area {
  position: relative;
  flex: 1;
  min-height: 0;
  background: var(--vn-code-bg);
}

.script-editor-host {
  position: absolute;
  inset: 0;
  min-height: 0;
  overflow: hidden;
}

.script-editor-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 8px;
  color: var(--vn-text-muted);
  background: var(--vn-code-bg);
  pointer-events: none;
}

.script-feedback {
  display: flex;
  flex: 0 1 160px;
  flex-direction: column;
  min-height: 0;
  max-height: 36%;
  border-top: 1px solid var(--vn-border);
  background: var(--vn-bg);
}

.script-issues,
.script-transcript {
  min-height: 0;
  overflow: auto;
}

.script-issue-entry {
  display: grid;
  grid-template-columns: 14px minmax(23px, auto) minmax(0, 1fr) auto;
  gap: 6px;
  align-items: baseline;
  width: 100%;
  padding: 4px 7px;
}

.script-issue-entry:hover {
  background: var(--vn-hover);
}

.script-issue-entry > svg {
  align-self: center;
}

.script-issues li.error svg,
.status-error {
  color: var(--vn-danger);
}

.script-issues li.warning svg,
.status-warning {
  color: var(--vn-warning);
}

.script-issue-line,
.script-cursor {
  font-variant-numeric: tabular-nums;
}

.script-issue-line {
  color: var(--vn-text-muted);
  text-align: right;
}

.script-issue-message {
  overflow-wrap: anywhere;
}

.script-issue-entry code {
  color: var(--vn-text-muted);
  font-size: 10px;
}

.script-transcript ol {
  margin: 0;
  padding: 4px 8px 7px 26px;
  list-style: decimal;
  font-size: 12px;
  line-height: 1.6;
}

.script-transcript li.event,
.script-transcript li.delay {
  color: var(--vn-text-muted);
}

.script-transcript li.choice {
  color: var(--vn-warning);
}

.script-transcript li.error {
  color: var(--vn-danger);
}

.script-transcript li.end {
  color: var(--vn-success);
}

.script-status {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 0 7px;
  align-items: center;
  min-width: 0;
  min-height: 25px;
  padding: 0 6px;
  border-top: 1px solid var(--vn-border);
  color: var(--vn-text-muted);
  background: var(--vn-header-bg);
  font-size: 11px;
}

.script-output-tabs {
  display: flex;
  flex: none;
  align-items: center;
}

.script-status-toggle,
.script-output-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  padding: 2px 6px;
  border-top: 1px solid transparent;
  white-space: nowrap;
}

.script-status-toggle:hover,
.script-output-toggle:hover {
  background: var(--vn-hover);
}

.script-status-toggle[aria-pressed="true"],
.script-output-toggle[aria-pressed="true"] {
  border-top-color: var(--vn-accent);
  color: var(--vn-text);
  background: var(--vn-selection);
}

.script-status-message {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.script-cursor {
  flex: none;
  white-space: nowrap;
}

.script-language {
  position: relative;
  z-index: 5;
  flex: none;
  margin-inline-start: auto;
}

.script-language-toggle,
.script-language-option {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  padding: 2px 6px;
  white-space: nowrap;
}

.script-language-toggle:hover,
.script-language-toggle[aria-expanded="true"],
.script-language-option:hover {
  color: var(--vn-text);
  background: var(--vn-hover);
}

.script-language-toggle:focus-visible,
.script-language-option:focus-visible {
  outline: 1px solid var(--vn-accent);
  outline-offset: -1px;
}

.script-language-menu {
  position: absolute;
  inset-block-end: calc(100% + 3px);
  inset-inline-end: 0;
  min-inline-size: 128px;
  padding: 2px;
  color: var(--vn-text);
  background: var(--vn-bg-elevated);
  border: 1px solid var(--vn-border);
  box-shadow: 0 4px 10px rgb(0 0 0 / 35%);
}

.script-language-option {
  width: 100%;
  padding-inline: 8px;
}

.script-language-option[aria-checked="true"] {
  background: var(--vn-selection);
}

.script-language-unchecked {
  visibility: hidden;
}

@media (max-width: 540px) {
  .script-status {
    font-size: 10px;
  }

  .script-cursor {
    display: none;
  }
}
</style>
