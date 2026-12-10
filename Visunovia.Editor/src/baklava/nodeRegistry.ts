import { Editor } from '@baklavajs/core'
import StartNode from '@/components/baklava-nodes/StartNode'
import EndNode from '@/components/baklava-nodes/EndNode'
import LabelNode from '@/components/baklava-nodes/LabelNode'
import JumpNode from '@/components/baklava-nodes/JumpNode'
import InputNode from '@/components/baklava-nodes/InputNode'
import RandomNode from '@/components/baklava-nodes/RandomNode'
import EventNode from '@/components/baklava-nodes/EventNode'
import CustomEventNode from '@/components/baklava-nodes/CustomEventNode'
import DialogueNode from '@/components/baklava-nodes/DialogueNode'
import BranchNode from '@/components/baklava-nodes/BranchNode'
import LogicNode from '@/components/baklava-nodes/LogicNode'
import ResourceNode from '@/components/baklava-nodes/ResourceNode'
import ChoiceNode from '@/components/baklava-nodes/ChoiceNode'
import CharacterControlNode from '@/components/baklava-nodes/CharacterControlNode'
import { tSync } from '@/services/translationService'

export interface NodeCategory {
  name: string
  /** 翻译键 */
  labelKey: string
  /** 翻译未命中时的回退名（也是调色板分组标题） */
  fallback: string
  nodes: any[]
}

/**
 * 节点分类
 * 同时用于调色板分组与画布右键「添加节点」子菜单：
 * 14 个节点平铺成一长列很难扫，按用途分组后更容易找到目标。
 */
export const nodeCategories: NodeCategory[] = [
  {
    name: 'flow',
    labelKey: 'nodeCategories.flow',
    fallback: '流程控制',
    nodes: [StartNode, EndNode, LabelNode, JumpNode, InputNode, RandomNode],
  },
  {
    name: 'event',
    labelKey: 'nodeCategories.event',
    fallback: '事件与演出',
    nodes: [EventNode, CustomEventNode],
  },
  {
    name: 'dialogue',
    labelKey: 'nodeCategories.dialogue',
    fallback: '对话与分支',
    nodes: [DialogueNode, CharacterControlNode, BranchNode, ChoiceNode],
  },
  {
    name: 'logic',
    labelKey: 'nodeCategories.logic',
    fallback: '逻辑与变量',
    nodes: [LogicNode],
  },
  {
    name: 'resources',
    labelKey: 'nodeCategories.resources',
    fallback: '资源',
    nodes: [ResourceNode],
  },
]

export function registerAllNodes(editor: Editor) {
  nodeCategories.forEach((category, index) => {
    // Baklava 的调色板按分类名字典序排序，前缀序号保证「流程控制」永远排在最前
    const order = ['①', '②', '③', '④', '⑤'][index] ?? ''
    const categoryLabel = `${order} ${tSync(category.labelKey, category.fallback)}`.trim()
    category.nodes.forEach((node) => {
      editor.registerNodeType(node, { category: categoryLabel })
    })
  })

  console.log(
    '[BaklavaJS] Registered node types:',
    Array.from(editor.nodeTypes.keys()).join(', ')
  )
}
