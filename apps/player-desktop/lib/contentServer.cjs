// Player 本机内容服务器。
// 仅回环监听；静态文件来自 www_player_build，游戏数据来自 source（加密包或开发项目目录）。
// 加密资源按需解密并以 HTTP 流返回（支持 Range，供音频/视频拖动）。
'use strict'

const http = require('node:http')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { PackageError, contentTypeFor, normalizeRelative, localizedAssetPath } = require('./source.cjs')
const { PLAYER_INTERFACE_SANDBOX_PATH, sandboxFrameHeaders, sandboxFrameSources, isLegacyThemeSource } = require('./playerInterfaceSandboxPath.cjs')
const { PLAYER_INTERFACE_FILE, PlayerInterfaceError } = require('./playerInterface.cjs')

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

// S-2：存档结构版本。
// v1 = 无版本号字段的旧档（snapshot 结构相同，可直接读）；
// v2 = 引入 schemaVersion + auto 标记。
// 读到比当前更新的版本（玩家降级了游戏）必须明确拒绝，而不是把字段读成 undefined 后崩在场景里。
const SAVE_SCHEMA_VERSION = 2

function migrateSaveRecord(raw) {
  const record = raw && typeof raw === 'object' ? raw : {}
  const version = Number(record.schemaVersion) || 1
  if (version > SAVE_SCHEMA_VERSION) {
    const error = new PackageError(
      `存档版本 ${version} 比当前游戏支持的 ${SAVE_SCHEMA_VERSION} 更新，无法读取（请升级游戏）`,
    )
    error.code = 'ESAVEVERSION'
    throw error
  }
  if (version < SAVE_SCHEMA_VERSION) {
    // 旧档：补齐缺省字段即可，快照结构未变
    return { ...record, schemaVersion: version, auto: record.auto === true, migrated: true }
  }
  return record
}

// SEC-5：安全响应头。
// script-src 需要 'unsafe-eval'：程序集和场景自定义脚本仍依赖 new Function。
// 界面主题脚本使用单独的 iframe/Worker。
// 沙箱化靠 Electron sandbox:true + contextBridge 收口；CSP 在此负责拦掉远程网络外联、
// 内联事件处理器与框架/对象嵌入。
const PLAYER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  `frame-src ${sandboxFrameSources}`,
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function securityHeaders(contentType) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  }
  if (contentType && String(contentType).startsWith('text/html')) {
    headers['Content-Security-Policy'] = PLAYER_CSP
  }
  return headers
}

// P0-6c：包内资源（/api/player/asset/*）也可能是 HTML。它同样运行在内容服务器的
// origin 上，若无 CSP 就能外联、读 /api/player/saves 与 persistent，再配合脚本
// 注入形成完整链路。所有资源响应都补 nosniff；HTML 额外用 sandbox 文档策略隔离
// （不允许脚本执行，只允许内联样式）。
const ASSET_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'"

function assetSecurityHeaders(contentType) {
  const headers = { 'X-Content-Type-Options': 'nosniff' }
  if (String(contentType || '').toLowerCase().startsWith('text/html')) {
    headers['Content-Security-Policy'] = ASSET_CSP
    headers['X-Frame-Options'] = 'DENY'
  }
  return headers
}

function isLoopbackHost(hostname) {
  const raw = String(hostname || '').trim().toLowerCase()
  if (raw.startsWith('[') && raw.endsWith(']')) return raw === '[::1]'
  return LOOPBACK_HOSTNAMES.has(raw)
}

function sendJson(response, status, data, extraHeaders = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...securityHeaders('application/json'),
    ...extraHeaders,
  })
  response.end(JSON.stringify(data))
}

function apiSuccess(data) {
  return { success: true, data }
}

function apiError(error, status = 500) {
  return { success: false, error: error instanceof Error ? error.message : String(error), status }
}

// PKG-7：本地 API 的请求体必须有上限，防止任何本地进程灌爆内存
const MAX_JSON_BODY_BYTES = 1024 * 1024

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    request.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_JSON_BODY_BYTES) {
        reject(new Error('请求体超过 1MB 上限'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) return resolve(undefined)
      try {
        resolve(JSON.parse(text))
      } catch (error) {
        reject(error)
      }
    })
    request.on('error', reject)
  })
}

