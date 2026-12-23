import {
  EventType,
  LogicType,
  eventTypeConfig,
  eventTypeLabels,
  logicTypeConfig,
  logicTypeLabels,
} from '@/types'
import { tSync } from '@/services/translationService'
import { characterSelectOptions } from '@/services/characterOptions'
import { ButtonInterface, CheckboxInterface, IntegerInterface, NumberInterface, SliderInterface } from '@baklavajs/renderer-vue'
import { DEFAULT_NODE_COLOR, NODE_TYPE_COLORS } from '@/components/baklava-nodes/BaseNode'

/**
 * 节点表现层
 *
 * 把「节点在画布上显示什么」从 Vue 组件里抽出来，统一供节点卡片、自动布局
 * 与后续的大纲/搜索复用：
 * - 强调色（可变类型节点跟随子类型变色）
 * - 标题右侧徽章（本地化的子类型名，不再显示内部枚举）
 * - 一行摘要（事件参数、条件表达式、选项预览……）
 * - 字段分级（主字段 / 高级字段 / 完全不渲染）
 */

export const EVENT_SUBTYPE_ACCENTS: Record<string, string> = {
  playBgm: '#00838F', stopBgm: '#00838F', playMod: '#00838F', stopMod: '#00838F',
  pauseMod: '#00838F', resumeMod: '#00838F', seekMod: '#00838F', setModVolume: '#00838F',
  playSfx: '#00838F', playVoice: '#00838F', playMovie: '#00838F', stopMovie: '#00838F',
  changeBackground: '#D97724', fadeScreen: '#D97724', cameraShake: '#D97724',
  showCharacter: '#2D8A8A', hideCharacter: '#2D8A8A',
  createWindow: '#546E7A', closeWindow: '#546E7A', showWindow: '#546E7A', hideWindow: '#546E7A',
  moveWindow: '#546E7A', resizeWindow: '#546E7A', setWindowAlwaysOnTop: '#546E7A',
}

export const LOGIC_SUBTYPE_ACCENTS: Record<string, string> = {
  [LogicType.SetVariable]: '#2B6CB0',
  [LogicType.SetPersistent]: '#3B7EA1',
  [LogicType.Conditional]: '#C87D28',
  [LogicType.Delay]: '#00838F',
}

const END_EVENT_LABELS: Record<string, string> = {
  end_game: 'endEvent.endGame',
  return_to_menu: 'endEvent.returnToMenu',
  jump_to_scene: 'endEvent.jumpToScene',
}

const END_EVENT_FALLBACKS: Record<string, string> = {
  end_game: '结束游戏',
  return_to_menu: '返回主菜单',
  jump_to_scene: '跳转场景',
}

/** 高级字段的折叠状态只影响这些字段，主字段永远直接可见 */
export type FieldLevel = 'primary' | 'advanced' | 'hidden'

export interface NodeInterfacePresentation {
  /** 始终渲染的输出端口 */
  outputs: any[]
  /** 始终渲染的主输入字段 */
  primaryInputs: any[]
  /** 折叠区内的高级输入字段（展开时才渲染） */
  advancedInputs: any[]
  /** 高级字段数量：用于「高级设置 (N)」按钮与折叠判断 */
  advancedCount: number
}

export function getInputValue(node: any, key: string): any {
  return node?.inputs?.[key]?.value ?? node?.data?.[key] ?? ''
}

/**
 * 卡片上字段的外部标签。
 *
 * Baklava 的 Select / TextInput / 自定义资源选择器只渲染控件本身：
 * Select 只显示当前值，TextInput 只有 placeholder（有值后 placeholder 就消失），
 * 结果是卡片上排着一列没有任何说明的输入框。这里为这些类型补一行字段名。
 * Checkbox / Button / 数值 / 滑块自带 __label，不能再加一遍。
 */
export function getInterfaceLabel(intf: any): string {
  if (!intf || !intf.name || !intf.component) return ''
  if (
    intf instanceof ButtonInterface ||
    intf instanceof CheckboxInterface ||
    intf instanceof NumberInterface ||
    intf instanceof IntegerInterface ||
    intf instanceof SliderInterface
  ) {
    return ''
  }
  const name = String(intf.name).trim()
  if (!name || name === '→' || name === '✓' || name === '✗') return ''
  return name
}

