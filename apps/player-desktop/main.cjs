// Visunovia Player 主进程。
// 用法：
//   VISUNOVIA_GAME_PASSPHRASE=<口令> VisunoviaPlayer.exe <game.vnpkg>   推荐：口令走环境变量
//   VisunoviaPlayer.exe <game.vnpkg> [--passphrase <口令>]   加载加密游戏包（兼容；口令可见于命令行）
//   VisunoviaPlayer.exe --project <项目目录>                  开发模式（未加密项目目录）
//   VisunoviaPlayer.exe --selftest <game.vnpkg>              无 GUI：容器/场景静态校验
//   VisunoviaPlayer.exe --headless-run <game.vnpkg> [--routes <routes.json>]
//   --fast                                                    关闭打字机动画（自动化测试用）
'use strict'

const { app, BrowserWindow, ipcMain, dialog } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { embeddedGame, loadEmbeddedBinding } = require('./lib/embeddedGame.cjs')
const { cleanupStaleMediaCaches } = require('./lib/mediaRangeCache.cjs')

const embeddedBinding = app.isPackaged ? loadEmbeddedBinding() : null
const embedded = app.isPackaged ? embeddedGame(process.resourcesPath) : null
if (embeddedBinding?.sharded && (!embedded?.sharded || embedded.packageId !== embeddedBinding.packageId)) {
  throw Object.assign(new Error('发行信息缺失或与内置作品不匹配'), { code: 'EBINDING' })
}
const savesRoot = app.getPath('userData')
const headlessMode = process.argv.includes('--selftest') || process.argv.includes('--headless-run')

function embeddedSecurityOptions(targetPackagePath) {
  if (Boolean(embedded?.sharded) !== Boolean(embeddedBinding?.sharded)) {
    const error = new Error('分片游戏与播放器的内置绑定不匹配')
    error.code = 'EBINDING'
    throw error
  }
  if (!embeddedBinding) return {}
  if (embedded && targetPackagePath && path.resolve(targetPackagePath) !== path.resolve(embedded.packagePath)) {
    throw new Error('独立发行版仅允许加载内置受保护的游戏包')
  }
  if (embeddedBinding.openEmbeddedSource) {
    if (!embeddedBinding.unlockId || headlessMode) return { openEmbeddedSource: embeddedBinding.openEmbeddedSource }
    const { createOfflineUnlockCache } = require('./lib/offlineUnlockCache.cjs')
    const cache = createOfflineUnlockCache({
      safeStorage: require('electron').safeStorage,
      userData: app.getPath('userData'),
      releaseId: embeddedBinding.unlockId,
    })
    return { openEmbeddedSource: (options) => embeddedBinding.openEmbeddedSource({ ...options, cache }) }
  }
  if (embeddedBinding.sharded && embedded?.shardedDir) {
    return {
      shardedDir: embedded.shardedDir,
      metaKey32: embeddedBinding.getMetaKey(),
      transformBuffer: embeddedBinding.transformBuffer,
      expectedMetaSha256: embeddedBinding.metaSha256,
      privateKeyDer: embeddedBinding.getPrivateKeyDer(),
      publisherPublicKeyRaw: embeddedBinding.publisherPublicKeyRaw,
      requireSignature: true,
    }
  }
  return {
    privateKeyDer: embeddedBinding.getPrivateKeyDer(),
    publisherPublicKeyRaw: embeddedBinding.publisherPublicKeyRaw,
    requireSignature: true,
    expectedSha256: embeddedBinding.packageSha256,
  }
}

let mainWindow = null
let serverHandle = null
let sourceHandle = null
let vnScripts = null
let secondInstanceNoticeOpen = false

function repoRoot() {
  return path.resolve(__dirname, '..', '..')
}

function parseArgValue(name) {
  const index = process.argv.indexOf(name)
  const value = index >= 0 ? process.argv[index + 1] : null
  return value && !value.startsWith('--') ? value : null
}

/**
 * 口令优先级：环境变量 > --passphrase > 无（交给密码框）。
 * 纯函数，便于测试；argv 作为兼容路径仍可用，但必须提醒其暴露面。
 */
