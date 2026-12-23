const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, Notification, protocol, screen, shell } = require('electron')
const http = require('node:http')
const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { pathToFileURL } = require('node:url')
const { handleBackendRequest, createBackendState, getVnScriptService } = require('./backend.cjs')
const { probeVoiceService, findVoiceServiceLauncher } = require('./lib/gptSovits.cjs')
const { decodeIpcMultipart } = require('./lib/ipcMultipart.cjs')
const { startFrontendServer, editorSecurityHeaders, getContentType, resolveProjectMedia, notifyMcpAboutEditorChange } = require('./server.cjs')
const { PLAYER_INTERFACE_SANDBOX_PATH } = require('../player-desktop/lib/playerInterfaceSandboxPath.cjs')

const execFileAsync = promisify(execFile)

const isDevelopment = process.argv.includes('--dev')

// electron-reloader: 开发模式下监听主进程文件变化自动重启
if (isDevelopment) {
  try {
    require('electron-reloader')(module, {
      watchRenderer: false, // 前端由 Vite HMR 接管
      ignorePattern: ['node_modules', 'www_build', 'dist-desktop', 'dist-player-desktop', 'playwright-report'],
    })
  } catch (_) {
    // electron-reloader 未安装时静默忽略
  }
}
let frontendServer = null
const backendState = createBackendState()
let frontendStaticRoot = null
let clientEntry = null
let windowStateSaveTimer = null
let mainWindow = null
let welcomeWindow = null
let fileBrowserWindow = null
let preferencesWindow = null
let isQuitting = false
const consoleEntries = []
const floatingPanelWindows = new Map()
const MAX_CONSOLE_ENTRIES = 2000

// 独立面板窗口的几何状态（每个面板各自记忆位置/尺寸，下次拖出时复用）
const PANEL_WINDOW_DEFAULTS = {
  hierarchy: { width: 320, height: 640 },
  inspector: { width: 440, height: 720 },
  console: { width: 780, height: 480 },
  project: { width: 820, height: 560 },
  script: { width: 720, height: 560 },
  // 代码编辑器：拖出成独立窗口时给足行宽，别沿用检查器那种窄窗
  vnscript: { width: 1100, height: 760 },
}
let panelWindowStates = {}
let panelWindowStatesLoaded = false
let panelWindowStateTimer = null
const MAX_STAGE_WINDOWS = 8
const stageWindows = new Map()

const defaultMainWindowState = {
  width: 1440,
  height: 960,
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json')
}

function isVisibleOnAnyDisplay(bounds) {
  return screen.getAllDisplays().some(({ workArea }) => {
    const overlapWidth = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x)
    const overlapHeight = Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y)
    return overlapWidth >= 100 && overlapHeight >= 100
  })
}

async function loadMainWindowState() {
  try {
    const state = JSON.parse(await fs.readFile(getWindowStatePath(), 'utf8'))
    const bounds = {
      x: Number(state.x),
      y: Number(state.y),
      width: Math.max(1120, Number(state.width)),
      height: Math.max(720, Number(state.height)),
    }
    if (Object.values(bounds).every(Number.isFinite) && isVisibleOnAnyDisplay(bounds)) {
      return { ...bounds, isMaximized: Boolean(state.isMaximized) }
    }
  } catch {
    // Use the default centered bounds when no valid state is available.
  }
  return defaultMainWindowState
}

async function saveMainWindowState(mainWindow) {
  if (mainWindow.isDestroyed() || mainWindow.isMinimized()) return
  const bounds = mainWindow.isMaximized() ? mainWindow.getNormalBounds() : mainWindow.getBounds()
  const state = { ...bounds, isMaximized: mainWindow.isMaximized() }
  await fs.mkdir(path.dirname(getWindowStatePath()), { recursive: true })
  await fs.writeFile(getWindowStatePath(), JSON.stringify(state, null, 2), 'utf8')
}

function scheduleMainWindowStateSave(mainWindow) {
  clearTimeout(windowStateSaveTimer)
  windowStateSaveTimer = setTimeout(() => {
    saveMainWindowState(mainWindow).catch(error => console.warn('Failed to save window state:', error))
  }, 250)
}

function getPanelWindowStatePath() {
  return path.join(app.getPath('userData'), 'panel-window-state.json')
}

function normalizeStoredPanelBounds(raw) {
  const x = Math.round(Number(raw?.x))
  const y = Math.round(Number(raw?.y))
  const width = Math.round(Number(raw?.width))
  const height = Math.round(Number(raw?.height))
  if (![x, y, width, height].every(Number.isFinite)) return null
  if (width < 280 || height < 200 || width > 4000 || height > 3000) return null
  return { x, y, width, height }
}

async function ensurePanelWindowStatesLoaded() {
  if (panelWindowStatesLoaded) return panelWindowStates
  panelWindowStatesLoaded = true
  try {
    const raw = JSON.parse(await fs.readFile(getPanelWindowStatePath(), 'utf8'))
    if (raw && typeof raw === 'object') {
      for (const [panelId, bounds] of Object.entries(raw)) {
        const normalized = normalizeStoredPanelBounds(bounds)
        if (normalized) panelWindowStates[panelId] = normalized
      }
    }
  } catch {
    // 首次运行或状态文件损坏时从空状态开始
  }
  return panelWindowStates
}

function persistPanelWindowStates() {
  clearTimeout(panelWindowStateTimer)
  panelWindowStateTimer = setTimeout(() => {
    const snapshot = JSON.stringify(panelWindowStates, null, 2)
    const statePath = getPanelWindowStatePath()
    fs.mkdir(path.dirname(statePath), { recursive: true })
      .then(() => fs.writeFile(statePath, snapshot, 'utf8'))
      .catch(error => console.warn('Failed to save panel window state:', error))
  }, 300)
}

function rememberPanelWindowBounds(panelId, window) {
  if (!window || window.isDestroyed() || window.isMinimized() || window.isMaximized() || window.isFullScreen()) return
  const bounds = window.getBounds()
  const normalized = normalizeStoredPanelBounds(bounds)
  if (!normalized) return
  panelWindowStates[panelId] = normalized
  persistPanelWindowStates()
}

/**
 * 计算新面板窗口的位置/尺寸：
 * 1) 拖出时以指针位置为准（screenX/screenY）；
 * 2) 菜单/按钮打开时优先复用该面板上次的几何；
 * 3) 都没有时在主窗口旁边按面板默认尺寸落位。
 */