export function getNodeSubType(node: any): string {
  const type = String(node?.type || '')
  if (type === 'EventNode' || type === 'LogicNode') {
    return String(node?.inputs?.subType?.value ?? node?.data?.subType ?? '')
  }
  if (type === 'EndNode') {
    return String(node?.inputs?.eventType?.value ?? node?.data?.eventType ?? 'end_game')
  }
  return ''
}

export function getNodeTypeAccent(node: any): string {
  const type = String(node?.type || '')
  const subType = getNodeSubType(node)
  if (type === 'EventNode') return EVENT_SUBTYPE_ACCENTS[subType] || NODE_TYPE_COLORS.EventNode || DEFAULT_NODE_COLOR
  if (type === 'LogicNode') return LOGIC_SUBTYPE_ACCENTS[subType] || NODE_TYPE_COLORS.LogicNode || DEFAULT_NODE_COLOR
  if (type === 'EndNode') return NODE_TYPE_COLORS.EndNode || DEFAULT_NODE_COLOR
  if (type === 'ResourceNode') {
    const resourceType = String(getInputValue(node, 'resourceType') || '')
    const resourceAccents: Record<string, string> = {
      image: '#E65100', audio: '#00838F', bgm: '#00838F', voice: '#2196F3',
      video: '#6A1B9A', scene: '#2E7D32', font: '#546E7A', data: '#795548',
    }
    return resourceAccents[resourceType] || NODE_TYPE_COLORS.ResourceNode || DEFAULT_NODE_COLOR
  }
  return NODE_TYPE_COLORS[type] || DEFAULT_NODE_COLOR
}

/** 标题右侧徽章：显示用户看得懂的业务名，而不是 changeBackground / end_game 这类内部枚举 */
export function getNodeTypeBadge(node: any): string {
  const type = String(node?.type || '')
  const subType = getNodeSubType(node)
  switch (type) {
    case 'EventNode': {
      if (!subType) return ''
      return tSync(eventTypeLabels[subType as EventType] ?? '', subType)
    }
    case 'LogicNode': {
      if (!subType) return ''
      return tSync(logicTypeLabels[subType as LogicType] ?? '', subType)
    }
    // End / Resource / Input / Random 的标题或摘要已经说明了类型，再加徽章只会重复
    default:
      return ''
  }
}

function basename(path: unknown, max = 26): string {
  const text = String(path ?? '').trim()
  if (!text) return ''
  const name = text.split(/[\\/]/).filter(Boolean).pop() || text
  return name.length > max ? `${name.slice(0, max)}…` : name
}

function excerpt(value: unknown, max = 36): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function propertyLabel(name: string): string {
  return tSync(`eventProps.${name}`, tSync(`properties.${name}`, name))
}

/** EventNode 摘要：优先展示资源名，其次展示非默认参数，最多两条 */
function getEventNodeSummary(node: any): string {
  const subType = getNodeSubType(node) as EventType
  const config = eventTypeConfig[subType]
  if (!config) return ''
  const parts: string[] = []
  for (const prop of config.properties) {
    const value = getInputValue(node, prop.name)
    if (value === undefined || value === null || value === '') continue
    if (typeof value === 'boolean') {
      if (value) parts.push(propertyLabel(prop.name))
      continue
    }
    if (prop.type === 'resource') {
      parts.push(basename(value))
    } else if (prop.type === 'number') {
      if (Number(value) !== Number(prop.defaultValue)) parts.push(`${propertyLabel(prop.name)} ${value}`)
    } else if (prop.type === 'select') {
      parts.push(tSync(`eventOptions.${String(value)}`, String(value)))
    } else {
      parts.push(excerpt(value, 20))
    }
    if (parts.length >= 2) break
  }
  return parts.filter(Boolean).join(' · ')
}

