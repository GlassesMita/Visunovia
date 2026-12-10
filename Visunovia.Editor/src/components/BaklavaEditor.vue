<template>
  <div class="baklava-editor-wrapper" :class="{ '--palette-collapsed': paletteCollapsed }" @pointerdown="onCanvasPointerDown" @pointerup="onCanvasPointerUp">
    <button
      type="button"
      class="visunovia-palette-toggle"
      :class="{ '--collapsed': paletteCollapsed }"
      :title="paletteCollapsed ? tSync('nodeUI.showNodeLibrary', '展开节点库') : tSync('nodeUI.hideNodeLibrary', '收起节点库，给画布让位')"
      :aria-expanded="!paletteCollapsed"
      @click="togglePalette"
    >
      <ChevronRight v-if="paletteCollapsed" :size="14" aria-hidden="true" />
      <ChevronLeft v-else :size="14" aria-hidden="true" />
      <span v-if="paletteCollapsed">{{ tSync('nodeUI.nodeLibrary', '节点库') }}</span>
    </button>
    <BaklavaEditor 
      v-if="isInitialized && baklava" 
      :view-model="baklava" 
    >
      <template #node="{ node, selected, dragging, onStartDrag, onSelect }">
        <Components.Node
          :node="node"
          :selected="selected"
          :dragging="dragging"
          :class="{ 'visunovia-asset-node-target': assetDropTarget?.nodeId === node.id && !assetDropTarget.inputId }"
          @dblclick.stop="() => openNodeDetails(node)"
          @select="() => handleNodeSelect(node, onSelect)"
          @start-drag="onStartDrag"
          @dragover="onNodeAssetDragOver($event, node)"
          @dragleave="onNodeAssetDragLeave($event, node)"
          @drop="onNodeAssetDrop($event, node)"
        >
          <template #title>
            <div
              class="__title visunovia-node-title"
              :style="{ '--vn-node-accent': getNodeTypeAccent(node) }"
              @pointerdown.stop="(ev: PointerEvent) => handleNodeTitlePointerDown(ev, node, onSelect, onStartDrag)"
              @pointerenter="(ev: PointerEvent) => showNodeHover(ev, node)"
              @pointerleave="hideNodeHover"
              @dblclick.stop="() => openNodeDetails(node)"
              @contextmenu.prevent.stop="(ev: MouseEvent) => openNodeMenu(ev, node)"
            >
              <div class="__title-label">
                <component :is="getNodeIcon(node.type)" class="visunovia-node-icon" :size="14" aria-hidden="true" />
                <span class="__title-text">{{ node.title }}</span>
                <span v-if="getNodeTypeBadge(node)" class="visunovia-node-badge">{{ getNodeTypeBadge(node) }}</span>
              </div>
              <button
                type="button"
                class="visunovia-node-menu-button"
                aria-label="Node menu"
                @pointerdown.stop
                @click.stop="(ev: MouseEvent) => openNodeMenu(ev, node)"
              >
                <MoreVertical :size="15" aria-hidden="true" />
              </button>
            </div>
            <div
              v-if="getNodeSubtitle(node)"
              class="visunovia-node-subtitle"
            >
              <span class="visunovia-node-subtitle-text">{{ getNodeSubtitle(node) }}</span>
              <span
                v-if="node.type === 'DialogueNode' && getVoiceCount(node) > 0"
                class="visunovia-node-voice-count"
                role="img"
                :aria-label="`${tSync('nodeUI.voiceCount', '语音数量')} ${getVoiceCount(node)}`"
              >
                <Mic :size="12" aria-hidden="true" />
                {{ getVoiceCount(node) }}
              </span>
            </div>
          </template>
          <template #content>
            <div
              class="__content visunovia-node-content"
              @contextmenu.prevent.stop="(ev: MouseEvent) => openNodeMenu(ev, node)"
              @dblclick.stop="() => openNodeDetails(node)"
              @keydown.delete.stop
              @keydown.backspace.stop
            >
              <div class="__outputs visunovia-node-outputs">
                <Components.NodeInterface
                  v-for="intf in getNodeInterfaces(node).outputs"
                  :key="intf.id"
                  :node="node"
                  :intf="intf"
                />
              </div>
              <div class="__inputs visunovia-node-inputs">
                <div
                  v-for="intf in getNodeInterfaces(node).primaryInputs"
                  :key="intf.id"
                  class="visunovia-node-field"
                  :data-project-asset-input="intf.id"
                  :class="{ 'visunovia-asset-field-target': assetDropTarget?.inputId === intf.id }"
                >
                  <div v-if="getInterfaceLabel(intf)" class="visunovia-node-field-label">
                    {{ getInterfaceLabel(intf) }}
                  </div>
                  <Components.NodeInterface :node="node" :intf="intf" />
                </div>
              </div>
              <div
                v-if="isNodeExpanded(node.id) && getNodeInterfaces(node).advancedCount > 0"
                class="visunovia-node-advanced"
              >
                <div class="visunovia-node-advanced-heading">{{ tSync('nodeUI.advanced', '高级设置') }}</div>
                <div class="__inputs visunovia-node-advanced-inputs">
                  <div
                    v-for="intf in getNodeInterfaces(node).advancedInputs"
                    :key="intf.id"
                    class="visunovia-node-field"
                    :data-project-asset-input="intf.id"
                    :class="{ 'visunovia-asset-field-target': assetDropTarget?.inputId === intf.id }"
                  >
                    <div v-if="getInterfaceLabel(intf)" class="visunovia-node-field-label">
                      {{ getInterfaceLabel(intf) }}
                    </div>
                    <Components.NodeInterface :node="node" :intf="intf" />
                  </div>
                </div>
              </div>
              <button
                v-if="getNodeInterfaces(node).advancedCount > 0"
                type="button"
                class="visunovia-node-advanced-toggle"
                :aria-expanded="isNodeExpanded(node.id)"
                @pointerdown.stop
                @click.stop="toggleNodeExpanded(node.id)"
              >
                <ChevronRight class="visunovia-node-advanced-chevron" :class="{ '--open': isNodeExpanded(node.id) }" :size="12" aria-hidden="true" />
                <span>
                  {{ isNodeExpanded(node.id)
                    ? tSync('nodeUI.collapseAdvanced', '收起高级设置')
                    : `${tSync('nodeUI.advanced', '高级设置')} (${getNodeInterfaces(node).advancedCount})` }}
                </span>
              </button>
            </div>
          </template>
        </Components.Node>
      </template>
    </BaklavaEditor>
    <div
      v-if="nodeMenu.visible"
      class="visunovia-node-context-menu"
      :style="{ left: `${nodeMenu.x}px`, top: `${nodeMenu.y}px` }"
      @contextmenu.prevent.stop
      @pointerdown.stop
    >
      <button type="button" class="visunovia-node-context-item" @click="duplicateContextNode">
        <span>{{ tSync('nodeUI.duplicateNode', '复制节点') }}</span>
        <kbd>Ctrl+D</kbd>
      </button>
      <button
        v-if="nodeMenu.node && getNodeInterfaces(nodeMenu.node).advancedCount > 0"
        type="button"
        class="visunovia-node-context-item"
        @click="toggleContextNodeExpanded"
      >
        <span>
          {{ nodeMenu.node && isNodeExpanded(nodeMenu.node.id)
            ? tSync('nodeUI.collapseAdvanced', '收起高级设置')
            : `${tSync('nodeUI.advanced', '高级设置')} (${nodeMenu.node ? getNodeInterfaces(nodeMenu.node).advancedCount : 0})` }}
        </span>
      </button>
      <button type="button" class="visunovia-node-context-item" @click="openContextNodeDetails">
        <span>{{ tSync('nodeUI.openInspector', '完整配置…') }}</span>
        <kbd>双击</kbd>
      </button>
      <div class="visunovia-node-context-divider"></div>
      <button type="button" class="visunovia-node-context-item visunovia-node-context-item--danger" @click="deleteContextNode">
        <span>{{ tSync('nodeUI.deleteNode', '删除节点') }}</span>
        <kbd>Delete</kbd>
      </button>
    </div>
    <aside
      v-if="hoverPanel.visible && hoverPanel.node"
      class="visunovia-node-hover-panel"
      @pointerdown.stop
    >
      <div class="visunovia-node-hover-kicker">{{ tSync('nodeUI.nodeInfo', '节点信息') }}</div>
      <div class="visunovia-node-hover-title">{{ getHoverNodeTitle(hoverPanel.node) }}</div>
      <div class="visunovia-node-hover-id">{{ hoverPanel.node.id }}</div>
      <div class="visunovia-node-hover-grid">
        <template v-for="item in getHoverNodeItems(hoverPanel.node)" :key="item.key">
          <span>{{ item.label }}</span>
          <strong>{{ item.value }}</strong>
        </template>
      </div>
      <div class="visunovia-node-hover-hint">{{ tSync('nodeUI.openInspectorHint', '双击节点打开完整配置') }}</div>
    </aside>
    <transition name="vn-hint-fade">
      <div v-if="canvasHint.visible" class="visunovia-canvas-hint">
        {{ canvasHint.text }}
      </div>
    </transition>
    <div v-if="isInitialized && !baklava" class="loading">
      <p>Failed to initialize editor</p>
    </div>
    <div v-else-if="!isInitialized" class="loading">
      <p>Initializing Editor...</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import type { AbstractNode } from '@baklavajs/core'
