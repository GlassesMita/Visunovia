import { defineNode } from '@baklavajs/core'
import { TextInputInterface } from '@baklavajs/renderer-vue'
import { tSync } from '@/services/translationService'
import {
  ARROW_SYMBOL,
  createExecInPort,
  createExecOutPort,
  setNodeI18nTitle,
} from './BaseNode'

export const NODE_COLOR = '#43A047'

/**
 * 标签节点 — 跳转目标的命名锚点
 * 执行流经过时直接透传；由 JumpNode 按 labelName 匹配跳转至此。
 */
export default defineNode({
  type: 'LabelNode',
  title: 'Label',
  inputs: {
    execIn: createExecInPort(ARROW_SYMBOL),
    labelName: () => new TextInputInterface(tSync('props.labelName', 'Label Name'), ''),
  },
  outputs: {
    execOut: createExecOutPort(ARROW_SYMBOL),
  },
  onCreate() {
    setNodeI18nTitle(this, 'nodes.label', 'Label')
  },
})
