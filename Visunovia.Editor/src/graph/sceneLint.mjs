/**
 * A-2 / A-3：场景结构检查 + 变量清单。
 *
 * 纯函数、零依赖：编辑器面板直接 import，`node --test` 直接 require，
 * 不碰 Vue / Pinia / 文件系统，因此可以完全用用例覆盖。
 *
 * 这里只做「静态可判定」的检查：
 *  - 图结构：入口、不可达、断头、悬空连接、EndNode 之后的死连线、缺分支、未接选项、标签缺失/重名
 *  - 跨场景引用：EndNode.jump_to_scene 指向不存在的场景
 *  - 变量：读了没写、写了没用
 *  - 角色：showCharacter 用了角色表里不存在的 id
 * 资源文件是否存在需要走磁盘，交给 UI 层另做（本模块不读盘）。
 */

// 节点词汇/端口/表达式识别都来自共享核心；检查器不再维护第二份「引擎知识」。
import {
  CHOICE_OPTION_LIMITS,
  NODE_TYPE,
  TERMINAL_NODE_TYPES,
  clampInteger,
  expectedOutputPorts,
  extractIdentifiers,
  readLabelName,
} from '../../../Visunovia.Core/src/index.mjs'

// 兼容旧的测试/调用方：这些纯函数仍可从 sceneLint 取到，但定义在 Core。
export { expectedOutputPorts, extractIdentifiers, readLabelName }

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sceneNodeMap(scene) {
  const map = new Map()
  for (const node of scene?.nodes || []) {
    if (node && node.id) map.set(String(node.id), node)
  }
  return map
}

function sceneConnections(scene) {
  return (scene?.connections || []).filter((connection) => connection && connection.from && connection.to)
}

/**
 * A-3：检查单个场景。
 * @param {object} scene { id, name?, nodes, connections }
 * @param {object} [options] { characters?: string[], sceneIds?: string[] }
 * @returns {Array<{code, severity, sceneId, nodeId?, message, detail?}>}
 */