function resolvePanelWindowBounds(panelId, payload, ownerBounds) {
  const defaults = PANEL_WINDOW_DEFAULTS[panelId] || { width: 420, height: 560 }
  const saved = panelWindowStates[panelId]
  const pointerX = Number(payload.screenX)
  const pointerY = Number(payload.screenY)
  const hasPointer = Number.isFinite(pointerX) || Number.isFinite(pointerY)

  const width = Math.max(280, Math.round(Number(payload.width) || saved?.width || defaults.width))
  const height = Math.max(200, Math.round(Number(payload.height) || saved?.height || defaults.height))

  let x
  let y
  if (hasPointer) {
    x = Number.isFinite(pointerX) ? Math.round(pointerX) : (saved?.x ?? ownerBounds?.x ?? 80)
    y = Number.isFinite(pointerY) ? Math.round(pointerY) : (saved?.y ?? ownerBounds?.y ?? 80)
  } else if (saved && isVisibleOnAnyDisplay({ ...saved, width, height })) {
    x = saved.x
    y = saved.y
  } else if (ownerBounds) {
    x = ownerBounds.x + Math.max(24, Math.round((ownerBounds.width - width) / 2))
    y = ownerBounds.y + Math.max(24, Math.round((ownerBounds.height - height) / 3))
  } else {
    const { workArea } = screen.getPrimaryDisplay()
    x = workArea.x + Math.round((workArea.width - width) / 2)
    y = workArea.y + Math.round((workArea.height - height) / 3)
  }

  // 确保新窗口至少有一部分落在可用屏幕内（多显示器拔插后 saved 可能已失效）
  if (!isVisibleOnAnyDisplay({ x, y, width, height })) {
    const { workArea } = screen.getPrimaryDisplay()
    x = workArea.x + Math.round((workArea.width - width) / 2)
    y = workArea.y + Math.round((workArea.height - height) / 3)
  }

  return { x, y, width, height }
}

function getPopupOptions(url, mainWindow) {
  const parsedUrl = new URL(url, 'http://localhost')
  const route = (parsedUrl.hash.replace(/^#/, '').split('?')[0] || parsedUrl.pathname).toLowerCase()
  const dimensions = route === '/playerinterface'
    ? { width: 1400, height: 900, minWidth: 760, minHeight: 540 }
    : route === '/preferences'
    ? { width: 800, height: 600 }
    : route === '/stage'
      ? { width: 1440, height: 900, minWidth: 960, minHeight: 640 }
    : route === '/about'
      ? { width: 720, height: 560 }
      : route === '/console'
        ? { width: 960, height: 600 }
      : null
  if (!dimensions) return null

  const { workArea } = screen.getDisplayMatching(mainWindow.getBounds())
  return {
    ...dimensions,
    x: Math.round(workArea.x + (workArea.width - dimensions.width) / 2),
    y: Math.round(workArea.y + (workArea.height - dimensions.height) / 2),
    resizable: route === '/console' || route === '/playerinterface',
    maximizable: route === '/console' || route === '/playerinterface',
    fullscreenable: false,
  }
}

// P0-1 / SEC-5：导航守卫与弹窗许可——渲染器只允许停留在自有前端
// （本地服务器 / visunovia: 协议 / Vite dev server）；外链一律交给系统浏览器，
// 任意 URL 不再获得带特权 preload 的弹窗窗口。
//
// BUG-NAV-1：不要把 API 服务器 origin 加进来。它同时提供
// `/api/resources/file/<项目内文件>`，而项目内容（对话文本经 markdown → v-html、
// 主题自定义 HTML）可以塞一个指向 `http://127.0.0.1:32523/api/resources/file/Assets/x.html`
// 的链接；放行该 origin 就等于允许「项目页面在自己的窗口里以 preload 权限运行」——
// 那是任意文件读写 + PowerShell 的能力。窗口本身只会 load 32423（dev）或
// visunovia://app（打包），所以移除它不影响任何正常导航。
function editorOwnOrigins() {
  return isDevelopment
    ? new Set(['visunovia://app', 'http://127.0.0.1:32423', 'http://localhost:32423'])
    : new Set(['visunovia://app'])
}

function isOwnEditorUrl(url) {
  try {
    const parsed = new URL(url)
    // 自定义协议不是 WHATWG 的 special scheme，origin 会是 "null"；
    // 必须直接比较 host，否则 window.open('visunovia://app/#/...') 会被
    // 当成外链拒绝——这正是菜单“偏好设置/关于/舞台”点了没反应的原因。
    if (parsed.protocol === 'visunovia:') return parsed.hostname === 'app'
    return editorOwnOrigins().has(parsed.origin)
  } catch {
    return false
  }
}

function openExternalIfHttp(url) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') void shell.openExternal(parsed.toString())
  } catch { /* 非 http(s) 直接忽略 */ }
}

function hardenWebContents(window) {
  window.webContents.on('will-navigate', (event, url) => {
    if (isOwnEditorUrl(url)) return
    event.preventDefault()
    openExternalIfHttp(url)
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isOwnEditorUrl(url)) {
      const popupOptions = mainWindow && !mainWindow.isDestroyed() ? getPopupOptions(url, mainWindow) : null
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...(popupOptions || {}),
          webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      }
    }
    openExternalIfHttp(url)
    return { action: 'deny' }
  })
}

// R2-27：IPC 不再「谁调都行」。
// preload 把整条后端路由暴露给页面（设计如此），而 window.open 出来的舞台/预览
// 窗口也带同一份 preload。旧实现只用 event.sender 取窗口，不判断调用方是否可信，
// 于是一旦有内容能把窗口导航到非自有 origin（R2-24 的同类路径）或塞进 iframe，
// 就能拿到完整后端能力（任意读、/system/quit）。
// 这里要求：调用方必须是「自有 origin 页面」的「主 frame」，且不是 webview。
function isTrustedIpcSender(event) {
  try {
    const contents = event.sender
    if (!contents || contents.isDestroyed()) return false
    if (typeof contents.getType === 'function' && contents.getType() === 'webview') return false
    // iframe 里的页面同样拿不到预加载的桥，但显式拒绝更保险
    const frame = event.senderFrame
    if (!frame || frame !== contents.mainFrame) return false
    return isOwnEditorUrl(frame.url)
  } catch {
    return false
  }
}

function handleIpc(channel, handler) {
  return ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedIpcSender(event)) {
      console.warn(`[ipc] rejected ${channel} from untrusted sender`)
      throw new Error(`IPC request rejected (${channel}): untrusted sender`)
    }
    return handler(event, ...args)
  })
}

function normalizeStageWindowId(value) {
  const id = Number(value)
  if (!Number.isInteger(id) || id < 1 || id > MAX_STAGE_WINDOWS) {
    throw new Error(`Stage window ID must be an integer from 1 to ${MAX_STAGE_WINDOWS}`)
  }
  return id
}

function getStageWindow(id) {
  const window = stageWindows.get(id)
  return window && !window.isDestroyed() ? window : null
}

