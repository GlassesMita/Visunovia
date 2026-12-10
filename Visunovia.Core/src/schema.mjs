// Visunovia Core —— 场景图词汇表（Schema）
//
// 这一层是编辑器与播放器共同遵守的「协议」：节点类型、执行端口、数量上限。
// 它不依赖 Vue、DOM、Node 或任何宿主 API，因此可以同时被：
//   - 编辑器（Baklava 节点、场景检查器、VNS 编译器）
//   - 播放器（SceneRunner）
//   - 单元测试 / 无头过图子进程
// 直接 import。
//
// 参照 Unity 的分层：这里的定位相当于 UnityEngine 里的运行时类型定义；
// 编辑器专属的 UI/序列化/资产管线不放进 Core。

/** 引擎认识的规范节点类型。新增节点时必须同时更新这里。 */
export const NODE_TYPE = Object.freeze({
  START: 'StartNode',
  END: 'EndNode',
  EVENT: 'EventNode',
  CUSTOM_EVENT: 'CustomEventNode',
  DIALOGUE: 'DialogueNode',
  CHARACTER_CONTROL: 'CharacterControlNode',
  BRANCH: 'BranchNode',
  CHOICE: 'ChoiceNode',
  LOGIC: 'LogicNode',
  RESOURCE: 'ResourceNode',
  LABEL: 'LabelNode',
  JUMP: 'JumpNode',
  INPUT: 'InputNode',
  RANDOM: 'RandomNode',
})

/** 规范节点类型列表（顺序稳定，供编辑器的节点面板/校验器使用）。 */
export const NODE_TYPES = Object.freeze(Object.values(NODE_TYPE))

/** 执行流端口名。编辑器写图与播放器读图必须使用同一套拼写。 */
export const EXEC_PORT = Object.freeze({
  IN: 'execIn',
  OUT: 'execOut',
  TRUE: 'execTrue',
  FALSE: 'execFalse',
})

/** 旧版角色控制端口（只用于兼容历史工程）。 */
export const LEGACY_CONTROL_PORT = 'controlOut'

/**
 * 选项 / 随机分支数量的合法区间。
 *
 * S-1：Choice 的上限必须与编辑器生成端口、播放器解释、VNS 编译器三处完全一致。
 * 历史上编辑器允许任意数量、Core/播放器只认 6 个，于是第 7、8 条边在播放器里
 * 悄悄不执行。现在统一为 8：`EXEC_PORT_NAMES`、`expectedOutputPorts`、运行时与
 * VNS 反编译都从同一个常量派生；超过上限的图运行时会明确报错，而不是静默截断。
 * `min` 是作者实际可用的最小值（1 个选项也能玩，只是没有选择意义）。
 */
export const CHOICE_OPTION_LIMITS = Object.freeze({ min: 1, max: 8, fallback: 2 })
export const RANDOM_BRANCH_LIMITS = Object.freeze({ min: 2, max: 6, fallback: 2 })

/** 一句台词最多携带的语音条数。 */
export const DIALOGUE_VOICE_LIMITS = Object.freeze({ min: 1, max: 5, fallback: 1 })

/** 历史记录与存档快照的上限（与播放器行为一致）。 */
export const HISTORY_LIMIT = 500
export const HISTORY_SNAPSHOT_LIMIT = 50

/** 单场景执行步数上限：防御死循环，不依赖宿主超时。 */
export const EXECUTION_STEP_LIMIT = 100000

/** 多出口节点：端口缺失必须报错，不能退化成「走第一条边」。 */
export const MULTI_EXIT_TYPES = new Set([
  NODE_TYPE.BRANCH,
  NODE_TYPE.LOGIC,
  NODE_TYPE.CHOICE,
  NODE_TYPE.RANDOM,
])

/** 终止节点：执行流到此结束，不再要求出边。 */
export const TERMINAL_NODE_TYPES = new Set([NODE_TYPE.END])

/** 纯数据节点：不参与执行链，自愈时不能被串进主流程。 */
export const DATA_NODE_TYPES = new Set([NODE_TYPE.LOGIC, NODE_TYPE.RESOURCE])

/** 选项/随机分支端口：execOut_1 … execOut_6。 */
export function branchPort(index) {
  return `${EXEC_PORT.OUT}_${index}`
}

/** 所有可能出现在连线上的执行端口（用于反向解析/反编译）。 */
export const EXEC_PORT_NAMES = Object.freeze([
  EXEC_PORT.OUT,
  EXEC_PORT.TRUE,
  EXEC_PORT.FALSE,
  ...Array.from({ length: CHOICE_OPTION_LIMITS.max }, (_, index) => branchPort(index + 1)),
])

const NODE_TYPE_ALIASES = new Map()
for (const type of NODE_TYPES) {
  NODE_TYPE_ALIASES.set(type.toLowerCase(), type)
  NODE_TYPE_ALIASES.set(type.replace(/Node$/, '').toLowerCase(), type)
}
// 历史工程/LLM 生成数据里出现过这些别名。
NODE_TYPE_ALIASES.set('waitinput', NODE_TYPE.INPUT)
NODE_TYPE_ALIASES.set('wait', NODE_TYPE.INPUT)

/**
 * 把 `dialogue`、`dialogue_node`、`DIALOGUE_NODE` 等历史拼写矫正为规范类型。
 * 未知类型原样返回，交给 SceneRunner 的默认分支处理。
 */
export function canonicalizeNodeType(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return raw
  const compact = raw.replace(/[\s_-]+/g, '').toLowerCase()
  return NODE_TYPE_ALIASES.get(compact) || raw
}

/** 解析节点数量字段（选项数/分支数），语义与旧 engine-core 完全一致。 */
export function parseNodeCount(value, fallback, max) {
  const parsed = Math.floor(Number(value))
  if (!Number.isFinite(parsed) || parsed < 1) return fallback
  return Math.min(parsed, max)
}

/** 通用整数夹取（编辑器检查器用；空值回退到 fallback）。 */
export function clampInteger(value, min, max, fallback = min) {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/** 节点声明的输出端口（静态检查器与编辑器端口面板共用）。 */
export function expectedOutputPorts(node) {
  const type = String(node?.type ?? '')
  const data = node?.data && typeof node.data === 'object' ? node.data : {}
  if (TERMINAL_NODE_TYPES.has(type) || type === NODE_TYPE.JUMP || (type === NODE_TYPE.LOGIC && data.subType === 'return')) return []
  if (type === NODE_TYPE.BRANCH) return [EXEC_PORT.TRUE, EXEC_PORT.FALSE]
  if (type === NODE_TYPE.LOGIC && String(data.subType ?? '') === 'conditional') {
    return [EXEC_PORT.TRUE, EXEC_PORT.FALSE]
  }
  if (type === NODE_TYPE.CHOICE) {
    const count = parseNodeCount(data.optionCount, CHOICE_OPTION_LIMITS.fallback, CHOICE_OPTION_LIMITS.max)
    return Array.from({ length: count }, (_, index) => branchPort(index + 1))
  }
  if (type === NODE_TYPE.RANDOM) {
    const count = parseNodeCount(data.branchCount, RANDOM_BRANCH_LIMITS.fallback, RANDOM_BRANCH_LIMITS.max)
    return Array.from({ length: count }, (_, index) => branchPort(index + 1))
  }
  return [EXEC_PORT.OUT]
}

/** 读取标签名：规范字段是 labelName，兼容旧数据的 label/name。 */
export function readLabelName(node) {
  const data = node?.data && typeof node.data === 'object' ? node.data : {}
  return String(data.labelName ?? data.label ?? data.name ?? '').trim()
}
