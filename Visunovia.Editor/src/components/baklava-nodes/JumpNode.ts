import { defineNode } from '@baklavajs/core'
import { TextInputInterface } from '@baklavajs/renderer-vue'
import { tSync } from '@/services/translationService'
import {
  ARROW_SYMBOL,
  createExecInPort,
  setNodeI18nTitle,
} from './BaseNode'

export const NODE_COLOR = '#00695C'

/**
 * 跳转节点 — 执行流无条件跳转到同场景内匹配 labelName 的 LabelNode
 * 找不到目标标签时预览会在状态栏提示并暂停。
 */
export default defineNode({
  type: 'JumpNode',
  title: 'Jump',
  inputs: {
    execIn: createExecInPort(ARROW_SYMBOL),
    targetLabel: () => new TextInputInterface(tSync('props.targetLabel', 'Target Label'), ''),
  },
  outputs: {},
  onCreate() {
    setNodeI18nTitle(this, 'nodes.jump', 'Jump')
  },
})
