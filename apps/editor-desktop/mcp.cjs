'use strict'

/**
 * Visunovia 编辑器 MCP 服务端（Streamable HTTP）。
 *
 * 支持的完整链路：
 *   POST  initialize                -> 创建会话并返回 Mcp-Session-Id
 *   POST  notifications/initialized -> 202
 *   POST  tools/list, tools/call, resources/*, prompts/*, logging/setLevel, ping
 *   GET   /mcp                      -> 独立 SSE 流（接收 resources/updated 等通知）
 *   DELETE /mcp                     -> 终止会话
 *
 * 同时兼容不带 Mcp-Session-Id 的旧客户端（例如仓库里的回归测试与简单 curl 调用）：
 * 这类请求会走无状态传输，不会污染会话表。
 */

const { randomUUID } = require('node:crypto')
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js')
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js')
const {
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
} = require('@modelcontextprotocol/sdk/types.js')

const { registerVisunoviaTools } = require('./mcp-tools.cjs')
const { registerVisunoviaResources, registerVisunoviaPrompts } = require('./mcp-resources.cjs')

const SERVER_INFO = { name: 'visunovia-editor', version: '2.0.0' }
const MAX_LOG_ENTRIES = 300
const MAX_SESSIONS = 32
const MAX_MCP_BATCH = 16
const MAX_TOOL_INPUT_ELEMENTS = 10_000
const SESSION_IDLE_MS = 30 * 60 * 1000

const INSTRUCTIONS = [
  'Visunovia 是视觉小说编辑器。MCP 暴露了工程、场景节点图、角色、资源与 .vns 剧本的读写能力。',
  '常用工作流：',
  '1) get_project_info / list_scenes 了解工程；2) get_scene_graph 读取结构；',
  '3) 写剧情优先用 compile_vns（一次编译整段 .vns），小改用 create_dialogue_node / create_choice_node / connect_nodes；',
  '4) 修改后调用 lint_scene 或 check_project；5) 需要读资源时用 list_assets / match_character。',
  '所有写入都会同步到编辑器 UI。危险操作（delete_scene、save_scene_graph）会覆盖现有内容，请先读取再写入。',
].join('\n')

/** @type {Map<string, Session>} */
const sessions = new Map()
const liveSessions = new Set()

// ---------------------------------------------------------------------------
// 日志与运行时状态
// ---------------------------------------------------------------------------

function appendLog(state, level, message) {
  if (!state) return
  const normalizedLevel = level === 'warn' ? 'warning' : String(level || 'info')
  const entry = { timestamp: new Date().toISOString(), level: normalizedLevel, message: String(message) }
  const logs = Array.isArray(state.mcpLogs) ? state.mcpLogs : []
  logs.unshift(entry)
  if (logs.length > MAX_LOG_ENTRIES) logs.length = MAX_LOG_ENTRIES
  state.mcpLogs = logs
}

function mapLogLevel(level) {
  switch (level) {
    case 'warn': return 'warning'
    case 'debug': return 'debug'
    case 'error': return 'error'
    default: return 'info'
  }
}

function updateRuntime(state, patch = {}) {
  if (!state) return
  state.mcpRuntime = {
    ...(state.mcpRuntime || {}),
    sessions: [...sessions.values()].filter((session) => session.state === state).length,
    ...patch,
  }
}

function getRuntimeSummary(state) {
  const runtime = state?.mcpRuntime
  if (!runtime) return null
  return {
    serverInfo: runtime.serverInfo,
    protocolVersions: runtime.protocolVersions,
    latestProtocolVersion: runtime.latestProtocolVersion,
    capabilities: runtime.capabilities,
    counts: runtime.counts,
    tools: runtime.tools,
    resources: runtime.resources,
    prompts: runtime.prompts,
    sessions: runtime.sessions,
    requests: runtime.requests,
    lastRequestAt: runtime.lastRequestAt,
    startedAt: runtime.startedAt,
    endpoint: runtime.endpoint,
  }
}