function pickGamePassphrase(environmentValue, argumentValue, warn = console.warn) {
  if (typeof environmentValue === 'string' && environmentValue !== '') return environmentValue
  if (argumentValue) {
    warn('[Visunovia Player] 通过 --passphrase 传入的口令可能在进程命令行中可见，其他进程可以读取；建议改用环境变量 VISUNOVIA_GAME_PASSPHRASE。')
    return argumentValue
  }
  return null
}

function readGamePassphrase() {
  return pickGamePassphrase(process.env.VISUNOVIA_GAME_PASSPHRASE, parseArgValue('--passphrase'))
}

function positionalPackagePath() {
  const skip = new Set(
    [parseArgValue('--headless-run'), parseArgValue('--selftest'), parseArgValue('--project'), parseArgValue('--passphrase'), parseArgValue('--routes')]
      .filter(Boolean)
      .map((value) => value.toLowerCase()),
  )
  return process.argv.slice(1)
    .find((argument) => argument.toLowerCase().endsWith('.vnpkg') && !skip.has(argument.toLowerCase())) || null
}

// 无界面模式在 `app.exit()` 前必须把报告同步写到 stdout：stdout 是管道时，
// console.log 的异步 flush 可能还没完成进程就退出，CI 解析到空/截断 JSON。
function writeHeadlessReport(report) {
  const text = `${JSON.stringify(report)}\n`
  try {
    fs.writeSync(1, text)
  } catch {
    process.stdout.write(text)
  }
}

// 无界面模式在主进程静态校验；动态过图在独立子进程解释图数据和受限指令。
async function runHeadless() {
  const selftest = process.argv.includes('--selftest')
  const packagePath = parseArgValue(selftest ? '--selftest' : '--headless-run') || embedded?.packagePath
  if (!packagePath) {
    console.error('[Player] headless 模式需要 --selftest <pkg> 或 --headless-run <pkg>')
    app.exit(2)
    return
  }
  const passphrase = readGamePassphrase()
  const routes = parseArgValue('--routes')
  const { openSource, PackageError } = require('./lib/source.cjs')
  const report = { mode: selftest ? 'selftest' : 'headless-run', package: path.resolve(packagePath), ok: false }

  try {
    if (process.argv.includes('--routes') && (!routes || selftest)) throw new Error('--routes 需要指定路线文件，并与 --headless-run 一起使用')
    const resolvedPackage = path.resolve(packagePath)
    const secOptions = embeddedSecurityOptions(resolvedPackage)
    const source = await openSource({ packagePath: resolvedPackage, passphrase, savesRoot, ...secOptions })
    try {
      const manifest = source.manifest
      report.title = manifest.title
      report.packageId = source.packageId
      report.scenes = manifest.scenes
      if (selftest) await source.readPlayerInterface()

      // 独立版在 ASAR 内保留仓库的相对目录，通用模板使用外部 core 目录。
      const localEngine = path.join(repoRoot(), 'Visunovia.Core', 'src', 'index.mjs')
      const enginePath = embeddedBinding?.sealed || fs.existsSync(localEngine)
        ? localEngine : path.join(process.resourcesPath || '', 'core', 'index.mjs')
      const engine = await import(require('node:url').pathToFileURL(enginePath).href)

      // 静态校验所有场景（不执行包内代码）
      const sceneReports = Object.create(null)
      for (const sceneId of manifest.scenes) {
        const graph = engine.normalizeSceneGraph(await source.readScene(sceneId), sceneId)
        const problems = engine.validateSceneGraph(graph)
        sceneReports[sceneId] = { problems }
      }
      report.static = sceneReports

      if (selftest) {
        // PKG-6：空包不再通过——至少要有一个场景
        if (!Array.isArray(manifest.scenes) || manifest.scenes.length === 0) {
          report.error = '包内没有任何场景，校验失败'
          writeHeadlessReport(report)
          app.exit(1)
          return
        }
        report.ok = Object.values(sceneReports).every((item) => item.problems.length === 0)
      } else if (embeddedBinding) {
        // 独立加固版已通过 Electron Fuses 禁用 RunAsNode，在当前进程执行无界面过图
        const { runWalkthroughWithSource } = require('./lib/headlessWorker.cjs')
        const walkthrough = await runWalkthroughWithSource(engine, source, routes)
        report.walkthrough = walkthrough.scenes || {}
        report.routes = walkthrough.routes || []
        report.coverage = walkthrough.coverage || {}
        report.ok = report.routes.length > 0 && report.routes.every((route) => route.ok === true)
      } else {
        // 动态过图：子进程执行，父进程判定
        const walkthrough = await runWalkthroughInChild(resolvedPackage, passphrase, routes, enginePath, report)
        report.walkthrough = walkthrough.scenes || {}
        report.routes = walkthrough.routes || []
        report.coverage = walkthrough.coverage || {}
        report.ok = report.routes.length > 0 && report.routes.every((route) => route.ok === true)
      }
      writeHeadlessReport(report)
      app.exit(report.ok ? 0 : 1)
    } finally {
      await source.close()
    }
  } catch (error) {
    report.ok = false
    report.error = `${error?.code || ''} ${error?.message || error}`.trim()
    writeHeadlessReport(report)
    app.exit(error instanceof PackageError ? 3 : 1)
  }
}