// R2-28：Origin 必须命中白名单，不能再「凡是回环地址就放行」。
// 旧策略下本机任意网页（另一个 dev server、随手起的 http.server）都能拿到
// Access-Control-Allow-Origin，从而读写玩家的存档与持久解锁。
// 播放器页面本身由本服务器提供，所以白名单只需要它自己的 origin。
function normalizeOriginHeader(originHeader) {
  const parsed = new URL(String(originHeader).trim())
  // 自定义协议不是 special scheme，Node 的 URL.origin 会退化成 "null"
  if (parsed.protocol === 'visunovia:') return `${parsed.protocol}//${parsed.host}`
  return parsed.origin
}

function buildOriginAllowlist(actualPort) {
  // 播放器只通过 http 加载自己的页面，没有自定义协议，所以白名单里只放自己的 origin。
  const allowlist = new Set()
  if (actualPort) {
    allowlist.add(`http://127.0.0.1:${actualPort}`)
    allowlist.add(`http://localhost:${actualPort}`)
  }
  return allowlist
}

// 校验回环来源与 Origin 白名单，拦截跨站请求（drive-by CSRF）；
// 通过时返回 CORS 头，拒绝时返回 null
function validateLocalRequest(request, response, corsBase = {}, allowedOrigins = null) {
  const hostname = String(request.headers.host || '').replace(/:\d+$/, '')
  if (!isLoopbackHost(hostname)) {
    sendJson(response, 403, { success: false, error: 'Forbidden: loopback access only' })
    return null
  }
  const origin = request.headers.origin
  if (!origin) return corsBase
  let normalizedOrigin
  try {
    normalizedOrigin = normalizeOriginHeader(origin)
  } catch {
    sendJson(response, 403, { success: false, error: 'Forbidden: invalid Origin header' })
    return null
  }
  if (!allowedOrigins || !allowedOrigins.has(normalizedOrigin)) {
    sendJson(response, 403, { success: false, error: 'Forbidden: untrusted Origin' })
    return null
  }
  return { ...corsBase, 'Access-Control-Allow-Origin': normalizedOrigin, Vary: 'Origin' }
}

function parseRangeHeader(headerValue, totalSize) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(headerValue || ''))
  if (!match) return null
  let start = match[1] === '' ? null : Number(match[1])
  let end = match[2] === '' ? null : Number(match[2])
  if (start === null && end === null) return null
  if (start === null) {
    start = Math.max(0, totalSize - end)
    end = totalSize - 1
  } else if (end === null || end >= totalSize) {
    end = totalSize - 1
  }
  if (start > end || start >= totalSize) return null
  return { start, end }
}

async function serveStatic(response, staticRoot, pathname, staticContainer = null) {
  const relative = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html'
  if (staticContainer) {
    let key = relative
    let body = staticContainer.readEntry(key)
    let isExact = Boolean(body)
    if (!body) {
      key = 'index.html'
      body = staticContainer.readEntry(key)
    }
    if (!body) {
      sendJson(response, 404, { success: false, error: '前端资源缺失' })
      return
    }
    const contentType = contentTypeFor(key)
    const sandboxFrame = pathname === PLAYER_INTERFACE_SANDBOX_PATH && isExact
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      ...securityHeaders(contentType),
      ...(sandboxFrame ? sandboxFrameHeaders : {}),
    })
    response.end(body, () => {
      try { body.fill(0) } catch { /* ignore */ }
    })
    return
  }
  let target = path.resolve(staticRoot, relative)
  const root = path.resolve(staticRoot)
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    sendJson(response, 403, { success: false, error: 'Forbidden' })
    return
  }
  try {
    const stat = await fsp.stat(target)
    if (stat.isDirectory()) target = path.join(target, 'index.html')
    const body = await fsp.readFile(target)
    const contentType = contentTypeFor(target)
    const sandboxFrame = pathname === PLAYER_INTERFACE_SANDBOX_PATH && stat.isFile()
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      ...securityHeaders(contentType),
      ...(sandboxFrame ? sandboxFrameHeaders : {}),
    })
    response.end(body)
  } catch {
    // SPA 回退
    try {
      const body = await fsp.readFile(path.join(root, 'index.html'))
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        ...securityHeaders('text/html; charset=utf-8'),
      })
      response.end(body)
    } catch {
      sendJson(response, 404, { success: false, error: '前端资源缺失' })
    }
  }
}

// 发行版的通用素材路由仅负责播放资源。场景、脚本和运行时程序集走各自的读取接口。
function isPlaybackAsset(name) {
  const type = contentTypeFor(name)
  return /^(?:audio|video|image|font)\//.test(type) || type === 'application/vnd.ms-fontobject' || type.startsWith('text/css')
}