import { BaklavaEditor, Components, useBaklava } from '@baklavajs/renderer-vue'
import { ChevronLeft, ChevronRight, Mic, MoreVertical } from 'lucide-vue-next'
import { getNodeIcon } from '@/baklava/nodeIcons'
import { getNodeAssetTargets } from '@/baklava/nodeAssetDrop'
import { registerAllNodes } from '@/baklava/nodeRegistry'
import { setupPortTypeSystem } from '@/baklava/portTypeSystem'
import {
  getCharacterLabel,
  getInputValue,
  getInterfaceLabel,
  getNodeInterfacePresentation,
  getNodeSubtitle,
  getNodeTypeAccent,
  getNodeTypeBadge,
  getVoiceCount,
  parseCharacterControls,
  type NodeInterfacePresentation,
} from '@/baklava/nodePresentation'
import { computeLayeredLayout } from '@/graph/autoLayout'
import { tSync } from '@/services/translationService'
import { useLocalizationStore } from '@/stores/useLocalizationStore'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useUndoRedoStore } from '@/stores/useUndoRedoStore'
import { useUIStore } from '@/stores/useUIStore'
import { useConnectionColors } from '@/composables/useConnectionColors'
import { useFixConnectionRedraw } from '@/composables/useFixConnectionRedraw'
import { useFixNodeSelection } from '@/composables/useFixNodeSelection'
import StartNode from '@/components/baklava-nodes/StartNode'
import { isProjectAssetDrag, readProjectAssetDrag } from '@/utils/projectAssetDrag'