// 独立 Node 子进程提供过图超时控制。失败退出或无完整报告时判失败。
const WALKTHROUGH_TIMEOUT_MS = 3 * 60 * 1000
const WALKTHROUGH_MARKER = '__VNPKG_WALKTHROUGH__'

function runWalkthroughInChild(packagePath, passphrase, routes, enginePath, report) {
  return new Promise((resolve) => {
    const { spawn } = require('node:child_process')
    const workerPath = path.join(__dirname, 'lib', 'headlessWorker.cjs')
    const args = [workerPath, packagePath]
    if (passphrase) args.push('--passphrase', passphrase)
    if (routes) args.push('--routes', path.resolve(routes))
    const child = spawn(process.execPath, args, {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VISUNOVIA_ENGINE_PATH: enginePath },
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (walkthrough) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(walkthrough)
    }
    const timer = setTimeout(() => {
      child.kill()
      report.walkthroughError = `过图子进程超过 ${WALKTHROUGH_TIMEOUT_MS}ms 未完成，已被终止`
      finish({})
    }, WALKTHROUGH_TIMEOUT_MS)
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      report.walkthroughError = `过图子进程启动失败: ${error.message}`
      finish({})
    })
    child.on('close', (code) => {
      const markerIndex = stdout.indexOf(WALKTHROUGH_MARKER)
      if (markerIndex < 0) {
        report.walkthroughError = `过图子进程未产出报告（exit=${code}）${stderr ? `: ${stderr.slice(0, 500)}` : ''}`
        finish({})
        return
      }
      const line = stdout.slice(markerIndex + WALKTHROUGH_MARKER.length).split('\n', 1)[0]
      try {
        const childReport = JSON.parse(line)
        if (childReport.fatal) {
          report.walkthroughError = `过图子进程内部失败: ${childReport.fatal}`
          finish({})
          return
        }
        if (code !== 0 || childReport.completed !== true || !childReport.scenes
          || typeof childReport.scenes !== 'object' || Array.isArray(childReport.scenes) || !Array.isArray(childReport.routes)) {
          report.walkthroughError = `过图子进程报告未完成（exit=${code}）`
          finish({})
          return
        }
        finish(childReport)
      } catch {
        report.walkthroughError = `过图子进程报告无法解析（exit=${code}）`
        finish({})
      }
    })
  })
}

function resolveStaticRoot() {
  // 打包态：extraResources/www_player_build；开发态：仓库 www_player_build（需先构建前端）
  const packed = path.join(process.resourcesPath || '', 'www_player_build')
  if (fs.existsSync(packed)) return packed
  return path.join(repoRoot(), 'www_player_build')
}

async function createPlayerWindow(source, sessionToken = null) {
  const preloadPath = path.join(__dirname, 'preload.cjs')
  const icon = process.platform === 'linux' && embedded ? path.join(process.resourcesPath, 'visunovia-game', 'icon.png') : null
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 960,
    minHeight: 540,
    fullscreenable: true,
    title: source.manifest.title || 'Visunovia Player',
    ...(icon && fs.existsSync(icon) ? { icon } : {}),
    backgroundColor: '#000000',
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // SEC-5：preload 不再持完整 Node 权限（ipcRenderer/contextBridge 均可用）
      ...(embeddedBinding ? { devTools: false } : {}),
    },
  })
  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => { mainWindow = null })
  hardenWebContents(mainWindow, sessionToken)

  const target = new URL(serverHandle.url)
  target.searchParams.set('mode', source.kind)
  if (process.argv.includes('--fast')) target.searchParams.set('fast', '1')
  await mainWindow.loadURL(target.toString())
}