// ---------------------------------------------------------------------------
// 上下文 / 服务构建
// ---------------------------------------------------------------------------

function createToolContext({ app, state, session, onSceneGraphSaved, onResourceListChanged }) {
  return {
    app,
    state,
    session,
    log(level, message) {
      appendLog(state, level, message)
      if (session?.initialized && (level === 'error' || level === 'warn' || level === 'warning')) {
        session.server.sendLoggingMessage({
          level: mapLogLevel(level),
          logger: 'visunovia',
          data: message,
        }).catch(() => {})
      }
    },
    getRuntimeSummary: () => getRuntimeSummary(state),
    onSceneGraphSaved(sceneId) {
      try {
        onSceneGraphSaved?.(sceneId)
      } catch (error) {
        appendLog(state, 'warn', `onSceneGraphSaved 回调失败: ${error?.message || error}`)
      }
      notifySceneGraphChanged(state, sceneId)
    },
    onResourceListChanged() {
      try {
        onResourceListChanged?.()
      } catch { /* ignore */ }
      notifySceneListChanged(state)
    },
    onProjectChanged() {
      notifyProjectChanged(state)
    },
  }
}

function buildServer(context) {
  const server = new McpServer(SERVER_INFO, {
    maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
    capabilities: {
      logging: {},
      resources: { subscribe: true },
    },
    instructions: INSTRUCTIONS,
    onerror: (error) => {
      context.log?.('error', `MCP 协议错误: ${error instanceof Error ? error.message : String(error)}`)
    },
  })

  const tools = registerVisunoviaTools(server, context)
  const resources = registerVisunoviaResources(server, context)
  const prompts = registerVisunoviaPrompts(server, context)

  // SDK 没有实现 resources/subscribe，需要在会话层自行维护订阅集合。
  server.server.setRequestHandler(SubscribeRequestSchema, async (request) => {
    const uri = String(request.params.uri || '')
    if (!uri) throw new Error('resources/subscribe 缺少 uri')
    context.session?.subscriptions.add(uri)
    context.log?.('debug', `resources/subscribe ${uri}`)
    return {}
  })
  server.server.setRequestHandler(UnsubscribeRequestSchema, async (request) => {
    const uri = String(request.params.uri || '')
    context.session?.subscriptions.delete(uri)
    context.log?.('debug', `resources/unsubscribe ${uri}`)
    return {}
  })

  return { server, catalog: { tools, resources, prompts } }
}

// ---------------------------------------------------------------------------
// 会话管理
// ---------------------------------------------------------------------------

function cleanupSession(session) {
  if (!session) return
  session.subscriptions.clear()
  session.initialized = false
  session.streaming = false
}

async function closeSession(session) {
  if (!session || session.closed) return
  session.closed = true
  if (session.id) sessions.delete(session.id)
  cleanupSession(session)
  try {
    await session.server.close()
  } catch { /* 已断开 */ }
  liveSessions.delete(session)
  updateRuntime(session.state)
}

async function createSession(context, { stateful }) {
  if (context.state.settings.McpEnabled !== true || liveSessions.size >= MAX_SESSIONS) return null
  const session = {
    id: null,
    state: context.state,
    stateful: Boolean(stateful),
    subscriptions: new Set(),
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    initialized: false,
    streaming: false,
    closed: false,
    clientInfo: null,
    protocolVersion: null,
    server: null,
    transport: null,
    catalog: null,
  }

  const sessionContext = createToolContext({
    app: context.app,
    state: context.state,
    session,
    onSceneGraphSaved: context.onSceneGraphSaved,
    onResourceListChanged: context.onResourceListChanged,
  })
  const { server, catalog } = buildServer(sessionContext)
  session.server = server
  session.catalog = catalog

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: stateful ? () => randomUUID() : undefined,
    onsessioninitialized: (sessionId) => {
      if (session.closed || session.state.settings.McpEnabled !== true) return
      session.id = sessionId
      sessions.set(sessionId, session)
      updateRuntime(context.state)
      appendLog(context.state, 'info', `会话已建立 ${shortSessionId(sessionId)}`)
    },
    onsessionclosed: (sessionId) => {
      if (sessionId) sessions.delete(sessionId)
      appendLog(context.state, 'info', `会话已关闭 ${shortSessionId(sessionId)}`)
      cleanupSession(session)
      updateRuntime(context.state)
    },
    retryInterval: 2000,
  })
  session.transport = transport
  liveSessions.add(session)
  try {
    await server.connect(transport)
    return session.closed ? null : session
  } catch (error) {
    await closeSession(session)
    throw error
  }
}