async function createStageWindow(id, command) {
  const existing = getStageWindow(id)
  if (existing) return existing

  const width = Math.max(320, Math.round(Number(command.width) || 1280))
  const height = Math.max(180, Math.round(Number(command.height) || 720))
  const window = new BrowserWindow({
    width,
    height,
    x: Number.isFinite(Number(command.x)) ? Math.round(Number(command.x)) : undefined,
    y: Number.isFinite(Number(command.y)) ? Math.round(Number(command.y)) : undefined,
    backgroundColor: '#111214',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // 安全隔离：渲染进程进入 Chromium OS 沙箱。preload 只用到 contextBridge /
      // ipcRenderer，两者在沙箱化 preload 中均可用，因此不影响现有桥接面。
      sandbox: true,
    },
  })
  window.setMenu(null)
  window.on('closed', () => stageWindows.delete(id))
  stageWindows.set(id, window)
  hardenWebContents(window)

  const entry = await resolveClientEntry()
  const url = new URL(entry.value)
  url.searchParams.set('stageWindow', String(id))
  await window.loadURL(url.toString())
  return window
}

function applyWindowBounds(window, command) {
  const bounds = window.getBounds()
  const nextBounds = {
    x: Number.isFinite(Number(command.x)) ? Math.round(Number(command.x)) : bounds.x,
    y: Number.isFinite(Number(command.y)) ? Math.round(Number(command.y)) : bounds.y,
    width: Number.isFinite(Number(command.width)) ? Math.max(320, Math.round(Number(command.width))) : bounds.width,
    height: Number.isFinite(Number(command.height)) ? Math.max(180, Math.round(Number(command.height))) : bounds.height,
  }
  window.setBounds(nextBounds)
}

function appendConsoleEntry(entry) {
  const normalizedEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    timestamp: entry?.timestamp || new Date().toISOString(),
    level: ['debug', 'info', 'success', 'warning', 'error'].includes(entry?.level) ? entry.level : 'info',
    source: String(entry?.source || 'Editor'),
    message: String(entry?.message || ''),
  }
  consoleEntries.push(normalizedEntry)
  if (consoleEntries.length > MAX_CONSOLE_ENTRIES) {
    consoleEntries.splice(0, consoleEntries.length - MAX_CONSOLE_ENTRIES)
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('console:entry', normalizedEntry)
  }
  return normalizedEntry
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'visunovia',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

function repoRoot() {
  return path.resolve(__dirname, '..', '..')
}

function canReach(url) {
  return new Promise((resolve) => {
    const request = http.get(url, (response) => {
      response.resume()
      resolve(response.statusCode >= 200 && response.statusCode < 500)
    })
    request.once('error', () => resolve(false))
    request.setTimeout(1000, () => {
      request.destroy()
      resolve(false)
    })
  })
}

async function resolveClientEntry() {
  if (clientEntry) return clientEntry
  const staticRoot = path.join(repoRoot(), 'www_build')
  const backendPort = Number.parseInt(process.env.VISUNOVIA_BACKEND_PORT || '32523', 10) || 32523
  // R2-25：只有编辑器自己的页面源可以跨域访问本地 API。
  // 打包态页面是 visunovia://app（由 server.cjs 内置放行），开发态是 Vite dev server；
  // 其余回环 origin（另一个 dev server、随手起的静态服务器、Jupyter…）一律 403。
  const devOrigins = isDevelopment ? ['http://127.0.0.1:32423', 'http://localhost:32423'] : []
  const extraOrigins = String(process.env.VISUNOVIA_ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim().replace(/\/$/, ''))
    .filter(Boolean)
  const serverOptions = {
    staticRoot,
    app,
    state: backendState,
    allowedOrigins: [...devOrigins, ...extraOrigins],
    onSceneGraphSaved: (sceneId) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mcp:scene-updated', sceneId)
    },
  }
  let usedEphemeralPort = false
  try {
    frontendServer = await startFrontendServer({ ...serverOptions, port: backendPort })
  } catch (error) {
    // P1-9：固定端口被残留进程/别的程序占用时，旧实现让 whenReady 的 promise
    // 直接 reject——没有窗口、没有错误框，用户只会觉得"点了没反应"。
    // 与播放器一致：退到内核分配的临时端口。dev 模式此时 Vite 代理仍指向
    // 32523，继续用 dev server 会连错后端，所以强制走打包前端。
    if (error?.code !== 'EADDRINUSE') throw error
    console.warn(`[editor] 后端端口 ${backendPort} 被占用，改用临时端口启动`)
    usedEphemeralPort = true
    frontendServer = await startFrontendServer({ ...serverOptions, port: 0 })
  }
  frontendStaticRoot = staticRoot

  if (isDevelopment && !usedEphemeralPort) {
    const devServerUrl = 'http://127.0.0.1:32423/'
    if (await canReach(devServerUrl)) {
      clientEntry = { kind: 'url', value: devServerUrl }
      return clientEntry
    }
  }

  clientEntry = { kind: 'url', value: 'visunovia://app/' }
  return clientEntry
}

function resolveStaticProtocolPath(url) {
  const parsed = new URL(url)
  const pathname = decodeURIComponent(parsed.pathname || '/index.html')
  const relativePath = pathname.replace(/^\/+/, '') || 'index.html'
  const root = path.resolve(frontendStaticRoot || path.join(repoRoot(), 'www_build'))
  let targetPath = path.resolve(root, relativePath)
  const relative = path.relative(root, targetPath)
  if (relative === '' || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
    targetPath = path.join(root, 'index.html')
  }
  return { root, targetPath }
}

function registerStaticProtocol() {
  protocol.handle('visunovia', async (request) => {
    const url = new URL(request.url)
    if (url.host === 'resource') {
      if (request.method !== 'GET') return new Response(null, { status: 405 })
      const origin = request.headers.get('Origin')
      if (origin && !editorOwnOrigins().has(origin)) return new Response(null, { status: 403 })
      const media = await resolveProjectMedia(url, backendState)
      if (!media) return new Response(null, { status: 404 })
      try {
        const range = request.headers.get('Range')
        const file = await net.fetch(pathToFileURL(media.filePath).href, {
          headers: range ? { Range: range } : {},
          signal: request.signal,
        })
        const headers = new Headers(file.headers)
        headers.set('Content-Type', media.contentType)
        for (const [name, value] of Object.entries(media.headers)) headers.set(name, value)
        if (origin) headers.set('Access-Control-Allow-Origin', origin)
        headers.set('Vary', 'Origin')
        return new Response(file.body, { status: file.status, headers })
      } catch {
        return new Response(null, { status: 404 })
      }
    }
    if (url.host !== 'app') return new Response(null, { status: 404 })
    const { root, targetPath } = resolveStaticProtocolPath(request.url)
    // 与 server.cjs 相同的安全头（SEC-2/P0-1）：HTML 响应附带严格 CSP
    try {
      const stat = await fs.stat(targetPath)
      const filePath = stat.isDirectory() ? path.join(targetPath, 'index.html') : targetPath
      const buffer = await fs.readFile(filePath)
      const contentType = getContentType(filePath)
      return new Response(buffer, {
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'no-cache',
          ...editorSecurityHeaders(contentType, url.pathname === PLAYER_INTERFACE_SANDBOX_PATH && stat.isFile()),
        },
      })
    } catch (error) {
      console.error('[protocol] failed to read', targetPath, error)
      const fallbackPath = path.join(root, 'index.html')
      try {
        const buffer = await fs.readFile(fallbackPath)
        return new Response(buffer, {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache',
            ...editorSecurityHeaders('text/html; charset=utf-8'),
          },
        })
      } catch (fallbackError) {
        console.error('[protocol] fallback failed', fallbackPath, fallbackError)
        return new Response('Static asset not found', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })
      }
    }
  })
}

