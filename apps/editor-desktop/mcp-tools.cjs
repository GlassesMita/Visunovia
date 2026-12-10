'use strict'

/**
 * Visunovia MCP 工具层。
 *
 * 设计要点（对应「完整 MCP 链路 + 更多功能」）：
 * - 每个工具都通过 backend.cjs 的同一套 HTTP 语义读写工程，和编辑器 UI 共享状态；
 * - 场景图写入统一走 saveGraph()，保证连接表、.lor、UUID 注册表与通知一致；
 * - 所有会改动工程的工具都会触发 resources/updated 或 resources/list_changed，
 *   让 MCP 客户端（LLM）在用户手动编辑后仍能拿到最新状态；
 * - 错误一律以 isError 工具结果返回，避免客户端把后端异常当成成功。
 */

const { randomUUID } = require('node:crypto')
const { z } = require('zod')
const { handleBackendRequest } = require('./backend.cjs')

const GRID_SIZE = 40

// ESM 共享模块：开发态直接加载源码；打包态由 electron-builder 一并打入 asar。
let sceneLintModule = null
let vnsCompileModule = null
let vnsDecompileModule = null
try { sceneLintModule = require('../../Visunovia.Editor/src/graph/sceneLint.mjs') } catch { /* 由 requireFeature 给出可读错误 */ }
try { vnsCompileModule = require('../../Visunovia.Editor/src/script/vnsCompile.mjs') } catch { /* 同上 */ }
try { vnsDecompileModule = require('../../Visunovia.Editor/src/script/vnsDecompile.mjs') } catch { /* 同上 */ }

function requireFeature(moduleValue, name) {
  if (!moduleValue) {
    throw new Error(`当前安装缺少 ${name} 能力（共享脚本模块未打包）。请重新构建编辑器：npm run client:build && npm run desktop:pack。`)
  }
  return moduleValue
}

const NODE_TYPES = [
  'StartNode', 'EndNode', 'EventNode', 'DialogueNode', 'BranchNode',
  'ChoiceNode', 'LogicNode', 'CharacterControlNode', 'CustomEventNode', 'ResourceNode',
  'LabelNode', 'JumpNode', 'InputNode', 'RandomNode',
]

const EVENT_TYPES = [
  'playBgm', 'stopBgm', 'playMod', 'stopMod', 'pauseMod', 'resumeMod', 'seekMod', 'setModVolume',
  'playSfx', 'playVoice', 'playMovie', 'stopMovie', 'changeBackground',
  'showCharacter', 'hideCharacter', 'cameraShake', 'fadeScreen',
  'createWindow', 'closeWindow', 'showWindow', 'hideWindow', 'moveWindow', 'resizeWindow', 'setWindowAlwaysOnTop',
]

const EVENT_DEFAULTS = {
  playBgm: { bgmPath: '', volume: 1, loop: true },
  stopBgm: { fadeOutDuration: 0.5 },
  playMod: { modPath: '', volume: 1, loop: true },
  stopMod: {},
  pauseMod: {},
  resumeMod: {},
  seekMod: { position: 0 },
  setModVolume: { volume: 1 },
  playSfx: { sfxPath: '', volume: 1 },
  playVoice: { voicePath: '' },
  playMovie: { moviePath: '', loop: false, skippable: true },
  stopMovie: {},
  changeBackground: { imagePath: '', transition: 'fade', duration: 1 },
  showCharacter: { characterId: '', expression: 'default', position: 'center', transition: 'none', duration: 300 },
  hideCharacter: { characterId: '', transition: 'fade' },
  cameraShake: { intensity: 1, duration: 0.5, mode: 'shake' },
  fadeScreen: { duration: 1, fadeType: 'out', color: '#000000' },
  createWindow: { targetWindow: '1', x: 100, y: 100, width: 1280, height: 720 },
  closeWindow: { targetWindow: '1' },
  showWindow: { targetWindow: '1' },
  hideWindow: { targetWindow: '1' },
  moveWindow: { targetWindow: '1', x: 100, y: 100, duration: 0 },
  resizeWindow: { targetWindow: '1', width: 1280, height: 720, duration: 0 },
  setWindowAlwaysOnTop: { targetWindow: '1', alwaysOnTop: true },
}

const LOGIC_SUBTYPES = ['setVariable', 'setPersistent', 'conditional', 'delay']
const LOGIC_OPERATORS = ['==', '!=', '>', '<', '>=', '<=']
const LOGIC_OPERATIONS = ['set', 'add', 'subtract']

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

function textResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value === undefined ? null : value, null, 2) }] }
}

function errorResult(error) {
  return {
    content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
    isError: true,
  }
}

function deepClone(value) {
  return value === undefined ? value : JSON.parse(JSON.stringify(value))
}

