import type { Editor, NodeInterface } from '@baklavajs/core'
import { PORT_TYPES } from '@/components/baklava-nodes/BaseNode'
import { tSync } from '@/services/translationService'

export interface PortTypeSystemOptions {
  /** 类型不匹配被阻止时回调（用于画布提示） */
  onConnectionRejected?: (reason: string) => void
}

const TYPE_LABELS: Record<string, string> = {
  [PORT_TYPES.exec]: '执行流',
  [PORT_TYPES.characterControl]: '角色控制',
}

function describeType(type?: string): string {
  if (!type) return tSync('nodeUI.untypedPort', '未标注类型')
  return TYPE_LABELS[type] || type
}

/**
 * 端口类型系统：颜色标识 + 连接校验
 *
 * 1. renderInterface 钩子：把接口类型写到 DOM（data-interface-type），
 *    供 CSS 为端口圆点与标签着色（取代箭头文字标识），并补上可读的端口说明。
 * 2. checkConnection 订阅：任一端已标注类型时，两端必须同类型才允许连接，
 *    从交互层面阻止执行流接入属性接口等误连接；
 *    被阻止时回调画布提示，而不是「松手后什么都没发生」。
 *    双端均未标注类型的接口不受限制（旧数据/自定义接口兼容）。
 */
export function setupPortTypeSystem(baklava: any, editor: Editor, options: PortTypeSystemOptions = {}) {
  if (!baklava || (baklava as any).__visunoviaPortTypeSystemInstalled) return () => {}
  ;(baklava as any).__visunoviaPortTypeSystemInstalled = true

  const token = Symbol('visunovia-port-type-system')

  // 接口渲染时标注类型，驱动端口颜色 CSS；同时给出端口语义说明
  baklava.hooks?.renderInterface?.subscribe?.(token, ({ intf, el }: { intf: NodeInterface; el: HTMLElement }) => {
    const type = (intf as any).type
    if (type) {
      el.setAttribute('data-interface-type', type)
    } else {
      el.removeAttribute('data-interface-type')
    }

    const isInput = Boolean((intf as any).isInput)
    // 纯端口（执行流/角色控制）没有输入控件，只需圆点，压缩行高
    el.dataset.portOnly = String(Boolean((intf as any).port && !(intf as any).component))
    const rawName = String(intf.name || '').trim()
    const name = rawName === '→'
      ? ''
      : rawName === '✓'
        ? tSync('nodeUI.branchTrue', '条件成立')
        : rawName === '✗'
          ? tSync('nodeUI.branchFalse', '条件不成立')
          : rawName

    if (type === PORT_TYPES.exec) {
      const role = isInput
        ? tSync('nodeUI.execInput', '执行流输入')
        : tSync('nodeUI.execOutput', '执行流输出')
      el.title = name ? `${role} · ${name}` : role
    } else if (type === PORT_TYPES.characterControl) {
      el.title = tSync('nodeUI.characterControlPort', '角色控制连线')
    } else if (name) {
      el.title = name
    }
  })

  // 连接校验：类型不同的端口禁止互连（执行流 ✕ 角色控制 / 执行流 ✕ 无类型属性接口）
  const checkHandler = ({ from, to }: { from: NodeInterface; to: NodeInterface }, prevent: () => void) => {
    const fromType = (from as any).type as string | undefined
    const toType = (to as any).type as string | undefined
    if ((fromType || toType) && fromType !== toType) {
      prevent()
      if (options.onConnectionRejected) {
        options.onConnectionRejected(tSync(
          'nodeUI.incompatiblePorts',
          '端口类型不匹配：%s 不能连接到 %s'
        ).replace('%s', describeType(fromType)).replace('%s', describeType(toType)))
      }
    }
  }
  editor.graphEvents.checkConnection.subscribe(token, checkHandler)

  return () => {
    baklava.hooks?.renderInterface?.unsubscribe?.(token)
    try {
      editor.graphEvents.checkConnection.unsubscribe(token)
    } catch {
      // 事件系统已销毁时忽略
    }
    ;(baklava as any).__visunoviaPortTypeSystemInstalled = false
  }
}