async function createMainWindow(projectPath = '') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (projectPath) {
      const entry = await resolveClientEntry()
      void mainWindow.loadURL(buildClientUrl(entry, '/', projectPath)).catch(error => {
        console.error('Failed to load project in editor window:', error)
      })
    }
    mainWindow.show()
    mainWindow.focus()
    return mainWindow
  }
  const savedWindowState = await loadMainWindowState()
  mainWindow = new BrowserWindow({
    ...savedWindowState,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#111214',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // 安全隔离：渲染进程进入 Chromium OS 沙箱。preload 只用到 contextBridge /
      // ipcRenderer，两者在沙箱化 preload 中均可用，因此不影响现有桥接面。
      sandbox: true,
    },
  })
  mainWindow.setMenu(null)
  if (savedWindowState.isMaximized) {
    mainWindow.maximize()
  }
  mainWindow.on('resize', () => scheduleMainWindowStateSave(mainWindow))
  mainWindow.on('move', () => scheduleMainWindowStateSave(mainWindow))
  mainWindow.on('close', (event) => {
    // A detached script editor owns its Monaco buffers. Let it veto closing before
    // the host is destroyed. Close one at a time so a cancellation stops the chain.
    for (const id of ['script', 'vnscript']) {
      const panel = floatingPanelWindows.get(id)
      if (!panel || panel.isDestroyed()) continue
      event.preventDefault()
      if (!panel.__closingWithHost) {
        panel.__closingWithHost = true
        panel.close()
      }
      return
    }
    clearTimeout(windowStateSaveTimer)
    saveMainWindowState(mainWindow).catch(error => console.warn('Failed to save window state:', error))
  })

  // DATA-2：渲染器在还有未保存修改时会在 beforeunload 里阻止卸载。
  // Electron 触发 will-prevent-unload —— 此处给出原生确认框，用户选择
  // 「仍然关闭」时调用 preventDefault() 放行（否则窗口永远关不掉）。
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['取消', '仍然关闭'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: '未保存的修改',
      message: '当前场景或脚本还有尚未保存的修改。',
      detail: '自动保存可能尚未完成。选择「仍然关闭」会丢失这些修改。',
    })
    if (choice === 1) event.preventDefault()
  })

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow?.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show()
    }
    // 开发模式自动打开 DevTools
    if (isDevelopment && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.openDevTools({ mode: 'detach' })
    }
  })

  const entry = await resolveClientEntry()
  // 为 window.open() 创建的弹窗窗口配置 preload 脚本——仅限自有前端 URL（见 hardenWebContents）
  hardenWebContents(mainWindow)
  // 等待编辑器真正加载完成再返回：调用方（欢迎页打开项目）会在这之后关闭欢迎窗口，
  // 否则编辑器还在导航中就把宿主窗口关掉，会得到 ERR_FAILED 的空白编辑器。
  await mainWindow.loadURL(buildClientUrl(entry, '/', projectPath))

  mainWindow.on('closed', () => {
    mainWindow = null
    // 主窗口关闭后独立面板窗口不应成为孤儿窗口（既无法并入、也没有宿主状态）
    for (const [panelId, panelWindow] of floatingPanelWindows) {
      floatingPanelWindows.delete(panelId)
      if (panelWindow && !panelWindow.isDestroyed()) {
        panelWindow.__closingForDock = true
        panelWindow.destroy()
      }
    }
    if (!isQuitting && (!welcomeWindow || welcomeWindow.isDestroyed())) {
      void createWelcomeWindow()
    }
  })
  return mainWindow
}

async function createFileBrowserWindow() {
  if (fileBrowserWindow && !fileBrowserWindow.isDestroyed()) {
    fileBrowserWindow.show()
    fileBrowserWindow.focus()
    return fileBrowserWindow
  }
  const ownerBounds = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : undefined
  fileBrowserWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 720,
    minHeight: 480,
    x: ownerBounds ? ownerBounds.x + 48 : undefined,
    y: ownerBounds ? ownerBounds.y + 48 : undefined,
    backgroundColor: '#111214',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // 安全隔离：渲染进程进入 Chromium OS 沙箱。preload 只用到 contextBridge /
      // ipcRenderer，两者在沙箱化 preload 中均可用，因此不影响现有桥接面。
      sandbox: true,
    },
  })
  fileBrowserWindow.setMenu(null)
  fileBrowserWindow.once('ready-to-show', () => fileBrowserWindow?.show())
  fileBrowserWindow.on('closed', () => { fileBrowserWindow = null })
  hardenWebContents(fileBrowserWindow)
  const entry = await resolveClientEntry()
  await fileBrowserWindow.loadURL(buildClientUrl(entry, '/FileBrowser'))
  return fileBrowserWindow
}

function buildClientUrl(entry, route = '/', projectPath = '', query = {}) {
  const url = new URL(entry.value)
  if (projectPath) url.searchParams.set('project', projectPath)
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, String(value))
  }
  if (entry.value.startsWith('visunovia:')) {
    url.hash = route === '/' ? '/' : route
  } else {
    url.pathname = route
  }
  return url.toString()
}

