<template>
  <div class="hierarchy-panel">
    <div class="panel-header">
      <span class="node-count-badge" :title="t('hierarchy.nodeCount', '节点数量')">{{ nodes.length }}</span>
    </div>
    <div class="panel-content">
      <!-- 节点列表 -->
      <div 
        v-for="node in nodes" 
        :key="node.id"
        class="node-item"
        :class="{ 
          selected: isSelected(node.id),
          [node.type]: true 
        }"
        @click="selectNode(node.id)"
        @dblclick="focusNode(node.id)"
      >
        <component :is="getNodeIcon(node.type)" class="node-icon" :size="14" aria-hidden="true" />
        <span class="node-label">{{ getNodeDisplayName(node) }}</span>
        <span class="node-type-badge">{{ node.type.replace('Node', '') }}</span>
      </div>

      <!-- 空状态 -->
      <div v-if="nodes.length === 0" class="empty-state">
        <ListTree class="empty-icon" :size="28" aria-hidden="true" />
        <p>{{ t('common.noNodes') || 'No nodes yet' }}</p>
        <span class="empty-hint">{{ t('hierarchy.hint') || 'Add nodes from the palette' }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ListTree } from 'lucide-vue-next'
import { getNodeIcon } from '@/baklava/nodeIcons'
import { useLocalization } from '@/composables/useLocalization'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useEditorStore } from '@/stores/useEditorStore'

const { t } = useLocalization()
const nodeGraphStore = useNodeGraphStore()
const editorStore = useEditorStore()

// 从 store 获取节点列表
const nodes = computed(() => nodeGraphStore.nodes)

function isSelected(nodeId: string): boolean {
  return editorStore.selectedNodeId === nodeId
}

function selectNode(id: string) {
  editorStore.selectNode(editorStore.selectedNodeId === id ? null : id)
  syncGraphSelection(editorStore.selectedNodeId)
}

/** 层级面板与画布共用一份选中状态：点击行时同步 graph.selectedNodes */
function syncGraphSelection(id: string | null) {
  const graph = nodeGraphStore.editor?.graph as any
  if (!graph?.nodes) return
  const node = graph.nodes.find((item: any) => item.id === id)
  graph.selectedNodes.splice(0, graph.selectedNodes.length, ...(node ? [node] : []))
}

function focusNode(id: string) {
  editorStore.selectNode(id)
  syncGraphSelection(id)
  const vm = (window as any).__baklavaViewModel
  const el = document.getElementById(id)
  if (!vm || !el) return
  const graph = vm.displayedGraph
  const pan = graph?.panning
  const scale = Number(graph?.scaling) || 1
  const canvas = document.querySelector('.baklava-editor') as HTMLElement | null
  const canvasRect = (canvas ?? document.body).getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  if (!pan || !canvasRect.width) return
  pan.x += (canvasRect.left + canvasRect.width / 2 - (rect.left + rect.width / 2)) / scale
  pan.y += (canvasRect.top + canvasRect.height / 2 - (rect.top + rect.height / 2)) / scale
}

function getNodeTitle(type: string): string {
  const titleKeys: Record<string, string> = {
    StartNode: 'nodes.start',
    EndNode: 'nodes.end',
    EventNode: 'nodes.event',
    DialogueNode: 'nodes.dialogue',
    CharacterControlNode: 'nodes.characterControl',
    BranchNode: 'nodes.branch',
    LogicNode: 'nodes.logic',
    ChoiceNode: 'nodes.choice',
    LabelNode: 'nodes.label',
    JumpNode: 'nodes.jump',
    InputNode: 'nodes.input',
    RandomNode: 'nodes.random',
    ResourceNode: 'nodes.resources',
    CustomEventNode: 'nodes.customEvent',
  }
  return t(titleKeys[type] || type)
}