async function getStatelessSession(context) {
  // 无状态传输不能复用：SDK 会在首个请求后把传输视为已初始化，
  // 第二个无会话请求会直接 500。因此旧客户端请求按「每请求一个传输」处理。
  return createSession(context, { stateful: false })
}

function shortSessionId(sessionId) {
  const value = String(sessionId || '')
  return value ? `${value.slice(0, 8)}…` : '(无)'
}

function sweepSessions(state) {
  const now = Date.now()
  const idle = []
  for (const session of sessions.values()) {
    if (session.state !== state || session.streaming) continue
    if (now - session.lastUsedAt > SESSION_IDLE_MS) idle.push(session)
  }
  for (const session of idle) {
    appendLog(state, 'info', `回收空闲会话 ${shortSessionId(session.id)}`)
    void closeSession(session)
  }
}

async function closeMcpSessions(state) {
  const matching = [...liveSessions].filter((session) => !state || session.state === state)
  await Promise.all(matching.map(closeSession))
}

// ---------------------------------------------------------------------------
// 资源通知
// ---------------------------------------------------------------------------

function sceneResourceUris(sceneId) {
  const encoded = encodeURIComponent(String(sceneId || ''))
  return [
    `visunovia://scenes/${encoded}/graph`,
    `visunovia://scenes/${encoded}/script`,
    `visunovia://scenes/${encoded}/vns`,
  ]
}

function broadcastResourceUpdated(state, uris) {
  const list = Array.isArray(uris) ? uris : [uris]
  for (const session of sessions.values()) {
    if (session.state !== state || !session.initialized || session.closed) continue
    for (const uri of list) {
      if (!session.subscriptions.has(uri)) continue
      // McpServer 只代理了 sendToolListChanged 等少数方法，资源通知要用底层 Server。
      session.server.server.sendResourceUpdated({ uri }).catch(() => {})
    }
  }
}

function broadcastResourceListChanged(state) {
  for (const session of sessions.values()) {
    if (session.state !== state || !session.initialized || session.closed) continue
    session.server.server.sendResourceListChanged().catch(() => {})
  }
}

function notifySceneGraphChanged(state, sceneId) {
  if (!sceneId) return
  broadcastResourceUpdated(state, sceneResourceUris(sceneId))
}

function notifySceneListChanged(state) {
  broadcastResourceListChanged(state)
  broadcastResourceUpdated(state, ['visunovia://project', 'visunovia://project/scenes'])
}

function notifyProjectChanged(state) {
  broadcastResourceListChanged(state)
  broadcastResourceUpdated(state, [
    'visunovia://project',
    'visunovia://project/scenes',
    'visunovia://project/characters',
    'visunovia://project/assets',
    'visunovia://project/theme',
    'visunovia://project/scripts',
  ])
}

// ---------------------------------------------------------------------------
// HTTP 处理
// ---------------------------------------------------------------------------

function applyCors(response, corsHeaders) {
  for (const [key, value] of Object.entries(corsHeaders || {})) response.setHeader(key, value)
  const exposed = new Set(['Mcp-Session-Id', 'MCP-Protocol-Version'])
  response.setHeader('Access-Control-Expose-Headers', Array.from(exposed).join(', '))
}