const isInitialized = shallowRef(false)
const baklava = shallowRef<any>(null)
const localizationStore = useLocalizationStore()
const editorStore = useEditorStore()
const nodeGraphStore = useNodeGraphStore()
const undoRedoStore = useUndoRedoStore()
const uiStore = useUIStore()
const assetDropTarget = shallowRef<{ nodeId: string; inputId?: string } | null>(null)
const nodeMenu = reactive({
  visible: false,
  x: 0,
  y: 0,
  node: null as any,
})
const hoverPanel = reactive({
  visible: false,
  node: null as any,
})
const canvasHint = reactive({
  visible: false,
  text: '',
})
/** 节点库是否收起：收起后画布可用的横向空间明显变大（窄窗口尤其重要） */
const paletteCollapsed = ref(localStorage.getItem('visunovia:node-palette-collapsed') === '1')
/** 用户手动展开「高级设置」的节点 id 集合（仅前端显示状态，不写入存档） */
const expandedNodeIds = ref<Set<string>>(new Set())
/** 节点值 / 接口结构变化版本号：驱动卡片摘要与字段列表重算 */
const graphRevision = ref(0)
const presentationCache = new Map<string, { revision: number; expanded: boolean; value: NodeInterfacePresentation }>()
const watchedNodes = new WeakSet<object>()
const nodeWatchToken = { name: 'visunovia-node-watch' }
const renderHookToken = { name: 'visunovia-render-accent' }
let hoverTimer: number | null = null
let canvasHintTimer: number | null = null

function getNodeInterfaces(node: any): NodeInterfacePresentation {
  const expanded = isNodeExpanded(node?.id)
  const cached = presentationCache.get(node?.id)
  if (cached && cached.revision === graphRevision.value && cached.expanded === expanded) {
    return cached.value
  }
  const value = getNodeInterfacePresentation(node, expanded)
  presentationCache.set(node?.id, { revision: graphRevision.value, expanded, value })
  return value
}

function isNodeExpanded(id: string): boolean {
  return Boolean(id) && expandedNodeIds.value.has(id)
}

