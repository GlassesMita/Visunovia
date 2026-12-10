import { NodeInterface } from '@baklavajs/core'
import { tSync } from '@/services/translationService'

/**
 * 端口/连线类型体系
 * 颜色标识取代箭头文字：执行流与角色控制连线使用高对比度色彩区分，
 * 配合 checkConnection 校验阻止不同类型端口互连（防误连接）。
 */
export const PORT_TYPES = {
  /** 执行流端口（execIn/execOut 及分支端口） */
  exec: 'exec',
  /** 角色控制连线（旧版 DialogueNode characterControl 槽位） */
  characterControl: 'characterControl',
} as const

export type PortTypeName = (typeof PORT_TYPES)[keyof typeof PORT_TYPES]

/** 高对比度端口配色（深色画布上清晰可辨） */
export const PORT_TYPE_COLORS: Record<PortTypeName, string> = {
  exec: '#FFC94D',
  characterControl: '#FF5CCB',
}

/** 未标注类型的连线回退色 */
export const DEFAULT_PORT_COLOR = '#90A4AE'

/**
 * @deprecated 箭头标志已由端口颜色标识取代；仅为兼容旧 import 保留
 */
export const ARROW_SYMBOL = '→'

/**
 * 为接口标注端口类型
 * 类型写入 intf.type，由 portTypeSystem 负责渲染属性与连接校验
 */
export function applyPortType<T extends NodeInterface>(intf: T, type: PortTypeName): T {
  ;(intf as any).type = type
  return intf
}

/**
 * 创建标准执行流输入端口
 * 颜色标识取代箭头文字：端口渲染为琥珀色圆点（label 参数仅为兼容旧调用，不再渲染）
 */
export function createExecInPort(_label?: string): () => NodeInterface {
  return () => applyPortType(new NodeInterface('', undefined).setPort(true), PORT_TYPES.exec)
}

/**
 * 创建标准执行流输出端口
 */
export function createExecOutPort(_label?: string): () => NodeInterface {
  return () => applyPortType(new NodeInterface('', undefined).setPort(true), PORT_TYPES.exec)
}

/**
 * 创建分支执行流输出端口（execTrue/execFalse/execOut_N 等）
 * @param label - 分支语义符号（如 ✓/✗），可留空由颜色与连线色区分
 */
export function createExecBranchPort(label = ''): () => NodeInterface {
  return () => applyPortType(new NodeInterface(label, undefined).setPort(true), PORT_TYPES.exec)
}

/**
 * 创建角色控制连线端口
 */
export function createCharacterControlPort(label = ''): () => NodeInterface {
  return () => applyPortType(new NodeInterface(label, undefined).setPort(true), PORT_TYPES.characterControl)
}

/**
 * 节点类型 → 颜色映射表
 * 统一管理所有节点类型的显示颜色，便于全局调整主题
 */
export const NODE_TYPE_COLORS: Record<string, string> = {
  StartNode: '#2E7D32',
  EndNode: '#C62828',
  LabelNode: '#43A047',
  JumpNode: '#00897B',
  InputNode: '#8D6E63',
  RandomNode: '#607D8B',
  EventNode: '#D97724',
  CustomEventNode: '#546E7A',
  DialogueNode: '#2B6CB0',
  BranchNode: '#C87D28',
  LogicNode: '#00838F',
  ResourceNode: '#795548',
  ChoiceNode: '#C2415C',
  CharacterControlNode: '#2D8A8A',
}

/** 未注册类型的回退强调色 */
export const DEFAULT_NODE_COLOR = '#546E7A'

/**
 * 设置节点的国际化标题
 * 在节点 onCreate 钩子中调用，自动从 localization store 获取翻译文本
 * 
 * @param node - 节点实例（通常使用 this）
 * @param i18nKey - 国际化键名（如 'nodes.start'）
 * @param fallback - 翻译缺失时的回退文本
 */
export function setNodeI18nTitle(
  node: { title: string },
  i18nKey: string,
  fallback: string
): void {
  node.title = tSync(i18nKey, fallback)
}