export function lintScene(scene, options = {}) {
  const issues = []
  const sceneId = String(scene?.id ?? '')
  const sceneLabel = scene?.name ? `${scene.name}(${sceneId})` : sceneId
  const nodes = sceneNodeMap(scene)
  const connections = sceneConnections(scene)

  const push = (code, severity, message, extra = {}) => {
    issues.push({ code, severity, sceneId, message, ...extra })
  }

  const starts = [...nodes.values()].filter((node) => node.type === 'StartNode')
  if (starts.length === 0) {
    push('no-start', 'error', `场景「${sceneLabel}」没有起点节点，运行时无法进入`)
  } else if (starts.length > 1) {
    push('multiple-start', 'warning', `场景「${sceneLabel}」有 ${starts.length} 个起点节点，只有其中一个会被使用`, {
      nodeId: starts[1].id,
    })
  }

  // 标签表（与引擎一致：LabelNode 的字段是 labelName，见 engine-core 的 normalizeSceneGraph）
  const labels = new Map()
  for (const node of nodes.values()) {
    if (node.type !== 'LabelNode') continue
    const name = readLabelName(node)
    if (!name) continue
    if (labels.has(name)) {
      push('duplicate-label', 'error', `场景「${sceneLabel}」的标签「${name}」重复定义，跳转会命中后一个`, {
        nodeId: node.id,
        detail: { label: name, previousNodeId: labels.get(name) },
      })
    }
    labels.set(name, node.id)
  }

  // 悬空连接
  for (const connection of connections) {
    const fromId = String(connection.from.nodeId ?? '')
    const toId = String(connection.to.nodeId ?? '')
    if (!nodes.has(fromId)) {
      push('dangling-connection', 'error', `连线指向不存在的节点 ${fromId || '(空)'}，该箭头会被忽略`, { detail: { connectionId: connection.id } })
    }
    if (!nodes.has(toId)) {
      push('dangling-connection', 'error', `连线指向不存在的节点 ${toId || '(空)'}，该箭头会被忽略`, { detail: { connectionId: connection.id } })
    }
  }

  // 可达性：起点 + 跳转目标标签都是入口
  const outgoing = new Map()
  for (const connection of connections) {
    const fromId = String(connection.from.nodeId ?? '')
    if (!nodes.has(fromId)) continue
    if (!outgoing.has(fromId)) outgoing.set(fromId, [])
    outgoing.get(fromId).push(connection)
  }

  const roots = []
  for (const node of starts) roots.push(node.id)
  for (const node of nodes.values()) {
    if (node.type === 'JumpNode') continue
    if (isJumpTarget(node, connections, nodes, labels)) roots.push(node.id)
  }

  const reachable = new Set()
  const queue = [...roots]
  while (queue.length > 0) {
    const id = queue.shift()
    if (!id || reachable.has(id)) continue
    reachable.add(id)
    const node = nodes.get(id)
    if (node.type === NODE_TYPE.JUMP || (node.type === NODE_TYPE.LOGIC && node.data?.subType === 'call')) {
      const target = labels.get(String(node.data?.targetLabel ?? '').trim())
      if (target) queue.push(target)
    }
    for (const connection of outgoing.get(id) || []) {
      const next = String(connection.to.nodeId ?? '')
      if (nodes.has(next) && !reachable.has(next)) queue.push(next)
    }
  }

  for (const node of nodes.values()) {
    if (reachable.has(node.id)) continue
    push('unreachable', 'warning', `节点 ${node.type} 从前面的剧情走不到（可能是残留节点）`, {
      nodeId: node.id,
      detail: { nodeType: node.type },
    })
  }

  // 断头 / EndNode 之后还有连线 / 缺分支
  for (const node of nodes.values()) {
    if (!reachable.has(node.id)) continue
    if (TERMINAL_NODE_TYPES.has(node.type)) {
      const leaked = outgoing.get(node.id) || []
      if (leaked.length > 0) {
        push('after-terminal', 'warning', `结束节点之后还接 ${leaked.length} 条连线，这些剧情永远不会播放`, {
          nodeId: node.id,
          detail: { connectionIds: leaked.map((item) => item.id) },
        })
      }
      continue
    }
    const expected = expectedOutputPorts(node)
    const wired = new Set((outgoing.get(node.id) || []).map((connection) => String(connection.from.port ?? '')))
    if (expected.length === 0) continue
    const missing = expected.filter((port) => !wired.has(port))
    if (missing.length === expected.length && expected.length > 0) {
      push('dead-end', 'error', `${node.type} 后面没有任何连线，剧情会在这里停住`, {
        nodeId: node.id,
        detail: { nodeType: node.type, expectedPorts: expected },
      })
      continue
    }
    // 多分支节点：漏接的分支运行时静默卡死或跳出剧情
    if (expected.length > 1) {
      for (const port of missing) {
        push('missing-branch', 'error', `${node.type} 的输出「${port}」没有接线，走到这条分支会卡住`, {
          nodeId: node.id,
          detail: { port, nodeType: node.type },
        })
      }
    }
    if (node.type === 'ChoiceNode' && wired.size === 0) {
      push('unwired-choice', 'error', '选择节点没有任何选项接线，玩家会卡在选择界面', { nodeId: node.id })
    }
  }

  // 标签跳转目标存在性
  for (const node of nodes.values()) {
    if (node.type !== NODE_TYPE.JUMP && !(node.type === NODE_TYPE.LOGIC && node.data?.subType === 'call')) continue
    const target = String(node.data?.targetLabel ?? '').trim()
    if (!target) {
      push('missing-label', 'error', '跳转节点没有填标签名，运行时直接报错', { nodeId: node.id })
      continue
    }
    if (!labels.has(target)) {
      push('missing-label', 'error', `跳转目标标签「${target}」在场景里不存在`, { nodeId: node.id, detail: { label: target } })
    }
  }

  // 跨场景引用
  const sceneIds = Array.isArray(options.sceneIds) ? new Set(options.sceneIds.map(String)) : null
  if (sceneIds) {
    for (const node of nodes.values()) {
      if (node.type !== 'EndNode') continue
      if (String(node.data?.eventType ?? '') !== 'jump_to_scene') continue
      const target = String(node.data?.sceneId ?? '').trim()
      if (!target) {
        push('missing-scene', 'error', '结束节点选择了「跳转场景」但没指定场景', { nodeId: node.id })
      } else if (!sceneIds.has(target)) {
        push('missing-scene', 'error', `结束节点跳转的场景「${target}」不存在`, { nodeId: node.id, detail: { sceneId: target } })
      }
    }
  }

  // 角色引用
  if (Array.isArray(options.characters) && options.characters.length > 0) {
    const known = new Set(options.characters.map(String))
    for (const node of nodes.values()) {
      if (node.type !== 'EventNode') continue
      if (String(node.data?.subType ?? '') !== 'showCharacter') continue
      const characterId = String(node.data?.characterId ?? '').trim()
      if (!characterId) {
        push('unknown-character', 'warning', '演出节点没有选择角色', { nodeId: node.id })
      } else if (!known.has(characterId)) {
        push('unknown-character', 'warning', `角色「${characterId}」不在角色表里，运行时不显示立绘`, {
          nodeId: node.id,
          detail: { characterId },
        })
      }
    }
  }

  // 缺资源：视频/背景/音频填了相对路径但为空的分支交给 UI 处理
  return issues
}