async function serveAsset(request, response, source, relativePath) {
  const normalized = normalizeRelative(relativePath)
  if (!normalized || normalized.toLowerCase() === PLAYER_INTERFACE_FILE.toLowerCase() ||
      isLegacyThemeSource(normalized) || (source.shardVersion === 4 && !isPlaybackAsset(normalized)) || !source.hasAsset(normalized)) {
    sendJson(response, 404, { success: false, error: `资源不存在: ${normalized}` })
    return
  }
  const contentType = contentTypeFor(normalized)
  const baseHeaders = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': source.shardVersion === 4 ? 'no-store' : 'no-cache',
    ...assetSecurityHeaders(contentType),
  }

  let totalSize
  try {
    totalSize = await source.assetSize(normalized)
  } catch (error) {
    sendJson(response, 500, apiError(error))
    return
  }

  const range = request.headers.range ? parseRangeHeader(request.headers.range, totalSize) : null
  if (request.headers.range && !range) {
    response.writeHead(416, {
      'Content-Range': 'bytes */' + totalSize,
      ...assetSecurityHeaders(contentType),
    })
    response.end()
    return
  }

  try {
    if (!range) {
      if (source.kind === 'project' || (totalSize > 0 && /^(audio|video)\//.test(contentType))) {
        const { stream, length } = await source.readAssetRange(normalized, 0, totalSize - 1)
        sendAssetStream(response, stream, 200, { ...baseHeaders, 'Content-Length': length })
      } else {
        const body = await source.readAsset(normalized)
        response.writeHead(200, { ...baseHeaders, 'Content-Length': body.length })
        response.end(body)
      }
      return
    }
    const { stream, length } = await source.readAssetRange(normalized, range.start, range.end)
    sendAssetStream(response, stream, 206, {
      ...baseHeaders,
      'Content-Length': length,
      'Content-Range': `bytes ${range.start}-${range.end}/${totalSize}`,
    })
  } catch (error) {
    if (!response.headersSent) sendJson(response, 500, apiError(error))
    else response.end()
  }
}

function sendAssetStream(response, stream, status, headers) {
  if (response.destroyed) {
    stream.destroy()
    return
  }
  response.once('close', () => stream.destroy())
  stream.once('error', (error) => response.destroy(error))
  response.writeHead(status, headers)
  stream.pipe(response)
}

class SaveStore {
  constructor(savesDir) {
    this.savesDir = savesDir
  }

  async ensure() {
    await fsp.mkdir(this.savesDir, { recursive: true })
  }

  _slotPath(slot) {
    const normalized = String(slot || '').trim()
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(normalized)) throw new PackageError(`非法存档槽位: ${slot}`)
    return path.join(this.savesDir, `${normalized}.sav.json`)
  }

  async list() {
    await this.ensure()
    const names = await fsp.readdir(this.savesDir)
    const saves = []
    for (const name of names) {
      if (!name.endsWith('.sav.json')) continue
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(this.savesDir, name), 'utf8'))
        saves.push({
          slot: raw.slot || name.slice(0, -9),
          name: raw.name || raw.slot,
          savedAt: raw.savedAt || null,
          sceneId: raw.sceneId || '',
          chapter: raw.chapter || '',
          auto: raw.auto === true,
        })
      } catch {
        // 损坏的存档文件跳过
      }
    }
    saves.sort((left, right) => String(left.slot).localeCompare(String(right.slot), undefined, { numeric: true }))
    return saves
  }

  async write(payload) {
    await this.ensure()
    const slotPath = this._slotPath(payload?.slot)
    const record = {
      // S-2：存档必须带版本号，否则「换了版本的游戏打开旧档」只能靠运气
      schemaVersion: SAVE_SCHEMA_VERSION,
      slot: String(payload.slot),
      name: String(payload.name || payload.slot),
      savedAt: new Date().toISOString(),
      sceneId: String(payload.sceneId || ''),
      chapter: String(payload.chapter || ''),
      auto: payload.auto === true,
      snapshot: payload.snapshot || null,
    }
    await writeJsonAtomic(slotPath, record)
    return { slot: record.slot, savedAt: record.savedAt, schemaVersion: record.schemaVersion }
  }

  async read(slot) {
    const raw = JSON.parse(await fsp.readFile(this._slotPath(slot), 'utf8'))
    return migrateSaveRecord(raw)
  }

  async remove(slot) {
    await fsp.rm(this._slotPath(slot), { force: true })
    return { removed: true }
  }
}

