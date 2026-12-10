import { defineNode } from '@baklavajs/core'
import { TextInputInterface } from '@baklavajs/renderer-vue'
import { tSync } from '@/services/translationService'
import {
  createExecBranchPort,
  createExecInPort,
  setNodeI18nTitle,
} from './BaseNode'

export const NODE_COLOR = '#9C27B0'

export default defineNode({
  type: 'BranchNode',
  title: 'Branch',
  inputs: {
    execIn: createExecInPort(),
    condition: () => new TextInputInterface(tSync('props.condition', 'Condition'), '')
  },

  outputs: {
    execTrue: createExecBranchPort('✓'),
    execFalse: createExecBranchPort('✗')
  },

  onCreate() {
    setNodeI18nTitle(this, 'nodes.branch', 'Branch')
  }
})