function getLogicNodeSummary(node: any): string {
  const subType = getNodeSubType(node) as LogicType
  const config = logicTypeConfig[subType]
  if (!config) return ''

  if (subType === LogicType.Conditional) {
    const variable = excerpt(getInputValue(node, 'variable'), 16)
    const operator = String(getInputValue(node, 'operator') || '==')
    const compareValue = excerpt(getInputValue(node, 'compareValue'), 16)
    if (!variable) return '请选择变量'
    return `${variable} ${operator} ${compareValue || '?'}`
  }

  if (subType === LogicType.SetVariable || subType === LogicType.SetPersistent) {
    const operation = String(getInputValue(node, 'operation') || 'set')
    const varName = excerpt(getInputValue(node, 'varName'), 16)
    const value = excerpt(getInputValue(node, 'value'), 16)
    const opSymbol = operation === 'add' ? '+=' : operation === 'subtract' ? '-=' : '='
    if (!varName) return '请填写变量名'
    return `${varName} ${opSymbol} ${value || '?'}`
  }

  if (subType === LogicType.Delay) {
    const duration = Number(getInputValue(node, 'duration') || 0)
    return `等待 ${duration}s`
  }

  return ''
}

export function parseCharacterControls(node: any): any[] {
  const raw = getInputValue(node, 'characterControlsJson') || node?.data?.characterControlsJson || node?.data?.characterControls
  if (Array.isArray(raw)) return raw
  if (!raw) return []
  try {
    const parsed = JSON.parse(String(raw))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function getCharacterLabel(value: string): string {
  const id = String(value || '').trim()
  if (!id) return '未选择'
  const option = characterSelectOptions.find((item: any) => item.value === id || item.text === id)
  return option?.text || id
}

export function getNodeSubtitle(node: any): string {
  const type = String(node?.type || '')

  switch (type) {
    case 'DialogueNode':
      return excerpt(getInputValue(node, 'text'), 42) || tSync('nodeUI.emptyDialogue', '（空对话，双击编辑）')
    case 'BranchNode':
      return excerpt(getInputValue(node, 'condition'), 34) || tSync('nodeUI.emptyCondition', '请填写条件表达式')
    case 'ChoiceNode': {
      const options = Object.keys(node?.inputs || {})
        .filter(key => /^choiceText_\d+$/.test(key))
        .map(key => excerpt(getInputValue(node, key), 16))
        .filter(Boolean)
      const count = options.length
      const preview = options.slice(0, 2).join(' / ')
      return preview ? `${count} 个选项 · ${preview}` : `${count} 个选项`
    }
    case 'RandomNode': {
      const count = Object.keys(node?.inputs || {}).filter(key => /^weight_\d+$/.test(key)).length
      return `${count} 个随机分支`
    }
    case 'LabelNode':
      return excerpt(getInputValue(node, 'labelName'), 24) || tSync('nodeUI.unnamedLabel', '未命名标签')
    case 'JumpNode':
      return excerpt(getInputValue(node, 'targetLabel'), 24) || tSync('nodeUI.noJumpTarget', '未指定标签')
    case 'InputNode': {
      const timeout = Number(getInputValue(node, 'timeoutSeconds') || 0)
      const mode = String(getInputValue(node, 'waitMode') || 'any')
      const modeText = tSync(mode === 'click' ? 'inputWait.click' : mode === 'key' ? 'inputWait.key' : 'inputWait.any',
        mode === 'click' ? '点击' : mode === 'key' ? '按键' : '点击/按键')
      return `${excerpt(getInputValue(node, 'prompt'), 22) || modeText}${timeout > 0 ? ` · 超时 ${timeout}s` : ''}`
    }
    case 'ResourceNode': {
      const resourceType = String(getInputValue(node, 'resourceType') || 'image')
      return `${tSync(`resourceTypes.${resourceType}`, resourceType)} · ${basename(getInputValue(node, 'resourcePath'), 24) || tSync('nodeUI.unspecified', '未指定')}`
    }
    case 'CustomEventNode':
      return excerpt(getInputValue(node, 'code'), 40) || tSync('nodeUI.emptyCode', '尚未填写脚本代码')
    case 'CharacterControlNode': {
      const controls = parseCharacterControls(node)
        .filter((control: any) => String(control?.mode || control?.action || 'none') !== 'none')
      return controls.length > 0
        ? controls.map((control: any) => `S${control.slot}:${control.mode || control.action}`).join(', ')
        : tSync('nodeUI.noCharacterChange', '全部角色无修改')
    }
    case 'EventNode':
      return getEventNodeSummary(node)
    case 'LogicNode':
      return getLogicNodeSummary(node)
    case 'EndNode': {
      const subType = getNodeSubType(node)
      const label = tSync(END_EVENT_LABELS[subType] || '', END_EVENT_FALLBACKS[subType] || subType)
      if (subType === 'jump_to_scene') {
        return `${label} · ${getInputValue(node, 'sceneId') || tSync('nodeUI.unspecified', '未指定')}`
      }
      return label
    }
    case 'StartNode':
      return tSync('nodeUI.entryPoint', '场景入口')
    default:
      return ''
  }
}

export function getVoiceCount(node: any): number {
  const value = Number.parseInt(String(getInputValue(node, 'voiceCount') ?? '0'), 10)
  return Math.min(5, Math.max(0, Number.isFinite(value) ? value : 0))
}

/**
 * 字段分级：决定节点卡片上直接显示哪些字段。
 * 折叠时高级字段完全不渲染——既不占高度，也不会触发资源扫描等副作用。
 */
export function getFieldLevel(node: any, key: string, intf: any): FieldLevel {
  const type = String(node?.type || '')

  // 执行端口永远显示；显式隐藏的端口字段（EventNode 动态属性等）进入高级区
  if (key === 'execIn' || key === 'exec_in') return 'primary'

  switch (type) {
    case 'DialogueNode':
      if (key === 'speakerCharacterId') return 'hidden'
      if (key === 'speakerSlot' || key === 'speakerEmotion' || key === 'text') return 'primary'
      if (key === 'voiceCount') return 'advanced'
      if (/^voice[1-5]$/.test(key)) {
        return Number(key.slice(5)) <= getVoiceCount(node) ? 'advanced' : 'hidden'
      }
      return 'advanced'

    case 'ChoiceNode':
      // 选项文本常驻；数量、条件、隐藏不可用、超时等都是低频设置
      if (/^choiceText_\d+$/.test(key)) return 'primary'
      return 'advanced'

    case 'RandomNode':
      if (/^weight_\d+$/.test(key)) return 'primary'
      return 'advanced'

    case 'EventNode':
      // 事件类型由标题徽章展示，切换类型放进高级区；其余参数按事件配置动态生成
      return 'advanced'

    case 'LogicNode':
      if (key === 'subType') return 'advanced'
      return 'primary'

    case 'EndNode': {
      if (key === 'eventType') return 'advanced'
      if (key === 'sceneId') {
        return String(getInputValue(node, 'eventType')) === 'jump_to_scene' ? 'primary' : 'hidden'
      }
      return 'advanced'
    }

    case 'InputNode':
      if (key === 'prompt' || key === 'waitMode') return 'primary'
      return 'advanced'

    case 'CustomEventNode':
      return 'advanced'

    case 'CharacterControlNode':
      return 'advanced'

    case 'ResourceNode':
      if (key === 'resourceType') return 'advanced'
      return 'primary'

    default:
      return intf?.hidden ? 'advanced' : 'primary'
  }
}

export function getNodeInterfacePresentation(node: any, expanded: boolean): NodeInterfacePresentation {
  const outputs: any[] = []
  const primaryInputs: any[] = []
  const advancedInputs: any[] = []

  for (const intf of Object.values(node?.outputs || {}) as any[]) {
    if (intf && !intf.hidden) outputs.push(intf)
  }

  for (const [key, intf] of Object.entries(node?.inputs || {}) as Array<[string, any]>) {
    if (!intf) continue
    const level = getFieldLevel(node, key, intf)
    if (level === 'hidden') continue
    if (level === 'primary') primaryInputs.push(intf)
    else advancedInputs.push(intf)
  }

  // 折叠时 advancedInputs 仍然计数（用于「高级设置 (N)」），但模板不渲染
  void expanded
  return {
    outputs,
    primaryInputs,
    advancedInputs,
    advancedCount: advancedInputs.length,
  }
}