// N-4：跨存档、跨周目的持久化键值（画廊解锁、成就、二周目旗标）。
// 存放在存档目录下的 persistent.json，与 .sav.json 分开，删档不会清掉解锁进度。
class PersistentStore {
  constructor(savesDir) {
    this.file = path.join(savesDir, 'persistent.json')
    // BUG-PERSIST-2：read-modify-write 必须串行。两个 merge 并发时都会读到旧值，
    // 后写的那个把前一个的解锁覆盖掉。
    this.writeQueue = Promise.resolve()
  }

  async read() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.file, 'utf8'))
      const data = raw && typeof raw === 'object' ? raw.data : null
      return data && typeof data === 'object' ? data : {}
    } catch {
      // 文件不存在 / 损坏 → 当作全新玩家，不报错
      return {}
    }
  }

  merge(updates) {
    const run = this.writeQueue.then(() => this.mergeNow(updates))
    // 单次失败不能卡死后续写入
    this.writeQueue = run.then(() => undefined, () => undefined)
    return run
  }

  async mergeNow(updates) {
    const current = await this.read()
    const incoming = updates && typeof updates === 'object' ? updates : {}
    for (const [key, value] of Object.entries(incoming)) {
      if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) continue
      current[key] = value
    }
    await writeJsonAtomic(this.file, {
      schemaVersion: SAVE_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      data: current,
    })
    return current
  }
}

// BUG-SAVE-ATOMIC-1：存档与持久值都必须原子落盘。
// 旧实现直接 writeFile：写到一半崩溃/被杀会留下半截 JSON——读档报错、list 里跳过，
// 而原来那份已经被覆盖掉了。先写同目录临时文件再 rename 做同卷原子替换。
async function writeJsonAtomic(filePath, value) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
  try {
    await fsp.writeFile(tempPath, JSON.stringify(value, null, 2), 'utf8')
    await fsp.rename(tempPath, filePath)
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}

const SESSION_HEADER = 'x-visunovia-session'