function toggleNodeExpanded(id: string) {
  if (!id) return
  const next = new Set(expandedNodeIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedNodeIds.value = next
  // 展开/折叠会改变节点高度，端口绝对坐标随之变化：下一帧刷新连线端点
  void nextTick(() => {
    baklava.value?.editor?.hooks?.load?.execute?.({})
  })
}

function showCanvasHint(text: string, duration = 2600) {
  if (canvasHintTimer !== null) window.clearTimeout(canvasHintTimer)
  canvasHint.text = text
  canvasHint.visible = true
  canvasHintTimer = window.setTimeout(() => {
    canvasHintTimer = null
    canvasHint.visible = false
  }, duration)
}

function hideCanvasHint() {
  if (canvasHintTimer !== null) {
    window.clearTimeout(canvasHintTimer)
    canvasHintTimer = null
  }
  canvasHint.visible = false
}

function getAssetDropInputId(event: DragEvent) {
  if (event.target instanceof Element) {
    return event.target.closest<HTMLElement>('[data-project-asset-input]')?.dataset.projectAssetInput
  }
}

function clearAssetDropTarget() {
  assetDropTarget.value = null
}

function onNodeAssetDragOver(event: DragEvent, node: AbstractNode) {
  if (nodeGraphStore.isRestoring || nodeGraphStore.isLoadingScene) return
  const inputId = getAssetDropInputId(event)
  const kinds = getNodeAssetTargets(node, inputId).flatMap(target => target.kinds)
  if (!event.dataTransfer || !isProjectAssetDrag(event.dataTransfer, kinds)) {
    if (assetDropTarget.value?.nodeId === node.id) clearAssetDropTarget()
    return
  }

  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = 'copy'
  if (assetDropTarget.value?.nodeId !== node.id || assetDropTarget.value?.inputId !== inputId) {
    assetDropTarget.value = { nodeId: node.id, inputId }
  }
}

function onNodeAssetDragLeave(event: DragEvent, node: AbstractNode) {
  if (assetDropTarget.value?.nodeId !== node.id) return
  if (event.currentTarget instanceof Element && event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
  clearAssetDropTarget()
}

function onNodeAssetDrop(event: DragEvent, node: AbstractNode) {
  clearAssetDropTarget()
  if (nodeGraphStore.isRestoring || nodeGraphStore.isLoadingScene) return

  const targets = getNodeAssetTargets(node, getAssetDropInputId(event))
  const asset = readProjectAssetDrag(event.dataTransfer, targets.flatMap(target => target.kinds))
  if (!asset) return

  event.preventDefault()
  event.stopPropagation()
  const matches = targets.flatMap(target => {
    if (!target.kinds.includes(asset.kind)) return []
    const path = target.storedPath(asset.path)
    return path ? [{ target, path }] : []
  })

  if (matches.length > 1) {
    if (!isNodeExpanded(node.id)) toggleNodeExpanded(node.id)
    showCanvasHint(tSync('nodeUI.assetChooseField', '此节点有多个匹配的资源字段，请将资源拖到具体字段。'))
    return
  }
  const match = matches[0]
  if (!match) {
    showCanvasHint(tSync('nodeUI.assetFormatUnsupported', '该字段不支持此资源格式。'))
    return
  }

  const { target: { key, input }, path } = match
  const enableFirstVoice = node.type === 'DialogueNode' && key === 'voice1' && getVoiceCount(node) === 0
  if (input.value === path && !enableFirstVoice) return

  const before = nodeGraphStore.serializeGraph()
  if (input.setValue) input.setValue(path)
  else input.value = path
  if (input.value !== path) return
  if (enableFirstVoice) node.inputs.voiceCount.value = '1'

  const previous = undoRedoStore.undoStack.at(-1)
  if (before && (
    JSON.stringify(previous?.nodes) !== JSON.stringify(before.nodes) ||
    JSON.stringify(previous?.connections) !== JSON.stringify(before.connections)
  )) {
    undoRedoStore.pushState(before)
  }
  nodeGraphStore.updateNodeProperty(node.id, key, path)
  showCanvasHint(tSync('nodeUI.assetBound', '已绑定资源 {name}').replace('{name}', asset.path.split('/').pop() || asset.path))
}

// 位置变更去抖：拖拽每帧都会触发本监听，若每帧全量 syncNodes()
//（O(节点×连线) 且含 JSON 解析）会造成明显卡顿。
// 这里只在拖拽静止 250ms 后做一次全量同步 + 脏标记。
let positionSyncTimer: number | null = null

watch(
  () => {
    const graph = baklava.value?.displayedGraph
    if (!graph) return []

    return graph.nodes.map((node: any) => ({
      id: node.id as string,
      x: node.position.x as number,
      y: node.position.y as number,
    }))
  },
  (positions: Array<{ id: string; x: number; y: number }>, previousPositions: Array<{ id: string; x: number; y: number }> = []) => {
    if (!isInitialized.value || nodeGraphStore.isRestoring || positions.length !== previousPositions.length) return

    const previousById = new Map(
      previousPositions.map((position: { id: string; x: number; y: number }) => [position.id, position])
    )
    const hasSameNodes = positions.every((position: { id: string }) => previousById.has(position.id))
    if (!hasSameNodes) return

    const positionChanged = positions.some((position: { id: string; x: number; y: number }) => {
      const previousPosition = previousById.get(position.id)
      return previousPosition &&
        (position.x !== previousPosition.x || position.y !== previousPosition.y)
    })
    if (!positionChanged) return

    if (positionSyncTimer !== null) window.clearTimeout(positionSyncTimer)
    positionSyncTimer = window.setTimeout(() => {
      positionSyncTimer = null
      if (nodeGraphStore.isRestoring || nodeGraphStore.isLoadingScene) return
      nodeGraphStore.syncNodes()
      nodeGraphStore.markDirty()
      // 拖动结束后把「移动后的状态」压入撤销栈（去抖合并连续拖动）
      nodeGraphStore.scheduleUndoCommit('Move Node')
    }, 250)
  },
  { flush: 'post' }
)

function handleNodeSelect(node: any, onSelect: (event?: any) => void) {
  onSelect()
  // 画布内选中要同步到 store：Inspector / 层级面板都监听 editorStore.selectedNodeId
  editorStore.selectNode(node?.id ?? null)
}

/** 点击画布空白处取消选中，保证 Inspector 与画布状态一致 */
function onCanvasPointerDown(ev: PointerEvent) {
  const target = ev.target as HTMLElement | null
  if (target?.closest('.baklava-node, .baklava-node-palette, .visunovia-node-context-menu, .visunovia-node-hover-panel, button, input, select, textarea, a')) return
  if (editorStore.selectedNodeId) editorStore.selectNode(null)
}

let lastAddedNodeId: string | null = null
let lastAddedAt = 0

/**
 * Baklava 的节点库是「按下即添加、抬起时按指针位置摆放」。
 * 直接点击条目时指针还在节点库上，新节点会被节点库挡住，
 * 看起来像「点了没反应」。这里在抬起后把这种节点移到画布中心，并选中它。
 */
function onCanvasPointerUp() {
  window.setTimeout(() => {
    if (!lastAddedNodeId || performance.now() - lastAddedAt > 900) return
    const nodeId = lastAddedNodeId
    lastAddedNodeId = null
    const graph = baklava.value?.displayedGraph as any
    const node = graph?.nodes?.find((item: any) => item.id === nodeId)
    const el = document.getElementById(nodeId)
    if (!node || !el) return

    const palette = document.querySelector('.baklava-node-palette') as HTMLElement | null
    const paletteRect = palette?.getBoundingClientRect()
    const rect = el.getBoundingClientRect()
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    const hiddenByPalette = !!paletteRect && paletteRect.width > 0
      && centerX >= paletteRect.left && centerX <= paletteRect.right
      && centerY >= paletteRect.top && centerY <= paletteRect.bottom

    graph.selectedNodes.splice(0, graph.selectedNodes.length, node)
    editorStore.selectNode(node.id)

    if (!hiddenByPalette) return
    const canvas = document.querySelector('.baklava-editor') as HTMLElement | null
    const canvasRect = canvas?.getBoundingClientRect()
    if (!canvasRect?.width) return
    const scale = Number(graph.scaling) || 1
    const pan = graph.panning || { x: 0, y: 0 }
    const widthWorld = rect.width / scale
    const heightWorld = rect.height / scale
    node.position.x = Math.round(canvasRect.width / 2 / scale - Number(pan.x || 0) - widthWorld / 2)
    node.position.y = Math.round(canvasRect.height / 2 / scale - Number(pan.y || 0) - heightWorld / 2)
    showCanvasHint(`${tSync('nodeUI.addedNode', '已添加节点')} · ${node.title || ''}`.trim())
  }, 0)
}

function handleNodeTitlePointerDown(
  ev: PointerEvent,
  node: any,
  onSelect: (event?: any) => void,
  onStartDrag: (event: PointerEvent) => void
) {
  closeNodeMenu()
  onSelect(ev)
  editorStore.selectNode(node?.id ?? null)
  onStartDrag(ev)
}

function openNodeMenu(ev: MouseEvent, node: any) {
  ev.preventDefault()
  ev.stopPropagation()

  hideNodeHover()
  const wrapper = document.querySelector('.baklava-editor-wrapper')?.getBoundingClientRect()
  const rawX = wrapper ? ev.clientX - wrapper.left : ev.clientX
  const rawY = wrapper ? ev.clientY - wrapper.top : ev.clientY
  // 避免菜单贴边溢出：预留菜单尺寸
  nodeMenu.x = Math.max(8, Math.min(rawX, (wrapper?.width ?? window.innerWidth) - 188))
  nodeMenu.y = Math.max(8, Math.min(rawY, (wrapper?.height ?? window.innerHeight) - 172))
  nodeMenu.node = node
  nodeMenu.visible = true
}

function closeNodeMenu() {
  nodeMenu.visible = false
  nodeMenu.node = null
}

function toggleContextNodeExpanded() {
  const id = nodeMenu.node?.id
  closeNodeMenu()
  if (id) toggleNodeExpanded(id)
}

function openContextNodeDetails() {
  const node = nodeMenu.node
  closeNodeMenu()
  if (node) openNodeDetails(node)
}

function showNodeHover(_ev: PointerEvent, node: any) {
  // 悬停标题 550ms 才显示信息面板：避免在节点间移动/编辑字段时不断弹出遮挡画布
  if (hoverTimer !== null) window.clearTimeout(hoverTimer)
  hoverTimer = window.setTimeout(() => {
    hoverTimer = null
    hoverPanel.node = node
    hoverPanel.visible = true
  }, 550)
}

function hideNodeHover() {
  if (hoverTimer !== null) {
    window.clearTimeout(hoverTimer)
    hoverTimer = null
  }
  hoverPanel.visible = false
  hoverPanel.node = null
}

function getHoverNodeTitle(node: any) {
  return String(node?.title || node?.type || 'Node')
}

function getHoverNodeItems(node: any) {
  const type = String(node?.type || '')
  const t = (key: string, fallback: string) => tSync(key, fallback)
  if (type === 'CharacterControlNode') {
    const controls = parseCharacterControls(node).filter((control: any) => String(control?.mode || control?.action || 'none') !== 'none')
    if (controls.length > 0) {
      return [
        { key: 'count', label: t('nodeUI.changedSlots', '修改 Slot'), value: String(controls.length) },
        { key: 'slots', label: 'Slot', value: controls.map((control: any) => `${control.slot}:${control.mode || control.action}`).join(', ') },
        { key: 'characters', label: t('nodeUI.characters', '角色'), value: controls.map((control: any) => control.slot === '6'
          ? (control.unmanagedCharacter || control.character || t('nodeUI.unspecified', '未指定'))
          : getCharacterLabel(String(control.character || ''))).join(' / ') },
      ]
    }

    return [
      { key: 'count', label: t('nodeUI.changedSlots', '修改 Slot'), value: '0' },
      { key: 'hint', label: t('nodeUI.status', '状态'), value: t('nodeUI.noCharacterChange', '全部角色无修改') },
    ]
  }

  if (type === 'DialogueNode') {
    return [
      { key: 'speakerSlot', label: t('nodeUI.speakerSlot', '说话 Slot'), value: getInputValue(node, 'speakerSlot') || t('nodeUI.none', '无') },
      { key: 'voiceCount', label: t('nodeUI.voiceCount', '语音数量'), value: getInputValue(node, 'voiceCount') || '0' },
      { key: 'text', label: t('props.text', '文本'), value: String(getInputValue(node, 'text') || t('nodeUI.empty', '（空）')).slice(0, 80) },
    ]
  }

  const inputs = Object.values(node?.inputs || {}).filter((intf: any) => intf && !intf.hidden).length
  const outputs = Object.values(node?.outputs || {}).filter((intf: any) => intf && !intf.hidden).length
  return [
    { key: 'type', label: t('nodeUI.nodeType', '节点类型'), value: type },
    { key: 'inputs', label: t('nodeUI.inputCount', '输入字段'), value: String(inputs) },
    { key: 'outputs', label: t('nodeUI.outputCount', '输出端口'), value: String(outputs) },
  ]
}

function openNodeDetails(node: any) {
  if (!node?.id) return
  hideNodeHover()
  const graph = baklava.value?.displayedGraph
  if (graph?.selectedNodes) {
    graph.selectedNodes = [node]
  }
  editorStore.selectNode(node.id)
  uiStore.openNodeDetailsModal()
}

function deleteContextNode() {
  const graph = baklava.value?.displayedGraph
  if (!graph || !nodeMenu.node) return

  // removeNode 事件会自动捕捉删除后的撤销快照，无需手动 push
  graph.removeNode(nodeMenu.node)
  graph.selectedNodes = graph.selectedNodes.filter((node: any) => node !== nodeMenu.node)
  editorStore.selectNode(null)
  nodeGraphStore.isDirty = true
  closeNodeMenu()
}

async function duplicateContextNode() {
  const graph = baklava.value?.displayedGraph
  const source = nodeMenu.node
  if (!graph || !source) return

  const typeInfo = baklava.value?.editor?.nodeTypes?.get(source.type)
  if (!typeInfo) return

  // DATA-5：先同步快照源节点属性值，后续流程不再依赖 source 仍然存活
  const sourceValues: Record<string, unknown> = {}
  for (const [key, iface] of Object.entries(source.inputs || {})) {
    if (key === 'execIn' || key === 'exec_in' || key === 'subType') continue
    sourceValues[key] = (iface as any)?.value
  }

  const clone: any = new typeInfo.type()
  clone.id = `dup-${source.id}-${Math.random().toString(36).slice(2, 8)}`
  clone.position = { x: source.position.x + 40, y: source.position.y + 40 }
  for (const iface of Object.values(clone.inputs || {})) (iface as any).nodeId = clone.id
  for (const iface of Object.values(clone.outputs || {})) (iface as any).nodeId = clone.id
  if (source.inputs?.subType && clone.inputs?.subType) {
    ;(clone.inputs.subType as any).value = source.inputs.subType.value
  }
  clone.data = JSON.parse(JSON.stringify(source.data || {}))
  graph.addNode(clone)

  // 旧实现在 60 ms 后才写属性：这段窗口里撤销/切场景就会把值写丢，或者写到
  // 已被删除的节点上。改为「立刻写一次 + 下一帧对活节点复核一次」，
  // 复核前先确认该节点仍在本图，节点已消失就放弃。
  const applyValues = () => {
    const live: any = graph.nodes.find((node: any) => node.id === clone.id)
    if (!live) return
    for (const [key, value] of Object.entries(sourceValues)) {
      const target = live.inputs?.[key]
      if (target) (target as any).value = value
    }
    nodeGraphStore.markDirty()
  }
  applyValues()
  await nextTick()
  applyValues()

  graph.selectedNodes = [graph.nodes.find((node: any) => node.id === clone.id)].filter(Boolean)
  editorStore.selectNode(clone.id)
  closeNodeMenu()
}

function watchNode(node: any) {
  if (!node || watchedNodes.has(node)) return
  watchedNodes.add(node)
  node.events?.update?.subscribe(nodeWatchToken, () => {
    // 值变化会同时影响徽章/摘要与动态字段列表，统一递增版本号让卡片重算
    graphRevision.value++
    presentationCache.delete(node.id)
  })
}

/**
 * 自动整理布局
 * 按连线做分层（从左到右），同层节点按当前纵向顺序堆叠；
 * 节点高度取实际 DOM 尺寸，折叠高级设置后的紧凑卡片也能精确排布。
 */
async function performAutoLayout() {
  const graph = baklava.value?.displayedGraph
  if (!graph || graph.nodes.length === 0) {
    showCanvasHint(tSync('nodeUI.noNodes', '当前场景没有可整理的节点'))
    return
  }

  const sizes = new Map<string, { width: number; height: number }>()
  for (const node of graph.nodes) {
    const el = document.getElementById(node.id)
    sizes.set(node.id, {
      width: el?.offsetWidth || Number(node.width) || 232,
      height: el?.offsetHeight || 140,
    })
  }

  const positions = computeLayeredLayout(
    graph.nodes.map((node: any) => ({ id: node.id, position: { x: node.position.x, y: node.position.y } })),
    graph.connections.map((connection: any) => ({
      from: { nodeId: connection.from?.nodeId ?? '' },
      to: { nodeId: connection.to?.nodeId ?? '' },
    })),
    sizes,
    { originX: paletteCollapsed.value ? 40 : 260, originY: 80, columnGap: 104, rowGap: 44 },
  )

  const count = nodeGraphStore.applyNodeLayout(positions, 'Auto Layout')
  await nextTick()
  baklava.value?.editor?.hooks?.load?.execute?.({})
  focusGraphStart()
  showCanvasHint(`${tSync('nodeUI.autoLayoutDone', '已重新排布节点')} · ${count}`)
}

watch(
  () => nodeGraphStore.autoLayoutRequest,
  () => {
    void performAutoLayout()
  },
)

function togglePalette() {
  paletteCollapsed.value = !paletteCollapsed.value
  try {
    localStorage.setItem('visunovia:node-palette-collapsed', paletteCollapsed.value ? '1' : '0')
  } catch {
    // 隐私模式/存储配额异常时忽略，仅影响下次启动的默认状态
  }
}

/**
 * 打开场景时把视图落到图的起点。
 * 节点库浮在画布左上角（约 216px），如果 pane 保持 (0,0)，
 * 第一列节点会被节点库整个盖住——这是「打开场景什么都看不到」的主要原因。
 */
function focusGraphStart() {
  const graph = baklava.value?.displayedGraph as any
  if (!graph?.nodes?.length) return
  const inset = paletteCollapsed.value ? 32 : 250
  const scale = 0.85
  const minX = Math.min(...graph.nodes.map((node: any) => Number(node.position?.x) || 0))
  const minY = Math.min(...graph.nodes.map((node: any) => Number(node.position?.y) || 0))
  graph.scaling = scale
  graph.panning.x = inset / scale - minX
  graph.panning.y = 40 / scale - minY
}

/** 适应视图（等同画布内的 F 快捷键）：节点很多时缩小到能看全图 */
function fitGraphToView() {
  const handler = baklava.value?.commandHandler as any
  if (handler?.canExecuteCommand?.('ZOOM_TO_FIT_GRAPH')) {
    handler.executeCommand('ZOOM_TO_FIT_GRAPH')
  }
}

watch(
  () => nodeGraphStore.currentSceneId,
  () => {
    // 场景反序列化是异步的：等节点挂载、测量完成后再定位
    window.setTimeout(focusGraphStart, 320)
  },
)

let connectionRedrawCleanup: { destroy(): void } | undefined
let portTypeCleanup: (() => void) | undefined
let selectionFixCleanup: { destroy(): void } | undefined

onMounted(async () => {
  try {
    // 初始化本地化不应阻塞 Baklava 编辑器挂载，避免启动时返回空内容。
    void localizationStore.initialize().catch((error) => {
      console.warn('[BaklavaEditor] Localization initialization failed:', error)
    })

    // 使用 useBaklava hook
    const baklavaInstance = useBaklava()
    baklava.value = baklavaInstance

    // 节点卡片更宽一点以容纳「说话 Slot + 文本」等主字段；配合自动布局按实际宽度排布
    baklavaInstance.settings.nodes.defaultWidth = 236

    // 注册所有节点
    registerAllNodes(baklavaInstance.editor)

    // 端口类型系统：颜色标识 + 连接类型校验（防误连接）
    portTypeCleanup = setupPortTypeSystem(baklavaInstance, baklavaInstance.editor, {
      onConnectionRejected: (reason) => showCanvasHint(reason),
    })

    // 初始化连接线颜色系统
    useConnectionColors(baklavaInstance.editor)

    // 初始化图数据存储，用于属性检查器、层级面板和自动保存
    nodeGraphStore.initializeEditor(baklavaInstance.editor)

    // 跟踪节点值变化：卡片摘要 / 高级字段列表随输入实时更新
    baklavaInstance.editor.graph.events.addNode.subscribe(nodeWatchToken, (node: any) => {
      if (nodeGraphStore.isRestoring || nodeGraphStore.isLoadingScene) {
        lastAddedNodeId = null
      } else {
        lastAddedNodeId = node?.id ?? null
        lastAddedAt = performance.now()
      }
      watchNode(node)
    })
    baklavaInstance.editor.graph.events.removeNode.subscribe(nodeWatchToken, (node: any) => {
      if (node?.id) presentationCache.delete(node.id)
    })
    for (const node of baklavaInstance.editor.graph.nodes) watchNode(node)

    // 节点根元素写入类型强调色：悬停/选中描边可跟随子类型（事件/逻辑）变化
    // 注：renderNode 的 tap 返回类型为 null（SequentialHook），这里只需副作用
    ;(baklavaInstance.hooks.renderNode as any).subscribe(renderHookToken, ({ node, el }: { node: any; el: HTMLElement }) => {
      el.style.setProperty('--vn-node-accent', getNodeTypeAccent(node))
      el.dataset.vnNodeType = String(node?.type || '')
      // 节点库条目：Baklava 原生支持点击/拖拽添加，这里补一条提示
      if (el.classList.contains('--palette')) {
        el.title = tSync('nodeUI.paletteHint', '点击添加到画布，或拖拽到目标位置')
      }
    })

    // 修复节点拖拽时连接线未跟随更新的问题
    connectionRedrawCleanup = useFixConnectionRedraw(baklavaInstance)

    // 修复节点选中行为：左键点击可累加多选，背景点击清空选择
    selectionFixCleanup = useFixNodeSelection(baklavaInstance)
    
    // 将 editor 实例暴露到 window，供 useNodeOperations 和 useLorImport 使用
    ;(window as any).__editor = baklavaInstance.editor
    ;(window as any).__baklavaViewModel = baklavaInstance

    // 创建一个默认 Start 节点
    setTimeout(() => {
      if (baklavaInstance.editor && baklavaInstance.editor.graph.nodes.length === 0) {
        const startNode = new StartNode()
        startNode.position = { x: 250, y: 50 }
        baklavaInstance.editor.graph.addNode(startNode)
      }
      // 首次挂载时把视图对齐到图起点（如果场景是从磁盘还原的，此时 DOM 已测量完成）
      window.setTimeout(focusGraphStart, 120)
    }, 100)
    
    isInitialized.value = true
  } catch (error) {
    console.error('Failed to initialize BaklavaJS:', error)
  }

  document.addEventListener('pointerdown', closeNodeMenu)
  document.addEventListener('dragend', clearAssetDropTarget)
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', closeNodeMenu)
  document.removeEventListener('dragend', clearAssetDropTarget)
  if (hoverTimer !== null) window.clearTimeout(hoverTimer)
  hideCanvasHint()
  const editorInstance = baklava.value?.editor
  editorInstance?.graph?.events?.addNode?.unsubscribe?.(nodeWatchToken)
  editorInstance?.graph?.events?.removeNode?.unsubscribe?.(nodeWatchToken)
  baklava.value?.hooks?.renderNode?.unsubscribe?.(renderHookToken)
  connectionRedrawCleanup?.destroy()
  portTypeCleanup?.()
  selectionFixCleanup?.destroy()
})
</script>

<style scoped>
.baklava-editor-wrapper {
  position: relative;
  width: 100%;
  height: 100%;
  background-color: var(--md-sys-color-background);
}

.visunovia-palette-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding-inline: 5px;
}

.visunovia-node-icon {
  flex-shrink: 0;
  color: var(--vn-text-muted);
}

:deep(.visunovia-asset-node-target),
.visunovia-asset-field-target {
  outline: 2px solid var(--vn-focus-ring, var(--vn-accent));
  outline-offset: 1px;
}

.visunovia-node-subtitle {
  display: flex;
  align-items: center;
  gap: 6px;
}

.visunovia-node-subtitle-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.visunovia-node-voice-count {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 3px;
}

:deep(.visunovia-node-title) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

:deep(.visunovia-node-menu-button) {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  color: var(--md-sys-color-on-surface-variant);
  background: transparent;
  cursor: pointer;
}

:deep(.visunovia-node-menu-button:hover) {
  background: var(--md-sys-color-secondary-container);
}

.visunovia-node-context-menu {
  position: absolute;
  z-index: 10000;
  min-width: 148px;
  padding: 3px;
  border: 1px solid var(--vn-border-strong);
  background: var(--vn-surface);
  box-shadow: var(--vn-shadow-2);
}

.visunovia-node-context-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  padding: 5px 10px;
  border: 0;
  color: var(--vn-text);
  background: transparent;
  text-align: left;
  cursor: pointer;
  font-size: 12px;
}

