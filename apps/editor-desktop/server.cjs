const http = require('node:http')
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { PLAYER_INTERFACE_SANDBOX_PATH, sandboxFrameHeaders, sandboxFrameSources } = require('../player-desktop/lib/playerInterfaceSandboxPath.cjs')
const { handleBackendRequest, createBackendState, ensureBackendState, resolveProjectResourcePath, getContentType } = require('./backend.cjs')
const {
  handleMcpRequest,
  primeMcpRuntime,
  closeMcpSessions,
  notifySceneGraphChanged,
  notifySceneListChanged,
  notifyProjectChanged,
} = require('./mcp.cjs')

const API_PREFIX = '/api'

// PKG-7：本地 API 的请求体必须有上限。旧实现无条件 chunks.push()，
// 任何本地进程只要 POST 一个超大请求体就能把编辑器主进程的内存吃满。
const MAX_JSON_BODY_BYTES = 8 * 1024 * 1024 // 8 MB：普通 JSON 结构足够
const MAX_UPLOAD_BODY_BYTES = 512 * 1024 * 1024 // 512 MB：工程/资源包上传
const MAX_MCP_BODY_BYTES = 1024 * 1024
const MAX_MCP_REQUESTS = 16
const MAX_MCP_STREAMS = 8
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{32,128}$/

/**
 * 累积请求体并强制上限。超限时立即销毁连接并 reject，
 * 不再继续把数据流进内存。
 */
function collectLimitedBody(request, limitBytes, label, { closeOnLimit = true } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
      if (closeOnLimit) request.destroy()
    }
    request.on('data', chunk => {
      if (settled) return
      total += chunk.length
      if (total > limitBytes) {
        fail(Object.assign(new Error(`${label}请求体超过上限（${Math.round(limitBytes / 1024 / 1024)}MB）`), { code: 'EBODYLIMIT' }))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (settled) return
      settled = true
      resolve(chunks)
    })
    request.on('error', (error) => fail(error))
    request.on('aborted', () => fail(new Error('请求连接已关闭')))
  })
}

function readJsonBody(request, { limit = MAX_JSON_BODY_BYTES, closeOnLimit = true } = {}) {
  return collectLimitedBody(request, limit, 'JSON ', { closeOnLimit }).then((chunks) => {
    if (chunks.length === 0) return undefined

    const text = Buffer.concat(chunks).toString('utf8')
    if (!text) return undefined

    return JSON.parse(text)
  })
}

function parseContentDisposition(value) {
  const result = {}
  for (const part of String(value || '').split(';')) {
    const [rawKey, ...rawValue] = part.trim().split('=')
    if (!rawKey || rawValue.length === 0) continue
    result[rawKey] = rawValue.join('=').replace(/^"|"$/g, '')
  }
  return result
}

function readMultipartBody(request, contentType) {
  const boundaryMatch = contentType.match(/boundary=(?:(?:"([^"]+)")|([^;]+))/i)
  const boundary = boundaryMatch?.[1] || boundaryMatch?.[2]
  if (!boundary) {
    return Promise.reject(new Error('multipart boundary 缺失'))
  }

  return collectLimitedBody(request, MAX_UPLOAD_BODY_BYTES, '上传').then((chunks) => {
    const body = Buffer.concat(chunks)
    const delimiter = Buffer.from(`--${boundary}`)
    const fields = {}
    const files = {}
    let offset = 0

    while (offset < body.length) {
      const partStart = body.indexOf(delimiter, offset)
      if (partStart < 0) break
      const contentStart = partStart + delimiter.length
      if (body.slice(contentStart, contentStart + 2).toString() === '--') break
      const headerStart = contentStart + 2
      const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), headerStart)
      if (headerEnd < 0) break
      const nextPart = body.indexOf(delimiter, headerEnd + 4)
      if (nextPart < 0) break

      const headerText = body.slice(headerStart, headerEnd).toString('utf8')
      const content = body.slice(headerEnd + 4, Math.max(headerEnd + 4, nextPart - 2))
      const headers = Object.fromEntries(headerText.split('\r\n').map(line => {
        const index = line.indexOf(':')
        return index >= 0 ? [line.slice(0, index).toLowerCase(), line.slice(index + 1).trim()] : ['', '']
      }).filter(([key]) => key))
      const disposition = parseContentDisposition(headers['content-disposition'])
      if (disposition.name) {
        if (disposition.filename !== undefined) {
          const file = {
            filename: disposition.filename,
            contentType: headers['content-type'] || 'application/octet-stream',
            buffer: content,
          }
          if (files[disposition.name]) {
            files[disposition.name] = Array.isArray(files[disposition.name])
              ? [...files[disposition.name], file]
              : [files[disposition.name], file]
          } else {
            files[disposition.name] = file
          }
        } else {
          fields[disposition.name] = content.toString('utf8')
        }
      }
      offset = nextPart
    }

    return { fields, files }
  })
}