async function createWelcomeWindow() {
  if (welcomeWindow && !welcomeWindow.isDestroyed()) {
    welcomeWindow.show()
    welcomeWindow.focus()
    return welcomeWindow
  }
  const entry = await resolveClientEntry()
  welcomeWindow = new BrowserWindow({
    width: 820,
    height: 520,
    minWidth: 720,
    minHeight: 460,
    backgroundColor: '#111214',
    show: false,
    autoHideMenuBar: true,
    resizable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // 安全隔离：渲染进程进入 Chromium OS 沙箱。preload 只用到 contextBridge /
      // ipcRenderer，两者在沙箱化 preload 中均可用，因此不影响现有桥接面。
      sandbox: true,
    },
  })
  welcomeWindow.setMenu(null)
  welcomeWindow.once('ready-to-show', () => {
    welcomeWindow?.show()
    if (isDevelopment && welcomeWindow && !welcomeWindow.isDestroyed()) {
      welcomeWindow.webContents.openDevTools({ mode: 'detach' })
    }
  })
  welcomeWindow.on('closed', () => {
    welcomeWindow = null
    if (!mainWindow || mainWindow.isDestroyed()) app.quit()
  })
  hardenWebContents(welcomeWindow)
  await welcomeWindow.loadURL(buildClientUrl(entry, '/Welcome'))
  return welcomeWindow
}

async function createPreferencesWindow() {
  if (preferencesWindow && !preferencesWindow.isDestroyed()) {
    preferencesWindow.show()
    preferencesWindow.focus()
    return preferencesWindow
  }
  const entry = await resolveClientEntry()
  preferencesWindow = new BrowserWindow({
    width: 800,
    height: 600,
    backgroundColor: '#111214',
    show: false,
    autoHideMenuBar: true,
    resizable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // 安全隔离：渲染进程进入 Chromium OS 沙箱。preload 只用到 contextBridge /
      // ipcRenderer，两者在沙箱化 preload 中均可用，因此不影响现有桥接面。
      sandbox: true,
    },
  })
  preferencesWindow.setMenu(null)
  preferencesWindow.once('ready-to-show', () => preferencesWindow?.show())
  preferencesWindow.on('closed', () => { preferencesWindow = null })
  hardenWebContents(preferencesWindow)
  await preferencesWindow.loadURL(buildClientUrl(entry, '/Preferences'))
  return preferencesWindow
}

async function openProjectInMainWindow(projectPath) {
  const editor = await createMainWindow(projectPath)
  editor.once('ready-to-show', () => editor.focus())
  if (welcomeWindow && !welcomeWindow.isDestroyed()) welcomeWindow.close()
}

handleIpc('backend:request', async (_event, request) => {
  if (request?.multipart !== undefined) {
    try {
      request = { ...request, data: decodeIpcMultipart(request.multipart) }
    } catch {
      return { status: 400, data: { success: false, error: '文件上传请求无效' } }
    }
  }
  const result = await handleBackendRequest(request, app, backendState)
  notifyMcpAboutEditorChange(backendState, request.method, request.url, result)
  if (result.status >= 400) {
    appendConsoleEntry({
      level: 'error',
      source: 'Node Backend',
      message: `${request.method || 'GET'} ${request.url}: ${result.data?.error || result.status}`,
    })
  } else if (request.method === 'PUT' && String(request.url || '').startsWith('/scenegraphs/')) {
    appendConsoleEntry({ level: 'success', source: 'Node Backend', message: `Scene saved: ${decodeURIComponent(String(request.url).split('/').pop() || '')}` })
  }
  return result
})
handleIpc('vnscript:setExecution', async (event, enabled) => {
  const project = backendState.currentProject
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!project?.projectPath || !window || window.isDestroyed() || typeof enabled !== 'boolean') {
    return { enabled: false, error: '没有可执行 VNScript 的活动工程' }
  }

  const service = getVnScriptService(backendState)
  try {
    if (!enabled) {
      await service.disableExecution()
      return { enabled: false }
    }

    const approved = await service.enableExecution(project.projectPath, async ({ projectRoot, bundle, digest }) => {
      if (backendState.currentProject !== project || window.isDestroyed()) return false
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning',
        title: '允许执行 VNScript？',
        message: '此工程的 VNScript 程序集将以当前系统账户的权限运行。',
        detail: [`工程 ${projectRoot}`, `程序集 ${path.relative(projectRoot, bundle)}`, `SHA-256 ${digest}`,
          '仅允许可信来源的程序集。换工程、重新编译或关闭编辑器后，需要重新确认。'].join('\n'),
        buttons: ['取消', '允许执行'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      return response === 1 && !window.isDestroyed() && backendState.currentProject === project && isTrustedIpcSender(event)
    })
    return { enabled: approved }
  } catch (error) {
    return { enabled: service.status().executionEnabled, error: error.message }
  }
})

handleIpc('console:getEntries', () => consoleEntries)
handleIpc('console:clear', () => {
  consoleEntries.length = 0
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('console:cleared')
  }
})
ipcMain.on('console:append', (event, entry) => {
  // R2-27：日志通道也做 sender 校验，避免任何非自有页面往控制台灌内容
  if (!isTrustedIpcSender(event)) return
  appendConsoleEntry(entry)
})
handleIpc('backend:getBaseUrl', () => 'visunovia://resource')

function getVoiceServiceLauncher(baseUrl) {
  return findVoiceServiceLauncher({
    baseUrl,
    isPackaged: app.isPackaged,
    appPath: repoRoot(),
    executablePath: app.getPath('exe'),
  })
}

handleIpc('voice:getServiceStatus', async () => {
  const baseUrl = process.env.VISUNOVIA_GPT_SOVITS_URL || undefined
  const [ready, launcher] = await Promise.all([
    probeVoiceService({ baseUrl }),
    getVoiceServiceLauncher(baseUrl),
  ])
  return { ready, canLaunch: launcher !== null }
})

let openingVoiceServiceLauncher = null
handleIpc('voice:openServiceLauncher', async () => {
  if (openingVoiceServiceLauncher) return openingVoiceServiceLauncher

  openingVoiceServiceLauncher = (async () => {
    const baseUrl = process.env.VISUNOVIA_GPT_SOVITS_URL || undefined
    if (await probeVoiceService({ baseUrl })) return 'ready'

    const launcher = await getVoiceServiceLauncher(baseUrl)
    if (!launcher) throw new Error('当前无法使用内置 GPT-SoVITS 启动器。')

    const error = await shell.openPath(launcher)
    if (error) throw new Error(`无法打开 GPT-SoVITS 启动器。${error}`)
    return 'opened'
  })().finally(() => { openingVoiceServiceLauncher = null })
  return openingVoiceServiceLauncher
})