function getNodeDisplayName(node: any): string {
  // 根据节点类型和数据显示不同的名称
  if (node.type === 'DialogueNode') {
    const speakers = [
      node.data?.speakerSlot,
      node.data?.speaker,
      node.data?.speaker2,
      node.data?.speaker3,
      node.data?.speaker4,
      node.data?.speaker5,
    ]
      .map((value: any) => String(value || '').trim())
      .filter(Boolean)
    const speaker = speakers.length > 0 ? speakers.join(' / ') : ''
    const text = String(node.data?.text || '').trim()
    if (speaker && text) {
      return `${speaker} · ${text.slice(0, 20)}${text.length > 20 ? '…' : ''}`
    }
    if (text) return `${text.slice(0, 22)}${text.length > 22 ? '…' : ''}`
    if (speaker) return speaker
  }

  if (node.type === 'EventNode') {
    const subType = node.data?.subType
    if (subType) {
      // 将 subType key 转为 i18n label
      const typeKey = `eventTypes.${subType}`
      const translated = t(typeKey, subType)
      return translated || subType
    }
  }

  if (node.type === 'CharacterControlNode') {
    const character = String(node.data?.character || '').trim()
    const action = String(node.data?.action || 'show')
    const actionLabels: Record<string, string> = {
      show: '显示',
      hide: '消失',
      update: '更新',
    }
    return character ? `${actionLabels[action] || action}: ${character}` : getNodeTitle(node.type)
  }

  return getNodeTitle(node.type)
}
</script>

<style scoped>
.hierarchy-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--vn-bg-elevated);
  color: var(--vn-text);
}

.panel-header {
  padding: 3px 8px;
  background: var(--vn-panel-header);
  border-bottom: 1px solid var(--vn-divider, var(--vn-border));
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-height: 22px;
}

.node-count-badge {
  padding: 0 6px;
  border: 1px solid var(--vn-border);
  background: var(--vn-surface-sunken);
  font-size: 10.5px;
  font-family: var(--vn-font-mono, Consolas, monospace);
  font-variant-numeric: tabular-nums;
  color: var(--vn-text-muted);
  line-height: 16px;
}

.panel-content {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0;
}

/* Unity 2021+ Hierarchy：紧凑 22px 行高 + 交替斑马纹 + 整行钢蓝选中 */
.node-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 22px;
  padding: 2px 8px 2px 10px;
  color: var(--vn-text-soft);
  cursor: pointer;
  font-size: 11.5px;
  transition: background-color 0.08s ease, color 0.08s ease;
  user-select: none;
}

.node-item:nth-child(even) {
  background: color-mix(in oklab, var(--vn-text) 3%, transparent);
}

.node-item:hover {
  background: var(--vn-hover-strong);
  color: var(--vn-text);
}

.node-item.selected {
  background: var(--vn-selection);
  color: var(--vn-selection-text, var(--vn-text));
}

.node-item.selected::before {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  width: 2px;
  background: var(--vn-focus-ring, var(--vn-accent));
}

/* 工业克制化的节点类型图标色 */
.node-item.StartNode .node-icon { color: var(--vn-success); }
.node-item.EndNode .node-icon { color: var(--vn-danger); }
.node-item.EventNode .node-icon { color: #d69e46; }
.node-item.DialogueNode .node-icon { color: var(--vn-info); }
.node-item.CharacterControlNode .node-icon { color: #4db6ac; }
.node-item.BranchNode .node-icon { color: #e59866; }
.node-item.LogicNode .node-icon { color: #64b5f6; }

.node-icon {
  flex-shrink: 0;
}

.node-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-type-badge {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--vn-text-muted);
  opacity: 0.85;
}

.node-item.selected .node-type-badge {
  color: var(--vn-selection-text, var(--vn-text));
  opacity: 0.9;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--vn-text-muted);
  padding: 24px;
  text-align: center;
}

.empty-icon {
  margin-bottom: 10px;
  opacity: 0.45;
}

.empty-state p {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--vn-text-muted);
}

.empty-hint {
  font-size: 10.5px;
  opacity: 0.65;
}
</style>