// SEC-2/P0-1：编辑器前端的严格 CSP。
// 渲染器持有 visunoviaDesktop 特权桥，绝不允许 eval/new Function；
// 界面脚本预览在单独的沙箱页面中启动 Worker。
// backend API 端口不固定，connect-src 放行本机任意端口的 http/ws。
const EDITOR_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' visunovia://resource data: blob:",
  "font-src 'self' data:",
  "media-src 'self' visunovia://resource data: blob:",
  "connect-src 'self' visunovia://resource",
  "object-src 'none'",
  `frame-src ${sandboxFrameSources} visunovia://app${PLAYER_INTERFACE_SANDBOX_PATH}`,
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function editorSecurityHeaders(contentType, sandboxFrame = false) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  }
  if (contentType && String(contentType).startsWith('text/html')) {
    headers['Content-Security-Policy'] = EDITOR_CSP
  }
  if (sandboxFrame) return { ...headers, ...sandboxFrameHeaders }
  return headers
}

function sendJson(response, status, data, extraHeaders = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...editorSecurityHeaders('application/json'),
    ...extraHeaders,
  })
  response.end(JSON.stringify(data))
}

function sendText(response, status, text, extraHeaders = {}) {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  response.end(text)
}

// 本机服务只回环监听，但仍需拦截浏览器发起的跨站请求（drive-by CSRF）：
// 校验 Host 与 Origin，非本机来源一律 403，且不再发送 Access-Control-Allow-Origin: *
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

function isLoopbackHost(hostname) {
  const raw = String(hostname || '').trim().toLowerCase()
  if (raw.startsWith('[') && raw.endsWith(']')) return raw === '[::1]'
  return LOOPBACK_HOSTNAMES.has(raw)
}

// R2-25：Origin 必须命中白名单，不能再「凡是回环地址就放行」。
// 旧策略的问题：本机任何网页（另一个 dev server、Jupyter、随便一个
// python -m http.server）都算「回环」，于是都能拿到 Access-Control-Allow-Origin
// 并读走 /api/project/file-content?path=... 的任意文件。
// 白名单只包含：编辑器自有协议页、本服务器 origin（同源请求本不需要 CORS，
// 但 Chromium 对 POST/PUT 也会带 Origin）、以及显式传入的开发服务器 origin。
function normalizeOriginHeader(originHeader) {
  const parsed = new URL(String(originHeader).trim())
  // 自定义协议不是 special scheme，Node 的 URL.origin 会退化成 "null"，
  // 必须自己拼出 `visunovia://app` 这种可比较、可回显的形式。
  if (parsed.protocol === 'visunovia:') return `${parsed.protocol}//${parsed.host}`
  return parsed.origin
}

function buildOriginAllowlist(actualPort, extraOrigins) {
  const allowlist = new Set(['visunovia://app'])
  for (const origin of extraOrigins || []) {
    if (typeof origin === 'string' && origin) allowlist.add(origin.replace(/\/$/, ''))
  }
  if (actualPort) {
    allowlist.add(`http://127.0.0.1:${actualPort}`)
    allowlist.add(`http://localhost:${actualPort}`)
  }
  return allowlist
}

