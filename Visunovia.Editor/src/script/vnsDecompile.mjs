// 场景图 → 剧本脚本（VNS）
//
// 这是编译器的反方向：把节点图还原成可读的 .vns 文本，供「把已有蓝图迁到脚本」使用。
// 只读节点图：不改图、不写场景、不注册任何东西。无法表达的结构会退化成
// 带注释的行 + 一条诊断，绝不静默丢内容。

import { CHOICE_OPTION_LIMITS, EXEC_PORT_NAMES } from '../../../Visunovia.Core/src/index.mjs'
import { VNS_KEYWORDS } from './vnsLanguage.mjs'

const DEFAULT_TRANSITION_WORDS = {
  instant: '瞬切',
  fade: '淡入',
  slide: '滑动',
  zoom: '缩放',
}

const POSITION_WORDS = {
  left: '左',
  center: '中',
  right: '右',
}

const OUT_PORTS = [...EXEC_PORT_NAMES]
const KEYWORDS_BY_KIND = new Map(VNS_KEYWORDS.map(keyword => [keyword.kind, keyword]))

/**
 * LogicNode(conditional) 的 operator 能还原成 VNS 条件表达式的范围。
 * compareValues 还支持 contains / startsWith / isEmpty，但 VNS 表达式词法里没有对应写法，
 * 只能报错，不能近似成别的条件。
 */
const CONDITION_OPERATORS = new Set(['==', '!=', '>', '<', '>=', '<='])

/** 与 Core 求值器的变量名规则一致（Visunovia.Core/src/expression.mjs 的 parsePrimary）。 */
const CONDITION_IDENTIFIER = /^[A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*$/
/** 这些词在求值器里是字面量，不能当作变量名引用。 */
const CONDITION_LITERAL_WORDS = new Set(['true', 'false', 'null', 'undefined'])

const SYNTAX_WORDS = {
  en: {
    narrator: 'Narrator', loop: 'loop', once: 'once', timeout: 'timeout', default: 'default',
    hideUnavailable: 'hideunavailable', when: 'when', option: 'Option ', optionLabel: 'option', unnamed: 'unnamed',
    confirmWait: 'confirm', timeoutLimit: 'timeout', codeArg: 'code', refArg: 'ref',
  },
  'zh-CN': {
    narrator: '旁白', loop: '循环', once: '单次', timeout: '限时', default: '默认',
    hideUnavailable: '隐藏不可选', when: '当', option: '选项', optionLabel: '选项', unnamed: '未命名',
    confirmWait: '需要确认', timeoutLimit: '限时', codeArg: '脚本', refArg: '引用',
  },
}

function formatNumber(value) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return String(value ?? '')
  return String(Number(parsed.toFixed(4)))
}

/**
 * 节点类型。
 * 蓝图序列化后类型字段可能落在 `type` 或 `nodeType`（后端规范化时会保留其一，
 * 历史存档两份都写过）。只读其中一个是之前「场景剧本被判只读」的根因：
 * 入口找不到 StartNode 就报 missing-start，整份剧本退化成只读预览。
 */
function nodeType(node) {
  if (!node || typeof node !== 'object') return ''
  const value = node.type ?? node.nodeType
  return typeof value === 'string' ? value : ''
}

/** 双引号包裹单个参数；`\` 与 `"` 用 VNS 支持的转义写出（与 tokenizeArgs 对称）。 */
function quoted(text) {
  return `"${String(text).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

function pathArg(value) {
  const text = String(value ?? '')
  if (!/[\s"']/.test(text)) return text
  // S-3：路径里有空格或引号时才加引号；引号内的 `\` 与 `"` 转义，
  // 这样反编译结果能被 tokenizeArgs 逐字还原（含两种引号混用的情况）。
  return quoted(text)
}

/**
 * 自定义事件的内联代码可能跨行、含引号，而 VNS 是按行解析的。
 * 统一用 base64 承载，保证单行且与原始内容逐字节一致（不依赖引号/转义规则）。
 */
function encodeInlineCode(code) {
  const text = String(code ?? '')
  if (typeof Buffer !== 'undefined') return `b64:${Buffer.from(text, 'utf8').toString('base64')}`
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `b64:${btoa(binary)}`
}