function toNumberOr(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function alignToGrid(value) {
  return Math.round(Number(value || 0) / GRID_SIZE) * GRID_SIZE
}

function summarizeError(error) {
  return error instanceof Error ? error.message : String(error)
}

async function callBackend(context, method, url, data, params) {
  const response = await handleBackendRequest({ method, url, data, params }, context.app, context.state)
  if (!response?.data?.success) {
    throw new Error(response?.data?.error || `后端请求失败: ${method} ${url}`)
  }
  return response.data.data
}

function requireProject(context) {
  const project = context.state.currentProject
  if (!project?.projectPath) {
    throw new Error('当前没有打开的项目。请先调用 create_project 或 open_project。')
  }
  return project
}

function normalizeSceneId(sceneId) {
  const normalized = String(sceneId || '').trim().replace(/\.lor$/i, '')
  if (!normalized) throw new Error('sceneId 不能为空')
  if (normalized === '.' || normalized === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(normalized)) {
    throw new Error('sceneId 包含文件名非法字符')
  }
  return normalized
}

// ---------------------------------------------------------------------------
// 场景 / 节点图辅助
// ---------------------------------------------------------------------------

function graphConnections(graph) {
  if (!graph || typeof graph !== 'object') return []
  if (Array.isArray(graph.connections)) return graph.connections
  if (Array.isArray(graph.edges)) return graph.edges
  return []
}

function syncGraphConnections(graph) {
  const connections = graphConnections(graph)
  graph.connections = connections
  graph.edges = connections
  return connections
}

async function listSceneEntries(context) {
  const scenes = await callBackend(context, 'GET', '/project/scenes')
  return (Array.isArray(scenes) ? scenes : [])
    .map((scene) => (typeof scene === 'string' ? { id: scene } : scene))
    .filter((scene) => scene && scene.id)
}

async function requireScene(context, sceneId) {
  const normalized = normalizeSceneId(sceneId)
  const scenes = await listSceneEntries(context)
  if (!scenes.some((scene) => scene.id === normalized)) {
    const available = scenes.map((scene) => scene.id).join(', ') || '(无)'
    throw new Error(`场景 "${normalized}" 不存在。可用场景: ${available}`)
  }
  return normalized
}

async function getGraph(context, sceneId) {
  const normalized = normalizeSceneId(sceneId)
  const graph = await callBackend(context, 'GET', `/scenegraphs/${encodeURIComponent(normalized)}`)
  const normalizedGraph = graph && typeof graph === 'object' ? graph : {}
  if (!Array.isArray(normalizedGraph.nodes)) normalizedGraph.nodes = []
  const connections = syncGraphConnections(normalizedGraph)
  normalizedGraph.id = normalizedGraph.id || normalized
  normalizedGraph.viewport = normalizedGraph.viewport || { x: 0, y: 0, zoom: 1 }
  normalizedGraph.sceneConfig = normalizedGraph.sceneConfig || {}
  normalizedGraph.connections = connections
  return normalizedGraph
}

async function saveGraph(context, sceneId, graph) {
  const normalized = normalizeSceneId(sceneId)
  syncGraphConnections(graph)
  const saved = await callBackend(context, 'PUT', `/scenegraphs/${encodeURIComponent(normalized)}`, graph)
  context.onSceneGraphSaved?.(normalized)
  return saved
}

function findNode(graph, nodeId) {
  return (graph.nodes || []).find((node) => node.id === nodeId) || null
}

function requireNode(graph, nodeId) {
  const node = findNode(graph, nodeId)
  if (!node) {
    const available = (graph.nodes || []).map((item) => item.id).join(', ') || '(无)'
    throw new Error(`节点 "${nodeId}" 不存在。可用节点: ${available}`)
  }
  return node
}

function nodePosition(node) {
  return {
    x: toNumberOr(node?.position?.x, 0),
    y: toNumberOr(node?.position?.y, 0),
  }
}

function nextNodePosition(nodes, position) {
  if (position && Number.isFinite(Number(position.x)) && Number.isFinite(Number(position.y))) {
    return { x: Math.max(0, alignToGrid(position.x)), y: alignToGrid(position.y) }
  }
  const xs = nodes.map((node) => toNumberOr(node?.position?.x, 0))
  const x = xs.length > 0 ? Math.max(...xs) + 360 : 120
  return { x: alignToGrid(x), y: 120 }
}

function defaultNodeId(type) {
  return `${String(type || 'node').replace(/Node$/, '').toLowerCase()}-${randomUUID().slice(0, 8)}`
}

function ensureUniqueNodeId(graph, id) {
  if (!id) return defaultNodeId('node')
  if (findNode(graph, id)) throw new Error(`节点 "${id}" 已存在`)
  return id
}

function newGraphNode({ id, type, position, data, nodes }) {
  return {
    id,
    type,
    position: nextNodePosition(nodes, position),
    data: { ...(data || {}) },
    inputs: {},
    outputs: {},
  }
}

function outputPortsFor(node) {
  if (!sceneLintModule) return ['execOut']
  try {
    return sceneLintModule.expectedOutputPorts(node) || []
  } catch {
    return ['execOut']
  }
}

function normalizePortToken(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const compact = raw.replace(/[\s_-]+/g, '').toLowerCase()
  const aliases = {
    execin: 'execIn',
    exectrue: 'execTrue',
    execfalse: 'execFalse',
    out: 'execOut',
    true: 'execTrue',
    false: 'execFalse',
    yes: 'execTrue',
    no: 'execFalse',
  }
  if (aliases[compact]) return aliases[compact]
  const numeric = /^execout(\d+)$/.exec(compact)
  if (numeric) return `execOut_${numeric[1]}`
  return raw
}

function resolveOutputPort(node, port) {
  const ports = outputPortsFor(node)
  if (ports.length === 0) {
    throw new Error(`节点 ${node.id} (${node.type}) 是终点节点，没有输出端口`)
  }
  if (!port) return ports[0]
  const normalized = normalizePortToken(port)
  const exact = ports.find((candidate) => candidate.toLowerCase() === String(normalized).toLowerCase())
  if (exact) return exact
  const compact = String(port).replace(/[\s_-]+/g, '').toLowerCase()
  const match = /^(?:execout|option|choice|branch|out)?(\d+)$/.exec(compact)
  if (match) {
    const candidate = `execOut_${match[1]}`
    if (ports.includes(candidate)) return candidate
  }
  throw new Error(`节点 ${node.id} (${node.type}) 没有输出端口 "${port}"。可用端口: ${ports.join(', ')}`)
}

function resolveInputPort(port) {
  const normalized = normalizePortToken(port || 'execIn')
  if (String(normalized).toLowerCase() !== 'execin') {
    throw new Error(`目标端口必须是 execIn，收到 "${port}"`)
  }
  return 'execIn'
}

function makeConnectionId(graph, fromNodeId, fromPort, toNodeId, toPort) {
  const base = `${fromNodeId}:${fromPort}->${toNodeId}:${toPort}`
  const existing = new Set(graphConnections(graph).map((connection) => connection.id))
  if (!existing.has(base)) return base
  let index = 2
  while (existing.has(`${base}#${index}`)) index += 1
  return `${base}#${index}`
}

/**
 * 在内存中的节点图上创建连线。失败时抛出可读错误，调用方自行决定转成 warning 还是 isError。
 * @returns {{created: boolean, connection?: object, reason?: string}}
 */
function addConnection(graph, fromNodeId, fromPort, toNodeId, toPort, { replace = false } = {}) {
  const fromNode = requireNode(graph, fromNodeId)
  const toNode = requireNode(graph, toNodeId)
  const resolvedFrom = resolveOutputPort(fromNode, fromPort)
  const resolvedTo = resolveInputPort(toPort)
  const connections = graphConnections(graph)

  const samePort = connections.filter((connection) =>
    connection?.from?.nodeId === fromNodeId && connection?.from?.port === resolvedFrom)
  if (samePort.length > 0 && !replace) {
    const targets = samePort.map((connection) => connection?.to?.nodeId).join(', ')
    return { created: false, reason: `${fromNodeId}.${resolvedFrom} 已连接到 ${targets}；如需改接请设置 replace=true` }
  }
  if (samePort.length > 0) {
    graph.connections = connections.filter((connection) => !samePort.includes(connection))
  }

  const target = graphConnections(graph)
  const duplicated = target.find((connection) =>
    connection?.from?.nodeId === fromNodeId &&
    connection?.from?.port === resolvedFrom &&
    connection?.to?.nodeId === toNodeId &&
    connection?.to?.port === resolvedTo)
  if (duplicated) return { created: false, reason: '相同连线已存在' }

  const connection = {
    id: makeConnectionId(graph, fromNodeId, resolvedFrom, toNodeId, resolvedTo),
    from: { nodeId: fromNodeId, port: resolvedFrom },
    to: { nodeId: toNodeId, port: resolvedTo },
  }
  target.push(connection)
  graph.connections = target
  graph.edges = target
  void toNode
  return { created: true, connection }
}

function removeConnections(graph, { fromNodeId, fromPort, toNodeId, toPort } = {}) {
  const connections = graphConnections(graph)
  const normalizedFrom = fromPort ? normalizePortToken(fromPort) : ''
  const normalizedTo = toPort ? normalizePortToken(toPort) : ''
  const kept = connections.filter((connection) => {
    if (fromNodeId && connection?.from?.nodeId !== fromNodeId) return true
    if (normalizedFrom && connection?.from?.port !== normalizedFrom) return true
    if (toNodeId && connection?.to?.nodeId !== toNodeId) return true
    if (normalizedTo && connection?.to?.port !== normalizedTo) return true
    return false
  })
  const removed = connections.length - kept.length
  graph.connections = kept
  graph.edges = kept
  return removed
}

function connectWithWarning(graph, fromNodeId, fromPort, toNodeId, toPort, warnings, label) {
  if (!fromNodeId || !toNodeId) return null
  try {
    const result = addConnection(graph, fromNodeId, fromPort, toNodeId, toPort)
    if (!result.created) warnings.push(`${label}: ${result.reason}`)
    return result.created ? result.connection : null
  } catch (error) {
    warnings.push(`${label}: ${summarizeError(error)}`)
    return null
  }
}

/**
 * 「插入到某个节点之后」：如果前置节点的输出端口已经被占用（例如空白场景自带的
 * start -> end），把旧连线改接到新节点，并让新节点接管旧目标，避免出现
 * “新节点存在但不可达”的结构。
 */
function insertAfter(graph, fromNodeId, fromPort, newNodeId, nextNodeId, warnings, label, { adopt = true } = {}) {
  if (!fromNodeId) return
  const fromNode = findNode(graph, fromNodeId)
  if (!fromNode) {
    warnings.push(`${label}: 前置节点 "${fromNodeId}" 不存在`)
    return
  }
  let port
  try {
    port = resolveOutputPort(fromNode, fromPort)
  } catch (error) {
    warnings.push(`${label}: ${summarizeError(error)}`)
    return
  }
  if (fromNodeId === newNodeId) {
    warnings.push(`${label}: 不能把节点连接到自己`)
    return
  }

  const newNode = findNode(graph, newNodeId)
  const outputPort = newNode ? outputPortsFor(newNode)[0] : undefined
  const existing = graphConnections(graph).filter((connection) =>
    connection?.from?.nodeId === fromNodeId && connection?.from?.port === port)
  const target = nextNodeId || (adopt && existing.length === 1 ? existing[0]?.to?.nodeId : null)

  if (existing.length > 0) {
    if (existing.length === 1) {
      removeConnections(graph, { fromNodeId, fromPort: port })
    } else {
      warnings.push(`${label}: ${fromNodeId}.${port} 已有 ${existing.length} 条分支连线，已保留原连线；如需改接请使用 connect_nodes(replace=true)`)
    }
  }

  if (target && target !== newNodeId) {
    connectWithWarning(graph, newNodeId, outputPort, target, 'execIn', warnings, `${label}->next`)
  }
  if (existing.length <= 1) {
    connectWithWarning(graph, fromNodeId, port, newNodeId, 'execIn', warnings, label)
  }
}

function attachNewNode(graph, node, { connectFrom, connectFromPort, connectTo, warnings, adopt = true, label = 'connect' } = {}) {
  if (connectFrom) {
    insertAfter(graph, connectFrom, connectFromPort, node.id, connectTo, warnings, `${label}From`, { adopt })
  } else if (connectTo) {
    connectWithWarning(graph, node.id, undefined, connectTo, 'execIn', warnings, `${label}To`)
  }
}

async function resolveCharacter(context, query) {
  if (!query) return null
  const result = await callBackend(context, 'GET', '/mcp/characters', undefined, { query })
  return result?.match || null
}

async function buildCharacterMap(context) {
  const result = await callBackend(context, 'GET', '/mcp/characters')
  return new Map((result?.characters || []).map((character) => [character.id, character]))
}

// ---------------------------------------------------------------------------
// 工具注册
// ---------------------------------------------------------------------------

function registerVisunoviaTools(server, context) {
  const names = []

  const add = (name, config, handler) => {
    names.push(name)
    server.registerTool(name, config, async (args, extra) => {
      const startedAt = Date.now()
      try {
        const result = await handler(args || {}, extra)
        context.log?.('debug', `tools/call ${name} ok (${Date.now() - startedAt}ms)`)
        return result
      } catch (error) {
        const message = summarizeError(error)
        context.log?.('error', `tools/call ${name} 失败: ${message}`)
        return errorResult(message)
      }
    })
  }

  // ---------------- 运行时 / 工程信息 ----------------

  add('get_mcp_status', {
    title: '读取 MCP 服务状态',
    description: '返回 MCP 端点、启用状态、日志、协议版本、活动会话数量与工具/资源/提示统计。',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => textResult(await callBackend(context, 'GET', '/mcp/status')))

  add('get_project_info', {
    title: '读取当前项目信息',
    description: '返回当前打开项目的名称、路径、版本、场景列表、角色与资源统计、主题和编辑器设置。',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => {
    const project = requireProject(context)
    const [scenes, characters, assets, theme] = await Promise.all([
      listSceneEntries(context),
      callBackend(context, 'GET', '/mcp/characters'),
      callBackend(context, 'GET', '/resources'),
      callBackend(context, 'GET', '/project/theme', undefined, { projectPath: project.projectPath }).catch(() => null),
    ])
    const assetCounts = Object.fromEntries(Object.entries(assets || {}).map(([key, list]) => [key, Array.isArray(list) ? list.length : 0]))
    return textResult({
      name: project.projectName,
      projectPath: project.projectPath,
      tlorPath: context.state.currentProjectPath || null,
      version: project.version,
      versionCode: project.versionCode,
      companyName: project.companyName,
      ratingSystem: project.ratingSystem,
      ratingValue: project.ratingValue,
      scenes: scenes.map((scene) => scene.id),
      sceneCount: scenes.length,
      characterCount: (characters?.characters || []).length,
      assetCounts,
      theme: theme ? { css: Boolean(theme.css?.exists), js: Boolean(theme.js?.exists) } : null,
      settings: {
        language: context.state.settings?.Language || null,
        mcpEnabled: context.state.settings?.McpEnabled !== false,
      },
      mcp: context.getRuntimeSummary?.() || null,
    })
  })

  add('list_recent_projects', {
    title: '列出最近项目',
    description: '返回编辑器最近打开过的项目列表（名称、路径、最后打开时间）。',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => textResult(await callBackend(context, 'GET', '/project/recentProjects')))

  // ---------------- 角色 ----------------

  add('list_characters', {
    title: '读取角色库',
    description: '读取当前项目 Assets/Characters 角色库及其显示名、备注、头像和立绘配置。',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => textResult(await callBackend(context, 'GET', '/mcp/characters')))

  add('match_character', {
    title: '匹配角色',
    description: '按角色 ID、显示名或备注匹配当前项目中的唯一角色。无唯一匹配时返回 null。',
    inputSchema: { query: z.string().min(1).describe('角色名称、ID、显示名或备注关键词') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ query }) => textResult(await callBackend(context, 'GET', '/mcp/characters', undefined, { query })))

  // ---------------- 工程生命周期 ----------------

  add('create_project', {
    title: '创建 Visunovia 项目',
    description: '在指定父目录创建一个新的 Visunovia 视觉小说项目，并自动打开它。',
    inputSchema: {
      name: z.string().min(1).describe('项目名称'),
      path: z.string().min(1).describe('项目父目录的绝对路径'),
      companyName: z.string().optional().describe('公司或作者名称'),
      version: z.string().optional().describe('项目版本号'),
      versionCode: z.string().optional().describe('项目版本代码'),
    },
    annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input) => {
    const result = await callBackend(context, 'POST', '/project/new', input)
    context.onProjectChanged?.()
    return textResult(result)
  })

  add('open_project', {
    title: '打开 Visunovia 项目',
    description: '打开一个项目目录或其中的 Project.tlor 文件。',
    inputSchema: { projectPath: z.string().min(1).describe('项目目录或 Project.tlor 的绝对路径') },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ projectPath }) => {
    const result = await callBackend(context, 'POST', '/project/import', { projectPath })
    context.onProjectChanged?.()
    return textResult(result)
  })

  add('rename_project', {
    title: '重命名项目',
    description: '修改 Project.tlor 中的项目标题（不移动目录）。',
    inputSchema: { name: z.string().min(1).describe('新的项目名称') },
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ name }) => {
    requireProject(context)
    const result = await callBackend(context, 'PUT', '/project/settings', { projectName: name })
    context.onProjectChanged?.()
    return textResult(result)
  })

  // ---------------- 场景 ----------------

  add('list_scenes', {
    title: '列出剧本场景',
    description: '列出当前打开项目中的所有 .lor 剧本场景及其文件路径。',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => textResult(await listSceneEntries(context)))

  add('create_scene', {
    title: '创建剧本场景',
    description: '在当前项目创建空白 .lor 剧本场景。',
    inputSchema: { sceneId: z.string().min(1).describe('场景 ID，也将作为 .lor 文件名') },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ sceneId }) => {
    const normalized = normalizeSceneId(sceneId)
    await callBackend(context, 'POST', '/project/scenes', { sceneId: normalized })
    context.onResourceListChanged?.()
    return textResult({ sceneId: normalized, created: true })
  })

  add('rename_scene', {
    title: '重命名场景',
    description: '重命名场景文件并同步迁移编辑器场景图数据。',
    inputSchema: {
      sceneId: z.string().min(1).describe('现有场景 ID'),
      newSceneId: z.string().min(1).describe('新的场景 ID'),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ sceneId, newSceneId }) => {
    const source = await requireScene(context, sceneId)
    const target = normalizeSceneId(newSceneId)
    await callBackend(context, 'PUT', `/project/scenes/${encodeURIComponent(source)}/rename`, { newSceneId: target })
    context.onResourceListChanged?.()
    return textResult({ sceneId: source, newSceneId: target, renamed: true })
  })

  add('delete_scene', {
    title: '删除场景',
    description: '删除场景的 .lor 文件与编辑器场景图数据。此操作不可撤销。',
    inputSchema: { sceneId: z.string().min(1).describe('要删除的场景 ID') },
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ sceneId }) => {
    const normalized = await requireScene(context, sceneId)
    await callBackend(context, 'DELETE', `/project/scenes/${encodeURIComponent(normalized)}`)
    context.onResourceListChanged?.()
    return textResult({ sceneId: normalized, deleted: true })
  })

  add('duplicate_scene', {
    title: '复制场景',
    description: '把现有场景完整复制为新场景，并重新生成所有节点/连线 ID，避免 UUID 注册表冲突。',
    inputSchema: {
      sceneId: z.string().min(1).describe('源场景 ID'),
      newSceneId: z.string().min(1).describe('新场景 ID'),
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ sceneId, newSceneId }) => {
    const source = await requireScene(context, sceneId)
    const target = normalizeSceneId(newSceneId)
    const existing = await listSceneEntries(context)
    if (existing.some((scene) => scene.id === target)) throw new Error(`场景 "${target}" 已存在`)

    const graph = deepClone(await getGraph(context, source))
    const mapping = new Map()
    graph.nodes = (graph.nodes || []).map((node, index) => {
      const oldId = String(node.id || `node-${index + 1}`)
      const newId = `${target}__${oldId}`
      mapping.set(oldId, newId)
      return { ...node, id: newId }
    })
    graph.connections = graphConnections(graph)
      .map((connection) => {
        const from = mapping.get(connection?.from?.nodeId)
        const to = mapping.get(connection?.to?.nodeId)
        if (!from || !to) return null
        return {
          ...connection,
          id: `${from}:${connection.from.port}->${to}:${connection.to.port}`,
          from: { ...connection.from, nodeId: from },
          to: { ...connection.to, nodeId: to },
        }
      })
      .filter(Boolean)
    graph.edges = graph.connections
    graph.id = target
    // 源场景的 revision 对目标场景没有意义：不剥离会让新场景首次 PUT 被 409 拒绝。
    delete graph.revision

    await callBackend(context, 'POST', '/project/scenes', { sceneId: target })
    const saved = await saveGraph(context, target, graph)
    context.onResourceListChanged?.()
    return textResult({ sceneId: target, sourceSceneId: source, nodes: (saved.nodes || []).length, connections: graphConnections(saved).length })
  })

  add('get_scene_graph', {
    title: '读取节点图',
    description: '读取一个剧本场景的完整节点、连线、视口和场景配置。',
    inputSchema: { sceneId: z.string().min(1).describe('场景 ID') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ sceneId }) => textResult(await getGraph(context, sceneId)))

  add('get_scene_content', {
    title: '读取场景文件',
    description: '读取场景对应的 .lor 原始内容（JSON）。format=json 时同时返回解析后的对象。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      format: z.enum(['raw', 'json']).optional().describe('raw 返回文本；json 额外返回解析对象'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ sceneId, format }) => {
    const normalized = await requireScene(context, sceneId)
    const scenes = await listSceneEntries(context)
    const entry = scenes.find((scene) => scene.id === normalized)
    if (!entry?.lorFilePath) throw new Error(`无法定位场景 "${normalized}" 的文件路径`)
    const content = await callBackend(context, 'GET', '/project/scene', undefined, { path: entry.lorFilePath })
    const payload = { sceneId: normalized, path: entry.lorFilePath, content: content?.content ?? '' }
    if (format === 'json') {
      try { payload.json = JSON.parse(payload.content) } catch { payload.json = null }
    }
    return textResult(payload)
  })

  add('get_scene_statistics', {
    title: '场景统计',
    description: '统计场景节点数、连线数、各类节点数量、台词字数与结构检查结果。',
    inputSchema: { sceneId: z.string().min(1).describe('场景 ID') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ sceneId }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    const byType = {}
    for (const node of nodes) byType[node.type] = (byType[node.type] || 0) + 1
    const dialogues = nodes.filter((node) => node.type === 'DialogueNode')
    const words = dialogues.reduce((total, node) => total + countWords(node?.data?.text), 0)
    let lint = null
    if (sceneLintModule) {
      const issues = sceneLintModule.lintScene({
        id: normalized,
        nodes,
        connections: graphConnections(graph),
      })
      lint = {
        errorCount: issues.filter((issue) => issue.severity === 'error').length,
        warningCount: issues.filter((issue) => issue.severity === 'warning').length,
        issues,
      }
    }
    return textResult({
      sceneId: normalized,
      nodes: nodes.length,
      connections: graphConnections(graph).length,
      byType,
      dialogues: dialogues.length,
      words,
      lint,
    })
  })

  add('lint_scene', {
    title: '检查场景结构',
    description: '运行场景结构检查：起点、标签、悬空连线、不可达节点、输出端口、条件表达式与资产引用。',
    inputSchema: { sceneId: z.string().min(1).describe('场景 ID') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ sceneId }) => {
    const lint = requireFeature(sceneLintModule, '场景检查')
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const [characters, scenes] = await Promise.all([
      callBackend(context, 'GET', '/mcp/characters'),
      listSceneEntries(context),
    ])
    const issues = lint.lintScene({
      id: normalized,
      nodes: graph.nodes || [],
      connections: graphConnections(graph),
    }, {
      characters: (characters?.characters || []).map((character) => character.id),
      sceneIds: scenes.map((scene) => scene.id),
    })
    return textResult({
      sceneId: normalized,
      issues,
      errorCount: issues.filter((issue) => issue.severity === 'error').length,
      warningCount: issues.filter((issue) => issue.severity === 'warning').length,
    })
  })

  add('check_project', {
    title: '检查整个项目',
    description: '对所有场景运行结构检查，并检查变量读写一致性与资源引用（缺失资源、未使用资源）。',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => {
    const lint = requireFeature(sceneLintModule, '项目检查')
    requireProject(context)
    const scenes = await listSceneEntries(context)
    const graphs = []
    const failures = []
    for (const scene of scenes) {
      try {
        const graph = await getGraph(context, scene.id)
        graphs.push({ id: scene.id, nodes: graph.nodes || [], connections: graphConnections(graph) })
      } catch (error) {
        failures.push({ sceneId: scene.id, error: summarizeError(error) })
      }
    }
    const [characters, assets] = await Promise.all([
      callBackend(context, 'GET', '/mcp/characters').catch(() => ({ characters: [] })),
      callBackend(context, 'GET', '/resources').catch(() => null),
    ])
    const result = lint.lintProject({
      scenes: graphs,
      characters: (characters?.characters || []).map((character) => character.id),
    }, { assets })
    const variables = lint.collectVariables(graphs).map((variable) => ({
      name: variable.name,
      persistent: variable.persistent,
      writes: variable.writes.length,
      reads: variable.reads.length,
    }))
    const references = lint.collectAssetReferences(graphs)
    return textResult({
      sceneCount: scenes.length,
      checkedScenes: graphs.length,
      issues: result.issues,
      errorCount: result.errorCount,
      warningCount: result.warningCount,
      variables,
      assetReferences: references.length,
      failures,
    })
  })

  add('decompile_scene', {
    title: '导出场景为剧本脚本',
    description: '把节点图反编译成可读的 .vns 剧本脚本；可选写回 Assets/Scripts。无法表达的结构会返回诊断。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      saveScript: z.boolean().optional().describe('是否写入 Assets/Scripts/<sceneId>.vns，默认 false'),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, async ({ sceneId, saveScript }) => {
    const decompile = requireFeature(vnsDecompileModule, '剧本反编译')
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const result = decompile.decompileSceneGraph(graph)
    let savedPath = null
    if (saveScript) {
      const path = `Assets/Scripts/${normalized}.vns`
      await callBackend(context, 'PUT', '/scripts/content', { path, content: result.source })
      savedPath = path
      context.onResourceListChanged?.()
    }
    return textResult({
      sceneId: normalized,
      source: result.source,
      diagnostics: result.diagnostics,
      stats: result.stats,
      savedPath,
    })
  })

  add('list_plugins', {
    title: '列出已安装插件',
    description: '列出当前编辑器已安装的插件及其启用状态（只读）。',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => textResult(await callBackend(context, 'GET', '/plugins')))

  // ---------------- 节点图写入 ----------------

  add('save_scene_graph', {
    title: '保存节点图',
    description: '完整覆盖保存一个场景节点图。保存后会同步写入 .lor、编辑器图数据和自定义事件脚本。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      createIfMissing: z.boolean().optional().describe('场景不存在时是否自动创建，默认 false'),
      graph: z.object({
        viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number() }).optional(),
        nodes: z.array(z.object({
          id: z.string().min(1),
          type: z.string().min(1),
          position: z.object({ x: z.number(), y: z.number() }).optional(),
          data: z.record(z.string(), z.unknown()).optional(),
        }).passthrough()).min(1),
        edges: z.array(z.object({}).passthrough()).optional(),
        connections: z.array(z.object({}).passthrough()).optional(),
        sceneConfig: z.record(z.string(), z.unknown()).optional(),
      }).passthrough().describe('完整节点图；节点应具有 id、type、position 与 data'),
    },
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ sceneId, graph, createIfMissing }) => {
    const normalized = normalizeSceneId(sceneId)
    const scenes = await listSceneEntries(context)
    if (!scenes.some((scene) => scene.id === normalized)) {
      if (!createIfMissing) {
        return textResult({
          warning: `场景 "${normalized}" 不存在于当前项目中。请先使用 create_scene 创建，或传入 createIfMissing=true。可用场景: ${scenes.map((scene) => scene.id).join(', ') || '(无)'}`,
          saved: false,
        })
      }
      await callBackend(context, 'POST', '/project/scenes', { sceneId: normalized })
      context.onResourceListChanged?.()
    }
    return textResult(await saveGraph(context, normalized, graph))
  })

  add('upsert_node', {
    title: '创建或更新节点',
    description: '在当前场景创建或更新一个节点；保留其他节点和连线。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      node: z.object({
        id: z.string().min(1),
        type: z.string().min(1),
        position: z.object({ x: z.number(), y: z.number() }).optional(),
        data: z.record(z.string(), z.unknown()).optional(),
      }).passthrough().describe('节点数据，通常包含 position 与 data'),
      connectFrom: z.string().optional().describe('前置节点 ID；提供时创建其输出到新节点 execIn 的连线'),
      connectTo: z.string().optional().describe('后继节点 ID；提供时创建新节点 execOut 到该节点 execIn 的连线'),
    },
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ sceneId, node, connectFrom, connectTo }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    const warnings = []
    const nodeIds = new Set(nodes.map((item) => item.id))
    for (const [label, targetId] of [['connectFrom', connectFrom], ['connectTo', connectTo]]) {
      if (targetId && targetId !== node.id && !nodeIds.has(targetId)) {
        warnings.push(`${label} 引用的节点 "${targetId}" 不存在，已跳过连线（可用节点: ${Array.from(nodeIds).join(', ') || '(无)'}）`)
      }
    }
    const normalizedNode = { ...node, position: nextNodePosition(nodes, node.position), data: { ...(node.data || {}) } }
    if (normalizedNode.type === 'EventNode' && ['showCharacter', 'hideCharacter'].includes(normalizedNode.data.subType) && normalizedNode.data.characterName) {
      const character = await resolveCharacter(context, normalizedNode.data.characterName)
      if (character) normalizedNode.data.characterId = character.id
    }
    const existingIndex = nodes.findIndex((item) => item.id === node.id)
    if (existingIndex >= 0) nodes[existingIndex] = { ...nodes[existingIndex], ...normalizedNode }
    else nodes.push(normalizedNode)
    graph.nodes = nodes
    attachNewNode(graph, normalizedNode, {
      connectFrom: connectFrom && nodeIds.has(connectFrom) ? connectFrom : null,
      connectTo: connectTo && nodeIds.has(connectTo) ? connectTo : null,
      warnings,
      adopt: true,
      label: 'connect',
    })
    const saved = await saveGraph(context, normalized, graph)
    const result = { sceneId: normalized, node: findNode(saved, node.id) }
    if (warnings.length > 0) result.warnings = warnings
    return textResult(result)
  })

  add('create_node', {
    title: '创建任意类型节点',
    description: '创建编辑器支持的标准节点（Start/End/Event/Dialogue/Choice/Branch/Logic/Label/Jump/Input/Random/Resource/CustomEvent 等），data 按节点类型字段写入。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      type: z.enum(NODE_TYPES).describe('节点类型'),
      id: z.string().optional().describe('节点 ID；省略时自动生成'),
      data: z.record(z.string(), z.unknown()).optional().describe('节点字段，例如 { text } / { labelName } / { subType }'),
      position: z.object({ x: z.number(), y: z.number() }).optional().describe('可选坐标，自动吸附 40px 网格'),
      connectFrom: z.string().optional().describe('前置节点 ID'),
      connectFromPort: z.string().optional().describe('前置节点输出端口，默认取第一个输出端口'),
      connectTo: z.string().optional().describe('后继节点 ID'),
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ sceneId, type, id, data, position, connectFrom, connectFromPort, connectTo }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    const nodeId = ensureUniqueNodeId(graph, id || defaultNodeId(type))
    const node = newGraphNode({ id: nodeId, type, position, data, nodes })
    nodes.push(node)
    graph.nodes = nodes
    const warnings = []
    attachNewNode(graph, node, {
      connectFrom,
      connectFromPort,
      connectTo,
      warnings,
      adopt: outputPortsFor(node).length === 1,
      label: 'connect',
    })
    const saved = await saveGraph(context, normalized, graph)
    const result = { sceneId: normalized, node: findNode(saved, nodeId) }
    if (warnings.length > 0) result.warnings = warnings
    return textResult(result)
  })

  add('create_event_node', {
    title: '创建事件节点',
    description: '创建背景、BGM、音效、语音、视频、角色、窗口等事件节点。资源路径默认留空；节点按横向布局并吸附 40px 网格。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      id: z.string().optional().describe('新节点 ID；省略时自动生成'),
      subType: z.enum(EVENT_TYPES).describe('事件类型'),
      position: z.object({ x: z.number(), y: z.number() }).optional().describe('可选坐标，将自动吸附到 40px 网格'),
      characterName: z.string().optional().describe('showCharacter/hideCharacter 时用于自动匹配角色库的名称'),
      data: z.record(z.string(), z.unknown()).optional().describe('覆盖事件默认参数；资源字段不提供时保持为空'),
      connectFrom: z.string().optional().describe('前置节点 ID'),
      connectTo: z.string().optional().describe('后继节点 ID'),
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ sceneId, id, subType, position, characterName, data, connectFrom, connectTo }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    const nodeId = ensureUniqueNodeId(graph, id || `${subType}-${randomUUID().slice(0, 6)}`)
    const nodeData = { ...(EVENT_DEFAULTS[subType] || {}), ...(data || {}), subType }
    if (characterName && ['showCharacter', 'hideCharacter'].includes(subType)) {
      const character = await resolveCharacter(context, characterName)
      if (character) {
        nodeData.characterId = character.id
        nodeData.characterName = character.displayId || character.name
      }
    }
    const node = newGraphNode({ id: nodeId, type: 'EventNode', position, data: nodeData, nodes })
    nodes.push(node)
    graph.nodes = nodes
    const warnings = []
    attachNewNode(graph, node, { connectFrom, connectTo, warnings, adopt: true, label: 'connect' })
    const saved = await saveGraph(context, normalized, graph)
    const result = { sceneId: normalized, node: findNode(saved, nodeId), matchedCharacter: nodeData.characterId || null }
    if (warnings.length > 0) result.warnings = warnings
    return textResult(result)
  })

  add('create_dialogue_node', {
    title: '创建台词节点',
    description: '创建 DialogueNode。speakerSlot 为空表示旁白；指定 speakerName 时写入 6 号“外部角色”槽位。支持最多 5 条语音。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      id: z.string().optional().describe('新节点 ID；省略时自动生成'),
      text: z.string().min(1).describe('台词文本'),
      speakerSlot: z.enum(['', '1', '2', '3', '4', '5', '6', 'all']).optional().describe('说话人槽位；省略且无 speakerName 时为旁白'),
      speakerName: z.string().optional().describe('外部角色显示名（写入 6 号槽位的 unmanagedCharacter）'),
      character: z.string().optional().describe('角色 ID 或名称；会解析到角色库并写入 characterId'),
      textKey: z.string().optional().describe('文本本地化 Key'),
      speakerKey: z.string().optional().describe('说话人本地化 Key'),
      voicePaths: z.array(z.string()).max(5).optional().describe('语音资源路径（最多 5 条）'),
      position: z.object({ x: z.number(), y: z.number() }).optional().describe('可选坐标'),
      data: z.record(z.string(), z.unknown()).optional().describe('额外字段，覆盖默认值'),
      connectFrom: z.string().optional().describe('前置节点 ID'),
      connectTo: z.string().optional().describe('后继节点 ID'),
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ sceneId, id, text, speakerSlot, speakerName, character, textKey, speakerKey, voicePaths, position, data, connectFrom, connectTo }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    const nodeId = ensureUniqueNodeId(graph, id || defaultNodeId('DialogueNode'))

    let resolvedCharacter = null
    if (character) resolvedCharacter = await resolveCharacter(context, character)
    const voices = Array.isArray(voicePaths) ? voicePaths.slice(0, 5) : []
    const slot = speakerSlot !== undefined
      ? speakerSlot
      : (speakerName || resolvedCharacter?.displayId || resolvedCharacter?.name ? '6' : '')
    const nodeData = {
      text,
      speakerSlot: slot,
      unmanagedCharacter: speakerName || (slot === '6' ? (resolvedCharacter?.displayId || resolvedCharacter?.name || '') : ''),
      textKey: textKey || '',
      speakerKey: speakerKey || '',
      voiceCount: voices.length || 1,
      ...Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`voice${index + 1}`, voices[index] || ''])),
      ...(resolvedCharacter ? { characterId: resolvedCharacter.id } : {}),
      ...(data || {}),
    }
    const node = newGraphNode({ id: nodeId, type: 'DialogueNode', position, data: nodeData, nodes })
    nodes.push(node)
    graph.nodes = nodes
    const warnings = []
    attachNewNode(graph, node, { connectFrom, connectTo, warnings, adopt: true, label: 'connect' })
    const saved = await saveGraph(context, normalized, graph)
    const result = { sceneId: normalized, node: findNode(saved, nodeId), matchedCharacter: resolvedCharacter?.id || null }
    if (warnings.length > 0) result.warnings = warnings
    return textResult(result)
  })

  add('create_choice_node', {
    title: '创建选择节点',
    description: '创建 ChoiceNode，并可选地为每个选项建立 execOut_i 连线。选项最多 6 个。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      id: z.string().optional().describe('新节点 ID；省略时自动生成'),
      options: z.array(z.object({
        text: z.string().min(1),
        key: z.string().optional(),
        condition: z.string().optional(),
        connectTo: z.string().optional().describe('该选项的目标节点 ID'),
      })).min(1).max(6),
      timeoutSeconds: z.number().min(0).optional().describe('限时秒数，0=不限时'),
      defaultOption: z.number().int().min(1).optional().describe('超时默认选项序号（1 起）'),
      hideUnavailable: z.boolean().optional().describe('条件不满足时隐藏选项'),
      position: z.object({ x: z.number(), y: z.number() }).optional(),
      data: z.record(z.string(), z.unknown()).optional(),
      connectFrom: z.string().optional().describe('前置节点 ID'),
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ sceneId, id, options, timeoutSeconds, defaultOption, hideUnavailable, position, data, connectFrom }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    const nodeId = ensureUniqueNodeId(graph, id || defaultNodeId('ChoiceNode'))
    const nodeData = {
      optionCount: options.length,
      timeoutSeconds: timeoutSeconds ?? 0,
      defaultOption: defaultOption ?? 1,
      hideUnavailable: Boolean(hideUnavailable),
      ...Object.fromEntries(options.flatMap((option, index) => {
        const entries = [[`choiceText_${index + 1}`, option.text]]
        if (option.key) entries.push([`choiceText_${index + 1}Key`, option.key])
        if (option.condition) entries.push([`condition_${index + 1}`, option.condition])
        return entries
      })),
      ...(data || {}),
    }
    const node = newGraphNode({ id: nodeId, type: 'ChoiceNode', position, data: nodeData, nodes })
    nodes.push(node)
    graph.nodes = nodes
    const warnings = []
    attachNewNode(graph, node, { connectFrom, warnings, adopt: false, label: 'connectFrom' })
    options.forEach((option, index) => {
      if (!option.connectTo) return
      connectWithWarning(graph, nodeId, `execOut_${index + 1}`, option.connectTo, 'execIn', warnings, `options[${index}].connectTo`)
    })
    const saved = await saveGraph(context, normalized, graph)
    const result = {
      sceneId: normalized,
      node: findNode(saved, nodeId),
      optionPorts: options.map((_, index) => `execOut_${index + 1}`),
    }
    if (warnings.length > 0) result.warnings = warnings
    return textResult(result)
  })

  add('create_branch_node', {
    title: '创建条件分支节点',
    description: '创建 BranchNode（condition 表达式），可分别连接 execTrue / execFalse。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      id: z.string().optional(),
      condition: z.string().min(1).describe('条件表达式，例如 gold >= 10'),
      connectFrom: z.string().optional(),
      connectTrue: z.string().optional().describe('条件为真时连接的目标节点 ID'),
      connectFalse: z.string().optional().describe('条件为假时连接的目标节点 ID'),
      position: z.object({ x: z.number(), y: z.number() }).optional(),
      data: z.record(z.string(), z.unknown()).optional(),
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ sceneId, id, condition, connectFrom, connectTrue, connectFalse, position, data }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    const nodeId = ensureUniqueNodeId(graph, id || defaultNodeId('BranchNode'))
    const node = newGraphNode({ id: nodeId, type: 'BranchNode', position, data: { condition, ...(data || {}) }, nodes })
    nodes.push(node)
    graph.nodes = nodes
    const warnings = []
    attachNewNode(graph, node, { connectFrom, warnings, adopt: false, label: 'connectFrom' })
    if (connectTrue) connectWithWarning(graph, nodeId, 'execTrue', connectTrue, 'execIn', warnings, 'connectTrue')
    if (connectFalse) connectWithWarning(graph, nodeId, 'execFalse', connectFalse, 'execIn', warnings, 'connectFalse')
    const saved = await saveGraph(context, normalized, graph)
    const result = { sceneId: normalized, node: findNode(saved, nodeId) }
    if (warnings.length > 0) result.warnings = warnings
    return textResult(result)
  })

  add('create_logic_node', {
    title: '创建逻辑节点',
    description: '创建 LogicNode：setVariable / setPersistent / conditional / delay。conditional 使用 execTrue/execFalse，其余使用 execOut。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      id: z.string().optional(),
      subType: z.enum(LOGIC_SUBTYPES),
      varName: z.string().optional().describe('变量名（setVariable/setPersistent）'),
      value: z.string().optional().describe('变量值（setVariable/setPersistent）'),
      operation: z.enum(LOGIC_OPERATIONS).optional(),
      variable: z.string().optional().describe('条件变量名（conditional）'),
      operator: z.enum(LOGIC_OPERATORS).optional(),
      compareValue: z.string().optional(),
      duration: z.number().min(0).optional().describe('等待秒数（delay）'),
      connectFrom: z.string().optional(),
      connectTo: z.string().optional().describe('单输出节点的后继（setVariable/delay 等）'),
      connectTrue: z.string().optional().describe('条件为真时的后继'),
      connectFalse: z.string().optional().describe('条件为假时的后继'),
      position: z.object({ x: z.number(), y: z.number() }).optional(),
      data: z.record(z.string(), z.unknown()).optional(),
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ sceneId, id, subType, varName, value, operation, variable, operator, compareValue, duration, connectFrom, connectTo, connectTrue, connectFalse, position, data }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    const nodeId = ensureUniqueNodeId(graph, id || defaultNodeId('LogicNode'))
    const nodeData = { subType }
    if (subType === 'setVariable' || subType === 'setPersistent') {
      Object.assign(nodeData, { varName: varName || '', value: value || '', operation: operation || 'set' })
    } else if (subType === 'conditional') {
      Object.assign(nodeData, { variable: variable || '', operator: operator || '==', compareValue: compareValue || '' })
    } else if (subType === 'delay') {
      Object.assign(nodeData, { duration: duration ?? 1 })
    }
    Object.assign(nodeData, data || {})
    const node = newGraphNode({ id: nodeId, type: 'LogicNode', position, data: nodeData, nodes })
    nodes.push(node)
    graph.nodes = nodes
    const warnings = []
    attachNewNode(graph, node, {
      connectFrom,
      connectTo,
      warnings,
      adopt: subType !== 'conditional',
      label: 'connect',
    })
    if (connectTrue) connectWithWarning(graph, nodeId, 'execTrue', connectTrue, 'execIn', warnings, 'connectTrue')
    if (connectFalse) connectWithWarning(graph, nodeId, 'execFalse', connectFalse, 'execIn', warnings, 'connectFalse')
    const saved = await saveGraph(context, normalized, graph)
    const result = { sceneId: normalized, node: findNode(saved, nodeId) }
    if (warnings.length > 0) result.warnings = warnings
    return textResult(result)
  })

  add('create_character_control_node', {
    title: '创建角色控制节点',
    description: '创建 CharacterControlNode，按槽位控制角色出场/退场/移动/表情。角色名会自动匹配角色库 ID。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      id: z.string().optional(),
      controls: z.array(z.object({
        slot: z.enum(['1', '2', '3', '4', '5', '6']).optional(),
        action: z.enum(['show', 'hide', 'move', 'none']).optional(),
        character: z.string().optional().describe('角色 ID 或名称'),
        unmanagedCharacter: z.string().optional(),
        sprite: z.string().optional(),
        sfx: z.string().optional(),
        expression: z.string().optional(),
        fromPosition: z.string().optional(),
        toPosition: z.string().optional(),
        position: z.enum(['left', 'center', 'right']).optional(),
        animation: z.string().optional(),
        easing: z.string().optional(),
        duration: z.number().optional(),
      }).passthrough()).min(1).max(6),
      position: z.object({ x: z.number(), y: z.number() }).optional(),
      connectFrom: z.string().optional(),
      connectTo: z.string().optional(),
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ sceneId, id, controls, position, connectFrom, connectTo }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    const nodeId = ensureUniqueNodeId(graph, id || defaultNodeId('CharacterControlNode'))
    const normalizedControls = []
    for (let index = 0; index < controls.length; index += 1) {
      const control = controls[index] || {}
      const slot = String(control.slot || index + 1)
      let character = String(control.character || '').trim()
      if (character) {
        const matched = await resolveCharacter(context, character)
        if (matched) character = matched.id
      }
      const action = String(control.action || 'none')
      normalizedControls.push({
        slot,
        mode: action,
        action,
        character: slot === '6'
          ? String(control.unmanagedCharacter || control.character || '').trim()
          : character,
        unmanagedCharacter: String(control.unmanagedCharacter || '').trim(),
        sprite: slot === '6' ? '' : String(control.sprite || '').trim(),
        sfx: String(control.sfx || '').trim(),
        expression: String(control.expression || 'default').trim() || 'default',
        fromPosition: String(control.fromPosition || '').trim(),
        toPosition: String(control.toPosition || 'none').trim() || 'none',
        position: String(control.position || 'center').trim() || 'center',
        animation: String(control.animation || 'fade').trim() || 'fade',
        easing: String(control.easing || 'easeOutCubic').trim() || 'easeOutCubic',
        duration: Number(control.duration ?? 0.3),
      })
    }
    const nodeData = {
      characterControls: normalizedControls,
      characterControlsJson: JSON.stringify(normalizedControls),
    }
    const node = newGraphNode({ id: nodeId, type: 'CharacterControlNode', position, data: nodeData, nodes })
    nodes.push(node)
    graph.nodes = nodes
    const warnings = []
    attachNewNode(graph, node, { connectFrom, connectTo, warnings, adopt: true, label: 'connect' })
    const saved = await saveGraph(context, normalized, graph)
    const result = { sceneId: normalized, node: findNode(saved, nodeId) }
    if (warnings.length > 0) result.warnings = warnings
    return textResult(result)
  })

  add('connect_nodes', {
    title: '连接节点',
    description: '在两个节点之间创建执行连线。端口名支持 execOut/execTrue/execFalse/execOut_1 以及 out/true/false/1 等别名。',
    inputSchema: {
      sceneId: z.string().min(1),
      fromNodeId: z.string().min(1),
      toNodeId: z.string().min(1),
      fromPort: z.string().optional().describe('源端口，默认取该节点第一个输出端口'),
      toPort: z.string().optional().describe('目标端口，默认为 execIn'),
      replace: z.boolean().optional().describe('源端口已有连线时是否改接，默认 false'),
    },
    annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ sceneId, fromNodeId, toNodeId, fromPort, toPort, replace }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const result = addConnection(graph, fromNodeId, fromPort, toNodeId, toPort, { replace: Boolean(replace) })
    if (!result.created) throw new Error(result.reason || '连线未创建')
    await saveGraph(context, normalized, graph)
    return textResult({ sceneId: normalized, connection: result.connection })
  })

  add('disconnect_nodes', {
    title: '断开连线',
    description: '删除匹配的连线。至少提供一个过滤条件；只提供 fromNodeId 时删除该节点所有输出连线。',
    inputSchema: {
      sceneId: z.string().min(1),
      fromNodeId: z.string().optional(),
      fromPort: z.string().optional(),
      toNodeId: z.string().optional(),
      toPort: z.string().optional(),
    },
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ sceneId, fromNodeId, fromPort, toNodeId, toPort }) => {
    if (!fromNodeId && !toNodeId && !fromPort && !toPort) {
      throw new Error('至少提供 fromNodeId / fromPort / toNodeId / toPort 之一')
    }
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const removed = removeConnections(graph, { fromNodeId, fromPort, toNodeId, toPort })
    if (removed > 0) await saveGraph(context, normalized, graph)
    return textResult({ sceneId: normalized, removed })
  })

  add('delete_node', {
    title: '删除节点',
    description: '删除一个节点，并删除所有连接到该节点的连线。',
    inputSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      nodeId: z.string().min(1).describe('要删除的节点 ID'),
    },
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ sceneId, nodeId }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodeCountBefore = (graph.nodes || []).length
    graph.nodes = (graph.nodes || []).filter((node) => node.id !== nodeId)
    if (graph.nodes.length === nodeCountBefore) {
      return textResult({ warning: `节点 "${nodeId}" 不存在于场景 "${normalized}" 中`, sceneId: normalized, nodeId, deleted: false })
    }
    removeConnections(graph, { fromNodeId: nodeId })
    removeConnections(graph, { toNodeId: nodeId })
    await saveGraph(context, normalized, graph)
    return textResult({ sceneId: normalized, nodeId, deleted: true })
  })

  add('apply_scene_patch', {
    title: '批量修改场景',
    description: '在一次保存中顺序执行多条图编辑（add_node/update_node/delete_node/connect/disconnect），要么全部成功保存，要么完全不落盘。',
    inputSchema: {
      sceneId: z.string().min(1),
      operations: z.array(z.object({
        op: z.enum(['add_node', 'update_node', 'delete_node', 'connect', 'disconnect']),
      }).passthrough()).min(1).max(200),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ sceneId, operations }) => {
    const normalized = await requireScene(context, sceneId)
    const graph = await getGraph(context, normalized)
    const nodes = graph.nodes || []
    graph.nodes = nodes
    const warnings = []
    let applied = 0

    for (let index = 0; index < operations.length; index += 1) {
      const operation = operations[index] || {}
      try {
        switch (operation.op) {
          case 'add_node': {
            const nodeType = String(operation.type || operation.node?.type || '').trim()
            if (!NODE_TYPES.includes(nodeType)) throw new Error(`不支持的节点类型: ${nodeType || '(空)'}`)
            const nodeId = ensureUniqueNodeId(graph, operation.id || operation.node?.id || defaultNodeId(nodeType))
            const node = newGraphNode({
              id: nodeId,
              type: nodeType,
              position: operation.position || operation.node?.position,
              data: operation.data || operation.node?.data,
              nodes,
            })
            nodes.push(node)
            attachNewNode(graph, node, {
              connectFrom: operation.connectFrom,
              connectFromPort: operation.connectFromPort,
              connectTo: operation.connectTo,
              warnings,
              adopt: outputPortsFor(node).length === 1,
              label: `operations[${index}]`,
            })
            break
          }
          case 'update_node': {
            const node = requireNode(graph, operation.nodeId)
            if (operation.type) {
              if (!NODE_TYPES.includes(String(operation.type))) throw new Error(`不支持的节点类型: ${operation.type}`)
              node.type = String(operation.type)
            }
            if (operation.position) node.position = nextNodePosition([], operation.position)
            if (operation.data) node.data = { ...(node.data || {}), ...operation.data }
            break
          }
          case 'delete_node': {
            const nodeId = String(operation.nodeId || '')
            if (!findNode(graph, nodeId)) throw new Error(`节点 "${nodeId}" 不存在`)
            graph.nodes = nodes.filter((node) => node.id !== nodeId)
            removeConnections(graph, { fromNodeId: nodeId })
            removeConnections(graph, { toNodeId: nodeId })
            nodes.splice(0, nodes.length, ...graph.nodes)
            break
          }
          case 'connect': {
            const result = addConnection(graph, operation.fromNodeId, operation.fromPort, operation.toNodeId, operation.toPort, { replace: Boolean(operation.replace) })
            if (!result.created) throw new Error(result.reason || '连线未创建')
            break
          }
          case 'disconnect': {
            if (!operation.fromNodeId && !operation.toNodeId) throw new Error('disconnect 需要 fromNodeId 或 toNodeId')
            removeConnections(graph, operation)
            break
          }
          default:
            throw new Error(`未知操作: ${operation.op}`)
        }
        applied += 1
      } catch (error) {
        throw new Error(`operations[${index}] (${operation.op}) 失败: ${summarizeError(error)}`)
      }
    }

    const saved = await saveGraph(context, normalized, graph)
    const result = {
      sceneId: normalized,
      applied,
      nodes: (saved.nodes || []).length,
      connections: graphConnections(saved).length,
    }
    if (warnings.length > 0) result.warnings = warnings
    return textResult(result)
  })

  // ---------------- 资源 / 脚本 ----------------

  add('list_assets', {
    title: '列出项目资源',
    description: '扫描 Assets 下的背景、立绘、BGM、音效、语音资源，可按分类与关键词过滤。',
    inputSchema: {
      category: z.enum(['backgrounds', 'sprites', 'bgm', 'sfx', 'voice']).optional(),
      query: z.string().optional().describe('按路径子串过滤'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ category, query }) => {
    requireProject(context)
    const assets = await callBackend(context, 'GET', '/resources')
    const filter = (list) => {
      const items = Array.isArray(list) ? list : []
      return query ? items.filter((item) => String(item).toLowerCase().includes(String(query).toLowerCase())) : items
    }
    if (category) {
      return textResult({ category, count: filter(assets?.[category]).length, items: filter(assets?.[category]) })
    }
    const result = {}
    for (const key of ['backgrounds', 'sprites', 'bgm', 'sfx', 'voice']) {
      const items = filter(assets?.[key])
      result[key] = { count: items.length, items }
    }
    return textResult(result)
  })

  add('list_scripts', {
    title: '列出剧本脚本',
    description: '列出 Assets/Scripts 下的 .vns 剧本脚本文件。',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => {
    requireProject(context)
    return textResult(await callBackend(context, 'GET', '/scripts'))
  })

  add('read_script', {
    title: '读取剧本脚本',
    description: '读取 Assets/Scripts 下的 .vns 脚本内容。path 可为 Assets/Scripts/x.vns 或 x.vns。',
    inputSchema: { path: z.string().min(1).describe('脚本路径') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ path }) => {
    requireProject(context)
    return textResult(await callBackend(context, 'GET', '/scripts/content', undefined, { path }))
  })

  add('save_script', {
    title: '保存剧本脚本',
    description: '写入 Assets/Scripts 下的 .vns 脚本。不会自动编译成场景，配合 compile_vns 使用。',
    inputSchema: {
      path: z.string().min(1).describe('脚本路径，例如 Assets/Scripts/chapter1.vns'),
      content: z.string().describe('脚本文本'),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ path, content }) => {
    requireProject(context)
    const result = await callBackend(context, 'PUT', '/scripts/content', { path, content })
    context.onResourceListChanged?.()
    return textResult({ ...result, path: result.relative || result.path || path })
  })

  add('compile_vns', {
    title: '编译剧本脚本',
    description: '把 .vns 剧本源码编译为节点图并保存为场景；可选择同时写回 Assets/Scripts。编译错误会阻止保存并返回诊断。',
    inputSchema: {
      sceneId: z.string().min(1).describe('目标场景 ID'),
      source: z.string().min(1).describe('.vns 剧本源码，默认使用英文关键字，中文关键字需在第一条非空行声明 #lang zh-CN'),
      sceneName: z.string().optional(),
      createIfMissing: z.boolean().optional().describe('场景不存在时自动创建，默认 true'),
      overwrite: z.boolean().optional().describe('场景已存在时是否覆盖，默认 false'),
      saveScript: z.boolean().optional().describe('是否写回 Assets/Scripts/<sceneId>.vns，默认 true'),
      dryRun: z.boolean().optional().describe('只编译不保存'),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ sceneId, source, sceneName, createIfMissing, overwrite, saveScript, dryRun }) => {
    const compiler = requireFeature(vnsCompileModule, '剧本编译')
    const normalized = normalizeSceneId(sceneId)
    const compiled = compiler.compileVns(source, { sceneId: normalized, sceneName: sceneName || normalized })
    const errorCount = compiled.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length
    const payload = {
      sceneId: normalized,
      saved: false,
      stats: compiled.stats,
      diagnostics: compiled.diagnostics,
      errorCount,
    }
    if (errorCount > 0) return textResult(payload)
    if (dryRun) return textResult({ ...payload, dryRun: true })

    const scenes = await listSceneEntries(context)
    const exists = scenes.some((scene) => scene.id === normalized)
    if (exists && !overwrite) {
      return textResult({ ...payload, warning: `场景 "${normalized}" 已存在；如需覆盖请设置 overwrite=true` })
    }
    if (!exists) {
      if (createIfMissing === false) throw new Error(`场景 "${normalized}" 不存在，且 createIfMissing=false`)
      await callBackend(context, 'POST', '/project/scenes', { sceneId: normalized })
      context.onResourceListChanged?.()
    }
    const saved = await saveGraph(context, normalized, compiled.graph)
    payload.saved = true
    payload.nodes = (saved.nodes || []).length
    payload.connections = graphConnections(saved).length
    if (saveScript !== false) {
      payload.scriptPath = `Assets/Scripts/${normalized}.vns`
      await callBackend(context, 'PUT', '/scripts/content', { path: payload.scriptPath, content: source })
    }
    return textResult(payload)
  })

  return names
}

function countWords(text) {
  const value = String(text || '')
  const cjk = (value.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length
  const latin = (value.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9']+/g) || []).length
  return cjk + latin
}

// ---------------------------------------------------------------------------
// 供资源 / 提示层复用
// ---------------------------------------------------------------------------

module.exports = {
  GRID_SIZE,
  NODE_TYPES,
  EVENT_TYPES,
  EVENT_DEFAULTS,
  LOGIC_SUBTYPES,
  registerVisunoviaTools,
  textResult,
  errorResult,
  callBackend,
  requireProject,
  normalizeSceneId,
  listSceneEntries,
  requireScene,
  getGraph,
  saveGraph,
  graphConnections,
  findNode,
  resolveCharacter,
  buildCharacterMap,
  countWords,
}