// 返回本请求允许使用的 CORS 头；响应已被拒绝或预处理时返回 null
function validateLocalRequest(request, response, allowedOrigins = null) {
  const hostHeader = String(request.headers.host || '')
  const hostname = hostHeader.replace(/:\d+$/, '')
  if (!isLoopbackHost(hostname)) {
    sendJson(response, 403, { success: false, error: 'Forbidden: loopback access only' })
    return null
  }
  const originHeader = request.headers.origin
  if (!originHeader) return {}
  let normalizedOrigin
  try {
    normalizedOrigin = normalizeOriginHeader(originHeader)
  } catch {
    sendJson(response, 403, { success: false, error: 'Forbidden: invalid Origin header' })
    return null
  }
  if (!allowedOrigins || !allowedOrigins.has(normalizedOrigin)) {
    sendJson(response, 403, { success: false, error: 'Forbidden: untrusted Origin' })
    return null
  }
  const corsHeaders = { 'Access-Control-Allow-Origin': normalizedOrigin, 'Vary': 'Origin' }
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      ...corsHeaders,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
    })
    response.end()
    return null
  }
  return corsHeaders
}

async function sendFile(response, filePath, contentType, extraHeaders = {}) {
  const stat = await fsp.stat(filePath)
  response.writeHead(200, {
    'Content-Type': contentType || getContentType(filePath),
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    ...editorSecurityHeaders(contentType || getContentType(filePath)),
    ...extraHeaders,
  })
  const stream = fs.createReadStream(filePath)
  stream.once('error', () => response.destroy())
  response.on('close', () => { if (!stream.destroyed) stream.destroy() })
  stream.pipe(response)
}

async function serveStatic(response, staticRoot, pathname, extraHeaders = {}) {
  const normalized = decodeURIComponent(pathname).replace(/^\/+/, '')
  const relativePath = normalized || 'index.html'
  let targetPath = path.resolve(staticRoot, relativePath)
  const root = path.resolve(staticRoot)

  if (targetPath !== root && !isPathInsideDirectoryServer(targetPath, root)) {
    sendJson(response, 403, { success: false, error: 'Forbidden' }, extraHeaders)
    return
  }

  try {
    const stat = await fsp.stat(targetPath)
    if (stat.isDirectory()) targetPath = path.join(targetPath, 'index.html')
    const sandboxFrame = pathname === PLAYER_INTERFACE_SANDBOX_PATH && stat.isFile()
    await sendFile(response, targetPath, undefined, sandboxFrame ? { ...extraHeaders, ...sandboxFrameHeaders } : extraHeaders)
  } catch {
    await sendFile(response, path.join(staticRoot, 'index.html'), 'text/html; charset=utf-8', extraHeaders)
  }
}

function checkCredential(actual, expected) {
  if (!expected || typeof actual !== 'string') return false
  const hash = (value) => createHash('sha256').update(value).digest()
  return timingSafeEqual(hash(actual), hash(expected))
}

function isBearerAuthorized(request, token) {
  const value = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(request.headers.authorization || '')
  return Boolean(value && checkCredential(value[1], token))
}

function isEditorHttpAuthorized(request, token, { staticPage = false } = {}) {
  if (isBearerAuthorized(request, token)) return true
  // Browser credentials are attached automatically. Limit them to the editor's
  // own site, plus direct navigation to its static entry page.
  const fetchSite = request.headers['sec-fetch-site']
  if (fetchSite !== 'same-origin' && !(staticPage && fetchSite === 'none')) return false
  const value = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(request.headers.authorization || '')
  return Boolean(value && token && checkCredential(Buffer.from(value[1], 'base64').toString('utf8'), `visunovia:${token}`))
}

function configuredToken(value, name) {
  if (!value) return null
  if (!TOKEN_FORMAT.test(value)) throw new Error(`${name} must be a 32–128 character URL-safe token`)
  return value
}

function isPathInsideDirectoryServer(targetPath, directoryPath) {
  const caseFold = process.platform === 'win32' ? (value) => value.toLowerCase() : (value) => value
  const relativePath = path.relative(caseFold(directoryPath), caseFold(targetPath))
  return relativePath !== '' && !relativePath.startsWith(`..${path.sep}`) && relativePath !== '..' && !path.isAbsolute(relativePath)
}

function isProjectMediaRequest(url) {
  return url.pathname.startsWith('/api/resources/file/') || url.pathname === '/api/FileBrowser/preview'
}