function isValidSessionToken(request, expectedToken) {
  if (!expectedToken) return true
  const raw = request.headers[SESSION_HEADER]
  if (typeof raw !== 'string' || raw.length !== expectedToken.length) return false
  const a = Buffer.from(raw, 'utf8')
  const b = Buffer.from(expectedToken, 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function createPlayerServer({ port = 0, staticRoot, source, onReady, sessionToken = null, staticContainer = null }) {
  const saves = new SaveStore(source.savesDir)
  const persistent = new PersistentStore(source.savesDir)
  // 端口在 listen 回调里才确定，之前到达的带 Origin 请求一律拒绝（fail closed）
  let originAllowlist = buildOriginAllowlist(null)
  const server = http.createServer(async (request, response) => {
    const corsBase = {}
    try {
      const corsHeaders = validateLocalRequest(request, response, corsBase, originAllowlist)
      if (corsHeaders === null) return
      if (!isValidSessionToken(request, sessionToken)) {
        sendJson(response, 403, { success: false, error: 'Forbidden: missing or invalid session token' }, corsHeaders)
        return
      }
      const url = new URL(request.url, `http://127.0.0.1:${port}`)
      const route = url.pathname

      if (route === '/api/player/health') {
        sendJson(response, 200, apiSuccess({ status: 'ok', kind: source.kind }), corsHeaders)
        return
      }
      if (route === '/api/player/manifest') {
        sendJson(response, 200, apiSuccess({ ...source.manifest, kind: source.kind, packageId: source.packageId }), corsHeaders)
        return
      }
      if (route === '/api/player/interface' && request.method === 'GET') {
        try {
          sendJson(response, 200, apiSuccess(await source.readPlayerInterface()), corsHeaders)
        } catch (error) {
          if (!(error instanceof PlayerInterfaceError || error instanceof PackageError)) throw error
          sendJson(response, 422, apiError(error, 422), corsHeaders)
        }
        return
      }
      if (route.startsWith('/api/player/scenes/')) {
        const sceneId = decodeURIComponent(route.slice('/api/player/scenes/'.length))
        try {
          sendJson(response, 200, apiSuccess(await source.readScene(sceneId)), corsHeaders)
        } catch (error) {
          sendJson(response, error instanceof PackageError ? 404 : 500, apiError(error), corsHeaders)
        }
        return
      }
      if (route.startsWith('/api/player/asset/')) {
        const asset = decodeURIComponent(route.slice('/api/player/asset/'.length))
        await serveAsset(request, response, source, localizedAssetPath(source, asset, url.searchParams.get('lang')))
        return
      }
      if (route === '/api/player/theme') {
        const theme = source.manifest.theme || {}
        sendJson(response, 200, apiSuccess({ css: theme.css || '', js: theme.js || '', html: theme.html || '', layout: theme.layout ?? null }), corsHeaders)
        return
      }
      if (route === '/api/player/assemblies') {
        sendJson(response, 200, apiSuccess(source.manifest.assemblies || []), corsHeaders)
        return
      }
      if (route.startsWith('/api/player/assembly/')) {
        const id = decodeURIComponent(route.slice('/api/player/assembly/'.length))
        const assembly = (source.manifest.assemblies || []).find((item) => item.id === id)
        if (!assembly) {
          sendJson(response, 404, apiError(`程序集不存在: ${id}`), corsHeaders)
          return
        }
        try {
          const entry = normalizeRelative(assembly.entry)
          const code = source.kind === 'package'
            ? await source.reader.readText(entry)
            : await fsp.readFile(path.join(source.projectRoot, entry), 'utf8')
          sendJson(response, 200, apiSuccess({ id, code }), corsHeaders)
        } catch (error) {
          sendJson(response, 500, apiError(error), corsHeaders)
        }
        return
      }
      if (route === '/api/player/localization') {
        const language = url.searchParams.get('lang') || 'zh-CN'
        const [languages, assetLanguages] = await Promise.all([source.listLocalizationLanguages(), source.listAssetLanguages?.() || []])
        const translations = await source.readLocalization(language).catch(() => ({}))
        sendJson(response, 200, apiSuccess({ language, languages, translations, assetLanguages }), corsHeaders)
        return
      }
      if (route === '/api/player/characters') {
        sendJson(response, 200, apiSuccess(await source.readCharacters()), corsHeaders)
        return
      }
      if (route === '/api/player/saves' && request.method === 'GET') {
        sendJson(response, 200, apiSuccess(await saves.list()), corsHeaders)
        return
      }
      if (route === '/api/player/saves/write' && request.method === 'POST') {
        const body = await readJsonBody(request)
        sendJson(response, 200, apiSuccess(await saves.write(body)), corsHeaders)
        return
      }
      if (route === '/api/player/persistent') {
        // N-4：只读拉取（启动时读一次）
        sendJson(response, 200, apiSuccess(await persistent.read()), corsHeaders)
        return
      }
      if (route === '/api/player/persistent/write' && request.method === 'POST') {
        const body = await readJsonBody(request)
        sendJson(response, 200, apiSuccess(await persistent.merge(body?.updates)), corsHeaders)
        return
      }
      if (route === '/api/player/saves/read' && request.method === 'POST') {
        const body = await readJsonBody(request)
        try {
          sendJson(response, 200, apiSuccess(await saves.read(body?.slot)), corsHeaders)
        } catch (error) {
          // S-2：版本不兼容必须把原因原样告诉玩家，不能伪装成「存档不存在」
          if (error?.code === 'ESAVEVERSION') {
            sendJson(response, 409, apiError(error.message), corsHeaders)
            return
          }
          sendJson(response, 404, apiError(`存档不存在: ${body?.slot}`), corsHeaders)
        }
        return
      }
      if (route === '/api/player/saves/delete' && request.method === 'POST') {
        const body = await readJsonBody(request)
        sendJson(response, 200, apiSuccess(await saves.remove(body?.slot)), corsHeaders)
        return
      }
      if (route.startsWith('/api/')) {
        sendJson(response, 404, apiError(`未知 API: ${request.method} ${route}`), corsHeaders)
        return
      }

      await serveStatic(response, staticRoot, route, staticContainer)
    } catch (error) {
      if (!response.headersSent) sendJson(response, 500, apiError(error))
      else response.end()
    }
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      const actualPort = typeof address === 'object' && address ? address.port : port
      // 端口确定后才能把本服务器的 origin 加入白名单
      originAllowlist = buildOriginAllowlist(actualPort)
      resolve({
        url: `http://127.0.0.1:${actualPort}/`,
        port: actualPort,
        close: () => server.close(),
      })
      onReady?.(actualPort)
    })
  })
}

module.exports = {
  createPlayerServer,
  SaveStore,
  PersistentStore,
  SAVE_SCHEMA_VERSION,
  parseRangeHeader,
  // P0-6c：资源响应的安全头（测试直接断言包内 HTML 的 CSP/nosniff）
  ASSET_CSP,
  assetSecurityHeaders,
  // 供单元测试直接验证 Origin 白名单（R2-28）
  buildOriginAllowlist,
  normalizeOriginHeader,
  SESSION_HEADER,
}
