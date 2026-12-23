// Visunovia Core —— 场景执行器
//
// 这是编辑器和播放器共用的「引擎运行时」：只负责图执行流、变量/持久值、历史、
// 角色槽位与快照；所有呈现、音频、窗口效果通过 driver 注入。
//
// Unity 对照：本文件相当于 UnityEngine 中的运行时对象（GameObject/Scene 执行），
// 而不是 UnityEditor 的编辑操作，也不是 UnityPlayer 的窗口/渲染宿主。

import {
  CHOICE_OPTION_LIMITS,
  EXEC_PORT,
  HISTORY_LIMIT,
  HISTORY_SNAPSHOT_LIMIT,
  EXECUTION_STEP_LIMIT,
  MULTI_EXIT_TYPES,
  NODE_TYPE,
  parseNodeCount,
} from './schema.mjs'
import { compareValues, evaluateCondition, numeric, truthy } from './expression.mjs'

/**
 * `set` 的值归一。
 *
 * 图数据里的布尔/数字经常以字符串到达（"0" / "false" / "1.5"）。旧实现用
 * `numeric(x) || x`，0/false 这类 falsy 结果会回退成原始字符串，于是
 * `truthy("0")` / `truthy("false")` 为真，`如果 flag` 会走真分支。
 *
 * 规则：布尔、数字原样保留；字符串去空格后识别 true/false/null/undefined
 * 与「完整且有限」的十进制数字；其余字符串原样返回（保留作者写的空格与大小写）。
 * 调用方（LogicNode setVariable）已用 `?? ''` 兜底缺失值，因此 undefined 按空串处理。
 */
function normalizeSetValue(value) {
  if (value === undefined) return ''
  if (typeof value === 'boolean' || typeof value === 'number') return value
  if (value === null || typeof value !== 'string') return value
  const trimmed = value.trim()
  if (trimmed === '') return ''
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === 'null' || trimmed === 'undefined') return null
  const parsed = Number(trimmed)
  if (Number.isFinite(parsed)) return parsed
  return value
}

/**
 * LogicNode 的赋值语义（set/add/subtract）。
 * 编辑器预览与播放器共用，避免「预览里变量是字符串、播放器里是数字」的漂移。
 */
export function applyVariableOperation(current, operation, rawValue) {
  const op = String(operation || 'set')
  // add/subtract 保持既有数值语义（numeric 把无法解析的值当 0），只修正 set。
  if (op === 'add') return numeric(current) + numeric(rawValue)
  if (op === 'subtract') return numeric(current) - numeric(rawValue)
  return normalizeSetValue(rawValue)
}

function nodeProp(node, names, fallback = undefined) {
  for (const name of names) {
    const value = node.data?.[name]
    if (value !== undefined && value !== null && value !== '') return value
  }
  return fallback
}

function randomSeed() {
  return Math.floor(Math.random() * 0x100000000) >>> 0
}

const TRACK_PROPERTIES = ['x', 'y', 'scale', 'rotation', 'opacity']
const TRACK_EASINGS = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out']

function animationTracks(value) {
  const tracks = typeof value === 'string' ? JSON.parse(value) : value
  if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > 16) {
    throw new Error('动画必须包含 1 至 16 条角色轨道')
  }
  const ids = new Set()
  return tracks.map((track) => {
    const characterId = typeof track?.characterId === 'string' ? track.characterId.trim() : ''
    if (!characterId || ids.has(characterId) || !Array.isArray(track.steps) || track.steps.length < 1 || track.steps.length > 32) {
      throw new Error('动画轨道必须指定不同的角色，每条轨道包含 1 至 32 步')
    }
    ids.add(characterId)
    const steps = track.steps.map((step) => {
      if (!step || typeof step !== 'object') throw new Error('动画步骤必须为对象')
      const durationMs = step.durationMs === undefined ? 300 : Number(step.durationMs)
      const easing = step.easing ?? 'linear'
      if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 30000 || !TRACK_EASINGS.includes(easing)) {
        throw new Error('动画步骤时长应为 0 至 30000 毫秒，缓动应为预设名称')
      }
      const result = { durationMs, easing }
      for (const key of TRACK_PROPERTIES) {
        if (step[key] === undefined) continue
        const number = Number(step[key])
        if (!Number.isFinite(number) || Math.abs(number) > 100000 || (key === 'opacity' && (number < 0 || number > 1))
          || (key === 'scale' && (number < 0 || number > 100))) throw new Error(`动画属性 ${key} 的数值无效`)
        result[key] = number
      }
      return result
    })
    return { characterId, steps }
  })
}