async function resolveProjectMedia(url, state) {
  const projectPath = state.currentProject?.projectPath
  if (!projectPath || !isProjectMediaRequest(url)) return null
  try {
    const requestedPath = url.pathname === '/api/FileBrowser/preview'
      ? url.searchParams.get('path')
      : resolveProjectResourcePath(state, decodeURIComponent(url.pathname.slice('/api/resources/file/'.length)))
    if (!requestedPath || !isPathInsideDirectoryServer(path.resolve(requestedPath), path.resolve(projectPath))) return null
    const [root, filePath] = await Promise.all([fsp.realpath(projectPath), fsp.realpath(requestedPath)])
    if (!isPathInsideDirectoryServer(filePath, root)) return null
    const contentType = getContentType(filePath)
    if (!/^(?:image|audio|video)\//.test(contentType) || !(await fsp.stat(filePath)).isFile()) return null
    return {
      filePath,
      contentType,
      headers: {
        ...editorSecurityHeaders(contentType),
        'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        'Cache-Control': 'no-store',
      },
    }
  } catch {
    return null
  }
}

async function handleApiRequest(request, response, app, state, url, corsHeaders) {
  const apiRoute = url.pathname.slice(API_PREFIX.length) || '/'
  if (request.method === 'GET' && isProjectMediaRequest(url)) {
    const media = await resolveProjectMedia(url, state)
    if (!media) {
      sendJson(response, 404, { success: false, error: '媒体文件不存在或无法预览' }, corsHeaders)
      return
    }
    await sendFile(response, media.filePath, media.contentType, { ...corsHeaders, ...media.headers })
    return
  }

  let body
  try {
    const contentType = request.headers['content-type'] || ''
    body = String(contentType).startsWith('multipart/form-data')
      ? await readMultipartBody(request, contentType)
      : await readJsonBody(request)
  } catch {
    sendJson(response, 400, { success: false, error: '请求体无效' }, corsHeaders)
    return
  }

  const params = Object.fromEntries(url.searchParams.entries())
  const result = await handleBackendRequest({
    method: request.method,
    url: apiRoute,
    params,
    data: body,
  }, app, state)

  if (typeof result.data === 'string') {
    sendText(response, result.status, result.data, corsHeaders)
  } else {
    sendJson(response, result.status, result.data, corsHeaders)
  }

  notifyMcpAboutEditorChange(state, request.method, apiRoute, result)
}

function notifyMcpAboutEditorChange(state, method, route, result) {
  if (result.status >= 400 || result.data?.success === false) return
  const graph = /^\/scenegraphs\/([^/]+)$/.exec(route)
  if (method === 'PUT' && graph) {
    notifySceneGraphChanged(state, decodeURIComponent(graph[1]))
  } else if ((method === 'POST' && route === '/project/scenes')
    || (method === 'PUT' && /^\/project\/scenes\/[^/]+\/rename$/.test(route))
    || (method === 'DELETE' && /^\/project\/scenes\/[^/]+$/.test(route))) {
    notifySceneListChanged(state)
  } else if ((method === 'POST' && ['/project/new', '/project/import', '/project/open'].includes(route))
    || (method === 'PUT' && ['/scripts/content', '/project/theme'].includes(route))) {
    notifyProjectChanged(state)
  }
}

async function startFrontendServer({
  port = 32523,
  staticRoot,
  app,
  state = createBackendState(),
  onSceneGraphSaved,
  allowedOrigins = [],
  httpApiToken = process.env.VISUNOVIA_HTTP_API_TOKEN,
  mcpToken = process.env.VISUNOVIA_MCP_TOKEN,
}) {
  const apiCredential = configuredToken(httpApiToken, 'VISUNOVIA_HTTP_API_TOKEN')
  const mcpCredential = configuredToken(mcpToken, 'VISUNOVIA_MCP_TOKEN') || randomBytes(32).toString('base64url')
  if (checkCredential(apiCredential, mcpCredential)) throw new Error('HTTP API and MCP require different credentials')
  await ensureBackendState(state, app)
  state.mcpToken = mcpCredential
  primeMcpRuntime({ app, state, onSceneGraphSaved })

  // 监听端口可能由内核分配（port: 0），所以「本服务器 origin」只能在 listen 回调里补齐；
  // 在它补齐之前到达的带 Origin 请求一律拒绝（fail closed）。
  let originAllowlist = buildOriginAllowlist(null, allowedOrigins)
  let pendingMcpRequests = 0
  let pendingMcpStreams = 0

  const server = http.createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, async (request, response) => {
    try {
      const corsHeaders = validateLocalRequest(request, response, originAllowlist)
      if (corsHeaders === null) return
      const url = new URL(request.url, `http://127.0.0.1:${port}`)
      if (url.pathname === '/mcp') {
        if (state.settings.McpEnabled !== true || !isBearerAuthorized(request, mcpCredential)) {
          await handleMcpRequest(request, response, { state, corsHeaders, authenticated: false })
          return
        }
        const isStream = request.method === 'GET'
        if (isStream ? pendingMcpStreams >= MAX_MCP_STREAMS : pendingMcpRequests >= MAX_MCP_REQUESTS) {
          sendJson(response, 503, { error: 'MCP 请求数达到上限' }, corsHeaders)
          return
        }
        if (isStream) {
          pendingMcpStreams += 1
          response.once('close', () => { pendingMcpStreams -= 1 })
        } else {
          pendingMcpRequests += 1
          response.once('close', () => { pendingMcpRequests -= 1 })
        }
        // 完整 MCP 链路：POST（JSON-RPC）、GET（SSE 流）、DELETE（终止会话）。
        let body
        let parseError
        if (request.method === 'POST') {
          try {
            body = await readJsonBody(request, { limit: MAX_MCP_BODY_BYTES, closeOnLimit: false })
          } catch (error) {
            if (error?.code === 'EBODYLIMIT') {
              sendJson(response, 413, { error: 'MCP 请求体超过上限' }, { ...corsHeaders, Connection: 'close' })
              return
            }
            parseError = error instanceof Error ? error : new Error(String(error))
          }
        }
        await handleMcpRequest(request, response, {
          app,
          state,
          onSceneGraphSaved,
          corsHeaders,
          authenticated: true,
          body,
          parseError,
        })
        return
      }
      if (url.pathname === API_PREFIX || url.pathname.startsWith(`${API_PREFIX}/`)) {
        if (!apiCredential) {
          sendJson(response, 403, { success: false, error: 'Editor HTTP API is disabled' }, corsHeaders)
          return
        }
        if (!isEditorHttpAuthorized(request, apiCredential)) {
          sendJson(response, 401, { success: false, error: 'Authentication required' }, {
            ...corsHeaders, 'WWW-Authenticate': 'Bearer realm="Visunovia Editor"',
          })
          return
        }
        await handleApiRequest(request, response, app, state, url, corsHeaders)
        return
      }

      if (!apiCredential) {
        sendJson(response, 403, { success: false, error: 'Editor HTTP frontend is disabled' }, corsHeaders)
        return
      }
      if (!isEditorHttpAuthorized(request, apiCredential, { staticPage: true })) {
        sendJson(response, 401, { success: false, error: 'Authentication required' }, {
          ...corsHeaders, 'WWW-Authenticate': 'Basic realm="Visunovia Editor", charset="UTF-8"',
        })
        return
      }
      await serveStatic(response, staticRoot, url.pathname, corsHeaders)
    } catch (error) {
      if (!response.headersSent && !response.destroyed) {
        sendJson(response, 500, { success: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      const actualPort = typeof address === 'object' && address ? address.port : port
      // 端口确定后才能把「本服务器 origin」加入白名单（port: 0 时尤为必要）
      originAllowlist = buildOriginAllowlist(actualPort, allowedOrigins)
      state.mcpEndpoint = `http://127.0.0.1:${actualPort}/mcp`
      updateMcpEndpoint(state, actualPort)
      resolve({
        url: `http://127.0.0.1:${actualPort}/`,
        close: async () => {
          await closeMcpSessions(state)
          const closed = new Promise((done) => server.close(done))
          server.closeAllConnections?.()
          await closed
        },
        state,
      })
    })
  })
}

function updateMcpEndpoint(state, actualPort) {
  if (state?.mcpRuntime) {
    state.mcpRuntime.endpoint = `http://127.0.0.1:${actualPort}/mcp`
  }
}

module.exports = {
  startFrontendServer,
  getContentType,
  editorSecurityHeaders,
  resolveProjectMedia,
  notifyMcpAboutEditorChange,
  // 供单元测试直接验证 Origin 白名单（R2-25）
  buildOriginAllowlist,
  normalizeOriginHeader,
  validateLocalRequest,
  // 供单元测试直接验证请求体上限（PKG-7）
  readJsonBody,
  readMultipartBody,
  MAX_JSON_BODY_BYTES,
  MAX_UPLOAD_BODY_BYTES,
}
