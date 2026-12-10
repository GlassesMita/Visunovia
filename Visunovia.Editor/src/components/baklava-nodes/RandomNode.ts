import { defineDynamicNode, NodeInterface } from '@baklavajs/core'
import { TextInputInterface } from '@baklavajs/renderer-vue'
import { tSync } from '@/services/translationService'
import {
  createExecBranchPort,
  createExecInPort,
  setNodeI18nTitle,
} from './BaseNode'

export const NODE_COLOR = '#37474F'

/**
 * 随机分支节点 — 按权重随机选择一条执行分支
 * 常见用途：随机小事件、每日问候、概率触发的小剧场。
 * branchCount 控制分支数（1-6），weight_i 为各分支权重（非负数字，0 表示不选中）。
 */
export default defineDynamicNode({
  type: 'RandomNode',
  title: 'Random',
  inputs: {
    execIn: createExecInPort(),
    branchCount: () => new TextInputInterface(tSync('props.branchCount', 'Branch Count'), '2'),
  },
  outputs: {},
  onCreate() {
    setNodeI18nTitle(this, 'nodes.random', 'Random')
  },
  onUpdate({ branchCount }) {
    const rawValue = typeof branchCount === 'string' ? parseFloat(branchCount) : branchCount
    const count = Math.min(6, Math.max(1, Math.floor(Number(rawValue) || 2)))

    const inputs: Record<string, () => NodeInterface<any>> = {}
    const outputs: Record<string, () => NodeInterface<any>> = {}

    for (let i = 1; i <= count; i++) {
      inputs[`weight_${i}`] = () => new TextInputInterface(`${tSync('props.weight', 'Weight')} ${i}`, '1')
      outputs[`execOut_${i}`] = createExecBranchPort(`${tSync('props.branch', '分支')} ${i}`)
    }

    return { inputs, outputs }
  },
})
