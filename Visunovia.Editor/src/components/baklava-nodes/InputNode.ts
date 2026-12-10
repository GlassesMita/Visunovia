import { defineNode } from '@baklavajs/core'
import { SelectInterface, TextInputInterface } from '@baklavajs/renderer-vue'
import { tSync } from '@/services/translationService'
import {
  ARROW_SYMBOL,
  createExecInPort,
  createExecOutPort,
  setNodeI18nTitle,
} from './BaseNode'

export const NODE_COLOR = '#5D4037'

/**
 * 等待输入节点 — 暂停执行，等待玩家点击/按键后继续
 * 典型用途：长段文本间的呼吸停顿、章节切换前的停顿。
 * timeoutSeconds 为 0 表示一直等待；超时后自动继续。
 */
export default defineNode({
  type: 'InputNode',
  title: 'Wait Input',
  inputs: {
    execIn: createExecInPort(ARROW_SYMBOL),
    prompt: () => new TextInputInterface(tSync('props.prompt', 'Prompt'), ''),
    waitMode: () => new SelectInterface(
      tSync('props.waitMode', 'Wait For'),
      'any',
      [
        { value: 'click', text: tSync('inputWait.click', 'Click') },
        { value: 'key', text: tSync('inputWait.key', 'Any Key') },
        { value: 'any', text: tSync('inputWait.any', 'Click / Key') },
      ]
    ),
    timeoutSeconds: () => new TextInputInterface(tSync('props.timeoutSeconds', 'Timeout (s, 0 = ∞)'), '0'),
  },
  outputs: {
    execOut: createExecOutPort(ARROW_SYMBOL),
  },
  onCreate() {
    setNodeI18nTitle(this, 'nodes.input', 'Wait Input')
  },
})