// SEC-5 / P0-6c：渲染进程只能停留在内容服务器的游戏入口页。
// 旧实现只比较 origin，于是包内 HTML（/api/player/asset/**.html）也算「同源」，
// 页面上一句 location.assign 就能得到一个没有 CSP、可外联、可读存档 API 的文档。
// 这里把可导航的 pathname 收紧到入口页，查询参数只允许播放器自己使用的 mode/fast。
const ALLOWED_NAVIGATION_PATHS = new Set(['/', '/index.html'])
const ALLOWED_NAVIGATION_PARAMS = new Set(['mode', 'fast'])

function isAllowedPlayerNavigation(url, allowedOrigin) {
  if (!allowedOrigin) return false
  let target
  try {
    target = new URL(url)
  } catch {
    return false
  }
  if (target.origin !== allowedOrigin) return false
  if (!ALLOWED_NAVIGATION_PATHS.has(target.pathname)) return false
  for (const key of target.searchParams.keys()) {
    if (!ALLOWED_NAVIGATION_PARAMS.has(key)) return false
  }
  return true
}

function hardenWebContents(window, sessionToken = null) {
  const allowedOrigin = () => {
    try { return new URL(serverHandle?.url || 'about:blank').origin } catch { return null }
  }
  const origin = allowedOrigin()
  if (sessionToken && origin) {
    window.webContents.session.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
      callback({
        requestHeaders: {
          ...details.requestHeaders,
          'X-Visunovia-Session': sessionToken,
        },
      })
    })
  }
  if (embeddedBinding) {
    window.webContents.on('before-input-event', (event, input) => {
      const key = String(input.key || '').toLowerCase()
      if (key === 'f12' || ((input.control || input.meta) && input.shift && ['i', 'j', 'c'].includes(key))) {
        event.preventDefault()
      }
    })
  }
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedPlayerNavigation(url, allowedOrigin())) event.preventDefault()
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
}

// P1-10：单实例第二次打开。旧实现只改窗口标题，画面/存档仍是旧包，玩家会以为
// 新包已启动。现在不碰标题：同一个包只聚焦，不同包提示「已有游戏在运行」。
function resolveRunningPackagePath() {
  const source = sourceHandle
  if (!source) return null
  if (source.kind === 'package') {
    const filePath = source.reader?.filePath
    return filePath ? path.resolve(filePath) : null
  }
  if (source.kind === 'project') return path.resolve(source.projectRoot)
  return null
}