handleIpc('mcp:copyToken', (event) => {
  const route = new URL(event.senderFrame.url).hash.split('?')[0].toLowerCase()
  if (route !== '#/preferences' || BrowserWindow.fromWebContents(event.sender) !== BrowserWindow.getFocusedWindow()) return false
  if (backendState.settings.McpEnabled !== true || !backendState.mcpToken) return false
  clipboard.writeText(backendState.mcpToken)
  return true
})
handleIpc('dialog:open', async (event, options = {}) => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  const selectDirectory = options.kind === 'directory'
  const extensions = Array.isArray(options.extensions)
    ? options.extensions.map(extension => String(extension).replace(/^\./, '')).filter(Boolean)
    : []
  const result = await dialog.showOpenDialog(owner, {
    title: typeof options.title === 'string' ? options.title : undefined,
    defaultPath: typeof options.defaultPath === 'string' ? options.defaultPath : undefined,
    properties: selectDirectory ? ['openDirectory', 'createDirectory'] : ['openFile'],
    filters: selectDirectory || extensions.length === 0
      ? undefined
      : [{ name: options.filterName || 'Supported files', extensions }, { name: 'All files', extensions: ['*'] }],
  })
  return result.canceled ? null : result.filePaths[0] || null
})
let exportingGame = false
handleIpc('project:export-native', async event => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (process.platform !== 'win32' || process.arch !== 'x64' || !owner || owner !== mainWindow ||
      !backendState.currentProject?.projectPath || exportingGame) return null
  const projectDir = backendState.currentProject.projectPath
  const current = () => !owner.isDestroyed() && isTrustedIpcSender(event) && backendState.currentProject?.projectPath === projectDir
  exportingGame = true
  try {
    const { exportNative, findTemplate, hasSdl3, plainNotice } = require('../player-desktop/lib/exportNative.cjs')
    let templateDir = await findTemplate()
    if (!templateDir) {
      const selected = await dialog.showOpenDialog(owner, {
        title: '选择可信的 Windows 原生播放器模板目录（含 native-template.json）',
        properties: ['openDirectory'],
      })
      if (selected.canceled || !selected.filePaths[0] || !current()) return null
      templateDir = selected.filePaths[0]
    }
    const destination = await dialog.showSaveDialog(owner, {
      title: '导出 Windows x64 原生试玩版',
      defaultPath: path.join(path.dirname(projectDir), path.basename(projectDir) + '-native-win-x64'),
      buttonLabel: '导出到新文件夹',
    })
    if (destination.canceled || !destination.filePath || !current()) return null
    const { chooseExportAccess, chooseRecipientPem } = require('./lib/exportAccess.cjs')
    const sdl3Available = await hasSdl3(templateDir)
    if (!current()) return null
    const access = await chooseExportAccess(owner, { native: true, sdl3Available })
    if (!access || !current()) return null
    const recipientPem = access.recipientBound ? await chooseRecipientPem(owner) : undefined
    if (recipientPem === null || !current()) return null
    const result = await exportNative({
      projectDir, outputDir: destination.filePath, templateDir, passphrase: access.passphrase, loose: access.loose,
      recipientPem, windowClass: access.windowClass, sdl3: access.sdl3, split: access.split,
      async confirm({ scenes, scripts, warnings, themed, themeSummary, windowClass, sdl3, protection, encrypted, recipientBound, split, scriptBackend }) {
        if (!current()) return false
        if (access.loose && scripts) throw new Error('明文测试仅支持不含 C# 脚本的工程。请改用加密导出。')
        if (scripts && scriptBackend !== 'aot') throw new Error('含 C# 脚本的工程必须使用 NativeAOT 导出。')
        if (Boolean(recipientBound) !== access.recipientBound) throw new Error('接收方绑定状态与所选设置不符，已取消导出。')
        const choice = await dialog.showMessageBox(owner, {
          type: encrypted ? 'question' : 'warning', title: '确认导出原生试玩版',
          message: {
            auto: recipientBound
              ? '已选择绑定接收方。定向版 game.vnpkg 需要目标电脑上指定 Windows 账户的密钥，玩家可免口令离线运行。'
              : '已选择免口令加密。公开版 game.vnpkg 绑定本次导出的播放器，请将整个导出目录一并分发。',
            password: '游戏内容将加密为 game.vnpkg。请将启动口令单独告知玩家。',
            loose: plainNotice,
          }[protection],
          detail: [
            scenes + ' 个场景，' + scripts + ' 份 VNScript。',
            [themed ? '项目主题' : '默认主题', sdl3 ? 'Direct2D + SDL3' : 'Direct2D + Win32'].join(' · '),
            ...(themeSummary ? [themeSummary] : []),
            '窗口类名为 ' + windowClass,
            ...(split ? ['自动分卷（128 MiB）。小包只生成 game.vnpkg。大型素材写入 Game.Data/Assets.Part*.vnpkg，主题和游戏各满 8 MiB 时另有 Game.Data/Theme.Part*.vnpkg。请压缩整个导出目录。'] : []),
            '播放器使用 NativeAOT，玩家无需预装 .NET。',
            ...(scripts ? ['请确认 C# 脚本来源可信。开发机需安装 .NET SDK、MSVC 和 Windows SDK。'] : []),
            ...warnings, destination.filePath,
          ].join('\n'),
          buttons: ['取消', encrypted ? '导出加密包' : '导出明文试玩版'], defaultId: 0, cancelId: 0,
        })
        return choice.response === 1 && current()
      },
    })
    if (!result) return null
    shell.showItemInFolder(result.executablePath)
    return { outputDir: result.outputDir, runtime: result.runtime }
  } finally {
    exportingGame = false
  }
})