/** 运行时状态（跨场景共享）。 */
export class GameRuntime {
  constructor(options = {}) {
    this.manifest = options.manifest || {}
    // 新周目要回到「初始变量」，而不是回到空对象：编辑器预览可能在构造时注入初始值
    this.initialVariables = { ...(options.variables || {}) }
    this.variables = { ...this.initialVariables }
    // N-4：persistent = 跨存档、跨周目共享的键值（画廊解锁、成就、二周目专属选项都靠它）。
    // 与 variables 的区别：不进 snapshot()，读档/重开不会回滚。
    this.persistent = { ...(options.persistent || {}) }
    this.translation = options.translation || {}
    this.history = []
    this.characterSlots = new Map()
    this.sceneStack = []
    this.callStack = []
    this.randomSeed = Number.isInteger(options.seed) ? options.seed >>> 0 : null
    this.randomState = this.randomSeed ?? randomSeed()
    this.currentBackground = ''
  }

  random() {
    // Mulberry32: keep only the state so that a save or rollback can replay the same draw.
    this.randomState = (this.randomState + 0x6d2b79f5) >>> 0
    let value = this.randomState
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000
  }

  t(key, fallback = '') {
    if (!key) return fallback
    return this.translation[key] || this.translation[String(key).toLowerCase()] || fallback
  }

  setVariable(name, value) {
    if (name) this.variables[name] = value
  }

  setPersistent(name, value) {
    if (!name) return
    this.persistent[name] = value
  }

  /**
   * 条件表达式的作用域：local variables 优先，其次 persistent。
   * 这样 `unlocked_cg >= 3` 既能读本周目变量，也能读跨周目解锁状态，
   * 而作者不需要记两套语法。
   */
  scope() {
    return { ...this.persistent, ...this.variables }
  }

  pushHistory(entry) {
    this.history.push({ ...entry, at: Date.now() })
    if (this.history.length > HISTORY_LIMIT) this.history.shift()
  }

  snapshot() {
    return {
      variables: { ...this.variables },
      characterSlots: Object.fromEntries(Array.from(this.characterSlots, ([id, slot]) => [id, { ...slot }])),
      currentBackground: this.currentBackground,
      history: this.history.slice(-HISTORY_SNAPSHOT_LIMIT),
      randomState: this.randomState,
      callStack: this.callStack.map((frame) => ({ ...frame })),
    }
  }

  restore(snapshot = {}) {
    if (snapshot.variables) this.variables = { ...snapshot.variables }
    this.characterSlots = new Map(Object.entries(snapshot.characterSlots || {}).map(([id, slot]) => [id, { ...slot }]))
    this.currentBackground = snapshot.currentBackground || ''
    this.history = Array.isArray(snapshot.history) ? snapshot.history.slice(-HISTORY_LIMIT) : []
    this.randomState = Number.isInteger(snapshot.randomState) ? snapshot.randomState >>> 0 : (this.randomSeed ?? randomSeed())
    this.callStack = Array.isArray(snapshot.callStack)
      ? snapshot.callStack.filter((frame) => typeof frame?.sceneId === 'string' && typeof frame.nodeId === 'string').slice(-64).map((frame) => ({ ...frame }))
      : []
  }

  /**
   * BUG-NG-1：开始新周目。
   * 旧实现从标题直接 startGame 时复用了上一周目的 runtime —— 变量、立绘、背景、
   * 历史全都在，二周目会带着一周目的旗标进门。persistent 是唯一故意保留的部分。
   */
  reset() {
    this.variables = { ...this.initialVariables }
    this.history = []
    this.characterSlots = new Map()
    this.currentBackground = ''
    this.callStack = []
    this.randomState = this.randomSeed ?? randomSeed()
  }
}

/** 场景执行器：图执行流 + driver 注入。 */
export class SceneRunner {
  constructor({ graph, runtime, driver }) {
    this.graph = graph
    this.runtime = runtime
    this.driver = driver || {}
    this.currentNodeId = null
    this.aborted = false
  }