function optionTextArg(text) {
  if (!/["']|->|→|\s(?:when|当)\s/i.test(text)) return text
  // 这些字符在「- 选项」行里有语法含义（分隔箭头 / 条件关键字 / 引号切换），
  // 必须整体加引号；引号内的转义规则与 tokenizeArgs 一致。
  return quoted(text)
}

function escapeLine(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').trim()
}

/** 节点是否是「如果/否则如果」链里的一环（BranchNode 或 LogicNode(conditional)）。 */
function isConditionalNode(node) {
  const kind = nodeType(node)
  if (kind === 'BranchNode') return true
  return kind === 'LogicNode' && String(node?.data?.subType || node?.subType || '') === 'conditional'
}

/**
 * 已有的 condition / expression 字段（BranchNode 的规范字段，也兼容老数据）。
 * 空字符串、纯空白不算「已有」：它们会被旧实现当成条件，最终写出 `如果 true`。
 */
function explicitConditionText(data) {
  for (const key of ['condition', 'expression']) {
    const value = data?.[key]
    if (typeof value === 'string' && value.trim()) return escapeLine(value)
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    if (typeof value === 'boolean') return String(value)
  }
  return ''
}

/**
 * 把 LogicNode(conditional) 的 compareValue 写成 VNS 条件里的字面量。
 *
 * 数字/布尔按字面量写；字符串一律用双引号包住，并按 VNS 的保守转义规则
 * 把 `\` 与 `"` 转义。求值器的 parsePrimary 与 tokenizeArgs 使用同一套还原规则，
 * 因此含引号/反斜杠的字符串也能逐字往返（换行仍无法表达，按 error 处理）。
 */
function conditionLiteral(value) {
  if (typeof value === 'boolean') return { text: value ? 'true' : 'false' }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { error: '不是有限数字' }
    return { text: String(value) }
  }
  if (typeof value === 'string') {
    if (/[\r\n]/.test(value)) return { error: '含换行' }
    return { text: quoted(value) }
  }
  return { error: `类型 ${typeof value} 无法写成 VNS 字面量` }
}

export function decompileSceneGraph(graph, options = {}) {
  const chinese = options.language === 'zh-CN'
  const words = SYNTAX_WORDS[chinese ? 'zh-CN' : 'en']
  const command = (kind) => {
    const keyword = KEYWORDS_BY_KIND.get(kind)
    return chinese ? keyword.name : keyword.aliases[0]
  }
  const syntaxValue = (dictionary, value) => Object.hasOwn(dictionary, value)
    ? chinese ? dictionary[value] : value
    : undefined
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const connections = Array.isArray(graph?.connections)
    ? graph.connections
    : Array.isArray(graph?.edges) ? graph.edges : []

  const diagnostics = []
  const report = (code, message, severity = 'warning', options = {}) => {
    const diagnostic = { code, message, severity, line: 1, column: 1, length: 1 }
    // lossy：这条诊断对应的内容在脚本里无法表达。调用方（ScriptEditorPanel）
    // 只把 severity==='error' 视为不可编辑，lossy 额外标注「保存会丢内容」。
    if (options.lossy) diagnostic.lossy = true
    diagnostics.push(diagnostic)
  }
  const reportLossy = (code, message) => report(code, message, 'error', { lossy: true })

  const byId = new Map()
  for (const node of nodes) {
    if (node && node.id) byId.set(String(node.id), node)
  }

  // 端口 → 目标节点（同一端口多条连接时取第一条）
  const outMap = new Map()
  const inDegree = new Map()
  for (const connection of connections) {
    const from = connection?.from || connection?.source
    const to = connection?.to || connection?.target
    const fromId = from?.nodeId ?? from?.node ?? from?.id
    const port = from?.port ?? from?.portKey ?? from?.output
    const toId = to?.nodeId ?? to?.node ?? to?.id
    if (!fromId || !port || !toId) continue
    const key = `${fromId}\u0000${port}`
    if (!outMap.has(key)) outMap.set(key, String(toId))
    inDegree.set(String(toId), (inDegree.get(String(toId)) || 0) + 1)
  }
  const next = (nodeId, port) => outMap.get(`${nodeId}\u0000${port}`) || null

  const lines = []
  const emitted = new Set()
  const queued = []
  const diagnosticsCount = () => diagnostics.length
  let labelCounter = 0

  const emit = (indent, text) => {
    lines.push(`${'  '.repeat(Math.max(0, indent))}${text}`)
  }

  // 立绘槽位跟踪：台词按槽位还原成角色名，和编译器的分配规则一致
  const slotNames = [null, null, null, null, null, null]
  // S-6：跨场景沿用的槽位在本场景没有「立绘」记录，只能写占位名；同一槽位只提醒一次。
  const warnedSlots = new Set()
  function warnUnknownSlot(slot, nodeId, placeholder) {
    if (warnedSlots.has(slot)) return
    warnedSlots.add(slot)
    report(
      'cross-scene-slot',
      `节点 ${nodeId} 使用的槽位 ${slot} 在本场景没有登场记录（可能来自上个场景或存档）；`
      + `脚本只能写成占位名「${placeholder}」，重新编译后说话人身份会改变（立绘槽位丢失）`,
      'warning',
      { lossy: true },
    )
  }
  function assignSlot(name) {
    const existing = slotNames.indexOf(name)
    if (existing > 0) return existing
    for (let index = 1; index <= 5; index += 1) {
      if (!slotNames[index]) {
        slotNames[index] = name
        return index
      }
    }
    return 6
  }
  function releaseSlot(name) {
    const index = slotNames.indexOf(name)
    if (index > 0) slotNames[index] = null
  }

  // 标签名 → 标签节点：与 normalizeSceneGraph 一致，同名标签取最后一个（运行时也这样解析）。
  // S-4：JumpNode 按标签名跳转，不沿端口出边；可达性计算必须把这条边也算进去。
  const labelIds = new Map()
  for (const node of nodes) {
    if (nodeType(node) !== 'LabelNode') continue
    const name = labelNameFor(node)
    if (name) labelIds.set(name, String(node.id))
  }

  /** JumpNode 的目标标签名（call 有返回续跑，不在这里跟随）。 */
  function jumpLabelName(node) {
    if (nodeType(node) !== 'JumpNode') return ''
    return String(node?.data?.targetLabel ?? '').trim()
  }

  /**
   * 从 startId 沿执行流能到达的节点及最短距离。
   *
   * `followJumps` 只用于「如果/否则」的汇合点计算：JumpNode 是无出边的控制流终点，
   * 但运行时会跳到同名标签继续执行；不把标签节点纳入可达集合，`nearestCommon`
   * 会把本该在 if 之后汇合的后续剧情吸进 else。
   *
   * 刻意不跟随 LogicNode(call)：call 执行完子流程还会回到调用点的下一条边，
   * 把它当成单向跳转会把汇合点算进子流程内部，反而制造重复。
   */
  function reachDistances(startId, { followJumps = false } = {}) {
    const distance = new Map()
    if (!startId) return distance
    distance.set(startId, 0)
    const queue = [startId]
    let guard = 0
    while (queue.length > 0 && guard < 4000) {
      guard += 1
      const id = queue.shift()
      const node = byId.get(id)
      if (!node) continue
      const base = distance.get(id)
      for (const port of OUT_PORTS) {
        const target = next(id, port)
        if (target && !distance.has(target)) {
          distance.set(target, base + 1)
          queue.push(target)
        }
      }
      if (followJumps && nodeType(node) === 'JumpNode') {
        const labelId = labelIds.get(jumpLabelName(node))
        if (labelId && !distance.has(labelId)) {
          distance.set(labelId, base + 1)
          queue.push(labelId)
        }
      }
    }
    return distance
  }

  /** 多条支路最近的汇合节点（距离和最小的公共可达节点） */
  function nearestCommon(startIds, options = {}) {
    const ids = startIds.filter(Boolean)
    if (ids.length === 0) return null
    if (ids.length === 1) return ids[0]
    const maps = ids.map((id) => reachDistances(id, options))
    let best = null
    let bestScore = Number.POSITIVE_INFINITY
    for (const [id] of maps[0]) {
      if (!maps.every((map) => map.has(id))) continue
      const score = maps.reduce((sum, map) => sum + map.get(id), 0)
      if (score < bestScore) {
        bestScore = score
        best = id
      }
    }
    return best
  }

  function labelNameFor(node) {
    const name = node?.data?.labelName ?? node?.data?.label ?? node?.data?.name
    return name ? String(name) : ''
  }

  function uniqueLabel(base) {
    const safe = String(base || 'block').replace(/[^\w\u4e00-\u9fa5-]/g, '_')
    let candidate = safe
    while (byId.size > 0 && Array.from(byId.values()).some((node) => nodeType(node) === 'LabelNode' && labelNameFor(node) === candidate)) {
      labelCounter += 1
      candidate = `${safe}_${labelCounter}`
    }
    labelCounter += 1
    return `${safe}_${labelCounter}`
  }

  // -------------------------------------------------------------------------
  // 单节点 → 文本行
  // -------------------------------------------------------------------------
  function emitDialogue(node, indent) {
    const data = node.data || {}
    const slot = data.speakerSlot == null ? '' : String(data.speakerSlot)
    const text = escapeLine(data.text)
    const emotion = data.speakerEmotion ? String(data.speakerEmotion) : ''
    if (!text) {
      report('empty-dialogue', `节点 ${node.id} 的台词为空，已跳过`)
      return
    }
    if (String(data.text ?? '').includes('\n') || String(data.text ?? '').includes('\r')) {
      report('multiline-dialogue', `节点 ${node.id} 的台词含换行，已折成一行`)
    }

    const metadata = {}
    if (data.textKey) metadata.textKey = String(data.textKey)
    const voiceCount = Math.max(1, Math.min(5, Math.trunc(Number(data.voiceCount)) || 1))
    const voices = Array.from({ length: voiceCount }, (_, index) => String(data[`voice${index + 1}`] ?? ''))
    if (voices.some(Boolean)) metadata.voices = voices
    if (Object.keys(metadata).length) emit(indent, `# @vns ${JSON.stringify(metadata)}`)

    let speaker = ''
    const explicitSpeaker = String(data.speakerCharacterId || '').trim()
    if (explicitSpeaker && slot !== 'all') {
      speaker = explicitSpeaker
    } else if (slot === '6') {
      const unmanaged = String(data.unmanagedCharacter || '')
      if (unmanaged) {
        speaker = unmanaged
      } else {
        speaker = '外部角色'
        warnUnknownSlot(slot, node.id, speaker)
      }
    } else if (/^[1-5]$/.test(slot)) {
      const assigned = slotNames[Number(slot)]
      const unmanaged = String(data.unmanagedCharacter || '')
      speaker = String(assigned || unmanaged || `角色${slot}`)
      // 本场景没有 showCharacter 记录过这个槽位：写「角色N」重新编译会变成外部角色，
      // 说话人身份改变。warning + lossy，不阻断保存（用户仍可编辑其它内容）。
      if (!assigned && !unmanaged) warnUnknownSlot(slot, node.id, speaker)
    }

    if (!speaker) {
      emit(indent, `${words.narrator}: ${text}`)
      return
    }
    emit(indent, `${speaker}${emotion ? `(${emotion})` : ''}: ${text}`)
  }

  function emitEvent(node, indent) {
    const data = node.data || {}
    const subType = String(data.subType || node.subType || '')
    switch (subType) {
      case 'changeBackground': {
        const parts = [command('background'), pathArg(data.imagePath)]
        const transition = syntaxValue(DEFAULT_TRANSITION_WORDS, String(data.transition ?? ''))
        if (transition) parts.push(transition)
        if (data.duration != null) parts.push(formatNumber(data.duration))
        emit(indent, parts.join(' '))
        return true
      }
      case 'playBgm': {
        const parts = [command('bgm'), pathArg(data.bgmPath), data.loop === false ? words.once : words.loop]
        if (data.volume != null) parts.push(formatNumber(data.volume))
        emit(indent, parts.join(' '))
        return true
      }
      case 'stopBgm': {
        emit(indent, `${command('stopBgm')} ${formatNumber(data.fadeOutDuration ?? 0)}`)
        return true
      }
      case 'playSfx': {
        const parts = [command('sfx'), pathArg(data.sfxPath)]
        if (data.volume != null) parts.push(formatNumber(data.volume))
        emit(indent, parts.join(' '))
        return true
      }
      case 'playVoice': {
        emit(indent, `${command('voice')} ${pathArg(data.voicePath)}`)
        return true
      }
      case 'showCharacter': {
        const name = String(data.characterId || '')
        if (!name) {
          reportLossy('missing-argument', `节点 ${node.id} 的立绘缺少角色名，无法还原`)
          return false
        }
        assignSlot(name)
        const parts = [command('showCharacter'), pathArg(name)]
        const position = syntaxValue(POSITION_WORDS, String(data.position ?? ''))
        if (position) parts.push(position)
        const transition = syntaxValue(DEFAULT_TRANSITION_WORDS, String(data.transition ?? ''))
        if (transition) parts.push(transition)
        if (data.duration != null) parts.push(formatNumber(data.duration))
        emit(indent, parts.join(' '))
        return true
      }
      case 'hideCharacter': {
        const name = String(data.characterId || '')
        if (!name) {
          reportLossy('missing-argument', `节点 ${node.id} 的退场缺少角色名，无法还原`)
          return false
        }
        releaseSlot(name)
        emit(indent, `${command('hideCharacter')} ${pathArg(name)}`)
        return true
      }
      case 'cameraShake': {
        emit(indent, `${command('shake')} ${formatNumber(data.duration ?? 0.5)}`)
        return true
      }
      case 'setLocation': {
        const mapName = String(data.mapName ?? '').trim()
        emit(indent, mapName ? `${command('setLocation')} ${pathArg(mapName)}` : command('setLocation'))
        return true
      }
      case 'fadeScreen': {
        const kind = String(data.fadeType || 'out') === 'in' ? 'fadeIn' : 'fadeOut'
        const parts = [command(kind), formatNumber(data.duration ?? 1)]
        if (data.color && String(data.color) !== '#000000') parts.push(String(data.color))
        emit(indent, parts.join(' '))
        return true
      }
      case 'playMovie': {
        const parts = [command('movie'), pathArg(data.moviePath), data.loop ? words.loop : words.once]
        emit(indent, parts.join(' ').trim())
        return true
      }
      default:
        reportLossy('unsupported-subtype', `事件节点 ${node.id} 的类型「${subType || '未知'}」无法写成脚本`)
        emit(indent, `# 无法表达的事件：${subType || nodeType(node)} (${node.id})`)
        return false
    }
  }

  function emitLogic(node, indent) {
    const data = node.data || {}
    const subType = String(data.subType || node.subType || '')
    if (subType === 'setVariable' || subType === 'setPersistent') {
      const operator = data.operation === 'add' ? '+=' : data.operation === 'subtract' ? '-=' : '='
      const name = String(data.varName || '')
      if (!name) {
        reportLossy('missing-argument', `节点 ${node.id} 的变量设置缺少变量名，无法还原`)
        return false
      }
      const rawValue = data.value
      let value = ''
      if (typeof rawValue === 'string') {
        if (/[\r\n]/.test(rawValue)) {
          reportLossy('multiline-value', `节点 ${node.id} 的变量值含换行，VNS 参数无法表达，已折成一行`)
          value = quoted(rawValue.replace(/\r?\n/g, ' '))
        } else if (rawValue === '' || /[\s"']/.test(rawValue)) {
          // 含空白/引号的字符串必须加引号；引号内按 tokenizeArgs 的规则转义。
          value = quoted(rawValue)
        } else {
          value = rawValue
        }
      } else {
        value = String(rawValue ?? 0)
      }
      emit(indent, `${command(subType)} ${name} ${operator} ${value}`)
      return true
    }
    if (subType === 'delay') {
      emit(indent, `${command('wait')} ${formatNumber(data.duration ?? 0)}`)
      return true
    }
    if (subType === 'call') {
      const target = String(data.targetLabel || '')
      if (!target) reportLossy('missing-label', `调用节点 ${node.id} 没有目标标记，无法还原`)
      else emit(indent, `${command('call')} ${target}`)
      return Boolean(target)
    }
    if (subType === 'return') {
      emit(indent, command('return'))
      return true
    }
    reportLossy('unsupported-subtype', `逻辑节点 ${node.id} 的类型「${subType || '未知'}」无法写成脚本`)
    emit(indent, `# 无法表达的逻辑：${subType || nodeType(node)} (${node.id})`)
    return false
  }

  /**
   * 角色控制节点 → 立绘 / 退场 指令。
   * 一个节点可以携带多条角色控制（characterControlsJson 数组），逐条输出。
   *
   * VNS 只有「立绘/退场」两条角色指令，没有独立的「换表情」或移动命令：
   *  - `expression` 只改槽位表情，不是重新登场。绝不能退化成「立绘 显示」，
   *    否则语义会从「只换表情」变成「重新登场」；没有对应指令就报 error。
   *  - move / update / exitLeft 等动作同理，无法表达就报 error 并写注释。
   * error 会让 ScriptEditorPanel 的 projectSceneSource 判定不可投影，
   * 从而阻止「保存剧本 → 重编译覆盖整张图」把节点删掉。
   */
  function emitCharacterControl(node, indent) {
    const data = node.data || {}
    let controls = []
    // characterControlsJson 是运行时字段；编辑器/历史数据也可能只写 characterControls 数组
    const raw = data.characterControlsJson ?? node.characterControlsJson
    const fallbackControls = Array.isArray(data.characterControls) ? data.characterControls : null
    if (typeof raw === 'string' && raw.trim()) {
      try {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          controls = parsed
        } else {
          reportLossy('bad-character-control', `节点 ${node.id} 的角色控制数据不是数组，无法还原`)
          emit(indent, `# 无法表达的角色控制：数据格式错误 (${node.id})`)
          return
        }
      } catch {
        reportLossy('bad-character-control', `节点 ${node.id} 的角色控制数据无法解析，无法还原`)
        emit(indent, `# 无法表达的角色控制：数据无法解析 (${node.id})`)
        return
      }
    } else if (Array.isArray(raw)) {
      controls = raw
    } else if (fallbackControls) {
      controls = fallbackControls
    } else if (data.character || data.action) {
      controls = [data]
    }

    for (const control of controls) {
      // 运行时优先读 mode（applyCharacterControls），action 只是编辑器同步写出的镜像字段
      const action = String(control?.mode || control?.action || 'show')
      const character = String(control?.character || control?.unmanagedCharacter || '').trim()
      if (action === 'none') continue
      if (action === 'hide') {
        if (!character) {
          reportLossy('missing-argument', `节点 ${node.id} 的退场缺少角色名，无法还原`)
          continue
        }
        releaseSlot(character)
        emit(indent, `${command('hideCharacter')} ${pathArg(character)}`)
        continue
      }
      if (action === 'expression') {
        // 这是 P1 的语义事故点：旧实现把 expression 当成 show，重新登场覆盖了立绘。
        reportLossy(
          'unsupported-character-control',
          `节点 ${node.id} 的「表情」控制（expression）没有对应的 VNS 指令，无法还原；已跳过，不生成「立绘」以免变成重新登场`,
        )
        emit(indent, `# 无法表达的角色控制：表情 expression (${node.id})`)
        continue
      }
      if (action !== 'show') {
        reportLossy(
          'unsupported-character-control',
          `节点 ${node.id} 的角色控制动作「${action}」没有对应的 VNS 指令，无法还原；已跳过`,
        )
        emit(indent, `# 无法表达的角色控制：${action} (${node.id})`)
        continue
      }
      if (!character) {
        reportLossy('missing-argument', `节点 ${node.id} 的立绘缺少角色名，无法还原`)
        continue
      }
      assignSlot(character)
      // 与 EventNode 的 showCharacter 保持同一种写法（位置 + 转场 + 毫秒），
      // 两种节点往返后才会收敛到同一份脚本。
      const parts = [command('showCharacter'), pathArg(character)]
      const position = syntaxValue(POSITION_WORDS, String(control?.position ?? ''))
      if (position) parts.push(position)
      const transition = syntaxValue(DEFAULT_TRANSITION_WORDS, String(control?.animation ?? '').trim() || 'fade')
      if (transition) parts.push(transition)
      const seconds = Number(control?.duration ?? 0)
      parts.push(String(Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 300))
      emit(indent, parts.join(' '))
    }
  }

  // -------------------------------------------------------------------------
  // 流程还原
  // -------------------------------------------------------------------------
  const VISIT_LIMIT = 40
  const visitCount = new Map()

  function walk(startId, indent, stop) {
    let current = startId
    while (current) {
      if (stop && stop.has(current)) return current
      const node = byId.get(String(current))
      if (!node) {
        reportLossy('missing-node', `连线指向不存在的节点 ${current}，该分支无法还原`)
        return null
      }
      const id = String(node.id)
      const kind = nodeType(node)
      const visits = (visitCount.get(id) || 0) + 1
      visitCount.set(id, visits)
      if (visits > VISIT_LIMIT) {
        // VNS 只能靠「标记 + 跳转」表达环；这里截断意味着重编译会丢掉回边
        reportLossy('cycle-without-label', `节点 ${id} 重复执行次数过多，流程在此截断（环没有用「标记/跳转」表达）`)
        emit(indent, `# 流程在此处形成环，请手动补「标记 / 跳转」 (${id})`)
        return null
      }

      switch (kind) {
        case 'StartNode':
          emitted.add(id)
          current = next(id, 'execOut')
          break
        case 'LabelNode': {
          // 同一个标记可能被主流程流入，也可能被跳转命中；只声明一次，
          // 否则会生成重复的「标记 X」，重新编译时报 duplicate-label。
          const name = labelNameFor(node)
          if (emitted.has(id)) {
            current = next(id, 'execOut')
            break
          }
          if (!name) {
            report('bad-label', `标记节点 ${id} 没有名字`)
          } else {
            emit(indent, `${command('label')} ${name}`)
          }
          emitted.add(id)
          current = next(id, 'execOut')
          break
        }
        case 'DialogueNode':
          emitted.add(id)
          emitDialogue(node, indent)
          current = next(id, 'execOut')
          break
        case 'EventNode':
          emitted.add(id)
          if (!emitEvent(node, indent)) {
            // 无法表达的事件：保留注释后继续，避免整条流程丢失
          }
          current = next(id, 'execOut')
          break
        case 'CharacterControlNode':
          emitted.add(id)
          emitCharacterControl(node, indent)
          current = next(id, 'execOut')
          break
        case 'InputNode': {
          emitted.add(id)
          const data = node.data || {}
          const parts = [command('waitInput')]
          const prompt = String(data.prompt ?? '').trim()
          if (prompt) parts.push(pathArg(prompt))
          const waitMode = String(data.waitMode ?? '').trim()
          if (waitMode === 'confirm') parts.push(words.confirmWait)
          const timeout = Number(data.timeoutSeconds)
          if (Number.isFinite(timeout) && timeout > 0) parts.push(`${words.timeoutLimit} ${formatNumber(timeout)}`)
          emit(indent, parts.join(' '))
          current = next(id, 'execOut')
          break
        }
        case 'CustomEventNode': {
          emitted.add(id)
          current = next(id, 'execOut')
          const data = node.data || {}
          const vnScript = String(data.vnScript ?? '').trim().replace(/\\/g, '/')
          if (/^VNScripts\/[^/]+\.vnscript$/iu.test(vnScript)) {
            emit(indent, `${command('customEvent')} ${words.refArg} ${pathArg(vnScript)}`)
            break
          }
          const code = String(data.code ?? '').trim()
          const scriptRef = String(data.scriptRef ?? '').trim()
          const parts = [command('customEvent')]
          if (code) {
            // 内联代码用 base64 编码，换行/引号都不会破坏单行语法
            parts.push(`${words.codeArg} ${encodeInlineCode(code)}`)
          } else if (scriptRef) {
            parts.push(`${words.refArg} ${pathArg(scriptRef)}`)
          }
          if (code || scriptRef) emit(indent, parts.join(' '))
          else reportLossy('missing-argument', `节点 ${id} 的自定义事件既没有脚本也没有引用，无法还原`)
          break
        }
        case 'LogicNode': {
          emitted.add(id)
          const subType = String(node.data?.subType || node.subType || '')
          if (subType === 'conditional') {
            // 逻辑节点的条件分支按「如果」处理
            current = emitBranch(node, indent, stop)
            break
          }
          emitLogic(node, indent)
          if (subType === 'return') return null
          current = next(id, 'execOut')
          break
        }
        case 'BranchNode':
          emitted.add(id)
          current = emitBranch(node, indent, stop)
          break
        case 'ChoiceNode':
          emitted.add(id)
          current = emitChoice(node, indent, stop)
          break
        case 'JumpNode': {
          emitted.add(id)
          const target = String(node.data?.targetLabel || '')
          if (!target) {
            reportLossy('missing-label', `跳转节点 ${id} 没有目标标记，无法还原`)
            emit(indent, `# 跳转节点 ${id} 缺少目标标记`)
          } else {
            emit(indent, `${command('jump')} ${target}`)
          }
          return null
        }
        case 'EndNode': {
          emitted.add(id)
          const eventType = String(node.data?.eventType || 'end_game')
          if (eventType === 'return_to_menu') emit(indent, command('returnToTitle'))
          else if (eventType === 'jump_to_scene') emit(indent, `${command('jumpScene')} ${String(node.data?.sceneId || '')}`.trim())
          else emit(indent, command('endGame'))
          return null
        }
        default: {
          // error（而不是 warning）：写成的注释行在重编译时会被丢掉，
          // 保存剧本会用重编译结果覆盖整张图，节点及其连线会永久消失。
          reportLossy('unsupported-node', `节点 ${id} 的类型「${kind || '未知'}」无法写成脚本，已跳过该分支`)
          emit(indent, `# 无法表达的节点：${kind || '未知'} (${id})`)
          emitted.add(id)
          // 只有一个出边的未知节点：保留后续剧情，别让整条流程断在这里
          const outPorts = OUT_PORTS.filter((port) => next(id, port))
          if (outPorts.length === 1 && outPorts[0] === 'execOut') {
            current = next(id, 'execOut')
            break
          }
          return null
        }
      }
    }
    return null
  }

  /**
   * LogicNode(conditional) 没有 condition/expression 时，从 variable/operator/compareValue
   * 构造等价的 VNS 条件表达式。返回空串表示无法表达（已报 error）。
   */
  function conditionFromFields(node) {
    const data = node.data || {}
    const rawVariable = data.variable
    const variable = rawVariable == null ? '' : String(rawVariable)
    if (!variable) {
      reportLossy('conditional-missing-field', `条件节点 ${node.id} 缺少变量名（variable），无法还原「如果」条件`)
      return ''
    }
    if (!CONDITION_IDENTIFIER.test(variable) || CONDITION_LITERAL_WORDS.has(variable)) {
      reportLossy('conditional-bad-variable', `条件节点 ${node.id} 的变量名「${variable}」无法写进 VNS 条件表达式`)
      return ''
    }
    // 与运行时一致：operator 缺失时按 '=='；空串/未知运算符运行时同样求值失败，不能猜。
    const operator = data.operator == null ? '==' : String(data.operator)
    if (!operator) {
      reportLossy('conditional-unsupported-operator', `条件节点 ${node.id} 的运算符为空，无法还原「如果」条件`)
      return ''
    }
    if (!CONDITION_OPERATORS.has(operator)) {
      reportLossy(
        'conditional-unsupported-operator',
        `条件节点 ${node.id} 的运算符「${operator}」不能写成 VNS 条件表达式（支持 ${[...CONDITION_OPERATORS].join(' ')}）`,
      )
      return ''
    }
    const compareValue = data.compareValue
    if (compareValue === undefined || compareValue === null) {
      // 显式空串比较（compareValue: ''）是合法的，生成 `== ""` 即可；
      // 只有字段整个缺失才算丢数据。
      reportLossy('conditional-missing-field', `条件节点 ${node.id} 缺少比较值（compareValue），无法还原「如果」条件`)
      return ''
    }
    const literal = conditionLiteral(compareValue)
    if (literal.error) {
      reportLossy('conditional-bad-value', `条件节点 ${node.id} 的 compareValue ${literal.error}，无法写成 VNS 条件`)
      return ''
    }
    return `${variable} ${operator} ${literal.text}`
  }

  /**
   * 条件来源优先级：
   *  1. 显式 condition / expression（BranchNode 的规范字段，兼容老数据）；
   *  2. LogicNode(conditional) 的 variable / operator / compareValue；
   *  3. BranchNode 空条件：运行时求值失败后按 false 处理，这里也写 false（绝不写 true）。
   * 返回空串表示无法表达，调用方会写占位条件并依赖 error 诊断阻断重编译覆盖。
   */
  function resolveBranchCondition(node) {
    const data = node.data || {}
    const explicit = explicitConditionText(data)
    if (explicit) return explicit
    if (nodeType(node) === 'LogicNode') return conditionFromFields(node)
    report('empty-condition', `分支节点 ${node.id} 的条件为空，运行时按「不成立」处理`, 'warning')
    return 'false'
  }

  function emitBranch(node, indent, stop) {
    // 展平「否则如果」链：BranchNode 与 LogicNode(conditional) 都算条件节点
    const chain = [node]
    let cursor = node
    for (let guard = 0; guard < 32; guard += 1) {
      const falseId = next(String(cursor.id), 'execFalse')
      if (!falseId) break
      const candidate = byId.get(falseId)
      if (!candidate || !isConditionalNode(candidate) || (inDegree.get(falseId) || 0) > 1) break
      chain.push(candidate)
      cursor = candidate
    }

    const armEnds = chain.map((entry) => next(String(entry.id), 'execTrue')).filter(Boolean)
    const lastFalse = next(String(cursor.id), 'execFalse')
    if (lastFalse) armEnds.push(lastFalse)
    // S-4：真/假分支里可能有 JumpNode 按标签跳走；汇合点必须把跳转目标算进可达集合。
    // 所有分支都以跳转收尾时不要算汇合点：两条跳转臂不会「落」到 if 后面，
    // 额外把后续剧情接到 endif 之后只会制造一段永远走不到的死代码。
    const allArmsJump = armEnds.length > 1
      && armEnds.every((id) => nodeType(byId.get(id)) === 'JumpNode')
    const merge = armEnds.length > 1 && !allArmsJump
      ? nearestCommon(armEnds, { followJumps: true })
      : null
    const stopSet = merge ? new Set([merge]) : stop

    chain.forEach((entry, index) => {
      const keyword = command(index === 0 ? 'if' : 'elif')
      const condition = resolveBranchCondition(entry)
      if (condition) {
        emit(indent, `${keyword} ${condition}`)
      } else {
        // 无法表达：注释说明原因，同时写一个恒假占位条件让脚本仍然可解析。
        // 对应 error 诊断会阻止「保存剧本 → 重编译覆盖整张图」。
        emit(indent, `# 无法表达的条件：${nodeType(entry)} ${entry.id}`)
        emit(indent, `${keyword} false`)
      }
      const trueId = next(String(entry.id), 'execTrue')
      if (trueId && trueId !== merge) walk(trueId, indent + 1, stopSet)
      else if (!trueId) report('branch-missing-arm', `分支节点 ${entry.id} 没有「真」分支`)
    })

    if (!next(String(cursor.id), 'execFalse')) {
      report('branch-missing-false', `分支节点 ${cursor.id} 没有「假」分支`)
    } else if (lastFalse !== merge) {
      emit(indent, command('else'))
      walk(lastFalse, indent + 1, stopSet)
    }

    emit(indent, command('endif'))
    return merge
  }

  function emitChoice(node, indent, stop) {
    const data = node.data || {}
    const declared = Math.trunc(Number(data.optionCount))
    const count = Math.max(
      1,
      Math.min(
        CHOICE_OPTION_LIMITS.max,
        Number.isFinite(declared) && declared >= 1 ? declared : CHOICE_OPTION_LIMITS.fallback,
      ),
    )
    // S-1：超过 VNS/引擎上限的选项写不进脚本。这里是 error（lossy），
    // 让 ScriptEditorPanel 阻止「保存剧本 → 重编译覆盖整张图」把第 N+1 个选项删掉。
    if (declared > CHOICE_OPTION_LIMITS.max) {
      reportLossy(
        'too-many-options',
        `选项节点 ${node.id} 声明了 ${declared} 个选项，超过上限 ${CHOICE_OPTION_LIMITS.max}；`
        + `超出的选项无法写入脚本，重新编译会丢失`,
      )
    }
    const args = []
    const timeout = Number(data.timeoutSeconds)
    if (Number.isFinite(timeout) && timeout > 0) args.push(`${words.timeout} ${formatNumber(timeout)}`)
    const defaultOption = Number(data.defaultOption)
    if (Number.isFinite(defaultOption) && defaultOption > 0) args.push(`${words.default} ${defaultOption}`)
    if (data.hideUnavailable === true || data.hideUnavailable === 'true') args.push(words.hideUnavailable)
    emit(indent, [command('choice'), ...args].join(' '))

    const arms = []
    for (let index = 1; index <= count; index += 1) {
      const startId = next(String(node.id), `execOut_${index}`)
      arms.push({ index, startId })
    }

    const nonJumpStarts = arms
      .map((arm) => arm.startId)
      .filter((id) => id && nodeType(byId.get(id)) !== 'JumpNode')
    const uniqueStarts = [...new Set(nonJumpStarts)]
    const merge = uniqueStarts.length === 1
      ? uniqueStarts[0]
      : nearestCommon(arms.map((arm) => arm.startId).filter(Boolean))

    for (const arm of arms) {
      const text = escapeLine(data[`choiceText_${arm.index}`]) || `${words.option}${arm.index}`
      const condition = escapeLine(data[`condition_${arm.index}`] ?? '')
      const textKey = data[`choiceText_${arm.index}Key`]
      if (textKey) emit(indent + 1, `# @vns ${JSON.stringify({ textKey: String(textKey) })}`)
      const parts = [`- ${optionTextArg(text)}`]
      if (condition) parts.push(`${words.when} ${condition}`)

      const armNode = arm.startId ? byId.get(arm.startId) : null
      if (!arm.startId) {
        report('empty-option', `选项 ${arm.index} 没有连线，已按「继续」处理`, 'warning')
        emit(indent + 1, parts.join(' '))
        continue
      }
      if (nodeType(armNode) === 'JumpNode') {
        const target = String(armNode.data?.targetLabel || '')
        if (target) {
          emit(indent + 1, `${parts.join(' ')} -> ${target}`)
        } else {
          reportLossy('missing-label', `跳转节点 ${arm.startId} 没有目标标记，无法还原选项目标`)
          emit(indent + 1, `${parts.join(' ')} -> ${words.unnamed}`)
        }
        continue
      }
      if (merge && arm.startId === merge) {
        emit(indent + 1, parts.join(' '))
        continue
      }
      const label = uniqueLabel(`${words.optionLabel}${arm.index}_${arm.startId}`)
      emit(indent + 1, `${parts.join(' ')} -> ${label}`)
      queued.push({ label, startId: arm.startId })
    }

    emit(indent, command('endchoice'))
    return merge || null
  }

  // -------------------------------------------------------------------------
  // 入口
  // -------------------------------------------------------------------------
  const startNode = nodes.find((node) => nodeType(node) === 'StartNode')
  if (!startNode) {
    report('missing-start', '节点图里没有 StartNode，无法还原成脚本', 'error', { lossy: true })
    return { source: '', diagnostics, stats: { lines: 0, labels: 0, warnings: diagnostics.length } }
  }

  walk(String(startNode.id), 0, null)

  // 被选项转到「独立标签」的支线
  let guard = 0
  while (queued.length > 0 && guard < 200) {
    guard += 1
    const entry = queued.shift()
    lines.push('')
    emit(0, `${command('label')} ${entry.label}`)
    if (entry.startId) walk(entry.startId, 0, null)
  }

  // 只能从别处跳进来的标签块
  const labelNodes = nodes.filter((node) => nodeType(node) === 'LabelNode')
  // 跳转是按名字找标记的，没有连线也照样能到达
  const jumpTargets = new Set(
    nodes
      .filter((node) => nodeType(node) === 'JumpNode' || (nodeType(node) === 'LogicNode' && node.data?.subType === 'call'))
      .map((node) => String(node.data?.targetLabel || ''))
      .filter(Boolean),
  )
  for (const labelNode of labelNodes) {
    const id = String(labelNode.id)
    if (emitted.has(id)) continue
    const name = labelNameFor(labelNode)
    if (!name) continue
    lines.push('')
    emit(0, `${command('label')} ${name}`)
    emitted.add(id)
    if (!inDegree.get(id) && !jumpTargets.has(name)) {
      report('unreachable-block', `标记「${name}」既没有连线也没有跳转指向它`)
    }
    walk(next(id, 'execOut'), 0, null)
  }

  // 完全不可达、也不是标记的节点：提示一下，避免「导出后好像少了东西」
  for (const node of nodes) {
    const id = String(node.id)
    if (emitted.has(id)) continue
    const kind = nodeType(node)
    if (kind === 'StartNode' || kind === 'EndNode') continue
    if (!inDegree.get(id)) {
      report('unreachable-node', `节点 ${id}(${kind || '未知'}) 与主流程不相连，未写入脚本`)
    }
  }

  if (chinese && lines.length) lines.unshift('#lang zh-CN')
  const source = `${lines.join('\n').trim()}\n`
  return {
    source,
    diagnostics,
    stats: {
      lines: lines.length,
      labels: labelNodes.length,
      warnings: diagnosticsCount(),
    },
  }
}