.visunovia-node-context-item kbd {
  padding: 1px 4px;
  border: 1px solid var(--vn-border);
  color: var(--vn-text-muted);
  background: var(--vn-surface-sunken);
  font-family: var(--vn-font-mono, Consolas, monospace);
  font-size: 10px;
}

.visunovia-node-context-divider {
  height: 1px;
  margin: 3px 6px;
  background: var(--vn-border);
}

.visunovia-node-context-item:hover {
  background: var(--vn-selection);
  color: var(--vn-selection-text, var(--vn-text));
}

.visunovia-node-context-item--danger {
  color: var(--vn-danger);
}

.visunovia-node-context-item--danger:hover {
  background: var(--vn-danger-soft);
  color: var(--vn-danger-text, var(--vn-danger));
}

.visunovia-node-hover-panel {
  position: absolute;
  right: 16px;
  bottom: 48px;
  z-index: 9000;
  width: min(300px, 28vw);
  max-height: min(320px, calc(100% - 88px));
  overflow: auto;
  padding: 10px 12px;
  border: 1px solid var(--vn-border-strong);
  border-top: 2px solid var(--vn-focus-ring, var(--vn-accent));
  background: var(--vn-surface);
  color: var(--vn-text);
  box-shadow: var(--vn-shadow-2);
  pointer-events: none;
}