function samePackagePath(left, right) {
  if (!left || !right) return false
  const a = path.resolve(left)
  const b = path.resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

let currentSessionToken = null

async function startGui(source) {
  const { createPlayerServer } = require('./lib/contentServer.cjs')
  currentSessionToken = crypto.randomBytes(32).toString('hex')
  // BUG-PORT-1：固定端口被占用时（同一台机器上开第二个播放器、或别的程序占了
  // 32524）旧的 createPlayerServer 会直接 reject，而 whenReady 的回调没有 catch，
  // 结果就是「点了没反应」——没有窗口也没有错误提示。先试固定端口，再退到临时端口。
  try {
    serverHandle = await createPlayerServer({
      port: 32524,
      staticRoot: resolveStaticRoot(),
      source,
      sessionToken: currentSessionToken,
      staticContainer: embeddedBinding?.uiContainer || null,
    })
  } catch (error) {
    if (error?.code !== 'EADDRINUSE') throw error
    serverHandle = await createPlayerServer({
      port: 0,
      staticRoot: resolveStaticRoot(),
      source,
      sessionToken: currentSessionToken,
      staticContainer: embeddedBinding?.uiContainer || null,
    })
  }

  ipcMain.removeHandler('player:invoke-vnscript')
  ipcMain.handle('player:invoke-vnscript', async (event, scriptRef, eventData) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender)
    const frame = event.senderFrame
    if (!senderWindow || senderWindow !== mainWindow || !frame || frame !== event.sender.mainFrame) {
      throw new Error('VNScript 请求必须来自播放器主页面')
    }
    const senderUrl = new URL(frame.url)
    const appUrl = new URL(serverHandle.url)
    if (senderUrl.origin !== appUrl.origin || senderUrl.pathname !== appUrl.pathname) {
      throw new Error('VNScript 请求必须来自播放器主页面')
    }
    if (scriptRef === null) return vnScripts?.reset()
    if (!vnScripts) {
      const { PlayerVnScripts } = require('./lib/vnscript-release.cjs')
      vnScripts = new PlayerVnScripts(source, {
        resourcesPath: process.resourcesPath,
        appPath: repoRoot(),
        confirm: async () => {
          const result = await dialog.showMessageBox(senderWindow, {
            type: 'warning',
            title: '允许运行游戏脚本？',
            message: `${source.manifest.title || '此游戏'} 请求运行 C# 脚本。`,
            detail: 'C# 脚本以当前系统账户的权限运行，能够读写文件。解锁游戏不会授权脚本。请仅允许你信任的作品运行脚本。',
            buttons: ['取消', '允许本次运行'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          })
          return result.response === 1
        },
      })
    }
    return vnScripts.invoke(scriptRef, eventData)
  })
  ipcMain.handle('player:window-op', (event, payload) => {
    // SEC-5：窗口操作只接受播放器主窗口自身的调用
    const senderWindow = BrowserWindow.fromWebContents(event.sender)
    if (!senderWindow || senderWindow !== mainWindow) return { ok: false, error: '窗口操作只允许来自播放器主窗口' }
    return applyWindowOp(senderWindow, payload)
  })
  ipcMain.handle('player:toggle-fullscreen', () => {
    if (mainWindow) mainWindow.setFullScreen(!mainWindow.isFullScreen())
  })
  ipcMain.handle('player:quit', () => app.quit())

  await createPlayerWindow(source, currentSessionToken)
}

function applyWindowOp(targetWindow, payload = {}) {
  const op = String(payload.op || '')
  if (!targetWindow) return { ok: false }
  switch (op) {
    case 'fullscreen': targetWindow.setFullScreen(Boolean(payload.value)); return { ok: true }
    case 'close': targetWindow.close(); return { ok: true }
    case 'hide': targetWindow.hide(); return { ok: true }
    case 'show': targetWindow.show(); return { ok: true }
    case 'move': targetWindow.setPosition(Math.round(Number(payload.x) || 0), Math.round(Number(payload.y) || 0)); return { ok: true }
    case 'resize': targetWindow.setSize(Math.round(Number(payload.width) || 800), Math.round(Number(payload.height) || 600)); return { ok: true }
    case 'alwaysOnTop': targetWindow.setAlwaysOnTop(Boolean(payload.value)); return { ok: true }
    default: return { ok: false, error: `未知窗口操作: ${op}` }
  }
}

async function openGuiSource(options) {
  const { openSource } = require('./lib/source.cjs')
  const { passwordPrompt } = require('./lib/passwordPrompt.cjs')
  let passphrase = options.passphrase
  let prompted = false
  while (true) {
    try {
      return await openSource({ ...options, passphrase, savesRoot })
    } catch (error) {
      if (error.code !== 'EPASSPHRASE' && !((prompted || embeddedBinding?.unlockId) && error.code === 'EWRONGKEY')) throw error
      passphrase = await passwordPrompt(prompted || error.code === 'EWRONGKEY', Boolean(embeddedBinding?.unlockId))
      if (passphrase === null) return null
      prompted = true
    }
  }
}

// 每部独立发行的游戏可同时运行，同时沿用通用播放器的按包 ID 存档目录。
if (embedded && !headlessMode && !app.commandLine.hasSwitch('user-data-dir')) {
  const gameData = path.join(savesRoot, 'runtime', embedded.packageId)
  fs.mkdirSync(gameData, { recursive: true })
  app.setPath('userData', gameData)
}