function isJumpTarget(node, connections, nodes, labels) {
  const type = String(node?.type ?? '')
  if (type === 'LabelNode') {
    const name = readLabelName(node)
    if (!name) return false
    // 有 JumpNode 指向这个标签才算入口（避免把所有标签都当入口）
    for (const candidate of nodes.values()) {
      if (candidate.type !== 'JumpNode') continue
      if (String(candidate.data?.targetLabel ?? '').trim() === name) return true
    }
    return false
  }
  // 跨场景进入：由 UI 传入 sceneIds 时无法判断入口节点，保持从 StartNode 出发
  return false
}

/**
 * A-2：收集变量（写入点 / 读取点 / 是否持久化）。
 * @param {Array<{id, name?, nodes: Array}>} scenes
 */
export function collectVariables(scenes) {
  const variables = new Map()

  const ensure = (name) => {
    const key = String(name)
    if (!variables.has(key)) {
      variables.set(key, { name: key, writes: [], reads: [], persistent: false })
    }
    return variables.get(key)
  }

  for (const scene of scenes || []) {
    const sceneId = String(scene?.id ?? '')
    for (const node of scene?.nodes || []) {
      if (!node || !node.id) continue
      const data = isRecord(node.data) ? node.data : {}

      if (node.type === 'LogicNode') {
        const subType = String(data.subType ?? '')
        if (subType === 'setVariable' || subType === 'setPersistent') {
          const name = String(data.varName ?? '').trim()
          if (name) {
            const entry = ensure(name)
            entry.writes.push({
              sceneId,
              nodeId: node.id,
              operation: String(data.operation || 'set'),
              value: String(data.value ?? ''),
              persistent: subType === 'setPersistent',
            })
            if (subType === 'setPersistent') entry.persistent = true
          }
        } else if (subType === 'conditional') {
          const name = String(data.variable ?? '').trim()
          if (name) {
            ensure(name).reads.push({ sceneId, nodeId: node.id, source: 'logic' })
          }
        }
      }

      if (node.type === 'BranchNode') {
        for (const identifier of extractIdentifiers(data.condition)) {
          ensure(identifier).reads.push({ sceneId, nodeId: node.id, source: 'branch' })
        }
      }

      if (node.type === 'ChoiceNode') {
        const count = clampInteger(data.optionCount, CHOICE_OPTION_LIMITS.min, CHOICE_OPTION_LIMITS.max, CHOICE_OPTION_LIMITS.fallback)
        for (let index = 1; index <= count; index += 1) {
          for (const identifier of extractIdentifiers(data[`condition_${index}`])) {
            ensure(identifier).reads.push({ sceneId, nodeId: node.id, source: 'choice', option: index })
          }
        }
      }
    }
  }

  return [...variables.values()].sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * A-2：变量层面的问题（读了没写 / 写了没用）。
 * 与 lintScene 分开，因为需要全项目作用域。
 */
export function lintVariables(scenes) {
  const issues = []
  for (const variable of collectVariables(scenes)) {
    if (variable.reads.length > 0 && variable.writes.length === 0) {
      issues.push({
        code: 'undeclared-variable',
        severity: 'warning',
        sceneId: variable.reads[0].sceneId,
        nodeId: variable.reads[0].nodeId,
        message: `变量「${variable.name}」被读取但从未被赋值，条件只会走默认分支`,
        detail: { variable: variable.name, reads: variable.reads.length },
      })
    }
    if (variable.writes.length > 0 && variable.reads.length === 0) {
      issues.push({
        code: 'unused-variable',
        severity: 'warning',
        sceneId: variable.writes[0].sceneId,
        nodeId: variable.writes[0].nodeId,
        message: `变量「${variable.name}」被赋值但从未被读取，可能是忘了接条件`,
        detail: { variable: variable.name, writes: variable.writes.length },
      })
    }
  }
  return issues
}

/**
 * A-3：整个项目检查。
 * @param {{scenes: Array, characters?: string[]}} project
 */
// ---------------------------------------------------------------------------
// 资源引用检查（读磁盘：项目里的资源清单由后端扫描得到）
// ---------------------------------------------------------------------------

/** 节点上会引用资源文件的字段 → 资源类别（用于提示文案） */
const ASSET_FIELDS = [
  ['imagePath', 'image'],
  ['bgmPath', 'bgm'],
  ['sfxPath', 'sfx'],
  ['voicePath', 'voice'],
  ['moviePath', 'movie'],
]

const ASSET_LABELS = {
  image: '背景图片',
  bgm: '音乐',
  sfx: '音效',
  voice: '语音',
  movie: '视频',
}

const ASSET_CATEGORIES = ['backgrounds', 'bgm', 'sfx', 'voice', 'sprites']

function normalizedAssetPath(value) {
  return String(value ?? '').replace(/\\/g, '/').trim()
}

function assetBaseName(value) {
  const text = normalizedAssetPath(value)
  return text.slice(text.lastIndexOf('/') + 1)
}

/**
 * 收集项目里所有场景对资源文件的引用。
 * 纯函数：只读节点数据，不碰磁盘、不碰引擎状态。
 */
export function collectAssetReferences(scenes) {
  const references = []
  for (const scene of Array.isArray(scenes) ? scenes : []) {
    const sceneId = String(scene?.id ?? '')
    for (const node of Array.isArray(scene?.nodes) ? scene.nodes : []) {
      const data = node?.data || {}
      for (const [field, kind] of ASSET_FIELDS) {
        const value = normalizedAssetPath(data[field])
        if (!value) continue
        references.push({
          sceneId,
          nodeId: String(node?.id ?? ''),
          nodeType: String(node?.type ?? ''),
          field,
          kind,
          path: value,
        })
      }
    }
  }
  return references
}

/**
 * 把场景里的资源引用和项目资源清单比对。
 * `inventory` 是后端 `/resources` 的返回（backgrounds/bgm/sfx/voice/sprites 的相对路径数组）。
 * 清单为空时不做判断——没有项目或没有资源目录时，报「缺失」只会误导人。
 */
export function lintAssets(scenes, inventory) {
  const paths = new Set()
  const names = new Set()
  for (const category of ASSET_CATEGORIES) {
    const list = Array.isArray(inventory?.[category]) ? inventory[category] : []
    for (const entry of list) {
      const text = normalizedAssetPath(entry).toLowerCase()
      if (!text) continue
      paths.add(text)
      names.add(assetBaseName(text))
    }
  }
  if (paths.size === 0) return []

  const issues = []
  for (const reference of collectAssetReferences(scenes)) {
    const lowered = reference.path.toLowerCase()
    if (paths.has(lowered) || names.has(assetBaseName(lowered))) continue
    issues.push({
      code: 'missing-asset',
      severity: 'warning',
      sceneId: reference.sceneId,
      nodeId: reference.nodeId,
      message: `节点引用的${ASSET_LABELS[reference.kind] || '资源'}「${reference.path}」在项目里找不到`,
      detail: { kind: reference.kind, path: reference.path, field: reference.field },
    })
  }
  return issues
}

export function lintProject(project, options = {}) {
  const scenes = Array.isArray(project?.scenes) ? project.scenes : []
  const sceneIds = scenes.map((scene) => String(scene?.id ?? ''))
  const issues = []
  for (const scene of scenes) {
    issues.push(...lintScene(scene, {
      characters: project?.characters,
      sceneIds,
    }))
  }
  issues.push(...lintVariables(scenes))
  if (options.assets) issues.push(...lintAssets(scenes, options.assets))
  const order = { error: 0, warning: 1, info: 2 }
  issues.sort((left, right) => (order[left.severity] ?? 9) - (order[right.severity] ?? 9))
  return {
    issues,
    errorCount: issues.filter((issue) => issue.severity === 'error').length,
    warningCount: issues.filter((issue) => issue.severity === 'warning').length,
  }
}