handleIpc('project:export-game', async (event, target) => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (owner !== mainWindow || !backendState.currentProject?.projectPath || exportingGame) return null
  const projectDir = backendState.currentProject.projectPath
  const web = target === 'web'
  const mobile = target === 'mobile'
  const browserTemplate = web || mobile
  const baseName = path.basename(projectDir)
  exportingGame = true
  try {
    if (target === 'preview') {
      const { resolvePlayerTemplate } = require('../player-desktop/lib/exportGame.cjs')
      let player
      try {
        player = resolvePlayerTemplate()
      } catch (error) {
        if (error.code !== 'EPLAYER_TEMPLATE_MISSING') throw error
        const selection = await dialog.showOpenDialog(owner, { title: '选择已解包的桌面 Player 模板', properties: ['openDirectory'] })
        if (selection.canceled || !selection.filePaths[0]) return null
        player = resolvePlayerTemplate(selection.filePaths[0])
      }
      if (backendState.currentProject?.projectPath !== projectDir) throw new Error('当前工程已切换，请重新预览')
      const id = crypto.createHash('sha256').update(projectDir).digest('hex').slice(0, 20)
      const testProfile = path.join(app.getPath('userData'), 'test-player', id)
      const { resolveHostLaunch } = require('./lib/vnscript/host.cjs')
      const compiler = resolveHostLaunch({ appPath: app.getAppPath() })
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      if (compiler?.command === 'dotnet') env.VISUNOVIA_SCRIPT_COMPILER_DLL = compiler.args[0]
      else if (compiler?.command) env.VISUNOVIA_SCRIPT_HOST = compiler.command
      const child = spawn(player.executable, ['--project', projectDir, `--user-data-dir=${testProfile}`], {
        cwd: path.dirname(player.executable), env, stdio: 'ignore', windowsHide: true,
      })
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
      child.unref()
      return { preview: true }
    }
    const destination = await dialog.showSaveDialog(owner, {
      title: mobile ? '导出移动端项目' : web ? '导出网页游戏' : '导出桌面游戏',
      defaultPath: path.join(path.dirname(projectDir), `${baseName}-${mobile ? 'mobile' : web ? 'web' : 'release'}`),
      buttonLabel: '导出到新文件夹',
    })
    if (destination.canceled || !destination.filePath) return null
    if (backendState.currentProject?.projectPath !== projectDir) throw new Error('当前工程已切换，请重新导出')
    const options = { projectDir, outputDir: destination.filePath }
    if (!browserTemplate) {
      const { chooseExportAccess } = require('./lib/exportAccess.cjs')
      const access = await chooseExportAccess(owner)
      if (!access || owner.isDestroyed() || !isTrustedIpcSender(event)) return null
      if (backendState.currentProject?.projectPath !== projectDir) throw new Error('当前工程已切换，请重新导出')
      options.passphrase = access.passphrase
    }
    const writeGame = mobile
      ? require('../player-desktop/lib/exportMobile.cjs').exportMobile
      : web
      ? require('../player-desktop/lib/exportWeb.cjs').exportWeb
      : require('../player-desktop/lib/exportGame.cjs').exportGame
    let result
    try {
      result = await writeGame(options)
    } catch (error) {
      if (error.code !== (browserTemplate ? 'EWEB_TEMPLATE_MISSING' : 'EPLAYER_TEMPLATE_MISSING')) throw error
      const template = await dialog.showOpenDialog(owner, {
        title: browserTemplate ? '选择 Player 前端构建目录' : '选择已解包的桌面 Player 模板',
        properties: ['openDirectory'],
      })
      if (template.canceled || !template.filePaths[0]) return null
      if (backendState.currentProject?.projectPath !== projectDir) throw new Error('当前工程已切换，请重新导出')
      result = await writeGame({ ...options, [browserTemplate ? 'rendererDir' : 'playerTemplateDir']: template.filePaths[0] })
    }
    shell.showItemInFolder(result.executablePath)
    return { outputDir: result.outputDir }
  } finally {
    exportingGame = false
  }
})
handleIpc('shell:openExternal', async (_event, url) => {
  const parsedUrl = new URL(url)
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Only HTTPS external links are allowed')
  }
  await shell.openExternal(parsedUrl.toString())
})
handleIpc('window:setTitle', (event, title) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (window && typeof title === 'string') {
    window.setTitle(title)
  }
})
handleIpc('welcome:openProject', async (_event, projectPath) => {
  const normalizedPath = String(projectPath || '').trim()
  if (!normalizedPath) throw new Error('Project path is required')
  await openProjectInMainWindow(normalizedPath)
})
handleIpc('welcome:openEditor', async () => {
  const editor = await createMainWindow()
  editor.show()
  editor.focus()
  if (welcomeWindow && !welcomeWindow.isDestroyed()) welcomeWindow.close()
})
handleIpc('welcome:openPreferences', async () => {
  await createPreferencesWindow()
})
handleIpc('window:openFileBrowser', async () => {
  await createFileBrowserWindow()
})
handleIpc('theme:broadcast', (event, payload = {}) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win || win.isDestroyed()) continue
    if (win.webContents === event.sender || win.webContents.isDestroyed()) continue
    win.webContents.send('theme:updated', payload)
  }
  return { ok: true }
})
handleIpc('stage:window-command', async (_event, command = {}) => {
  const type = String(command.type || '')
  const id = normalizeStageWindowId(command.targetWindow)
  let window = getStageWindow(id)

  if (type === 'createWindow') {
    await createStageWindow(id, command)
    return
  }
  if (!window) throw new Error(`Stage window ${id} does not exist`)

  if (type === 'closeWindow') {
    window.close()
  } else if (type === 'showWindow') {
    window.show()
    window.focus()
  } else if (type === 'hideWindow') {
    window.hide()
  } else if (type === 'moveWindow' || type === 'resizeWindow') {
    applyWindowBounds(window, command)
  } else if (type === 'setWindowAlwaysOnTop') {
    window.setAlwaysOnTop(Boolean(command.alwaysOnTop))
  } else {
    throw new Error(`Unsupported stage window command: ${type}`)
  }
})
handleIpc('stage:extension-event', (_event, payload = {}) => {
  const event = {
    name: String(payload.name || ''),
    args: Array.isArray(payload.args) ? payload.args : [],
  }
  if (!event.name) throw new Error('Extension event name is required')
  for (const window of stageWindows.values()) {
    if (!window.isDestroyed()) window.webContents.send('stage:extension-event', event)
  }
})

// 面板独立窗口（浏览器式标签页拖出）：创建只渲染指定面板的 BrowserWindow
handleIpc('panels:open-window', async (event, payload = {}) => {
  const panelId = String(payload.panelId || '')
  if (!panelId) throw new Error('panelId is required')
  if (floatingPanelWindows.has(panelId)) {
    const existing = floatingPanelWindows.get(panelId)
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
      return { ok: true, alreadyOpen: true }
    }
    floatingPanelWindows.delete(panelId)
  }

  await ensurePanelWindowStatesLoaded()
  const owner = BrowserWindow.fromWebContents(event.sender)
  const ownerBounds = owner && !owner.isDestroyed() ? owner.getBounds() : undefined
  const bounds = resolvePanelWindowBounds(panelId, payload, ownerBounds)

  const window = new BrowserWindow({
    ...bounds,
    minWidth: 280,
    minHeight: 200,
    title: String(payload.title || 'Visunovia'),
    backgroundColor: '#111214',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // 安全隔离：渲染进程进入 Chromium OS 沙箱。preload 只用到 contextBridge /
      // ipcRenderer，两者在沙箱化 preload 中均可用，因此不影响现有桥接面。
      sandbox: true,
    },
  })
  window.setMenu(null)
  floatingPanelWindows.set(panelId, window)
  hardenWebContents(window)
  if (panelId === 'script' || panelId === 'vnscript') {
    window.webContents.on('will-prevent-unload', event => {
      const choice = dialog.showMessageBoxSync(window, {
        type: 'warning', title: '未保存的修改', buttons: ['取消', '放弃修改'],
        defaultId: 0, cancelId: 0, noLink: true,
        message: '脚本还有未保存的修改。取消后可以返回编辑器保存。',
      })
      if (choice === 1) event.preventDefault()
      else {
        window.__closingWithHost = false
        window.__closingForDock = false
      }
    })
  }
  window.once('ready-to-show', () => {
    if (!window.isDestroyed()) window.show()
  })
  window.on('move', () => rememberPanelWindowBounds(panelId, window))
  window.on('resize', () => rememberPanelWindowBounds(panelId, window))
  window.on('close', () => rememberPanelWindowBounds(panelId, window))
  window.on('closed', () => {
    floatingPanelWindows.delete(panelId)
    const main = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
    if (main) main.webContents.send(window.__closingForDock ? 'panels:dock-back' : 'panels:floating-closed', panelId)
    if (main && window.__closingWithHost) setImmediate(() => {
      if (!main.isDestroyed()) main.close()
    })
  })

  const entry = await resolveClientEntry()
  const url = new URL(entry.value)
  if (url.protocol === 'visunovia:') {
    url.hash = `/panel?panel=${encodeURIComponent(panelId)}`
  } else {
    url.pathname = '/panel'
    url.searchParams.set('panel', panelId)
  }
  await window.loadURL(url.toString())
  return { ok: true }
})

