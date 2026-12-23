/**
 * VNS 编译器 — 把剧本指令流编译成「与蓝图完全同一套词汇」的场景图。
 *
 * 为什么编译成节点图，而不是自己写一个解释器：
 *  - 播放器已经有一套久经测试的节点执行器（engine-core 的 SceneRunner）。编译到同一套
 *    节点/端口，剧本与蓝图**行为天然一致**，不会出现「蓝图能跑、脚本跑不了」的双实现漂移。
 *  - 剧本只在编辑器里存在；编译结果留在内存，不写入场景文件、不注册到 sceneGraphs，
 *    所以「脚本」和「蓝图」互不干扰：改脚本不会碰任何手搭的图，反之亦然。
 *
 * 纯函数、零依赖。
 */

import { parseVns } from './vnsLanguage.mjs'
import { CHOICE_OPTION_LIMITS } from '../../../Visunovia.Core/src/index.mjs'

const MAX_OPTIONS = CHOICE_OPTION_LIMITS.max

function createCollector() {
  const list = []
  const push = (line, severity, code, message, extra = {}) => {
    list.push({ line: Math.max(1, line || 1), column: 1, length: 1, severity, code, message, ...extra })
  }
  return { list, push }
}

function eventNode(id, position, subType, payload) {
  return { id, type: 'EventNode', position, data: { subType, ...payload } }
}

function parseNumber(value) {
  const text = String(value ?? '').trim()
  if (text === '') return null
  const number = Number(text)
  return Number.isFinite(number) ? number : null
}

/**
 * 编译指令流。
 * @param {Array<object>} items parseVns 的输出
 * @param {{ sceneId?: string, sceneName?: string, characters?: Array<{ id?: string, name?: string, expressions?: string[] }> }} [options]
 */