  outgoingPort(nodeId, port) {
    const edges = this.graph.outgoing.get(nodeId) || []
    const exact = edges.find((edge) => edge.from.port === port)
    if (exact) return exact
    const insensitive = edges.find((edge) => String(edge.from.port).toLowerCase() === String(port).toLowerCase())
    if (insensitive) return insensitive
    // ENG-1：端口名容错只在「单出口节点」上成立——这条边是该节点唯一的出边，
    // 取它不存在歧义，只为兼容历史工程把单出口写成通用名字的情况。
    // 多出口节点（Branch/Logic/Choice/Random）端口缺失一律返回 null，
    // 让上层报出明确错误，绝不能静默走 edges[0] 造成走错分支。
    const node = this.graph.nodeMap.get(nodeId)
    if (edges.length === 1 && port !== EXEC_PORT.IN && !MULTI_EXIT_TYPES.has(node?.type)) return edges[0]
    return null
  }

  /**
   * 存档用：返回「当前等待节点之后」的安全续跑入口。
   *
   * ENG-4：`currentNodeId` 是正在等待玩家的节点（executeNode 还没返回），
   * 直接把它存进档、读档时从它开始跑，会把同一句台词/同一个事件重放一遍。
   * 单出口节点可以安全地前进一格（台词已经显示并进了历史）；
   * 多出口节点此时还没做出选择，只能原样重放提示，因此返回 null。
   */
  resumePointAfterCurrent() {
    if (!this.currentNodeId) return null
    const node = this.graph.nodeMap.get(this.currentNodeId)
    if (!node) return null
    if (MULTI_EXIT_TYPES.has(node.type)) return null
    const edge = this.outgoingPort(node.id, EXEC_PORT.OUT)
    return edge ? edge.to.nodeId : null
  }