if (!headlessMode && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const requestedPackage = (Array.isArray(argv) ? argv : [])
      .find((argument) => typeof argument === 'string' && /\.vnpkg$/i.test(argument))
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
    // 同一个包：只把已有窗口拉到前台，不改标题、不弹提示。
    if (!requestedPackage) return
    const running = resolveRunningPackagePath()
    if (running && samePackagePath(running, requestedPackage)) return
    if (!mainWindow || secondInstanceNoticeOpen) return
    secondInstanceNoticeOpen = true
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Visunovia Player',
      message: '已有一个游戏在运行，请先关闭当前窗口',
      detail: running
        ? `当前正在运行：${path.basename(running)}\n新打开：${path.basename(requestedPackage)}`
        : `新打开：${path.basename(requestedPackage)}`,
      buttons: ['确定'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }).catch(() => {}).finally(() => { secondInstanceNoticeOpen = false })
  })

  app.whenReady().then(async () => {
    // 启动早期清理解密媒体残留：崩溃/被杀时 close() 不会执行，超过 24 小时的
    // visunovia-media-* 目录不应继续留在临时目录里。失败不影响启动。
    await cleanupStaleMediaCaches().catch(() => {})

    if (headlessMode) {
      await runHeadless()
      return
    }

    const projectPath = embeddedBinding ? null : parseArgValue('--project')
    const packagePath = embeddedBinding
      ? embedded?.packagePath
      : (positionalPackagePath() || (projectPath ? null : embedded?.packagePath))
    const passphrase = readGamePassphrase()

    let source
    try {
      if (packagePath || projectPath) {
        const resolvedPackage = packagePath ? path.resolve(packagePath) : null
        const secOptions = resolvedPackage ? embeddedSecurityOptions(resolvedPackage) : {}
        source = await openGuiSource({
          packagePath: resolvedPackage,
          projectPath: projectPath ? path.resolve(projectPath) : null,
          passphrase,
          ...secOptions,
        })
        if (source && packagePath === embedded?.packagePath && source.packageId !== embedded.packageId) {
          await source.close()
          throw new Error('内置游戏包和发行信息不匹配')
        }
      } else {
        // 未提供参数：弹出文件选择
        const result = await dialog.showOpenDialog({
          title: '选择 Visunovia 游戏包',
          filters: [
            { name: 'Visunovia 游戏包', extensions: ['vnpkg'] },
            { name: 'Visunovia 项目', extensions: ['tlor'] },
          ],
          properties: ['openFile'],
        })
        if (result.canceled || !result.filePaths[0]) {
          app.quit()
          return
        }
        const selected = result.filePaths[0]
        source = await openGuiSource({
          packagePath: selected.toLowerCase().endsWith('.vnpkg') ? selected : null,
          projectPath: selected.toLowerCase().endsWith('.tlor') ? path.dirname(selected) : null,
          passphrase,
        })
      }
    } catch (error) {
      dialog.showErrorBox('无法加载游戏包', `${error?.code ? `[${error.code}] ` : ''}${error?.message || error}`)
      app.quit()
      return
    }

    if (!source) {
      app.quit()
      return
    }
    sourceHandle = source
    if (source.manifest?.title) app.setName(source.manifest.title)
    await startGui(source)
  }).catch((error) => {
    // 启动阶段的任何异常都必须让玩家看见，而不是留下一个没有窗口的进程
    console.error('[Visunovia Player] 启动失败:', error)
    try {
      dialog.showErrorBox('无法启动播放器', `${error?.code ? `[${error.code}] ` : ''}${error?.message || error}`)
    } finally {
      app.quit()
    }
  })

  app.on('window-all-closed', () => {
    if (sourceHandle && process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', (event) => {
    const source = sourceHandle
    if (!source) return
    event.preventDefault()
    sourceHandle = null
    serverHandle?.close()
    const scripts = vnScripts
    vnScripts = null
    const stopScripts = scripts?.close().catch((error) => console.warn('[Player] VNScript cleanup:', error))
    Promise.resolve(stopScripts)
      .then(() => source.close())
      .finally(() => {
        try { embeddedBinding?.closeContainers?.() } catch { /* ignore */ }
        app.quit()
      })
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && sourceHandle) void createPlayerWindow(sourceHandle, currentSessionToken)
  })
}