export function compileVnsItems(items, options = {}) {
  const sceneId = String(options.sceneId || 'vns')
  const { list: diagnostics, push: report } = createCollector()

  const nodes = []
  const connections = []
  let nodeSeq = 0
  let edgeSeq = 0
  let column = 0

  // 当前「等待接入下一条指令」的流动出口
  let openEnds = []

  // 角色 → 立绘槽位：与播放器 upsertCharacterSlot 的分配规则一致（1..5，占满退回 5）
  const slotOf = new Map()

  /** 按名字或 id 找角色表条目（表情校验用） */
  const findCharacter = (speaker) => {
    const name = String(speaker || '').trim()
    if (!name) return null
    return (options.characters || []).find(
      (character) => String(character?.name || '') === name || String(character?.id || '') === name,
    ) || null
  }

  const addNode = (type, data, depth = 0) => {
    nodeSeq += 1
    column += 1
    const node = { id: `vns-${nodeSeq}`, type, position: { x: column * 260, y: depth * 220 }, data }
    nodes.push(node)
    return node
  }

  const connect = (fromNodeId, fromPort, toNodeId) => {
    edgeSeq += 1
    connections.push({
      id: `vns-edge-${edgeSeq}`,
      from: { nodeId: fromNodeId, port: fromPort },
      to: { nodeId: toNodeId, port: 'execIn' },
    })
  }

  /** 产出一条主流程节点：先把所有待接出口连到它，再把出口设成它的 execOut */
  const link = (type, data, depth = 0, outPort = 'execOut') => {
    const node = addNode(type, data, depth)
    const incoming = openEnds
    openEnds = []
    for (const end of incoming) connect(end.nodeId, end.port, node.id)
    if (incoming.length === 0) {
      report(data.__line || 1, 'warning', 'orphan-block', `「${type}」之前的流程已经结束或跳走，这段内容没有入口`)
    }
    openEnds = [{ nodeId: node.id, port: outPort }]
    return node
  }

  const start = addNode('StartNode', {}, 0)
  openEnds = [{ nodeId: start.id, port: 'execOut' }]

  // ---- 第一遍：收集标签，跳转目标要先知道 ----
  const labelNames = new Set()
  for (const item of items) {
    if (item.kind !== 'label') continue
    if (labelNames.has(item.name)) {
      report(item.line, 'error', 'duplicate-label', `标记「${item.name}」重复定义，跳转只会命中最后一个`)
    }
    labelNames.add(item.name)
  }
  const jumpTargets = []
  for (const item of items) {
    if (item.kind === 'jump' || item.kind === 'call') jumpTargets.push({ name: item.label, line: item.line })
    if (item.kind === 'choice') {
      for (const option of item.options || []) {
        if (option.target) jumpTargets.push({ name: option.target, line: option.line })
      }
    }
  }
  for (const target of jumpTargets) {
    if (!labelNames.has(target.name)) {
      report(target.line, 'error', 'missing-label', `跳转目标「${target.name}」没有对应的「标记 ${target.name}」`)
    }
  }

  // ---- 第二遍：翻译成节点 ----
  const ifStack = []
  const choiceFrames = []
  let hasContent = false

  const nextFreeSlot = () => {
    for (const candidate of ['1', '2', '3', '4', '5']) {
      if (!Array.from(slotOf.values()).includes(candidate)) return candidate
    }
    return '5'
  }

  for (const item of items) {
    switch (item.kind) {
      case 'dialogue': {
        hasContent = true
        let speakerSlot = 'all'
        let unmanagedCharacter = ''
        if (item.speaker) {
          const slot = slotOf.get(item.speaker)
          if (slot) {
            speakerSlot = slot
          } else {
            // 没有立绘的角色走「外部角色」通道，引擎用 unmanagedCharacter 当显示名
            speakerSlot = '6'
            unmanagedCharacter = item.speaker
          }
        }
        const data = {
          text: item.text,
          speakerSlot,
          voice1: '',
          voiceCount: 1,
          textKey: '',
          __line: item.line,
        }
        if (item.textKey) data.textKey = item.textKey
        if (item.voices?.length) {
          data.voiceCount = item.voices.length
          item.voices.forEach((voice, index) => { data[`voice${index + 1}`] = voice })
        }
        if (item.speaker) data.speakerCharacterId = item.speaker
        if (unmanagedCharacter) data.unmanagedCharacter = unmanagedCharacter
        if (item.emotion) {
          data.speakerEmotion = item.emotion
          // 表情差分：角色表里有表情清单时，写错表情名运行时会退回默认立绘，这里先提醒
          const character = findCharacter(item.speaker)
          const knownExpressions = Array.isArray(character?.expressions)
            ? character.expressions.map(String)
            : []
          if (character && knownExpressions.length > 0 && !knownExpressions.includes(item.emotion)) {
            report(
              item.line,
              'warning',
              'unknown-expression',
              `角色「${item.speaker}」没有表情「${item.emotion}」，运行时会退回默认立绘`,
            )
          }
        }
        link('DialogueNode', data)
        break
      }

      case 'background': {
        hasContent = true
        link('EventNode', { subType: 'changeBackground', imagePath: item.path, transition: item.transition, duration: item.duration, __line: item.line })
        break
      }
      case 'bgm': {
        hasContent = true
        link('EventNode', { subType: 'playBgm', bgmPath: item.path, volume: item.volume, loop: item.loop, __line: item.line })
        break
      }
      case 'stopBgm': {
        link('EventNode', { subType: 'stopBgm', fadeOutDuration: item.fadeOut, __line: item.line })
        break
      }
      case 'sfx': {
        link('EventNode', { subType: 'playSfx', sfxPath: item.path, volume: item.volume, __line: item.line })
        break
      }
      case 'voice': {
        link('EventNode', { subType: 'playVoice', voicePath: item.path, __line: item.line })
        break
      }
      case 'movie': {
        link('EventNode', { subType: 'playMovie', moviePath: item.path, loop: item.loop, skippable: true, __line: item.line })
        break
      }
      case 'showCharacter': {
        if (!slotOf.has(item.character)) slotOf.set(item.character, nextFreeSlot())
        link('EventNode', {
          subType: 'showCharacter',
          characterId: item.character,
          position: item.position,
          transition: item.transition,
          duration: item.duration,
          __line: item.line,
        })
        break
      }
      case 'hideCharacter': {
        slotOf.delete(item.character)
        link('EventNode', { subType: 'hideCharacter', characterId: item.character, __line: item.line })
        break
      }
      case 'shake': {
        link('EventNode', { subType: 'cameraShake', duration: item.duration, __line: item.line })
        break
      }
      case 'setLocation': {
        link('EventNode', { subType: 'setLocation', mapName: item.mapName || '', __line: item.line })
        break
      }
      case 'fadeOut':
      case 'fadeIn': {
        link('EventNode', {
          subType: 'fadeScreen',
          fadeType: item.kind === 'fadeOut' ? 'out' : 'in',
          color: item.color,
          duration: item.duration,
          __line: item.line,
        })
        break
      }
      case 'setVariable':
      case 'setPersistent': {
        link('LogicNode', {
          subType: item.kind === 'setPersistent' ? 'setPersistent' : 'setVariable',
          varName: item.name,
          operation: item.operator,
          value: item.value,
          __line: item.line,
        })
        break
      }
      case 'wait': {
        link('LogicNode', { subType: 'delay', duration: item.seconds, __line: item.line })
        break
      }

      case 'label': {
        // 落下来也算入口：允许「上一段直接流进来」，也允许被跳转命中
        const node = addNode('LabelNode', { labelName: item.name, __line: item.line }, ifStack.length)
        const incoming = openEnds
        openEnds = []
        for (const end of incoming) connect(end.nodeId, end.port, node.id)
        openEnds = [{ nodeId: node.id, port: 'execOut' }]
        break
      }

      case 'jump': {
        hasContent = true
        const node = addNode('JumpNode', { targetLabel: item.label, __line: item.line }, ifStack.length)
        const incoming = openEnds
        openEnds = []
        for (const end of incoming) connect(end.nodeId, end.port, node.id)
        if (incoming.length === 0) {
          report(item.line, 'warning', 'orphan-block', `「跳转 ${item.label}」没有入口`)
        }
        openEnds = [] // 跳转是控制流终点，后续要靠标记接上
        break
      }

      case 'call': {
        hasContent = true
        link('LogicNode', { subType: 'call', targetLabel: item.label, __line: item.line }, ifStack.length)
        break
      }
      case 'return': {
        hasContent = true
        link('LogicNode', { subType: 'return', __line: item.line }, ifStack.length)
        openEnds = []
        break
      }

      case 'endGame':
      case 'returnToTitle':
      case 'jumpScene': {
        hasContent = true
        const data = { eventType: item.eventType, __line: item.line }
        if (item.sceneId) data.sceneId = item.sceneId
        const node = addNode('EndNode', data, ifStack.length)
        const incoming = openEnds
        openEnds = []
        for (const end of incoming) connect(end.nodeId, end.port, node.id)
        if (incoming.length === 0) report(item.line, 'warning', 'orphan-block', '「结束」没有入口')
        break
      }

      case 'waitInput': {
        hasContent = true
        link('InputNode', {
          prompt: item.prompt || '',
          waitMode: item.waitMode || 'any',
          timeoutSeconds: item.timeoutSeconds ? String(item.timeoutSeconds) : '0',
          __line: item.line,
        }, ifStack.length)
        break
      }

      case 'customEvent': {
        hasContent = true
        const reference = item.scriptRef?.replace(/\\/g, '/') || ''
        if (!item.code && /^VNScripts\/[^/]+\.vnscript$/iu.test(reference)) {
          link('CustomEventNode', { vnScript: reference, __line: item.line }, ifStack.length)
          break
        }
        const data = { code: item.code || '', scriptRef: item.scriptRef || '', __line: item.line }
        // 内联脚本走 vnScript（运行时优先执行它），否则用资源引用
        if (item.code) data.vnScript = item.code
        link('CustomEventNode', data, ifStack.length)
        break
      }

      case 'if': {
        hasContent = true
        const node = addNode('BranchNode', { condition: item.condition, __line: item.line }, ifStack.length)
        const incoming = openEnds
        openEnds = []
        for (const end of incoming) connect(end.nodeId, end.port, node.id)
        // S-5：选择块里嵌「如果」时选项要等到「结束选择」才接到主流程，
        // 此时 openEnds 为空，条件块会变成没有入口的孤立分支。旧实现静默
        // 丢掉整块内容；这里必须是 error（ScriptEditorPanel 只用 error 阻断
        // 「保存剧本 → 重编译覆盖整张图」，warning 会把作者的条件剧情删掉）。
        if (incoming.length === 0) {
          report(
            item.line,
            'error',
            'orphan-block',
            `「如果 ${item.condition}」没有入口：不能把「如果」嵌在「选择/结束选择」之间，也不应写在跳转或结束之后；请把条件块移到「结束选择」之后`,
          )
        }
        ifStack.push({ branchId: node.id, tails: [], hasElse: false, line: item.line })
        openEnds = [{ nodeId: node.id, port: 'execTrue' }]
        break
      }
      case 'elif': {
        const frame = ifStack[ifStack.length - 1]
        if (!frame) break
        // 上一段条件体收口
        frame.tails.push(...openEnds)
        const node = addNode('BranchNode', { condition: item.condition, __line: item.line }, ifStack.length)
        connect(frame.branchId, 'execFalse', node.id)
        frame.branchId = node.id
        openEnds = [{ nodeId: node.id, port: 'execTrue' }]
        break
      }
      case 'else': {
        const frame = ifStack[ifStack.length - 1]
        if (!frame) break
        frame.tails.push(...openEnds)
        frame.hasElse = true
        openEnds = [{ nodeId: frame.branchId, port: 'execFalse' }]
        break
      }
      case 'endif': {
        const frame = ifStack.pop()
        if (!frame) break
        const tails = [...frame.tails, ...openEnds]
        if (!frame.hasElse) tails.push({ nodeId: frame.branchId, port: 'execFalse' })
        openEnds = tails
        break
      }

      case 'choice': {
        hasContent = true
        const options = Array.isArray(item.options) ? item.options : []
        if (options.length === 0) {
          report(item.line, 'error', 'empty-choice', '选择块里没有「- 选项」')
          break
        }
        if (options.length > MAX_OPTIONS) {
          report(item.line, 'error', 'too-many-options', `一个选择最多 ${MAX_OPTIONS} 个选项，当前 ${options.length} 个`)
        }
        const used = Math.min(options.length, MAX_OPTIONS)
        const data = {
          optionCount: used,
          // 引擎的 truthy() 把字符串 'false' 当「真」，这里必须写布尔值
          hideUnavailable: Boolean(item.hideUnavailable),
          timeoutSeconds: item.timeoutSeconds,
          defaultOption: item.defaultOption,
          __line: item.line,
        }
        options.slice(0, used).forEach((option, index) => {
          data[`choiceText_${index + 1}`] = option.text
          if (option.textKey) data[`choiceText_${index + 1}Key`] = option.textKey
          if (option.condition) data[`condition_${index + 1}`] = option.condition
        })
        const node = addNode('ChoiceNode', data, ifStack.length)
        const incoming = openEnds
        openEnds = []
        for (const end of incoming) connect(end.nodeId, end.port, node.id)
        if (incoming.length === 0) report(item.line, 'warning', 'orphan-block', '「选择」没有入口')

        const frame = { id: node.id, options: options.slice(0, used), openTails: [] }
        choiceFrames.push(frame)

        // 有目标的选项：立刻展开成 JumpNode；没目标的：等到「结束选择」后并入主流程
        for (let index = 0; index < frame.options.length; index += 1) {
          const option = frame.options[index]
          if (option.target) {
            const jump = addNode('JumpNode', { targetLabel: option.target, __line: option.line }, ifStack.length)
            connect(node.id, `execOut_${index + 1}`, jump.id)
          } else {
            frame.openTails.push({ nodeId: node.id, port: `execOut_${index + 1}` })
          }
        }
        openEnds = []
        break
      }
      case 'option':
      case 'endchoice': {
        if (item.kind === 'endchoice') {
          const frame = choiceFrames.pop()
          if (frame) openEnds = [...frame.openTails]
        }
        break
      }

      default:
        break
    }
  }

  // 结尾还有流动出口：补一个结束节点，让图是合法的可执行图，同时提醒作者
  if (openEnds.length > 0) {
    if (hasContent) {
      report(1, 'warning', 'unterminated-flow', '脚本结尾有路径没有收尾，已自动接到「结束游戏」；建议显式写「结束游戏」或「跳转」')
    }
    const end = addNode('EndNode', { eventType: 'end_game' })
    const incoming = openEnds
    openEnds = []
    for (const end_ of incoming) connect(end_.nodeId, end_.port, end.id)
  }

  if (!hasContent) {
    report(1, 'warning', 'empty-script', '脚本里没有任何可执行内容')
  }

  // 编译结果里去掉仅供排错的 __line（节点数据要干净，避免写进场景 JSON 后污染）
  for (const node of nodes) {
    if (node.data && '__line' in node.data) delete node.data.__line
  }

  diagnostics.sort((left, right) => left.line - right.line || left.column - right.column)

  return {
    graph: {
      id: sceneId,
      name: String(options.sceneName || sceneId),
      sceneConfig: {},
      nodes,
      connections,
      edges: [],
    },
    diagnostics,
    stats: {
      nodes: nodes.length,
      connections: connections.length,
      dialogues: nodes.filter((node) => node.type === 'DialogueNode').length,
      choices: nodes.filter((node) => node.type === 'ChoiceNode').length,
      labels: nodes.filter((node) => node.type === 'LabelNode').length,
    },
  }
}

/**
 * 一步到位：源码 → 图 + 诊断。
 * @param {string} source
 * @param {{ sceneId?: string, sceneName?: string }} [options]
 */
export function compileVns(source, options = {}) {
  const parsed = parseVns(source)
  const compiled = compileVnsItems(parsed.items, options)
  return {
    graph: compiled.graph,
    items: parsed.items,
    stats: compiled.stats,
    diagnostics: [...parsed.diagnostics, ...compiled.diagnostics]
      .sort((left, right) => left.line - right.line || left.column - right.column),
    errorCount: [...parsed.diagnostics, ...compiled.diagnostics].filter((item) => item.severity === 'error').length,
    warningCount: [...parsed.diagnostics, ...compiled.diagnostics].filter((item) => item.severity === 'warning').length,
  }
}