.visunovia-node-hover-kicker {
  color: var(--vn-focus-ring, var(--vn-accent));
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.visunovia-node-hover-title {
  margin-top: 4px;
  font-size: 16px;
  font-weight: 700;
}

.visunovia-node-hover-id {
  margin-top: 3px;
  color: var(--md-sys-color-on-surface-variant);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10px;
  word-break: break-all;
}

.visunovia-node-hover-grid {
  display: grid;
  grid-template-columns: minmax(72px, auto) minmax(0, 1fr);
  gap: 8px 10px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--vn-border);
  font-size: 12px;
}

.visunovia-node-hover-grid span {
  color: var(--md-sys-color-on-surface-variant);
}

.visunovia-node-hover-grid strong {
  overflow: hidden;
  color: var(--md-sys-color-on-surface);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.visunovia-node-hover-hint {
  margin-top: 12px;
  color: var(--md-sys-color-primary);
  font-size: 11px;
  line-height: 1.6;
}

.visunovia-canvas-hint {
  position: absolute;
  left: 50%;
  bottom: 28px;
  z-index: 9500;
  max-width: min(560px, 76%);
  padding: 8px 12px;
  transform: translateX(-50%);
  border: 1px solid var(--vn-border);
  border-inline-start: 2px solid var(--vn-accent);
  background: var(--vn-surface);
  color: var(--vn-text);
  box-shadow: var(--vn-shadow-1);
  font-size: 12px;
  line-height: 1.4;
  pointer-events: none;
}

.vn-hint-fade-enter-active,
.vn-hint-fade-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.vn-hint-fade-enter-from,
.vn-hint-fade-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(6px);
}

.loading {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--vn-text-muted);
}
</style>