  async run({ startNodeId = null, startPort = EXEC_PORT.OUT } = {}) {
    const entryId = startNodeId || this.graph.startNodeId
    if (!entryId) return { kind: 'error', error: `场景 ${this.graph.id} 缺少入口节点` }
    let node = this.graph.nodeMap.get(entryId)
    // ENG-5：存档里的节点可能已随场景改版消失。旧实现让 while 一次都不执行，
    // 直接返回 aborted，客户端当成「什么都没发生」→ 空白舞台、点击无反应。
    if (!node) {
      return {
        kind: 'error',
        error: new Error(`入口节点 ${entryId} 不在场景 ${this.graph.id} 中（场景已修改），请从场景开头重玩`),
      }
    }
    let port = startPort
    let steps = 0
    while (node && !this.aborted) {
      if ((steps += 1) > EXECUTION_STEP_LIMIT) {
        return { kind: 'error', error: new Error(`场景 ${this.graph.id} 执行步数超限，可能存在死循环`) }
      }
      this.currentNodeId = node.id
      const outcome = await this.executeNode(node)
      if (this.aborted) return { kind: 'aborted' }
      if (outcome.kind === 'jump') {
        node = this.graph.nodeMap.get(outcome.nodeId)
        port = EXEC_PORT.OUT
        continue
      }
      if (outcome.kind === 'terminal') {
        this.runtime.callStack = this.runtime.callStack.filter((frame) => frame.sceneId !== this.graph.id)
        return outcome
      }
      if (outcome.kind === 'error') {
        const error = outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error))
        return { kind: 'error', error }
      }
      port = outcome.port
      const edge = this.outgoingPort(node.id, port)
      if (!edge) {
        if (node.type === NODE_TYPE.END) return { kind: 'terminal', action: 'endScene' }
        return { kind: 'error', error: `节点 ${node.id}(${node.type}) 在端口 ${port} 上没有连线` }
      }
      node = this.graph.nodeMap.get(edge.to.nodeId)
      // ENG-5：连线指向的节点在本次加载中不存在 —— 明确报错，不要静默结束
      if (!node) {
        return {
          kind: 'error',
          error: new Error(`连线 ${edge.id} 指向不存在的节点 ${edge.to.nodeId}，场景数据可能已损坏`),
        }
      }
    }
    return { kind: 'aborted' }
  }

  abort() {
    this.aborted = true
  }

  async executeNode(node) {
    try {
      await this.driver.visitNode?.(node.id)
      return await this.dispatchNode(node)
    } catch (error) {
      await this.driver.log?.('error', `节点 ${node.id}(${node.type}) 执行失败: ${error?.message || error}`)
      return { kind: 'error', error }
    }
  }

  async dispatchNode(node) {
    const runtime = this.runtime
    const driver = this.driver
    switch (node.type) {
      case NODE_TYPE.START:
      case NODE_TYPE.LABEL:
      case NODE_TYPE.RESOURCE: {
        if (node.type === NODE_TYPE.RESOURCE) {
          await driver.preload?.({
            resourceType: nodeProp(node, ['resourceType'], ''),
            resourcePath: nodeProp(node, ['resourcePath'], ''),
          })
        }
        return { kind: 'continue', port: EXEC_PORT.OUT }
      }

      case NODE_TYPE.DIALOGUE: {
        const voiceCount = parseNodeCount(node.data?.voiceCount, 1, 5)
        const voices = []
        for (let index = 1; index <= voiceCount; index += 1) {
          const voice = node.data?.[`voice${index}`]
          if (voice) voices.push(String(voice))
        }
        const speakerCharacterId = String(node.data?.speakerCharacterId ?? '').trim()
        let speakerSlot = String(node.data?.speakerSlot ?? '')
        if (speakerCharacterId) {
          let matchedSlot = ''
          for (const [slotKey, slotVal] of runtime.characterSlots) {
            if (slotVal?.characterId === speakerCharacterId || slotVal?.displayName === speakerCharacterId) {
              matchedSlot = slotKey
              break
            }
          }
          speakerSlot = matchedSlot || '6'
        }
        // 表情差分：说话时把表情写到角色槽位，播放器据此换立绘。
        const emotion = String(node.data?.speakerEmotion ?? '').trim()
        let speakerName = ''
        let speakerId = ''
        if (speakerSlot && speakerSlot !== 'all') {
          const slotCharacter = runtime.characterSlots.get(speakerSlot)
          if (slotCharacter && emotion) slotCharacter.expression = emotion
          speakerName = slotCharacter?.displayName || slotCharacter?.characterId || ''
          speakerId = slotCharacter?.characterId || ''
          if (speakerSlot === '6') {
            speakerName = String(node.data?.unmanagedCharacter || speakerCharacterId || '')
            speakerId = speakerCharacterId
          }
        } else if (speakerSlot === 'all') {
          speakerName = ''
        }
        const textKey = String(node.data?.textKey ?? '')
        const sourceText = String(node.data?.text ?? '')
        const text = runtime.t(textKey, sourceText)
        const speakerKey = String(node.data?.speakerKey ?? '')
        const entry = { scene: this.graph.id, nodeId: node.id, speaker: speakerName, speakerId, speakerKey, text, textKey, sourceText, voices }
        runtime.pushHistory(entry)
        await driver.showDialogue?.({ ...entry, speakerSlot, emotion })
        return { kind: 'continue', port: EXEC_PORT.OUT }
      }

      case NODE_TYPE.EVENT: {
        const payload = { subType: String(node.data?.subType ?? '') }
        for (const [key, value] of Object.entries(node.data || {})) {
          if (key !== 'subType') payload[key] = value
        }
        if (payload.subType === 'animateCharacter') {
          const preset = String(payload.animationName || '').trim()
          const candidates = runtime.manifest.animations || {}
          if (preset && !Object.hasOwn(candidates, preset)) throw new Error(`不存在动画预设「${preset}」`)
          payload.tracks = animationTracks(preset ? candidates[preset] : (payload.tracksJson || payload.tracks))
        }
        await driver.applyEvent?.(payload)
        return { kind: 'continue', port: EXEC_PORT.OUT }
      }

      case NODE_TYPE.CHARACTER_CONTROL: {
        let controls = []
        try {
          const raw = node.data?.characterControlsJson ?? node.data?.characterControls
          controls = Array.isArray(raw) ? raw : JSON.parse(String(raw || '[]'))
        } catch (error) {
          await driver.log?.('error', `CharacterControlNode ${node.id} 的控制数据无法解析: ${error?.message}`)
        }
        await driver.applyCharacterControls?.(controls)
        return { kind: 'continue', port: EXEC_PORT.OUT }
      }

      case NODE_TYPE.BRANCH: {
        const condition = String(node.data?.condition ?? '')
        let result = false
        try {
          result = truthy(evaluateCondition(condition, runtime.scope()))
        } catch (error) {
          await driver.log?.('error', `分支条件「${condition}」求值失败: ${error?.message}`)
        }
        return { kind: 'continue', port: result ? EXEC_PORT.TRUE : EXEC_PORT.FALSE }
      }

      case NODE_TYPE.LOGIC: {
        const subType = String(node.data?.subType ?? '')
        if (subType === 'call') {
          const label = String(node.data?.targetLabel ?? '').trim()
          const targetId = this.graph.labels.get(label)
          const continuation = this.outgoingPort(node.id, EXEC_PORT.OUT)?.to.nodeId
          if (!targetId || !continuation) throw new Error(`调用 ${node.id} 必须指定已有标签和返回后的连线：${label}`)
          if (runtime.callStack.length >= 64) throw new Error(`调用 ${node.id} 超过最大调用深度 64`)
          runtime.callStack.push({ sceneId: this.graph.id, nodeId: continuation })
          return { kind: 'jump', nodeId: targetId }
        }
        if (subType === 'return') {
          const frame = runtime.callStack.at(-1)
          if (!frame || frame.sceneId !== this.graph.id || !this.graph.nodeMap.has(frame.nodeId)) {
            throw new Error(`返回 ${node.id} 没有有效的调用位置`)
          }
          runtime.callStack.pop()
          return { kind: 'jump', nodeId: frame.nodeId }
        }
        if (subType === 'setVariable' || subType === 'setPersistent') {
          // N-4：setPersistent 写的是跨周目的键（不影响本周目 variables 的优先级）
          const persistent = subType === 'setPersistent'
          const name = String(node.data?.varName ?? '')
          const operation = String(node.data?.operation ?? 'set')
          const rawValue = node.data?.value ?? ''
          const current = persistent ? runtime.persistent[name] : runtime.variables[name]
          const apply = (value) => {
            // N-4：持久值必须经 driver 落盘（内存里改完不写文件等于没解锁）
            if (persistent) (driver.setPersistent ? driver.setPersistent(name, value) : runtime.setPersistent(name, value))
            else runtime.setVariable(name, value)
          }
          apply(applyVariableOperation(current, operation, rawValue))
          return { kind: 'continue', port: EXEC_PORT.OUT }
        }
        if (subType === 'conditional') {
          // ENG-10/11：按「值」比较，绝不把变量值拼进表达式源码。
          // 旧写法 `left == "left"` 会让字符串条件恒假，值里的运算符还能改写判断。
          let result = false
          try {
            const variableName = String(node.data?.variable ?? '')
            // N-4：先查本周目变量，再回退到 persistent（跨周目旗标也能直接比较）
            const left = variableName in runtime.variables
              ? runtime.variables[variableName]
              : runtime.persistent[variableName]
            result = compareValues(
              left,
              String(node.data?.operator ?? '=='),
              node.data?.compareValue ?? ''
            )
          } catch (error) {
            await driver.log?.('error', `条件节点求值失败: ${error?.message}`)
          }
          return { kind: 'continue', port: result ? EXEC_PORT.TRUE : EXEC_PORT.FALSE }
        }
        if (subType === 'delay') {
          const duration = numeric(node.data?.duration) || 1
          await driver.delay?.(duration)
          return { kind: 'continue', port: EXEC_PORT.OUT }
        }
        await driver.log?.('warn', `未知 LogicNode 子类型: ${subType}`)
        return { kind: 'continue', port: EXEC_PORT.OUT }
      }

      case NODE_TYPE.CHOICE: {
        // S-1：声明数量超过上限时必须明确报错，绝不静默截断。
        // 旧实现 `parseNodeCount(..., 6)` 只显示前 6 项，第 7/8 条连线永远不执行；
        // 作者在编辑器里能连上，却在播放器里看不到任何提示。
        const declaredOptionCount = Math.floor(Number(node.data?.optionCount))
        if (Number.isFinite(declaredOptionCount) && declaredOptionCount > CHOICE_OPTION_LIMITS.max) {
          return {
            kind: 'error',
            error: new Error(
              `选项节点 ${node.id} 声明了 ${declaredOptionCount} 个选项，超过上限 ${CHOICE_OPTION_LIMITS.max}；`
              + `请把选项减少到 ${CHOICE_OPTION_LIMITS.max} 个以内（超出的选项不会被静默执行，也不会被截断）`,
            ),
          }
        }
        const optionCount = parseNodeCount(node.data?.optionCount, CHOICE_OPTION_LIMITS.fallback, CHOICE_OPTION_LIMITS.max)
        const hideUnavailable = truthy(node.data?.hideUnavailable)
        const options = []
        for (let index = 1; index <= optionCount; index += 1) {
          const textKey = String(node.data?.[`choiceText_${index}Key`] ?? '')
          const sourceText = String(node.data?.[`choiceText_${index}`] ?? '')
          const text = runtime.t(textKey, sourceText)
          // N-3：每个选项可以带一个条件表达式（与 BranchNode 同一套求值器）。
          // 条件不满足时：默认置灰仍显示（作者常用作「还差什么」的提示），
          // 勾选 hideUnavailable 则整项隐藏。
          const condition = String(node.data?.[`condition_${index}`] ?? '').trim()
          let available = true
          if (condition) {
            try {
              available = truthy(evaluateCondition(condition, runtime.scope()))
            } catch (error) {
              available = false
              await driver.log?.('error', `选项 ${index} 的条件「${condition}」求值失败: ${error?.message}`)
            }
          }
          if (!available && hideUnavailable) continue
          options.push(textKey ? { index, text, available, textKey, sourceText } : { index, text, available })
        }

        // 所有选项都不可用：这是作者写错了条件，明确报错而不是挂起等一个永远点不动的按钮
        if (options.length === 0 || !options.some((option) => option.available)) {
          return {
            kind: 'error',
            error: new Error(`选项节点 ${node.id} 没有任何可选项（检查选项条件是否写错）`),
          }
        }

        const timeoutSeconds = Math.max(0, numeric(node.data?.timeoutSeconds) || 0)
        const defaultIndex = Math.max(1, Math.min(optionCount, Math.round(numeric(node.data?.defaultOption) || 1)))
        const chosen = await driver.showChoices?.(options, { timeoutSeconds, defaultIndex })
        const picked = Math.round(numeric(chosen) || 0)
        const allowed = options.some((option) => option.index === picked && option.available)
        // 超时/异常返回时回落到默认项；默认项也不可用则取第一个可用项
        const fallback = allowed
          ? picked
          : (options.find((option) => option.index === defaultIndex && option.available)
            ?? options.find((option) => option.available)).index
        return { kind: 'continue', port: `execOut_${fallback}` }
      }

      case NODE_TYPE.RANDOM: {
        const branchCount = parseNodeCount(node.data?.branchCount, 2, 6)
        const weights = []
        let total = 0
        for (let index = 1; index <= branchCount; index += 1) {
          const rawWeight = node.data?.[`weight_${index}`]
          // BUG-RND-1：显式写 0 的权重必须真的「不选」。旧写法 `numeric(x) || 1`
          // 把 0 变成 1，作者写 weight=0 让某分支不出现时，它仍会被抽中。
          const weight = rawWeight === undefined || rawWeight === null || String(rawWeight).trim() === ''
            ? 1
            : Math.max(0, numeric(rawWeight))
          weights.push(weight)
          total += weight
        }
        // 所有分支都是 0：没有任何偏好信息，退化为均匀随机（而不是永远落到最后一条）
        const draw = runtime.random()
        if (total <= 0) {
          return { kind: 'continue', port: `execOut_${1 + Math.floor(draw * branchCount)}` }
        }
        let roll = draw * total
        let picked = branchCount
        for (let index = 0; index < branchCount; index += 1) {
          roll -= weights[index]
          if (roll < 0) { picked = index + 1; break }
        }
        return { kind: 'continue', port: `execOut_${picked}` }
      }

      case NODE_TYPE.INPUT: {
        await driver.waitInput?.({
          prompt: String(node.data?.prompt ?? ''),
          waitMode: String(node.data?.waitMode ?? ''),
          timeoutSeconds: numeric(node.data?.timeoutSeconds) || 0,
        })
        return { kind: 'continue', port: EXEC_PORT.OUT }
      }

      case NODE_TYPE.JUMP: {
        const targetLabel = String(node.data?.targetLabel ?? '').trim()
        const targetId = this.graph.labels.get(targetLabel)
        if (!targetId) {
          return { kind: 'error', error: `场景 ${this.graph.id} 中找不到标签「${targetLabel}」` }
        }
        return { kind: 'jump', nodeId: targetId }
      }

      case NODE_TYPE.CUSTOM_EVENT: {
        const vnScript = String(node.data?.vnScript || '')
        await driver.runCustomScript?.({
          nodeId: node.id,
          scriptRef: vnScript || String(node.data?.scriptRef || ''),
          ...(vnScript ? { vnScript } : {}),
          code: String(node.data?.code ?? ''),
        })
        return { kind: 'continue', port: EXEC_PORT.OUT }
      }

      case NODE_TYPE.END: {
        const eventType = String(node.data?.eventType ?? 'end_game')
        if (eventType === 'jump_to_scene' && node.data?.sceneId) {
          return { kind: 'terminal', action: 'jumpScene', sceneId: String(node.data.sceneId) }
        }
        if (eventType === 'return_to_menu') return { kind: 'terminal', action: 'returnToMenu' }
        return { kind: 'terminal', action: 'endGame' }
      }

      default: {
        await driver.log?.('warn', `未知节点类型 ${node.type}，按直通处理`)
        return { kind: 'continue', port: EXEC_PORT.OUT }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 角色控制（CharacterControlNode）：同一逻辑供 GUI 驱动与无头驱动使用
// ---------------------------------------------------------------------------

export function applyCharacterControls(runtime, controls) {
  const list = Array.isArray(controls) ? controls : []
  // A pair of moves can exchange actors. Read both origins before overwriting either slot.
  const before = new Map(runtime.characterSlots)
  for (const control of list) {
    const slot = String(control?.slot ?? '').trim()
    if (!slot) continue
    const mode = String(control?.mode || control?.action || 'none').trim().toLowerCase()
    if (mode === 'none') continue
    if (['hide', 'exitleft', 'exitright', 'shakefallexit'].includes(mode)) {
      runtime.characterSlots.delete(slot)
      continue
    }
    // Transient animations act on the current actor. Never create or rebind a slot.
    if (mode === 'rotate180' || mode === 'movereturn') continue
    const characterId = String(control?.character || control?.unmanagedCharacter || '').trim()
    if (mode === 'expression') {
      const existing = runtime.characterSlots.get(slot)
      if (existing) runtime.characterSlots.set(slot, { ...existing, expression: String(control?.expression || existing.expression || '') })
      continue
    }
    const moving = mode === 'move'
    const previous = moving ? (characterId
      ? [...before.values()].find(value => value.characterId === characterId)
      : before.get(slot)) : undefined
    if (moving && !previous && !characterId && !control.sprite) continue
    const target = String(control?.toPosition || '').trim()
    const position = moving && target && target !== 'none'
      ? target
      : String(control?.position || '').trim() || previous?.position || (target !== 'none' && target) || 'center'
    const expression = String(control?.expression || '')
    const id = characterId || previous?.characterId || ''
    runtime.characterSlots.set(slot, {
      characterId: id,
      displayName: previous?.displayName || id,
      sprite: String(control?.sprite || previous?.sprite || ''),
      expression: previous && (!expression || expression === 'default') ? previous.expression : expression,
      position,
      mode,
    })
  }
  return runtime.characterSlots
}

export function createSceneRunner(options) {
  return new SceneRunner(options)
}

// ---------------------------------------------------------------------------
// 表情差分：表情名 → 立绘
// ---------------------------------------------------------------------------

/**
 * 表情名 → 立绘路径。
 * 优先级：角色的显式映射（expressions）→ 文件名约定（微笑.png / 主角_微笑.png）
 * → 第一张立绘（兜底，保证老项目行为不变）。
 */
export function resolveCharacterSprite(character, expression) {
  const sprites = (Array.isArray(character?.sprites) ? character.sprites : [])
    .map((entry) => String(entry || ''))
    .filter(Boolean)
  const name = String(expression || '').trim()
  if (!name) return sprites[0] || ''

  const explicit = character?.expressions && typeof character.expressions === 'object'
    ? character.expressions[name]
    : ''
  if (explicit) return String(explicit)

  const wanted = name.toLowerCase()
  const baseName = (sprite) => {
    const file = sprite.split(/[\\/]/).pop() || sprite
    return file.replace(/\.[^.]+$/, '')
  }
  const matched = sprites.find((sprite) => {
    const base = baseName(sprite).toLowerCase()
    return base === wanted
      || base.endsWith(`_${wanted}`)
      || base.endsWith(`-${wanted}`)
      || base.endsWith(`.${wanted}`)
  })
  return matched || sprites[0] || ''
}