// 只有在窗口确实关闭后才恢复停靠。取消关闭时仍由原窗口持有草稿。
handleIpc('panels:dock-back', async (_event, payload = {}) => {
  const panelId = String(payload.panelId || '')
  const floating = floatingPanelWindows.get(panelId)
  if (floating && !floating.isDestroyed()) {
    floating.__closingForDock = true
    floating.close()
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('panels:dock-back', panelId)
  }
  return { ok: true }
})

// 面板窗口置顶（独立检查器浮在画布/舞台之上时很有用）。仅对已存在的面板窗口生效。
handleIpc('panels:set-always-on-top', async (_event, payload = {}) => {
  const panelId = String(payload.panelId || '')
  const window = floatingPanelWindows.get(panelId)
  if (!window || window.isDestroyed()) return { ok: false, reason: 'panel window not found' }
  const alwaysOnTop = Boolean(payload.alwaysOnTop)
  window.setAlwaysOnTop(alwaysOnTop)
  return { ok: true, alwaysOnTop }
})

// System.* 自定义事件脚本调用：Toast 系统通知 / PowerShell 脚本执行
// 仅暴露给自有渲染器（contextIsolation），不经 HTTP 端点
//
// SEC-3：PowerShell 属于「工程文件 = 可执行文件」的高危通道。打开陌生工程
// 并预览就能触发脚本执行。因此执行前必须在主进程弹出确认对话框、完整展示
// 脚本内容；用户可勾选「本会话不再询问（相同脚本）」——确认按脚本哈希记录，
// 会话结束即失效，且永不落盘。
const SESSION_SCRIPT_CONSENT = new Set()

function scriptConsentKey(script) {
  return crypto.createHash('sha256').update(String(script)).digest('hex')
}

async function confirmScriptExecution(senderWindow, script) {
  const key = scriptConsentKey(script)
  if (SESSION_SCRIPT_CONSENT.has(key)) return true
  if (!senderWindow || senderWindow.isDestroyed()) return false
  const { response, checkboxChecked } = await dialog.showMessageBox(senderWindow, {
    type: 'warning',
    buttons: ['取消', '允许执行'],
    defaultId: 0,
    cancelId: 0,
    checkboxLabel: '本会话内相同的脚本不再询问',
    checkboxChecked: false,
    title: '允许执行系统命令？',
    message: '工程内的自定义事件脚本要求执行本地 PowerShell 命令。',
    detail: `脚本内容：\n${script.slice(0, 2000)}${script.length > 2000 ? '\n…（已截断）' : ''}\n\n只应允许你信任的工程执行。`,
    noLink: true,
  })
  if (response !== 1) return false
  if (checkboxChecked) SESSION_SCRIPT_CONSENT.add(key)
  return true
}

handleIpc('system:command', async (event, payload = {}) => {
  const name = String(payload.name || '')
  const args = payload.args || {}

  if (name === 'Toast') {
    if (!Notification.isSupported()) {
      return { ok: false, failed: true, output: '当前系统不支持通知' }
    }
    const notification = new Notification({
      title: String(args.title || 'Visunovia').slice(0, 120),
      body: String(args.message || '').slice(0, 500),
      timeoutType: Number(args.durationMs) > 0 ? 'default' : 'never',
    })
    notification.show()
    return { ok: true }
  }

  if (name === 'PowerShell') {
    const script = String(args.script || '')
    if (!script.trim()) {
      return { ok: false, failed: true, output: 'PowerShell 脚本为空' }
    }
    // SEC-3：无用户确认不执行（对话框展示脚本全文）
    const allowed = await confirmScriptExecution(BrowserWindow.fromWebContents(event.sender), script)
    if (!allowed) {
      return { ok: false, failed: true, output: '用户拒绝执行该脚本' }
    }
    const shellCommand = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
    try {
      const { stdout, stderr } = await execFileAsync(
        shellCommand,
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 },
      )
      return { ok: true, output: stdout || stderr || '(无输出)' }
    } catch (error) {
      const output = (typeof error.stdout === 'string' && error.stdout)
        || (typeof error.stderr === 'string' && error.stderr)
        || error.message
      return { ok: false, failed: true, output: String(output).slice(0, 4000) }
    }
  }

  throw new Error(`Unsupported system command: ${name}`)
})

app.whenReady().then(() => {
  // PLG-11：兜底未处理的 promise rejection，避免默认行为终止主进程
  process.on('unhandledRejection', (reason) => {
    console.error('[editor] unhandledRejection:', reason)
  })
  // Windows Toast 通知需要 AppUserModelId
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.visunovia.editor')
  }
  Menu.setApplicationMenu(null)
  registerStaticProtocol()
  return createWelcomeWindow()
}).catch((error) => {
  // 启动阶段失败（端口、静态资源、协议注册）必须让用户看见，而不是留下一个没有窗口的进程。
  console.error('[editor] 启动失败:', error)
  try {
    dialog.showErrorBox('无法启动 Visunovia 编辑器', `${error?.code ? `[${error.code}] ` : ''}${error?.message || error}`)
  } finally {
    app.quit()
  }
})

app.on('window-all-closed', () => {
  if (frontendServer) frontendServer.close()
  if (process.platform !== 'darwin') app.quit()
})

let scriptsDisposedForQuit = false
let stoppingScriptsForQuit = false
app.on('before-quit', (event) => {
  isQuitting = true
  if (scriptsDisposedForQuit || !backendState.vnScriptService) return
  event.preventDefault()
  if (stoppingScriptsForQuit) return
  stoppingScriptsForQuit = true
  void backendState.vnScriptService.dispose().finally(() => {
    scriptsDisposedForQuit = true
    app.quit()
  })
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWelcomeWindow()
})