function sendJsonRpcError(response, status, code, message, id = null) {
  if (response.headersSent) {
    response.end()
    return
  }
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }))
}

function headerValue(request, name) {
  const value = request.headers?.[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

function describeBody(body) {
  if (!body || typeof body !== 'object') return '(空请求体)'
  if (Array.isArray(body)) {
    const methods = body.map((message) => message?.method || (message?.result !== undefined ? 'response' : 'unknown'))
    return `batch(${body.length}): ${methods.join(', ')}`
  }
  return body.method || (body.result !== undefined ? 'response' : 'unknown')
}

function isInitialize(body) {
  const messages = Array.isArray(body) ? body : [body]
  return messages.some((message) => message && typeof message === 'object' && message.method === 'initialize')
}

async function dispatch(request, response, session, body) {
  session.lastUsedAt = Date.now()
  if (request.method === 'GET') {
    if (session.streaming) {
      sendJsonRpcError(response, 409, -32000, '此会话已有活动的 SSE 流。')
      return
    }
    session.streaming = true
    const expiry = setTimeout(() => response.end(), SESSION_IDLE_MS)
    expiry.unref()
    response.once('close', () => {
      clearTimeout(expiry)
      session.streaming = false
      session.lastUsedAt = Date.now()
      updateRuntime(session.state)
    })
  }
  await session.transport.handleRequest(request, response, body)
  session.lastUsedAt = Date.now()
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {{app?: object, state: object, onSceneGraphSaved?: Function, onResourceListChanged?: Function,
 *          corsHeaders?: Record<string,string>, authenticated?: boolean, body?: any, parseError?: Error}} options
 */
async function handleMcpRequest(request, response, options = {}) {
  const { state, corsHeaders, body, parseError } = options
  const method = String(request.method || 'GET').toUpperCase()
  response.on('error', () => { /* 客户端提前断开 */ })
  applyCors(response, corsHeaders)

  if (state?.settings?.McpEnabled !== true) {
    sendJsonRpcError(response, 403, -32003, 'MCP 服务已在编辑器中禁用。请在 偏好设置 > MCP 中启用后重试。')
    return
  }

  if (method === 'OPTIONS') {
    response.statusCode = 204
    response.end()
    return
  }
  if (options.authenticated !== true) {
    response.setHeader('WWW-Authenticate', 'Bearer realm="Visunovia MCP"')
    sendJsonRpcError(response, 401, -32004, '需要有效的 MCP 访问令牌。')
    return
  }
  if (!['GET', 'POST', 'DELETE'].includes(method)) {
    response.setHeader('Allow', 'GET, POST, DELETE, OPTIONS')
    sendJsonRpcError(response, 405, -32000, `不支持的 HTTP 方法: ${method}`)
    return
  }

  sweepSessions(state)
  updateRuntime(state, {
    requests: (state?.mcpRuntime?.requests || 0) + 1,
    lastRequestAt: new Date().toISOString(),
  })

  const baseContext = {
    app: options.app,
    state,
    onSceneGraphSaved: options.onSceneGraphSaved,
    onResourceListChanged: options.onResourceListChanged,
  }
  const sessionId = headerValue(request, 'mcp-session-id')

  try {
    if (method === 'POST') {
      if (parseError) {
        appendLog(state, 'warn', `JSON 解析失败: ${parseError.message}`)
        sendJsonRpcError(response, 400, -32700, `请求体不是合法 JSON: ${parseError.message}`)
        return
      }
      if (body === undefined || body === null) {
        sendJsonRpcError(response, 400, -32600, '请求体不能为空')
        return
      }
      if (Array.isArray(body) && body.length > MAX_MCP_BATCH) {
        sendJsonRpcError(response, 400, -32600, 'JSON-RPC 批处理数量超过上限。')
        return
      }

      appendLog(state, 'info', `${method} ${describeBody(body)}${sessionId ? ` [${shortSessionId(sessionId)}]` : ''}`)

      if (sessionId) {
        const session = sessions.get(sessionId)
        if (session?.state !== state) {
          sendJsonRpcError(response, 404, -32001, `会话不存在或已过期: ${shortSessionId(sessionId)}。请重新 initialize。`)
          return
        }
        await dispatch(request, response, session, body)
        session.clientInfo = session.server.server.getClientVersion?.() || session.clientInfo
        if (!Array.isArray(body) && body.method === 'initialize') session.protocolVersion = body.params?.protocolVersion || null
        if (!Array.isArray(body) && body.method === 'notifications/initialized') session.initialized = true
        return
      }

      if (isInitialize(body)) {
        const session = await createSession(baseContext, { stateful: true })
        if (!session) {
          sendJsonRpcError(response, 503, -32002, 'MCP 会话数达到上限或服务已禁用。')
          return
        }
        try {
          await dispatch(request, response, session, body)
          if (!Array.isArray(body) && body.method === 'initialize') {
            session.protocolVersion = body.params?.protocolVersion || null
            session.clientInfo = session.server.server.getClientVersion?.() || null
          }
        } finally {
          if (!session.id) await closeSession(session)
        }
        return
      }

      // 兼容旧客户端：没有会话头且不是 initialize，走一次性无状态传输。
      const session = await getStatelessSession(baseContext)
      if (!session) {
        sendJsonRpcError(response, 503, -32002, 'MCP 会话数达到上限或服务已禁用。')
        return
      }
      try {
        await dispatch(request, response, session, body)
      } finally {
        await closeSession(session)
      }
      return
    }

    if (!sessionId) {
      sendJsonRpcError(response, 400, -32001, `${method} /mcp 需要 Mcp-Session-Id 请求头。请先调用 initialize。`)
      return
    }
    const session = sessions.get(sessionId)
    if (session?.state !== state) {
      sendJsonRpcError(response, 404, -32001, `会话不存在或已过期: ${shortSessionId(sessionId)}。请重新 initialize。`)
      return
    }

    appendLog(state, method === 'GET' ? 'debug' : 'info', `${method} /mcp [${shortSessionId(sessionId)}]`)
    if (method === 'DELETE') session.initialized = false
    await dispatch(request, response, session, undefined)
    if (method === 'DELETE') {
      sessions.delete(sessionId)
      cleanupSession(session)
      await closeSession(session)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    appendLog(state, 'error', `${method} /mcp 处理失败: ${message}`)
    if (!response.headersSent) {
      sendJsonRpcError(response, 500, -32603, `MCP 请求处理失败: ${message}`)
    } else {
      response.end()
    }
  }
}

// ---------------------------------------------------------------------------
// 初始化 / 状态
// ---------------------------------------------------------------------------

function primeMcpRuntime({ app, state, onSceneGraphSaved, onResourceListChanged }) {
  const context = createToolContext({ app, state, session: null, onSceneGraphSaved, onResourceListChanged })
  const { server, catalog } = buildServer(context)
  state.mcpRuntime = {
    serverInfo: SERVER_INFO,
    protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
    latestProtocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {
      tools: true,
      resources: true,
      resourceSubscriptions: true,
      prompts: true,
      logging: true,
      completions: true,
    },
    counts: {
      tools: catalog.tools.length,
      resources: catalog.resources.length,
      prompts: catalog.prompts.length,
    },
    tools: catalog.tools,
    resources: catalog.resources,
    prompts: catalog.prompts,
    sessions: 0,
    requests: 0,
    lastRequestAt: null,
    startedAt: new Date().toISOString(),
  }
  void server.close().catch(() => {})
  return state.mcpRuntime
}

module.exports = {
  handleMcpRequest,
  primeMcpRuntime,
  closeMcpSessions,
  notifySceneGraphChanged,
  notifySceneListChanged,
  notifyProjectChanged,
  getRuntimeSummary,
  SERVER_INFO,
  INSTRUCTIONS,
}
