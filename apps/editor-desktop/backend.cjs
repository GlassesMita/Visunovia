const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { createPluginRegistry, PluginRegistryError } = require('./lib/plugins/registry.cjs')
const { EditorExtensionHost } = require('./lib/extensions/editorExtensions.cjs')
const { GptSovitsError, synthesizeVoice } = require('./lib/gptSovits.cjs')
const { VnScriptService, VnScriptError } = require('./lib/vnscript/service.cjs')
const { getLorVns, sceneDigest, semanticSceneDigest } = require('./lib/lorVns.cjs')
const { normalizePlayerUiLayout } = require('../../Visunovia.Core/src/theme.mjs')
const { PlayerInterfaceError, readPlayerInterfaceFile, writePlayerInterfaceFile } = require('../player-desktop/lib/playerInterface.cjs')
const { MAIN_SCENE_DIRECTORY, collectSceneFiles, isCanonicalLorScene, readProjectEntryScene, resolveProjectEntryScene } = require('../player-desktop/lib/projectScenes.cjs')

const execFileAsync = promisify(execFile)

const textExtensions = new Set(['.lrc', '.txt', '.lor', '.actelia', '.json', '.xml', '.md', '.po', '.csv', '.tsv', '.resona', '.vns'])
const mediaExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.tga', '.dds', '.mp4', '.webm', '.m4v', '.mov', '.ogv', '.mp3', '.wav', '.ogg', '.oga', '.flac', '.m4a', '.aac', '.opus', '.weba', '.mod', '.xm', '.s3m', '.it', '.mptm'])
const themeResourceNames = {
  css: 'theme.css',
  js: 'dialogue.js',
  layout: 'layout.json',
}
const themeResourceDirectory = path.join('UI', 'Theme')
const assetCategories = {
  sprites: ['Assets', 'Characters'],
  backgrounds: ['Assets', 'Backgrounds'],
  bgm: ['Assets', 'Musics'],
  voice: ['Assets', 'Voices'],
  sfx: ['Assets', 'Sfx'],
}
const defaultSettings = {
  Language: 'zh-CN',
  Theme: 'system',
  ThemeStyle: 'material-you',
  PlaceholderCompanyName: 'Abydos Highschool',
  PlaceholderProductName: 'Anubis',
  RecentProjects: [],
  RecentProjectsLimit: 10,
  McpEnabled: false,
}
const settingAliases = {
  language: 'Language',
  theme: 'Theme',
  themeStyle: 'ThemeStyle',
  editorThemePack: 'EditorThemePack',
  stageThemePack: 'StageThemePack',
}
let backendState = null

function createBackendState() {
  return {
    initialized: false,
    settingsPath: null,
    appPath: null,
    currentProjectPath: null,
    currentProject: null,
    sceneGraphs: new Map(),
    uuidRegistry: [],
    mcpLogs: [],
    pluginRegistry: null,
  pluginRehydrated: null,
    editorExtensions: null,
    settings: { ...defaultSettings },
  }
}

function getBackendState() {
  if (!backendState) backendState = createBackendState()
  return backendState
}

async function ensureBackendState(state, app) {
  if (state.initialized) return state
  state.appPath = app?.getAppPath ? app.getAppPath() : path.resolve(__dirname, '..', '..')
  const settingsRoot = app?.getPath ? app.getPath('userData') : path.join(os.homedir(), '.visunovia-editor')
  state.settingsPath = path.join(settingsRoot, 'editor-settings.json')
  try {
    const content = await fs.readFile(state.settingsPath, 'utf8')
    state.settings = normalizeSettings({ ...defaultSettings, ...JSON.parse(content) })
  } catch {
    state.settings = normalizeSettings(state.settings)
  }
  state.initialized = true
  // 项目级 Editor/ 扩展只在编辑器后端实例化；Player 没有任何对应加载路径。
  if (!state.editorExtensions) {
    state.editorExtensions = new EditorExtensionHost({
      userDataDir: settingsRoot,
      getProjectInfo: () => state.currentProject
        ? {
            projectName: state.currentProject.projectName,
            projectPath: state.currentProject.projectPath,
            version: state.currentProject.version,
            scenes: (state.currentProject.scenes || []).map((scene) => scene.id),
          }
        : null,
      getSceneGraph: (sceneId) => state.sceneGraphs.get(sceneId) || null,
      listScenes: () => (state.currentProject?.scenes || []).map((scene) => scene.id),
    })
  }
  return state
}

function normalizeSettings(settings) {
  const normalized = { ...defaultSettings, ...(settings || {}) }
  for (const [alias, canonical] of Object.entries(settingAliases)) {
    if (Object.prototype.hasOwnProperty.call(normalized, alias)) {
      normalized[canonical] = normalized[alias]
      delete normalized[alias]
    }
  }
  normalized.McpEnabled = normalized.McpEnabled === true
  return normalized
}

function getMcpEndpoint(state) {
  return state.mcpEndpoint || 'http://127.0.0.1:32523/mcp'
}

// ---------- 插件系统（JS / WASM / IL，安装与启用前强制静态扫描） ----------

function pluginSettingsRoot(state) {
  return path.dirname(state.settingsPath || path.join(os.homedir(), '.visunovia-editor'))
}

// 宿主服务：插件通过沙箱 hostcall + 清单权限才能触达。首参恒为插件 id，
// storage 用它做每插件独立的命名空间，防止跨插件读取。
function createPluginHostServices(state) {
  const storagePath = (pluginId) => {
    const sanitized = String(pluginId || 'unknown').replace(/[^a-zA-Z0-9.-]/g, '_')
    return path.join(pluginSettingsRoot(state), 'plugin-storage', `${sanitized}.json`)
  }
  const readStorage = async (pluginId) => {
    try {
      const parsed = JSON.parse(await fs.readFile(storagePath(pluginId), 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  return {
    'project.info': async () => ({
      title: state.currentProject?.title || (state.currentProject?.projectPath ? path.basename(state.currentProject.projectPath) : ''),
      projectPath: state.currentProject?.projectPath || null,
      scenes: Array.from(state.sceneGraphs.keys()),
    }),
    'scene.list': async () => Array.from(state.sceneGraphs.keys()),
    'scene.get': async (pluginId, sceneId) => {
      const graph = state.sceneGraphs.get(String(sceneId || ''))
      if (!graph) throw new Error(`场景不存在: ${sceneId}`)
      return JSON.parse(JSON.stringify(graph))
    },
    'scene.write': async (pluginId, sceneId, graph) => {
      if (!sceneId || !graph || typeof graph !== 'object') throw new Error('scene.write 需要 (sceneId, graph)')
      return saveSceneGraph(String(sceneId), graph, state)
    },
    'storage.get': async (pluginId, key) => {
      const storage = await readStorage(pluginId)
      return key == null ? storage : (storage[String(key)] ?? null)
    },
    'storage.set': async (pluginId, key, value) => {
      if (!key) throw new Error('storage.set 需要 key')
      const storage = await readStorage(pluginId)
      storage[String(key)] = value === undefined ? null : JSON.parse(JSON.stringify(value))
      await fs.mkdir(path.dirname(storagePath(pluginId)), { recursive: true })
      await fs.writeFile(storagePath(pluginId), JSON.stringify(storage, null, 2), 'utf8')
      return true
    },
  }
}

function getPluginRegistry(state) {
  if (!state.pluginRegistry) {
    state.pluginRegistry = createPluginRegistry({
      baseDir: path.join(pluginSettingsRoot(state), 'plugins'),
      hostServices: createPluginHostServices(state),
    })
    // PLG-4：上次运行时处于启用状态的插件需要重新挂载，否则重启后
    // 状态显示「已启用」但实际没有运行时实例，invoke 一律 ENOINSTANCE。
    state.pluginRehydrated = state.pluginRegistry
      .rehydrate()
      .catch((error) => {
        console.warn('[Backend] 插件启动重挂失败:', error)
        return { restored: [], failed: [] }
      })
  }
  return state.pluginRegistry
}

/** 等待插件启动重挂完成（测试与「插件」面板首次打开时使用） */
async function awaitPluginRehydrate(state) {
  getPluginRegistry(state)
  if (state.pluginRehydrated) await state.pluginRehydrated
}

async function pluginRoute(state, action) {
  try {
    // 先等启动重挂结束，避免「重挂」和用户点「启用」并发操作同一条记录
    await awaitPluginRehydrate(state)
    return ok(apiSuccess(await action(state.pluginRegistry)))
  } catch (error) {
    const status = error instanceof PluginRegistryError && error.code === 'ENOTFOUND' ? 404 : 400
    return apiError(error instanceof Error ? error.message : String(error), status)
  }
}

function buildMcpCurlCommand(endpoint) {
  // 展示的命令必须能直接跑通：先 initialize 拿会话，再 initialized，最后 tools/list。
  return [
    `$init = curl.exe -sS -D - -o NUL -X POST ${endpoint} \``,
    `  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -H "Authorization: Bearer $env:VISUNOVIA_MCP_TOKEN" \``,
    `  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'`,
    `$session = ($init | Select-String -Pattern 'Mcp-Session-Id:\\s*(.+)').Matches.Groups[1].Value.Trim()`,
    '',
    `curl.exe -sS -X POST ${endpoint} -H 'Content-Type: application/json' \``,
    `  -H 'Accept: application/json, text/event-stream' -H "Mcp-Session-Id: $session" -H "Authorization: Bearer $env:VISUNOVIA_MCP_TOKEN" \``,
    `  --data '{"jsonrpc":"2.0","method":"notifications/initialized"}'`,
    '',
    `curl.exe -sS -X POST ${endpoint} -H 'Content-Type: application/json' \``,
    `  -H 'Accept: application/json, text/event-stream' -H "Mcp-Session-Id: $session" -H "Authorization: Bearer $env:VISUNOVIA_MCP_TOKEN" \``,
    `  --data '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'`,
  ].join('\n')
}

function getMcpStatus(state) {
  const endpoint = getMcpEndpoint(state)
  return {
    enabled: state.settings.McpEnabled === true,
    endpoint,
    curlCommand: buildMcpCurlCommand(endpoint),
    config: {
      mcpServers: {
        visunovia: {
          type: 'streamable-http',
          url: endpoint,
          headers: { Authorization: 'Bearer YOUR_VISUNOVIA_MCP_TOKEN' },
        },
      },
    },
    runtime: state.mcpRuntime || null,
    logs: state.mcpLogs || [],
  }
}

async function readMcpResponse(response) {
  const text = await response.text()
  if (!text) return null
  const contentType = response.headers.get('content-type') || ''
  const payload = contentType.includes('text/event-stream')
    ? text.split(/\r?\n/).find(line => line.startsWith('data: '))?.slice('data: '.length)
    : text
  if (!payload) return null
  try {
    return JSON.parse(payload)
  } catch {
    return null
  }
}

function mcpRequestHeaders(state, sessionId) {
  const headers = {
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${state.mcpToken}`,
  }
  if (sessionId) headers['Mcp-Session-Id'] = sessionId
  return headers
}

/**
 * MCP 自检：真实走一遍 initialize -> initialized -> tools/list -> resources/list
 * -> prompts/list -> ping -> DELETE。比旧实现只 POST 一次 tools/list 更能证明链路可用。
 */
async function runMcpCurlTest(state) {
  const endpoint = getMcpEndpoint(state)
  const command = buildMcpCurlCommand(endpoint)
  if (state.settings.McpEnabled !== true || !state.mcpToken) {
    return { command, output: '请先在偏好设置中启用 MCP 服务。', failed: true }
  }
  const lines = []
  let sessionId = null
  const timeout = () => AbortSignal.timeout(5000)
  try {
    const initializeResponse = await fetch(endpoint, {
      method: 'POST',
      headers: mcpRequestHeaders(state),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'visunovia-editor-self-test', version: '1.0.0' },
        },
      }),
      signal: timeout(),
    })
    const initializePayload = await readMcpResponse(initializeResponse)
    sessionId = initializeResponse.headers.get('mcp-session-id')
    const serverInfo = initializePayload?.result?.serverInfo
    lines.push(`initialize      HTTP ${initializeResponse.status}  ${serverInfo ? `${serverInfo.name}@${serverInfo.version}` : '无结果'}  protocol=${initializePayload?.result?.protocolVersion || '-'}`)
    if (initializeResponse.status !== 200 || !serverInfo) {
      throw new Error(initializePayload?.error?.message || `initialize 返回 HTTP ${initializeResponse.status}`)
    }

    if (!sessionId) {
      lines.push('会话            (无 Mcp-Session-Id，按无状态客户端处理)')
    } else {
      lines.push(`会话            ${sessionId.slice(0, 8)}…`)
      const initializedResponse = await fetch(endpoint, {
        method: 'POST',
        headers: mcpRequestHeaders(state, sessionId),
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        signal: timeout(),
      })
      lines.push(`initialized     HTTP ${initializedResponse.status}`)
      if (initializedResponse.status >= 400) {
        throw new Error(`notifications/initialized 返回 HTTP ${initializedResponse.status}`)
      }
    }

    const listResponse = await fetch(endpoint, {
      method: 'POST',
      headers: mcpRequestHeaders(state, sessionId),
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      signal: timeout(),
    })
    const listPayload = await readMcpResponse(listResponse)
    const toolCount = listPayload?.result?.tools?.length ?? 0
    lines.push(`tools/list      HTTP ${listResponse.status}  ${toolCount} 个工具`)
    if (listResponse.status >= 400 || toolCount === 0) {
      throw new Error(listPayload?.error?.message || 'tools/list 未返回工具')
    }

    const resourcesResponse = await fetch(endpoint, {
      method: 'POST',
      headers: mcpRequestHeaders(state, sessionId),
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} }),
      signal: timeout(),
    })
    const resourcesPayload = await readMcpResponse(resourcesResponse)
    lines.push(`resources/list  HTTP ${resourcesResponse.status}  ${resourcesPayload?.result?.resources?.length ?? 0} 个资源`)
    if (resourcesResponse.status >= 400) {
      throw new Error(resourcesPayload?.error?.message || `resources/list 返回 HTTP ${resourcesResponse.status}`)
    }

    const promptsResponse = await fetch(endpoint, {
      method: 'POST',
      headers: mcpRequestHeaders(state, sessionId),
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'prompts/list', params: {} }),
      signal: timeout(),
    })
    const promptsPayload = await readMcpResponse(promptsResponse)
    lines.push(`prompts/list    HTTP ${promptsResponse.status}  ${promptsPayload?.result?.prompts?.length ?? 0} 个提示`)
    if (promptsResponse.status >= 400) {
      throw new Error(promptsPayload?.error?.message || `prompts/list 返回 HTTP ${promptsResponse.status}`)
    }

    const pingResponse = await fetch(endpoint, {
      method: 'POST',
      headers: mcpRequestHeaders(state, sessionId),
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'ping', params: {} }),
      signal: timeout(),
    })
    lines.push(`ping            HTTP ${pingResponse.status}`)
    if (pingResponse.status >= 400) {
      throw new Error(`ping 返回 HTTP ${pingResponse.status}`)
    }

    if (sessionId) {
      const deleteResponse = await fetch(endpoint, {
        method: 'DELETE',
        headers: mcpRequestHeaders(state, sessionId),
        signal: timeout(),
      })
      lines.push(`DELETE          HTTP ${deleteResponse.status}`)
    }

    appendMcpLog(state, 'info', 'MCP 自检通过：initialize / tools / resources / prompts / ping 全部成功')
    return { command, output: lines.join('\n'), ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    lines.push(`失败            ${message}`)
    appendMcpLog(state, 'error', `MCP 自检失败: ${message}`)
    return { command, output: lines.join('\n'), failed: true }
  }
}

function appendMcpLog(state, level, message) {
  const logs = state.mcpLogs || (state.mcpLogs = [])
  logs.unshift({ timestamp: new Date().toISOString(), level, message })
  if (logs.length > 100) logs.length = 100
}

async function saveEditorSettings(state) {
  if (!state.settingsPath) return
  const settingsPath = state.settingsPath
  const snapshot = JSON.stringify(state.settings, null, 2)
  const nextWrite = (state.pendingSettingsWrite || Promise.resolve()).catch(() => {}).then(async () => {
    const tempPath = `${settingsPath}.${process.pid}.tmp`
    await fs.mkdir(path.dirname(settingsPath), { recursive: true })
    try {
      await fs.writeFile(tempPath, snapshot, 'utf8')
      await fs.rename(tempPath, settingsPath)
    } finally {
      await fs.rm(tempPath, { force: true }).catch(() => {})
    }
  })
  state.pendingSettingsWrite = nextWrite
  return nextWrite
}

function getRecentProjects(state) {
  const projects = Array.isArray(state.settings.RecentProjects) ? state.settings.RecentProjects : []
  return projects
    .filter(project => project && typeof project.path === 'string' && project.path.trim())
    .map(project => ({
      name: String(project.name || path.basename(path.dirname(project.path)) || project.path),
      path: path.resolve(project.path),
      lastOpened: project.lastOpened || null,
    }))
}

async function addRecentProject(state, projectPath, projectName) {
  const normalizedPath = path.resolve(projectPath)
  const limit = Math.max(1, Number.parseInt(state.settings.RecentProjectsLimit, 10) || defaultSettings.RecentProjectsLimit)
  const projects = getRecentProjects(state).filter(project => project.path.toLowerCase() !== normalizedPath.toLowerCase())
  projects.unshift({ name: projectName || path.basename(path.dirname(normalizedPath)), path: normalizedPath, lastOpened: new Date().toISOString() })
  state.settings.RecentProjects = projects.slice(0, limit)
  await saveEditorSettings(state)
}

function getCurrentLanguage(state) {
  return state.settings.Language || defaultSettings.Language
}

function getBundledAppRoot(state) {
  return state.appPath || path.resolve(__dirname, '..', '..')
}

function themeResourcePath(projectRoot, type) {
  const fileName = themeResourceNames[type]
  if (!fileName) return null
  return path.join(projectRoot, themeResourceDirectory, fileName)
}

async function ensureThemeResourceDirectory(projectRoot) {
  await fs.mkdir(path.join(projectRoot, themeResourceDirectory), { recursive: true })
}

async function readThemeResource(projectRoot, type) {
  const filePath = themeResourcePath(projectRoot, type)
  if (!filePath || !(await exists(filePath))) {
    return { exists: false, path: filePath, content: '' }
  }
  return { exists: true, path: filePath, content: await fs.readFile(filePath, 'utf8') }
}

async function writeThemeResource(projectRoot, type, content) {
  const filePath = themeResourcePath(projectRoot, type)
  if (!filePath) throw new Error('无效的主题资源类型')
  await ensureThemeResourceDirectory(projectRoot)
  await writeFileAtomic(filePath, String(content || ''))
  return filePath
}

async function getProjectThemeResources(state) {
  if (!state.currentProject) return null
  const projectRoot = state.currentProject.projectPath
  const [css, js, layout, gallery, animations] = await Promise.all([
    readThemeResource(projectRoot, 'css'),
    readThemeResource(projectRoot, 'js'),
    readThemeResource(projectRoot, 'layout').then(result => parseOptionalJson(result.content)),
    fs.readFile(playerGalleryPath(projectRoot), 'utf8').then(parseOptionalJson).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    }),
    fs.readFile(path.join(projectRoot, 'Settings', 'Player', 'animations.json'), 'utf8').then(parseOptionalJson).catch(error => {
      if (error.code === 'ENOENT') return {}
      throw error
    }),
  ])
  return {
    projectPath: projectRoot,
    singleTheme: true,
    css: {
      path: css.path,
      exists: css.exists,
      content: css.content,
    },
    js: {
      path: js.path,
      exists: js.exists,
      content: js.content,
    },
    layout: normalizePlayerUiLayout(layout),
    gallery: Array.isArray(gallery) ? gallery : [],
    animations: animations && typeof animations === 'object' && !Array.isArray(animations) ? animations : {},
  }
}

function parseOptionalJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function playerGalleryPath(projectRoot) {
  return path.join(projectRoot, 'Settings', 'Player', 'gallery.json')
}

async function validatePlayerGallery(projectRoot, entries) {
  if (!Array.isArray(entries) || entries.length > 500) throw new Error('画廊需要有效的图片条目')
  const seen = new Set()
  const assets = path.join(projectRoot, 'Assets')
  return await Promise.all(entries.map(async (entry) => {
    const id = String(entry?.id || '').trim()
    const title = String(entry?.title || '').trim()
    const image = String(entry?.image || '').trim().replace(/\\/g, '/')
    const unlockKey = String(entry?.unlockKey || '').trim().slice(0, 120)
    if (!/^[\w-]{1,80}$/.test(id) || seen.has(id) || !title || title.length > 120) {
      throw new Error('画廊图片需要名称和唯一标识')
    }
    seen.add(id)
    const target = path.resolve(projectRoot, image)
    if (!image.startsWith('Assets/') || !isPathInsideDirectory(target, assets)
      || !/\.(png|jpe?g|webp|avif|gif|bmp|svg)$/i.test(image)
      || !(await fs.stat(target).then(stat => stat.isFile()).catch(() => false))) {
      throw new Error(`画廊图片不存在或格式不受支持：${image || title}`)
    }
    return { id, title, image: path.relative(projectRoot, target).replace(/\\/g, '/'), unlockKey }
  }))
}

function uuidRegistryPath(state) {
  if (!state.currentProject?.projectPath) return null
  return path.join(state.currentProject.projectPath, 'Settings', 'Editor', 'UuidRegistry.json')
}

async function loadUuidRegistry(state) {
  const registryPath = uuidRegistryPath(state)
  if (!registryPath || !(await exists(registryPath))) {
    state.uuidRegistry = []
    return state.uuidRegistry
  }
  let parsed
  try {
    parsed = JSON.parse(await fs.readFile(registryPath, 'utf8'))
  } catch (error) {
    // P2：UuidRegistry 是「可重建的索引」，损坏时不能让整个工程打不开。
    // 先把坏文件改名保留证据，再以空表继续；下一次保存会重建。
    const backup = `${registryPath}.corrupt-${Date.now()}`
    await fs.rename(registryPath, backup).catch(() => {})
    console.warn('[Backend] UuidRegistry 无法解析，已备份并重置:', registryPath, error?.message || error)
    state.uuidRegistry = []
    return state.uuidRegistry
  }
  // BUG-UUID-1：注册表必须是数组。旧实现原样赋值，一旦文件是 {} 或损坏对象，
  // 之后每次保存场景 upsertUuidEntries 里的 .map 都会抛错——整个项目无法保存。
  if (!Array.isArray(parsed)) {
    console.warn('[Backend] UuidRegistry 不是数组，已重置为空表:', registryPath)
    state.uuidRegistry = []
    return state.uuidRegistry
  }
  state.uuidRegistry = parsed.filter(entry => entry && typeof entry === 'object' && typeof entry.uuid === 'string')
  return state.uuidRegistry
}

async function saveUuidRegistry(state) {
  const registryPath = uuidRegistryPath(state)
  if (!registryPath) return
  await writeFileAtomic(registryPath, JSON.stringify(state.uuidRegistry, null, 2))
}

async function upsertUuidEntries(state, entries) {
  const now = new Date().toISOString()
  const byUuid = new Map((state.uuidRegistry || []).map(entry => [entry.uuid, entry]))
  for (const entry of entries) {
    if (!entry.uuid) continue
    const existing = byUuid.get(entry.uuid)
    byUuid.set(entry.uuid, {
      uuid: entry.uuid,
      entityType: entry.entityType || entry.entity_type || 'Unknown',
      name: entry.name || entry.uuid,
      displayName: entry.displayName || entry.display_name || entry.name || entry.uuid,
      createdAt: existing?.createdAt || entry.createdAt || now,
      updatedAt: now,
      detail: entry.detail || existing?.detail || null,
    })
  }
  state.uuidRegistry = Array.from(byUuid.values())
  await saveUuidRegistry(state)
}

function ok(data, status = 200) {
  return { status, data }
}

function apiSuccess(data, extra = {}) {
  return { success: true, data, ...extra }
}

function apiError(error, status = 500) {
  return ok({ success: false, error }, status)
}

/** 带结构化错误码的失败响应：前端据此区分「等工程打开」和真正的错误 */
function apiErrorCode(code, error, status = 500) {
  return ok({ success: false, error, code }, status)
}

function getParam(request, name) {
  return request?.params && typeof request.params === 'object' ? request.params[name] : undefined
}

function normalizeRoute(url) {
  const value = String(url || '')
  return value.startsWith('/') ? value : `/${value}`
}

function assertSafePath(inputPath) {
  if (!inputPath || typeof inputPath !== 'string') throw new Error('路径参数不能为空')
  if (inputPath.includes('\x00')) throw new Error('路径包含空字节')
  // P2：调用方（HTTP URLSearchParams / IPC）给的是已经解码的路径。旧实现再做一次
  // decodeURIComponent，合法路径里的 `%`（如 `D:\100%完成`）会抛 URIError 变成 500，
  // `%41` 还会被静默改成别的字符。这里只接受原始路径，不再二次解码。
  const targetPath = String(inputPath).trim()
  if (targetPath.includes('\x00')) throw new Error('路径包含空字节')
  if (targetPath.includes('|')) throw new Error('路径包含非法字符')
  // P2：旧实现用子串 `..` 判定，`my..project` / `a..b.json` 这类合法名称被误杀。
  // 只拒绝真正的父目录段（`..`），绝对路径仍由调用方的项目边界检查约束。
  const rawSegments = targetPath.split(/[\\/]+/)
  if (rawSegments.some(segment => segment === '..')) throw new Error('路径包含非法字符')
  return path.resolve(targetPath)
}

const windowsReservedNames = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
])

function assertValidFileName(input, label = '名称') {
  const value = String(input || '').trim()
  if (!value) throw new Error(`${label}不能为空`)
  // P2：不要用子串 `..` 误杀 `a..b.json`；只拒绝 . / .. 这种真正的目录别名。
  if (value === '.' || value === '..') throw new Error(`${label}包含非法字符`)
  if (value.includes('\x00')) throw new Error(`${label}包含非法字符`)
  if (/[\\/:*?"<>|\x00-\x1f]/.test(value)) throw new Error(`${label}包含非法字符`)
  if (value !== value.trim() || /[\s.]+$/.test(value)) throw new Error(`${label}不能以空格或点结尾`)
  const stem = value.replace(/\.[^.]+$/, '')
  if (windowsReservedNames.has(stem.toLowerCase())) throw new Error(`${label}使用了系统保留名称`)
  return value
}

function isPathInsideDirectory(targetPath, directoryPath) {
  const caseFold = process.platform === 'win32' ? (value) => value.toLowerCase() : (value) => value
  const relativePath = path.relative(caseFold(directoryPath), caseFold(targetPath))
  return relativePath !== '' && !relativePath.startsWith(`..${path.sep}`) && relativePath !== '..' && !path.isAbsolute(relativePath)
}

async function exists(targetPath) {
  try {
    await fs.access(targetPath)
    return true
  } catch {
    return false
  }
}

function normalizeSceneId(sceneId) {
  const normalized = String(sceneId || '').trim().replace(/\.lor$/i, '')
  if (!normalized) throw new Error('场景 ID 不能为空')
  if (normalized === '.' || normalized === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(normalized)) {
    throw new Error('场景 ID 包含文件名非法字符')
  }
  return normalized
}

async function writeFileAtomic(filePath, content) {
  const directory = path.dirname(filePath)
  await fs.mkdir(directory, { recursive: true })
  const temporaryPath = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`)
  try {
    await fs.writeFile(temporaryPath, content, 'utf8')
    await fs.rename(temporaryPath, filePath)
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => {})
    throw error
  }
}

// 覆盖保存前保留上一版本（.prev），任何一次恶性写入都可以从 .prev 恢复
async function writeFileAtomicWithBackup(filePath, content) {
  if (await exists(filePath)) {
    await fs.copyFile(filePath, `${filePath}.prev`).catch(() => {})
  }
  await writeFileAtomic(filePath, content)
}

// 空场景图守卫：写入 0 节点的图且磁盘现有图非空时，
// 额外保留一份带时间戳的永久备份（.prev 只有一槽会被滚动覆盖）
async function backupIfDestructiveOverwrite(graphPath, incomingNodeCount, currentSceneId) {
  try {
    if (incomingNodeCount > 0 || !(await exists(graphPath))) return
    const current = JSON.parse(await fs.readFile(graphPath, 'utf8'))
    if (!Array.isArray(current.nodes) || current.nodes.length === 0) return
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    await fs.copyFile(graphPath, `${graphPath}.backup-${stamp}`)
    console.warn(`[Backend] Empty graph overwrite for scene ${currentSceneId}: previous version (${current.nodes.length} nodes) preserved at ${graphPath}.backup-${stamp}`)
  } catch {
    // 诊断性备份失败不应阻塞保存
  }
}

function stripSelfHealMetadata(graph) {
  if (!graph || typeof graph !== 'object') return graph
  const { selfHeal, ...rest } = graph
  return rest
}

function getContentType(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case '.html': return 'text/html; charset=utf-8'
    case '.js': return 'text/javascript; charset=utf-8'
    case '.css': return 'text/css; charset=utf-8'
    case '.json': return 'application/json; charset=utf-8'
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.gif': return 'image/gif'
    case '.webp': return 'image/webp'
    case '.bmp': return 'image/bmp'
    case '.svg': return 'image/svg+xml'
    case '.ico': return 'image/x-icon'
    case '.tga': return 'image/x-tga'
    case '.dds': return 'image/vnd-ms.dds'
    case '.mp3': return 'audio/mpeg'
    case '.wav': return 'audio/wav'
    case '.ogg':
    case '.oga': return 'audio/ogg'
    case '.flac': return 'audio/flac'
    case '.m4a': return 'audio/mp4'
    case '.aac': return 'audio/aac'
    case '.opus': return 'audio/opus'
    case '.weba': return 'audio/webm'
    case '.mod':
    case '.xm':
    case '.s3m':
    case '.it':
    case '.mptm': return 'audio/x-mod'
    case '.mp4': return 'video/mp4'
    case '.webm': return 'video/webm'
    case '.m4v': return 'video/x-m4v'
    case '.mov': return 'video/quicktime'
    case '.ogv': return 'video/ogg'
    default: return 'application/octet-stream'
  }
}

function createBlankLorJson(sceneId, { canonical = true } = {}) {
  const blank = {
    id: sceneId,
    background: '',
    bgm: { path: '', volume: 80, loop: true },
    dialogues: [],
  }
  return canonical
    ? sceneGraphToLor(sceneId, lorDocumentToSceneGraph(sceneId, blank), { canonical })
    : JSON.stringify(blank, null, 2)
}

function isBlankLorScene(lorText, sceneId) {
  return lorText === null || lorText === createBlankLorJson(sceneId)
    || lorText === createBlankLorJson(sceneId, { canonical: false })
}

function createBlankSceneGraph(sceneId) {
  return {
    id: sceneId,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
    sceneConfig: {},
  }
}

function createNode(id, type, x, y, data = {}) {
  return { id, type, position: { x, y }, data, inputs: {}, outputs: {} }
}

const canonicalNodeTypes = [
  'StartNode', 'EndNode', 'EventNode', 'DialogueNode', 'BranchNode',
  'ChoiceNode', 'LogicNode', 'CharacterControlNode', 'CustomEventNode', 'ResourceNode',
  'LabelNode', 'JumpNode', 'InputNode', 'RandomNode',
]

const canonicalNodeTypeLookup = new Map(canonicalNodeTypes.map((type) => [type.toLowerCase(), type]))

// 将 MCP/旧数据写入的各种类型拼写（dialogue、dialogue_node、DIALOGUENODE…）矫正为编辑器注册名
function canonicalizeNodeType(value) {
  const raw = String(value || '').trim()
  if (!raw) return raw
  const compact = raw.replace(/[\s_-]+/g, '').toLowerCase()
  return canonicalNodeTypeLookup.get(compact) || canonicalNodeTypeLookup.get(`${compact}node`) || raw
}

function normalizeConnectionEndpoints(connection, index) {
  const sourceNodeId = String(
    connection?.from?.nodeId || connection?.from?.id ||
    connection?.sourceNodeUuid || connection?.source ||
    (typeof connection?.from === 'string' ? connection.from : '') ||
    connection?.fromId || ''
  )
  const targetNodeId = String(
    connection?.to?.nodeId || connection?.to?.id ||
    connection?.targetNodeUuid || connection?.target ||
    (typeof connection?.to === 'string' ? connection.to : '') ||
    connection?.toId || ''
  )
  if (!sourceNodeId || !targetNodeId) return null
  const sourcePort = String(
    connection?.from?.port || connection?.sourcePort || connection?.sourceHandle ||
    connection?.fromHandle || 'execOut'
  )
  const targetPort = String(
    connection?.to?.port || connection?.targetPort || connection?.targetHandle ||
    connection?.toHandle || 'execIn'
  )
  return {
    id: connection?.id || connection?.uuid || `conn_${sourceNodeId}_${sourcePort}_${targetNodeId}_${targetPort}_${index + 1}`,
    from: { nodeId: sourceNodeId, port: sourcePort },
    to: { nodeId: targetNodeId, port: targetPort },
  }
}

// 场景自愈：仅在**有损坏证据**时，按节点顺序在 Start 与 End 之间重建线性执行链。
//
// DATA-6：旧实现只要「≥2 节点且 0 连线」就重建，于是用户刚拖出两个还没连线的节点
// 会被瞬间连上；而 normalizeSceneGraph 在保存路径上也会被调用，等于每次保存都改写
// 用户拓扑。现在改为：调用方显式要求（只在「打开」时），且必须满足
// 「文件里原本有连线，但全部因端点丢失被丢弃」——这才是连接表损坏的形态；
// 文件里本来就没有连线（用户还没连）一律不动。
const DATA_NODE_TYPES = new Set(['LogicNode', 'ResourceNode'])

function repairMissingConnections(nodes, connections) {
  if (nodes.length < 2 || connections.length > 0) return { repaired: false, connections }
  const startNode = nodes.find(node => node.type === 'StartNode')
  const endNode = nodes.find(node => node.type === 'EndNode')
  if (!startNode || !endNode) return { repaired: false, connections }
  // 纯数据节点（逻辑/资源）不参与执行链，否则会造出语义错误的图
  const chainNodes = nodes.filter(node => node !== startNode && node !== endNode && !DATA_NODE_TYPES.has(node.type))
  const rebuilt = []
  const link = (fromNode, toNode) => {
    if (!fromNode || !toNode) return
    rebuilt.push({
      id: `conn_${fromNode.id}_execOut_${toNode.id}_execIn`,
      from: { nodeId: fromNode.id, port: 'execOut' },
      to: { nodeId: toNode.id, port: 'execIn' },
    })
  }
  let previous = startNode
  for (const node of chainNodes) {
    link(previous, node)
    previous = node
  }
  link(previous, endNode)
  return { repaired: true, connections: rebuilt }
}

function normalizeSceneGraph(graph, sceneId, { selfHeal = false } = {}) {
  const rawSource = graph && typeof graph === 'object' ? graph : {}
  const { selfHeal: _incomingSelfHeal, ...source } = rawSource
  const rawNodes = Array.isArray(source.nodes) ? source.nodes : []
  const selfHealActions = []
  const seenNodeIds = new Set()
  const nodes = rawNodes.map((node, index) => {
    const id = String(node?.id || node?.uuid || `${sceneId}-node-${index + 1}`)
    const typeInput = String(node?.type || node?.nodeType || 'UnknownNode')
    const type = canonicalizeNodeType(typeInput)
    if (type !== typeInput) selfHealActions.push(`节点 ${id} 类型由 ${typeInput} 矫正为 ${type}`)
    if (seenNodeIds.has(id)) selfHealActions.push(`发现重复节点 ID ${id}（已保留全部数据，请检查场景）`)
    seenNodeIds.add(id)
    const data = node?.data && typeof node.data === 'object'
      ? { ...node.data }
      : node?.properties && typeof node.properties === 'object'
        ? { ...node.properties }
        : {}
    const subType = node?.subType || data.subType
    if (subType) data.subType = subType
    return {
      ...node,
      id,
      type,
      position: {
        x: Number(node?.position?.x) || 0,
        y: Number(node?.position?.y) || 0,
      },
      data,
      inputs: node?.inputs || {},
      outputs: node?.outputs || {},
    }
  })

  const rawConnections = [
    ...(Array.isArray(source.connections) ? source.connections : []),
    ...(Array.isArray(source.edges) ? source.edges : []),
  ]
  const connections = rawConnections.map((connection, index) => normalizeConnectionEndpoints(connection, index)).filter(Boolean)
  const validConnections = connections.filter(connection => {
    const sourceExists = seenNodeIds.has(connection.from.nodeId)
    const targetExists = seenNodeIds.has(connection.to.nodeId)
    if (!sourceExists || !targetExists) {
      selfHealActions.push(`丢弃悬挂连线 ${connection.from.nodeId}(${connection.from.port}) → ${connection.to.nodeId}(${connection.to.port})`)
      return false
    }
    return true
  })

  // Deduplicate connections by normalized source+port→target+port key
  const seen = new Set()
  const deduplicated = []
  for (const conn of validConnections) {
    const key = `${conn.from.nodeId}:${conn.from.port}→${conn.to.nodeId}:${conn.to.port}`
    if (!seen.has(key)) {
      seen.add(key)
      deduplicated.push(conn)
    }
  }

  // DATA-6：只有「连线表确实损坏」才自愈——原始连线存在、但全部因端点丢失被丢弃。
  // 原本就没有连线的场景（用户还没连）保持原样。
  const lostAllConnections = rawConnections.length > 0 && validConnections.length === 0
  const repair = selfHeal && lostAllConnections
    ? repairMissingConnections(nodes, deduplicated)
    : { repaired: false, connections: deduplicated }
  if (repair.repaired) {
    selfHealActions.push(`场景连线表损坏（${rawConnections.length} 条连线的端点全部丢失），已按节点顺序重建 ${repair.connections.length} 条执行连线`)
  }
  const finalConnections = repair.repaired ? repair.connections : deduplicated

  return {
    ...source,
    id: sceneId,
    viewport: source.viewport || { x: 0, y: 0, zoom: 1 },
    nodes,
    edges: finalConnections,
    connections: finalConnections,
    sceneConfig: source.sceneConfig || {},
    ...(selfHealActions.length > 0 ? { selfHeal: { repairedAt: new Date().toISOString(), actions: selfHealActions } } : {}),
  }
}

function parseLorDocument(content) {
  if (typeof content !== 'string') return null
  try {
    const document = JSON.parse(content.replace(/^\uFEFF/, ''))
    return document && typeof document === 'object' && !Array.isArray(document) ? document : null
  } catch {
    return null
  }
}

function lorToSceneGraph(sceneId, content) {
  return lorDocumentToSceneGraph(sceneId, parseLorDocument(content) || {})
}

function lorDocumentToSceneGraph(sceneId, document) {
  if (document.nodes && Array.isArray(document.nodes)) {
    return {
      id: document.id || document.metadata?.scene_id || sceneId,
      ...(typeof document.name === 'string' ? { name: document.name } : {}),
      viewport: document.viewport || { x: 0, y: 0, zoom: 1 },
      nodes: document.nodes,
      edges: document.edges || document.connections || [],
      connections: document.connections || document.edges || [],
      sceneConfig: document.sceneConfig || {},
    }
  }

  const nodes = [createNode('start', 'StartNode', 80, 160), createNode('end', 'EndNode', 760, 160)]
  const edges = []
  let previous = 'start'
  const dialogues = Array.isArray(document.dialogues) ? document.dialogues : []
  dialogues.forEach((dialogue, index) => {
    const id = dialogue.uuid || dialogue.id || `dialogue-${index + 1}`
    nodes.push(createNode(id, 'DialogueNode', 260 + index * 220, 160, {
      speaker: dialogue.speaker || '',
      text: dialogue.text || '',
      voice: dialogue.voice || '',
    }))
    edges.push({ id: `edge-${previous}-${id}`, from: { nodeId: previous, port: 'execOut' }, to: { nodeId: id, port: 'execIn' } })
    previous = id
  })
  edges.push({ id: `edge-${previous}-end`, from: { nodeId: previous, port: 'execOut' }, to: { nodeId: 'end', port: 'execIn' } })
  return { id: sceneId, viewport: { x: 0, y: 0, zoom: 1 }, nodes, edges, connections: edges, sceneConfig: { background: document.background, bgm: document.bgm } }
}

function sceneGraphToLor(sceneId, graph, { previous, canonical, vns, scriptPath } = {}) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const connections = graph?.connections || graph?.edges || []
  const dialogues = nodes
    .filter(node => String(node.type || '').toLowerCase().includes('dialogue'))
    .map(node => ({
      uuid: node.id,
      speaker: node.data?.speaker || node.properties?.speaker || '',
      text: node.data?.text || node.properties?.text || '',
      voice: node.data?.voice || node.properties?.voice || '',
    }))

  const { vnsExport: _previousExport, ...previousFields } = previous || {}
  const document = {
    ...previousFields,
    id: sceneId,
    ...(canonical ? { sceneGraphAuthority: 'lor' } : {}),
    ...(typeof graph?.name === 'string' ? { name: graph.name } : {}),
    ...(typeof previous?.metadata?.scene_id === 'string'
      ? { metadata: { ...previous.metadata, scene_id: sceneId } } : {}),
    background: graph?.sceneConfig?.background ?? previous?.background ?? '',
    bgm: graph?.sceneConfig?.bgm ?? previous?.bgm ?? { path: '', volume: 80, loop: true },
    dialogues,
    nodes,
    connections,
    edges: connections,
    viewport: graph?.viewport || { x: 0, y: 0, zoom: 1 },
    sceneConfig: graph?.sceneConfig || {},
    ...(vns ? { vns } : {}),
  }
  if (canonical && scriptPath) {
    document.vnsExport = { scriptPath, lorDigest: sceneDigest(JSON.stringify(document)) }
  }
  return JSON.stringify(document, null, 2)
}

function isCustomEventNode(node) {
  return String(node?.type || node?.nodeType || '').toLowerCase() === 'customeventnode'
}

function getCustomEventScriptReference(nodeId) {
  const safeId = String(nodeId || '').replace(/[^a-zA-Z0-9_-]/g, '_')
  if (!safeId) throw new Error('Custom event node ID is required')
  return `Assets/CustomScripts/${safeId}.actelia`
}

async function resolveCustomEventScriptReference(scriptRef, projectRoot) {
  const normalizedRef = String(scriptRef).replace(/\\/g, '/')
    // 历史工程/Windows 工程常把目录写成小写；Linux 文件系统区分大小写，
    // 这里把固定前缀规范化，避免同一场景在 Windows 能存、Linux 报 500。
    .replace(/^assets\/customscripts\//i, 'Assets/CustomScripts/')
  const scriptPath = path.resolve(projectRoot, normalizedRef)
  const scriptsRoot = path.resolve(projectRoot, 'Assets', 'CustomScripts')
  if (!isPathInsideDirectory(scriptPath, scriptsRoot)) throw new Error('Custom event script path must be inside Assets/CustomScripts')
  if (path.extname(scriptPath).toLowerCase() === '.actelia' || await exists(scriptPath)) return normalizedRef

  const legacyRef = normalizedRef.replace(/\.actelia$/i, '.csx')
  const legacyPath = path.resolve(projectRoot, legacyRef)
  return await exists(legacyPath) ? legacyRef : normalizedRef
}

async function externalizeCustomEventScripts(graph, projectRoot) {
  const serialized = JSON.parse(JSON.stringify(graph || {}))
  const nodes = Array.isArray(serialized.nodes) ? serialized.nodes : []
  for (const node of nodes) {
    if (!isCustomEventNode(node)) continue
    const data = node.data && typeof node.data === 'object' ? node.data : (node.data = {})
    if (data.vnScript) {
      data.vnScript = String(data.vnScript).trim().replace(/\\/g, '/')
      if (!/^VNScripts\/[^/]+\.vnscript$/iu.test(data.vnScript)) throw new Error('VNScript 路径必须形如 VNScripts/Example.vnscript')
      delete data.code
      continue
    }
    const code = typeof data.code === 'string' ? data.code : ''
    const scriptRef = await resolveCustomEventScriptReference(data.scriptRef || getCustomEventScriptReference(node.id), projectRoot)
    const scriptPath = path.resolve(projectRoot, scriptRef)
    const scriptsRoot = path.resolve(projectRoot, 'Assets', 'CustomScripts')
    if (!isPathInsideDirectory(scriptPath, scriptsRoot)) throw new Error('Custom event script path must be inside Assets/CustomScripts')
    if (code) {
      await writeFileAtomic(scriptPath, code)
    }
    data.scriptRef = scriptRef
    delete data.code
  }
  return serialized
}

async function hydrateCustomEventScripts(graph, projectRoot) {
  const hydrated = JSON.parse(JSON.stringify(graph || {}))
  const nodes = Array.isArray(hydrated.nodes) ? hydrated.nodes : []
  for (const node of nodes) {
    if (!isCustomEventNode(node)) continue
    const data = node.data && typeof node.data === 'object' ? node.data : (node.data = {})
    if (data.vnScript) continue
    let scriptRef
    try {
      scriptRef = await resolveCustomEventScriptReference(data.scriptRef || getCustomEventScriptReference(node.id), projectRoot)
    } catch {
      // Preserve project loading when an old graph stores an unsafe legacy reference.
      scriptRef = getCustomEventScriptReference(node.id)
    }
    const scriptPath = path.resolve(projectRoot, scriptRef)
    const scriptsRoot = path.resolve(projectRoot, 'Assets', 'CustomScripts')
    if (!isPathInsideDirectory(scriptPath, scriptsRoot)) throw new Error('Custom event script path must be inside Assets/CustomScripts')
    data.scriptRef = scriptRef
    data.code = await exists(scriptPath) ? await fs.readFile(scriptPath, 'utf8') : ''
  }
  return hydrated
}

function exportBlueprintJson(sceneId, graph, metadata = {}) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const edges = graph?.edges || graph?.connections || []
  const registry = []
  nodes.forEach(node => registry.push({ uuid: node.id, entityType: 'Node', name: node.type || 'Node', displayName: node.data?.title || node.type || node.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }))
  edges.forEach(edge => registry.push({ uuid: edge.id, entityType: 'Edge', name: edge.id, displayName: edge.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }))
  return JSON.stringify({
    version: '1.0',
    metadata: { scene_id: sceneId, display_name: metadata.displayName || sceneId, description: metadata.description || '', author: metadata.author || '' },
    uuid_registry: registry,
    nodes: nodes.map(node => ({ uuid: node.id, type: node.type, position: node.position, data: node.data || node.properties || {} })),
    edges: edges.map(edge => ({ uuid: edge.id, source_node_uuid: edge.from?.nodeId || edge.source, source_port: edge.from?.port || edge.sourcePort, target_node_uuid: edge.to?.nodeId || edge.target, target_port: edge.to?.port || edge.targetPort })),
    resources: [],
    graph,
  }, null, 2)
}

function importBlueprintJson(sceneId, jsonContent) {
  const document = JSON.parse(jsonContent)
  if (document.graph) return { ...document.graph, id: sceneId }
  const nodes = (document.nodes || []).map(node => ({ id: node.uuid || node.id, type: node.type || 'UnknownNode', position: node.position || { x: 0, y: 0 }, data: node.data || {} }))
  const edges = (document.edges || []).map(edge => ({ id: edge.uuid || edge.id, from: { nodeId: edge.source_node_uuid || edge.source, port: edge.source_port || edge.sourcePort || 'execOut' }, to: { nodeId: edge.target_node_uuid || edge.target, port: edge.target_port || edge.targetPort || 'execIn' } }))
  return { id: sceneId, viewport: document.viewport || { x: 0, y: 0, zoom: 1 }, nodes, edges, connections: edges, sceneConfig: document.sceneConfig || {} }
}

function parsePoText(content) {
  const entries = []
  const blocks = String(content || '').split(/\r?\n\s*\r?\n/g)
  for (const block of blocks) {
    const lines = block.split(/\r?\n/g)
    let current = null
    const entry = { msgid: '', msgstr: '', comments: [] }
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line) continue
      if (line.startsWith('#')) { entry.comments.push(line); continue }
      const match = line.match(/^(msgid|msgstr)\s+"(.*)"$/)
      if (match) {
        current = match[1]
        entry[current] = unescapePo(match[2])
        continue
      }
      const continuation = line.match(/^"(.*)"$/)
      if (continuation && current) entry[current] += unescapePo(continuation[1])
    }
    if (entry.msgid || entry.msgstr) entries.push(entry)
  }
  return entries
}

function unescapePo(value) {
  return String(value || '').replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
}

function escapePo(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
}

function writePoText(entries) {
  return entries.map(entry => `${(entry.comments || []).join('\n')}${entry.comments?.length ? '\n' : ''}msgid "${escapePo(entry.msgid)}"\nmsgstr "${escapePo(entry.msgstr)}"`).join('\n\n') + '\n'
}

function createProjectXml({ name, companyName, version, versionCode }) {
  return `<?xml version="1.0" encoding="utf-8"?>\n<project version="1.1">\n  <metadata>\n    <title>${escapeXml(name)}</title>\n    <author></author>\n    <version>${escapeXml(version || '1.0')}</version>\n    <versionCode>${escapeXml(versionCode || '1')}</versionCode>\n    <companyName>${escapeXml(companyName || '')}</companyName>\n    <ratingSystem>CADPA</ratingSystem>\n    <ratingValue>8+</ratingValue>\n  </metadata>\n  <entryScene>start</entryScene>\n</project>\n`
}

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function extractXmlValue(xml, tag, fallback = '') {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'))
  return match ? decodeXml(match[1].trim()) : fallback
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')
}

async function ensureProjectDirs(projectRoot) {
  const dirs = [
    'UI', 'Scripts/Main', 'Locales', 'Assets/Characters',
    'Assets/Backgrounds', 'Assets/Musics', 'Assets/Voices', 'Assets/Sfx',
    'Assets/Emoji', 'Assets/CustomScripts', 'Saves', 'Settings/Editor',
    'UI/Theme',
  ]
  await Promise.all(dirs.map(dir => fs.mkdir(path.join(projectRoot, dir), { recursive: true })))
}

// BUG-TREE-1：目录树是异步递归且跟随 reparse point。Windows 上
// `C:\Users\<u>\Application Data` 是指向自身的 junction，递归永不终止，
// 每个「不存在」的层级都继续往下读同一目录，最终把主进程内存吃光。
// 加深度/节点上限，并且用 lstat 跳过符号链接与 junction。
const MAX_FOLDER_TREE_DEPTH = 32
const MAX_FOLDER_TREE_NODES = 20000

async function buildFolderTree(targetPath, depth = 0, budget = { remaining: MAX_FOLDER_TREE_NODES }) {
  budget.remaining -= 1
  const stat = await fs.lstat(targetPath)
  const node = {
    name: path.basename(targetPath),
    path: targetPath,
    isDirectory: stat.isDirectory(),
    extension: stat.isDirectory() ? '' : path.extname(targetPath).toLowerCase(),
    size: stat.isDirectory() ? 0 : stat.size,
    lastModified: stat.mtime.toISOString(),
    children: null,
  }

  if (stat.isSymbolicLink()) {
    // 不跟随链接：既防环，也避免把链接目标（可能是整个用户目录）展开
    node.children = null
    return node
  }

  if (stat.isDirectory()) {
    node.children = []
    if (depth >= MAX_FOLDER_TREE_DEPTH || budget.remaining <= 0) {
      node.truncated = true
      return node
    }
    const entries = await fs.readdir(targetPath)
    for (const entry of entries.sort((a, b) => a.localeCompare(b))) {
      if (budget.remaining <= 0) {
        node.truncated = true
        break
      }
      try {
        node.children.push(await buildFolderTree(path.join(targetPath, entry), depth + 1, budget))
      } catch {
        // Skip unreadable items.
      }
    }
  }

  return node
}

async function loadProject(state, projectPath, { trackRecent = true } = {}) {
  if (state.editorExtensions) await state.editorExtensions.dispose().catch(() => {})
  const resolvedPath = assertSafePath(projectPath)
  const stat = await fs.stat(resolvedPath)
  const projectRoot = stat.isDirectory() ? resolvedPath : path.dirname(resolvedPath)
  const tlorPath = stat.isDirectory() ? path.join(projectRoot, 'Project.tlor') : resolvedPath

  if (!(await exists(tlorPath))) throw new Error('未找到 Project.tlor 文件')
  const xml = await fs.readFile(tlorPath, 'utf8')
  const projectName = extractXmlValue(xml, 'title', path.basename(projectRoot))
  const version = extractXmlValue(xml, 'version', '1.0')
  const versionCode = extractXmlValue(xml, 'versionCode', '1')
  const companyName = extractXmlValue(xml, 'companyName', '')
  const ratingSystem = extractXmlValue(xml, 'ratingSystem', 'CADPA')
  const ratingValue = extractXmlValue(xml, 'ratingValue', '8+')

  const scenes = await readProjectScenes(projectRoot)
  const preferredEntry = readProjectEntryScene(xml)
    || parseLorDocument(await readFileOrNull(path.join(projectRoot, 'manifest.json')).catch(() => null))?.entryScene
  const entryScene = resolveProjectEntryScene(scenes.map(scene => scene.id), preferredEntry)
  // BUG-LOAD-PROJECT-1：切换项目是「先破后立」的高危操作。
  // 旧实现先 clear() 再覆盖 currentProject，随后才解析 UuidRegistry 与各
  // .scenegraph.json；其中任何一个损坏都会让 loadProject 在切换之后抛错——
  // 上一个项目的未保存编辑没了，currentProject 指向半加载的新项目。
  // 这里备份旧状态，失败时完整回滚。
  const previousProjectPath = state.currentProjectPath
  const previousProject = state.currentProject
  const previousLastProjectPath = state.settings?.LastProjectPath
  const previousUuidRegistry = state.uuidRegistry
  const previousSceneGraphs = new Map(state.sceneGraphs)
  const stoppingScripts = state.vnScriptService?.dispose()
  state.sceneGraphs.clear()
  state.currentProjectPath = tlorPath
  state.currentProject = { projectName, version, versionCode, companyName, ratingSystem, ratingValue, projectPath: projectRoot, scenes }
  try {
  await stoppingScripts
  state.settings.LastProjectPath = tlorPath
  if (trackRecent) await addRecentProject(state, tlorPath, projectName)
  else await saveEditorSettings(state)
  await loadUuidRegistry(state)
  for (const scene of scenes) {
    const lor = parseLorDocument(scene.content)
    if (isCanonicalLorScene(lor)) {
      await loadCanonicalSceneGraph(scene.id, lor, scene.content, state, projectRoot)
      continue
    }
    const graphPath = path.join(projectRoot, 'Settings', 'Editor', `${scene.id}.scenegraph.json`)
    if (await exists(graphPath)) {
      try {
        const graph = normalizeSceneGraph(JSON.parse(await fs.readFile(graphPath, 'utf8')), scene.id, { selfHeal: true })
        const hydrated = await hydrateCustomEventScripts(graph, projectRoot)
        if (graph.selfHeal) {
          // 自愈结果落盘（含 .prev 备份），损坏数据在打开项目时即被修复；
          // 修复报告保留在会话内，编辑器加载场景时可见
          await saveSceneGraph(scene.id, graph, state, { persistSelfHealRepair: true }).catch((error) => {
            console.warn(`[Backend] Failed to persist self-healed scene ${scene.id}:`, error)
          })
          state.sceneGraphs.set(scene.id, { ...state.sceneGraphs.get(scene.id) || hydrated, selfHeal: graph.selfHeal })
        } else {
          state.sceneGraphs.set(scene.id, hydrated)
        }
      } catch (error) {
        // 单个场景图损坏不该让整个项目打不开：退回 .lor 内容并保留警告
        console.warn(`[Backend] 场景图损坏，回退到 .lor: ${scene.id}`, error)
        state.sceneGraphs.set(scene.id, lorToSceneGraph(scene.id, scene.content))
      }
    } else {
      state.sceneGraphs.set(scene.id, lorToSceneGraph(scene.id, scene.content))
    }
  }
  if (state.editorExtensions) {
    await state.editorExtensions.setProject(projectRoot).catch((error) => {
      console.warn('[Backend] Failed to load Editor extensions:', error)
    })
  }
  return { ...state.currentProject, entryScene }
  } catch (error) {
    state.sceneGraphs.clear()
    for (const [sceneId, graph] of previousSceneGraphs) state.sceneGraphs.set(sceneId, graph)
    state.currentProjectPath = previousProjectPath
    state.currentProject = previousProject
    state.uuidRegistry = previousUuidRegistry
    await state.vnScriptService?.dispose()
    if (state.settings) state.settings.LastProjectPath = previousLastProjectPath
    if (state.editorExtensions && previousProject?.projectPath) {
      await state.editorExtensions.setProject(previousProject.projectPath).catch(() => {})
    }
    console.error('[Backend] 打开项目失败，已回滚到上一个项目:', error)
    throw error
  }
}

function validateLorSceneContent(content) {
  // DATA-7：UTF-8 BOM 是合法 JSON 文本前缀，Windows 编辑器/旧工具经常写入。
  // 不剥 BOM 会把「带 BOM 的正常场景」误判为损坏，进而触发破坏性「修复」。
  let document
  try {
    document = JSON.parse(String(content).replace(/^\uFEFF/, ''))
  } catch {
    return { valid: false, reason: 'JSON 解析失败' }
  }

  if (!document || Array.isArray(document) || typeof document !== 'object') {
    return { valid: false, reason: '场景根节点必须是对象' }
  }
  if ('nodes' in document && !Array.isArray(document.nodes)) {
    return { valid: false, reason: 'nodes 必须是数组' }
  }
  if ('dialogues' in document && !Array.isArray(document.dialogues)) {
    return { valid: false, reason: 'dialogues 必须是数组' }
  }

  return { valid: true }
}

// DATA-7：读取项目场景必须是纯读操作。
// 旧实现遇到无法解析的 .lor 会 rename 成 .backup 再写入空场景：打开工程
// （POST /project/import / loadProject）或任意一次场景保存都会悄无声息地
// 清空用户的场景——BOM、git 冲突标记、写到一半的截断文件都会被「修复」掉。
// 现在解析失败只记录警告并原样返回 content；损坏内容是否修复由用户决定。
async function readProjectScenes(projectRoot) {
  const scenes = []
  for (const { id, lorFilePath } of await listProjectSceneFiles(projectRoot)) {
    const content = await fs.readFile(lorFilePath, 'utf8')
    const validation = validateLorSceneContent(content)
    if (!validation.valid) {
      console.warn(`[Backend] 场景 ${id} 无法解析（只读操作，磁盘内容保持不变）：${validation.reason}`)
      scenes.push({ id, lorFilePath, content, invalid: true, reason: validation.reason })
      continue
    }
    scenes.push({ id, lorFilePath, content })
  }
  return scenes
}

async function newProject(request, state) {
  const basePath = assertSafePath(request?.data?.path)
  let name
  try {
    name = assertValidFileName(request?.data?.name, '项目名称')
  } catch (error) {
    return apiError(error instanceof Error ? error.message : String(error), 400)
  }

  const projectRoot = path.join(basePath, name)
  if (await exists(projectRoot)) {
    const entries = await fs.readdir(projectRoot)
    if (entries.length > 0) return apiError('该目录下已存在同名项目文件夹且不为空', 409)
  }

  await ensureProjectDirs(projectRoot)
  const tlorPath = path.join(projectRoot, 'Project.tlor')
  await fs.writeFile(tlorPath, createProjectXml({
    name,
    companyName: request?.data?.companyName,
    version: request?.data?.version,
    versionCode: request?.data?.versionCode,
  }), 'utf8')

  const startPath = path.join(projectRoot, 'Scripts', 'Main', 'start.lor')
  await fs.writeFile(startPath, createBlankLorJson('start'), 'utf8')
  await loadProject(state, projectRoot)

  return ok(apiSuccess({
    projectPath: projectRoot,
    tlorPath,
    name,
    folderTree: await buildFolderTree(projectRoot),
  }))
}

async function importProject(request, state) {
  const project = await loadProject(state, request?.data?.projectPath)
  return ok(apiSuccess({ scenes: project.scenes, entryScene: project.entryScene }))
}

async function getCurrentProject(state) {
  if (!state.currentProject) return ok({ success: true, data: null, message: '当前没有打开的项目' })
  const { projectName, version, versionCode, companyName, ratingSystem, ratingValue, projectPath } = state.currentProject
  const subDirectories = (await fs.readdir(projectPath, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
  return ok(apiSuccess({ projectName, version, versionCode, companyName, ratingSystem, ratingValue, projectPath, subDirectories }))
}

async function updateProjectSettings(request, state) {
  if (!state.currentProject) return apiError('当前没有打开的项目', 400)
  const projectName = String(request?.data?.projectName || '').trim()
  if (!projectName) return apiError('项目名称不能为空', 400)

  const tlorPath = state.currentProjectPath || path.join(state.currentProject.projectPath, 'Project.tlor')
  const xml = await fs.readFile(tlorPath, 'utf8')
  const titlePattern = /<title>[\s\S]*?<\/title>/i
  if (!titlePattern.test(xml)) return apiError('Project.tlor 缺少 title 元素', 400)
  await writeFileAtomic(tlorPath, xml.replace(titlePattern, `<title>${escapeXml(projectName)}</title>`))
  state.currentProject.projectName = projectName
  return ok(apiSuccess({ projectName }))
}

// BUG-GET-SCENES-1：列场景是只读操作，绝不能顺手「修复」文件。
// 旧实现走 readProjectScenes：任何 .lor 只要不是合法 JSON 就被 rename 成 .backup
// 并覆盖成空场景——这样一个 GET（甚至 <img src> 都能触发）就成了任意目录的
// 数据摧毁原语。列表只需要文件名，这里直接 readdir。
async function listProjectSceneFiles(projectRoot) {
  const scriptsDir = path.join(projectRoot, MAIN_SCENE_DIRECTORY)
  try {
    return collectSceneFiles(scriptsDir, await fs.readdir(scriptsDir, { withFileTypes: true }))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

async function updateProjectEntryScene(state, previousSceneId, renamedSceneId) {
  const tlorPath = state.currentProjectPath || path.join(state.currentProject.projectPath, 'Project.tlor')
  const xml = await readFileOrNull(tlorPath)
  if (xml === null || readProjectEntryScene(xml) !== previousSceneId) return
  const sceneIds = state.currentProject.scenes.map(scene => scene.id)
  const nextEntryScene = resolveProjectEntryScene(sceneIds, renamedSceneId)
  const entryField = /<entryScene>[^<]*<\/entryScene>/i
  const replacement = nextEntryScene === null ? '' : `<entryScene>${escapeXml(nextEntryScene)}</entryScene>`
  await writeFileAtomic(tlorPath, xml.replace(entryField, () => replacement))
}

async function getProjectScenes(request, state) {
  const projectRoot = getParam(request, 'projectPath') || state.currentProject?.projectPath
  if (!projectRoot) return apiError('项目路径不能为空', 400)
  const scenes = await listProjectSceneFiles(assertSafePath(projectRoot))
  return ok(apiSuccess(scenes))
}

async function getSceneContent(request) {
  const filePath = assertSafePath(getParam(request, 'path'))
  const content = await fs.readFile(filePath, 'utf8')
  return ok(apiSuccess({ id: path.basename(filePath, path.extname(filePath)), lorFilePath: filePath, content }))
}

async function getProjectFileContent(request) {
  const filePath = assertSafePath(getParam(request, 'path'))
  const stat = await fs.stat(filePath)
  if (stat.size > 1024 * 1024) return apiError('文件过大，无法预览', 400)
  return ok(apiSuccess({ path: filePath, name: path.basename(filePath), content: await fs.readFile(filePath, 'utf8') }))
}

async function getProjectTheme(request, state) {
  const projectRoot = getParam(request, 'projectPath') || state.currentProject?.projectPath
  if (!projectRoot) return apiError('项目路径不能为空', 400)
  const normalizedProjectRoot = assertSafePath(projectRoot)
  const projectThemeState = await getProjectThemeResources({ ...state, currentProject: { projectPath: normalizedProjectRoot } })
  return ok(apiSuccess(projectThemeState))
}

async function saveProjectTheme(request, state) {
  if (!state.currentProject) return apiError('当前没有打开的项目', 400)
  const projectRoot = state.currentProject.projectPath
  const { css, js } = request?.data || {}
  const gallery = request?.data?.gallery === undefined
    ? undefined
    : await validatePlayerGallery(projectRoot, request.data.gallery).catch(error => ({ error: error.message }))
  if (gallery?.error) return apiError(gallery.error, 400)
  if (css !== undefined) await writeThemeResource(projectRoot, 'css', css)
  if (js !== undefined) await writeThemeResource(projectRoot, 'js', js)
  if (request?.data?.layout !== undefined) {
    const layout = normalizePlayerUiLayout(request.data.layout)
    await writeThemeResource(projectRoot, 'layout', JSON.stringify(layout, null, 2))
  }
  if (gallery) await writeFileAtomic(playerGalleryPath(projectRoot), JSON.stringify(gallery, null, 2))
  return ok(apiSuccess({
    singleTheme: true,
    css: { path: themeResourcePath(projectRoot, 'css'), exists: await exists(themeResourcePath(projectRoot, 'css')) },
    js: { path: themeResourcePath(projectRoot, 'js'), exists: await exists(themeResourcePath(projectRoot, 'js')) },
  }))
}

async function handlePlayerInterface(method, request, state) {
  const project = state.currentProject
  if (!project?.projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const expectedRoot = getParam(request, 'projectPath')
  if (expectedRoot != null && expectedRoot !== project.projectPath) {
    return apiErrorCode('PROJECT_CHANGED', '当前工程已切换，请重新打开 Player 界面编辑器', 409)
  }
  try {
    const document = method === 'GET'
      ? await readPlayerInterfaceFile(project.projectPath)
      : await writePlayerInterfaceFile(project.projectPath, request.data)
    if (state.currentProject?.projectPath !== project.projectPath) {
      return apiErrorCode('PROJECT_CHANGED', '当前工程已切换，请重新打开 Player 界面编辑器', 409)
    }
    return ok(apiSuccess(document))
  } catch (error) {
    if (error instanceof PlayerInterfaceError) return apiErrorCode('PLAYER_INTERFACE_INVALID', error.message, 400)
    throw error
  }
}

function resolveThemeUiResourcePath(state, resourcePath) {
  if (!state.currentProject?.projectPath) return null
  const normalizedPath = String(resourcePath || '').trim().replace(/\\/g, '/')
  if (!normalizedPath || normalizedPath.startsWith('/') || normalizedPath.includes('\0')) return null
  const relativePath = normalizedPath.replace(/^UI\//i, '')
  const uiRoot = path.resolve(state.currentProject.projectPath, 'UI')
  const filePath = path.resolve(uiRoot, relativePath)
  if (filePath !== uiRoot && !filePath.startsWith(`${uiRoot}${path.sep}`)) return null
  return filePath
}

async function getProjectThemeResource(request, state) {
  const filePath = resolveThemeUiResourcePath(state, getParam(request, 'path'))
  if (!filePath || !(await exists(filePath))) return apiError('主题资源不存在', 404)
  const stat = await fs.stat(filePath)
  if (!stat.isFile() || stat.size > 5 * 1024 * 1024) return apiError('主题资源不可读取', 400)
  const buffer = await fs.readFile(filePath)
  return ok(apiSuccess({
    path: path.relative(path.join(state.currentProject.projectPath, 'UI'), filePath).replace(/\\/g, '/'),
    dataUrl: `data:${getContentType(filePath)};base64,${buffer.toString('base64')}`,
  }))
}

async function createScene(request, state) {
  if (!state.currentProject) return apiError('当前没有打开的项目', 400)
  if (request.data?.projectPath && request.data.projectPath !== state.currentProject.projectPath) return apiError('当前项目已切换，请重新打开资源浏览器', 409)
  let sceneId
  try {
    sceneId = normalizeSceneId(request?.data?.sceneId)
  } catch (error) {
    return apiError(error.message, 400)
  }
  const { lorPath: filePath, graphPath } = scenePaths(state.currentProject.projectPath, sceneId)
  if (await exists(filePath) || await exists(graphPath)) return apiError('场景已存在', 409)
  const content = createBlankLorJson(sceneId)
  await writeFileAtomic(filePath, content)
  state.sceneGraphs.set(sceneId, lorToSceneGraph(sceneId, content))
  state.currentProject.scenes = await readProjectScenes(state.currentProject.projectPath)
  return ok({ success: true })
}

async function deleteScene(route, state) {
  if (!state.currentProject) return apiError('当前没有打开的项目', 400)
  let sceneId
  try {
    sceneId = normalizeSceneId(decodeURIComponent(route.split('/')[3] || ''))
  } catch (error) {
    return apiError(error instanceof Error ? error.message : String(error), 400)
  }
  const targetPath = path.join(state.currentProject.projectPath, 'Scripts', 'Main', `${sceneId}.lor`)
  if (!await exists(targetPath)) return apiError(`场景 ${sceneId} 不存在`, 404)
  await fs.rm(targetPath, { force: true })
  state.sceneGraphs.delete(sceneId)
  await fs.rm(path.join(state.currentProject.projectPath, 'Settings', 'Editor', `${sceneId}.scenegraph.json`), { force: true })
  state.currentProject.scenes = await readProjectScenes(state.currentProject.projectPath)
  await updateProjectEntryScene(state, sceneId)
  return ok({ success: true })
}

// Update only structured jump targets. Dialogue, labels, script comments and arbitrary
// properties containing the old scene name are not references.
function migrateSceneJumps(document, previous, next) {
  let count = 0
  for (const node of document?.nodes || []) {
    if (String(node?.type || node?.nodeType).toLowerCase() !== 'endnode') continue
    for (const data of [node.data, node.properties]) {
      if (data?.eventType !== 'jump_to_scene' || data.sceneId !== previous) continue
      data.sceneId = next
      count++
    }
  }
  return count
}

function migrateVnsJumps(source, previous, next) {
  // Keep indentation, directive spelling, mixed line endings and any final newline.
  return source.replace(/^([^\S\r\n]*(?:scenejump|跳转场景)[^\S\r\n]+)(.*?)([^\S\r\n]*)$/gim,
    (line, prefix, id, suffix) => id === previous ? prefix + next + suffix : line)
}

async function planSceneRename(projectRoot, sceneId, newSceneId) {
  const changes = []
  const references = []
  const graphs = new Map()
  const target = scenePaths(projectRoot, newSceneId)
  const scenes = await listProjectSceneFiles(projectRoot)
  if (!scenes.some(scene => scene.id === sceneId)) throw new Error('找不到场景 ' + sceneId)
  for (const { id, lorFilePath } of scenes) {
    const moving = id === sceneId
    const { graphPath } = scenePaths(projectRoot, id)
    const lorText = await fs.readFile(lorFilePath, 'utf8')
    const lor = parseLorDocument(lorText)
    if (!lor || (lor.nodes != null && !Array.isArray(lor.nodes))) throw new Error(id + '.lor 无法解析，不能检查跳转引用')
    const canonical = isCanonicalLorScene(lor)
    const graphText = canonical && !moving ? null : await readFileOrNull(graphPath)
    // A canonical LOR may have an obsolete sidecar. Move it verbatim but do not
    // resurrect it as a source of scene data.
    const sidecar = canonical ? null : parseLorDocument(graphText)
    if (!canonical && graphText !== null && (!sidecar || (sidecar.nodes != null && !Array.isArray(sidecar.nodes)))) {
      throw new Error(id + '.scenegraph.json 无法解析，不能检查跳转引用')
    }
    const linked = canonical ? verifiedCanonicalExport(lor) : verifiedLegacyExport(sidecar, lorText)
    const vns = getLorVns(lor)
    const digest = () => semanticSceneDigest(normalizeSceneGraph(lorDocumentToSceneGraph(id, lor), id))
    const aligned = vns && vns.graphDigest === digest()
    const lorJumps = migrateSceneJumps(lor, sceneId, newSceneId)
    const graphJumps = migrateSceneJumps(sidecar, sceneId, newSceneId)
    const source = vns && migrateVnsJumps(vns.source, sceneId, newSceneId)
    const sourceChanged = vns && vns.source !== source
    if (lorJumps || graphJumps || sourceChanged) {
      references.push(id)
      if (linked) throw new Error(id + ' 的跳转来自外部剧本 ' + linked.scriptPath + '，请先迁入场景再重命名')
      if (aligned && Boolean(lorJumps) !== sourceChanged) {
        throw new Error(id + '.lor 的剧本与节点跳转不一致，请先同步剧本')
      }
      if (vns) {
        vns.source = source
        if (aligned) vns.graphDigest = digest()
      }
    }
    if (!moving && !lorJumps && !graphJumps && !sourceChanged) continue
    if (moving) {
      lor.id = newSceneId
      if (typeof lor.metadata?.scene_id === 'string') lor.metadata.scene_id = newSceneId
      if (sidecar) sidecar.id = newSceneId
    }
    if (linked && canonical) {
      const { vnsExport, ...data } = lor
      vnsExport.lorDigest = sceneDigest(JSON.stringify(data))
    }
    const after = moving || lorJumps || sourceChanged ? JSON.stringify(lor, null, 2) : lorText
    if (moving || after !== lorText) {
      changes.push({ path: lorFilePath, target: moving ? target.lorPath : lorFilePath, before: lorText, after })
    }
    if (graphText !== null && (moving || graphJumps)) {
      if (linked && sidecar) {
        const { vnsExport, ...data } = sidecar
        vnsExport.graphDigest = sceneDigest(JSON.stringify(data))
        vnsExport.lorDigest = sceneDigest(after)
      }
      changes.push({ path: graphPath, target: moving ? target.graphPath : graphPath, before: graphText,
        after: sidecar ? JSON.stringify(sidecar, null, 2) : graphText })
    }
    if (newSceneId) {
      const outputId = moving ? newSceneId : id
      const graph = normalizeSceneGraph(sidecar || lorDocumentToSceneGraph(outputId, lor), outputId)
      graphs.set(outputId, await hydrateCustomEventScripts(graph, projectRoot))
    }
  }
  return { changes, references, graphs }
}

async function renameScene(route, request, state, preview = false) {
  const project = state.currentProject
  if (!project) return apiError('当前没有打开的项目', 400)
  let sceneId
  let newSceneId
  try {
    sceneId = normalizeSceneId(decodeURIComponent(route.split('/')[3] || ''))
    newSceneId = preview ? sceneId : normalizeSceneId(request?.data?.newSceneId)
  } catch (error) {
    return apiError(error instanceof Error ? error.message : String(error), 400)
  }
  if (!preview && sceneId === newSceneId) return ok({ success: true, references: [] })
  const projectRoot = project.projectPath
  const target = scenePaths(projectRoot, newSceneId)
  if (!preview && (await exists(target.lorPath) || await exists(target.graphPath))) return apiError('场景 ' + newSceneId + ' 已存在', 409)
  let plan
  try {
    // Always recheck in the project write queue, even if the UI preview was successful.
    plan = await planSceneRename(projectRoot, sceneId, preview ? '' : newSceneId)
  } catch (error) {
    return apiError(error.message, 409)
  }
  const { changes, references } = plan
  if (preview) return ok({ success: true, references })
  const undo = []
  try {
    for (const file of changes) {
      if (state.currentProject !== project || await readFileOrNull(file.path) !== file.before) {
        throw new Error('项目或场景已变更，请刷新后重试')
      }
      if (file.path !== file.target) {
        await fs.writeFile(file.target, file.after, { flag: 'wx' })
        undo.push(() => fs.unlink(file.target))
      } else {
        await writeFileAtomic(file.path, file.after)
        undo.push(() => writeFileAtomic(file.path, file.before))
      }
    }
    for (const file of changes.filter(file => file.path !== file.target)) {
      await fs.unlink(file.path)
      undo.push(() => fs.writeFile(file.path, file.before, { flag: 'wx' }))
    }
    const scenes = await readProjectScenes(projectRoot)
    if (state.currentProject !== project) throw new Error('项目已切换，请重试')
    await updateProjectEntryScene({ currentProjectPath: state.currentProjectPath, currentProject: { ...project, scenes } }, sceneId, newSceneId)
    project.scenes = scenes
    if (state.currentProject === project) {
      // Legacy scenes without a sidecar are served from this cache on subsequent loads.
      state.sceneGraphs.delete(sceneId)
      for (const [id, graph] of plan.graphs) state.sceneGraphs.set(id, graph)
    }
    return ok({ success: true, references })
  } catch (error) {
    const failed = []
    for (const rollback of undo.reverse()) await rollback().catch(reason => failed.push(reason.message))
    if (failed.length) throw new Error('场景重命名回滚未完成：' + failed.join('，'))
    return apiError('重命名失败：' + error.message, 409)
  }
}

async function getSceneGraph(sceneId, state) {
  if (state.currentProject) {
    const normalizedSceneId = normalizeSceneId(sceneId)
    const projectRoot = state.currentProject.projectPath
    const { graphPath, lorPath } = scenePaths(projectRoot, normalizedSceneId)
    const lorText = await readFileOrNull(lorPath)
    const lor = parseLorDocument(lorText)
    if (isCanonicalLorScene(lor)) {
      const graph = await loadCanonicalSceneGraph(normalizedSceneId, lor, lorText, state, projectRoot)
      if (state.currentProject?.projectPath !== projectRoot) return apiError('工程已切换，请重新打开场景', 409)
      // self-heal 可能刚刚重写了 .lor，revision 必须以写盘后的内容为准
      const revision = await readSceneRevision(projectRoot, normalizedSceneId)
      return ok(apiSuccess({ ...graph, revision }, { linkedVns: Boolean(getLorVns(lor)) }))
    }
    if (await exists(graphPath)) {
      const graph = normalizeSceneGraph(JSON.parse(await fs.readFile(graphPath, 'utf8')), normalizedSceneId, { selfHeal: true })
      const hydrated = await hydrateCustomEventScripts(graph, state.currentProject.projectPath)
      if (graph.selfHeal) {
        await saveSceneGraph(normalizedSceneId, graph, state, { persistSelfHealRepair: true }).catch((error) => {
          console.warn(`[Backend] Failed to persist self-healed scene ${normalizedSceneId}:`, error)
        })
        const healedGraph = { ...state.sceneGraphs.get(normalizedSceneId) || hydrated, selfHeal: graph.selfHeal }
        state.sceneGraphs.set(normalizedSceneId, healedGraph)
        return ok(apiSuccess({ ...healedGraph, revision: await readSceneRevision(projectRoot, normalizedSceneId) }))
      }
      // 打开项目时已修复的场景：会话内保留修复报告，让编辑器如实提示
      const previousSelfHeal = state.sceneGraphs.get(normalizedSceneId)?.selfHeal
      state.sceneGraphs.set(normalizedSceneId, hydrated)
      const revision = await readSceneRevision(projectRoot, normalizedSceneId)
      return ok(apiSuccess({ ...(previousSelfHeal ? { ...hydrated, selfHeal: previousSelfHeal } : hydrated), revision }))
    }
  }

  const fallbackId = normalizeSceneId(sceneId)
  // 工程已打开但磁盘上没有场景文件时，revision 为 null（前后端约定 string | null）
  const fallbackRevision = state.currentProject?.projectPath
    ? await readSceneRevision(state.currentProject.projectPath, fallbackId)
    : null
  if (state.sceneGraphs.has(fallbackId)) return ok(apiSuccess({ ...state.sceneGraphs.get(fallbackId), revision: fallbackRevision }))
  return ok(apiSuccess({ ...createBlankSceneGraph(fallbackId), revision: fallbackRevision }))
}

async function loadCanonicalSceneGraph(sceneId, lor, lorText, state, projectRoot) {
  const graph = normalizeSceneGraph(lorDocumentToSceneGraph(sceneId, lor), sceneId, { selfHeal: true })
  const hydrated = await hydrateCustomEventScripts(graph, projectRoot)
  if (state.currentProject?.projectPath !== projectRoot) return hydrated

  if (graph.selfHeal) {
    await queueSceneWrite(projectRoot, async () => {
      const { lorPath } = scenePaths(projectRoot, sceneId)
      if (state.currentProject?.projectPath !== projectRoot || await readFileOrNull(lorPath) !== lorText) return
      await writeSceneGraph(sceneId, graph, state, projectRoot)
    }).catch((error) => {
      console.warn(`[Backend] Failed to persist self-healed scene ${sceneId}:`, error)
    })
  }

  const selfHeal = graph.selfHeal || state.sceneGraphs.get(sceneId)?.selfHeal
  const result = selfHeal ? { ...hydrated, selfHeal } : hydrated
  if (state.currentProject?.projectPath === projectRoot) state.sceneGraphs.set(sceneId, result)
  return result
}

const projectSceneWrites = new Map()

function queueSceneWrite(projectRoot, write) {
  if (!projectRoot) return write()
  const prior = projectSceneWrites.get(projectRoot) || Promise.resolve()
  const result = prior.then(write, write)
  projectSceneWrites.set(projectRoot, result)
  const clear = () => {
    if (projectSceneWrites.get(projectRoot) === result) projectSceneWrites.delete(projectRoot)
  }
  result.then(clear, clear)
  return result
}

function queueCurrentProjectSceneWrite(state, write) {
  const projectRoot = state.currentProject?.projectPath
  return queueSceneWrite(projectRoot, () => (
    state.currentProject?.projectPath === projectRoot ? write() : apiError('工程已切换，请重新操作', 409)
  ))
}

async function saveSceneGraph(sceneId, graph, state, options = {}) {
  const projectRoot = state.currentProject?.projectPath
  return queueSceneWrite(projectRoot, () => writeSceneGraph(sceneId, graph, state, projectRoot, options))
}

function scenePaths(projectRoot, sceneId) {
  return {
    graphPath: path.join(projectRoot, 'Settings', 'Editor', `${sceneId}.scenegraph.json`),
    lorPath: path.join(projectRoot, 'Scripts', 'Main', `${sceneId}.lor`),
  }
}

/**
 * P2：保存场景时只更新内存里的这一条 scene 记录，不再 readProjectScenes() 全量
 * 重读并解析工程内所有 .lor。200 场景的工程每次自动保存可省掉 10 MB 级读取。
 */
function updateSceneEntry(state, projectRoot, sceneId, lorFilePath, content) {
  if (!state.currentProject || state.currentProject.projectPath !== projectRoot) return
  const scenes = Array.isArray(state.currentProject.scenes) ? state.currentProject.scenes : []
  const entry = { id: sceneId, lorFilePath, content }
  const index = scenes.findIndex(scene => scene.id === sceneId)
  if (index >= 0) scenes[index] = entry
  else scenes.push(entry)
  state.currentProject.scenes = scenes
}

function readFileOrNull(filePath) {
  return fs.readFile(filePath, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

function verifiedLegacyExport(document, lorText, scriptPath) {
  const { vnsExport, ...graph } = document || {}
  if (typeof vnsExport?.scriptPath === 'string'
    && (scriptPath === undefined || vnsExport.scriptPath === scriptPath)
    && lorText !== null
    && vnsExport.graphDigest === sceneDigest(JSON.stringify(graph))
    && vnsExport.lorDigest === sceneDigest(lorText)) {
    return { scriptPath: vnsExport.scriptPath, graph }
  }
  return null
}

function verifiedCanonicalExport(document, scriptPath) {
  const { vnsExport, ...lor } = document
  if (!getLorVns(document)
    && typeof vnsExport?.scriptPath === 'string'
    && (scriptPath === undefined || vnsExport.scriptPath === scriptPath)
    && vnsExport.lorDigest === sceneDigest(JSON.stringify(lor))) {
    return { scriptPath: vnsExport.scriptPath, graph: lorDocumentToSceneGraph(lor.id, lor) }
  }
  return null
}

async function verifyVnsExport(graphPath, lorPath, sceneId, scriptPath) {
  const lorText = await readFileOrNull(lorPath)
  const lor = parseLorDocument(lorText)
  if (isCanonicalLorScene(lor)) {
    if (isBlankLorScene(lorText, sceneId)) return { action: 'created', previous: null }
    const verified = verifiedCanonicalExport(lor, scriptPath)
    return verified ? { action: 'updated', previous: verified.graph } : null
  }
  const graphText = await readFileOrNull(graphPath)
  if (graphText === null && isBlankLorScene(lorText, sceneId)) {
    return { action: 'created', previous: null }
  }
  const verified = verifiedLegacyExport(parseLorDocument(graphText), lorText, scriptPath)
  return verified ? { action: 'updated', previous: verified.graph } : null
}

function assignVnsNodeIds(graph, previous, { keepPositions = false } = {}) {
  const signatures = (nodes) => {
    const index = new Map()
    for (const node of nodes) {
      const data = node.data || {}
      const key = node.type === 'DialogueNode' && data.textKey
        ? `text:${data.textKey}`
        : JSON.stringify([node.type, data])
      index.set(key, index.has(key) ? null : node.id)
    }
    return index
  }
  const oldIds = signatures(previous?.nodes || [])
  const sourceIds = signatures(graph.nodes)
  const matchedIds = new Map()
  for (const [key, source] of sourceIds) {
    const previousId = oldIds.get(key)
    if (source && previousId) matchedIds.set(source, previousId)
  }
  const ids = new Map(graph.nodes.map(node => [node.id, matchedIds.get(node.id) || `vns-${randomUUID()}`]))
  const oldNodes = new Map(keepPositions ? (previous?.nodes || []).map(node => [node.id, node]) : [])
  const nodes = graph.nodes.map(node => {
    const id = ids.get(node.id)
    return { ...node, id, position: oldNodes.get(id)?.position || node.position }
  })
  const connections = graph.connections.map(connection => {
    const from = { ...connection.from, nodeId: ids.get(connection.from.nodeId) }
    const to = { ...connection.to, nodeId: ids.get(connection.to.nodeId) }
    return { id: `${from.nodeId}:${from.port}->${to.nodeId}:${to.port}`, from, to }
  })
  return { ...graph, nodes, connections, edges: connections }
}

function sceneRevision(lorText, graphText, legacyContent, canonical) {
  if (canonical && legacyContent === null) return sceneDigest(lorText)
  return lorText === null && graphText === null ? null : sceneDigest(JSON.stringify([lorText, graphText, legacyContent]))
}

async function readLegacyVnsSource(projectRoot, scriptPath) {
  try {
    const source = resolveScriptPathForProject(projectRoot, scriptPath)
    const realPath = await fs.realpath(source.absolute)
    // P2：macOS 的 /var 与 Windows 8.3 短名会让 projectRoot 与 realpath 的文本不同；
    // 边界比较必须两边都取 realpath，否则合法脚本会被判成工程外。
    const root = scriptRootForProject(projectRoot)
    const realRoot = await fs.realpath(root).catch(() => root)
    if (!isPathInsideDirectory(realPath, realRoot)) return null
    const stat = await fs.stat(realPath)
    if (!stat.isFile() || stat.size > maxScriptBytes) return null
    return await fs.readFile(realPath, 'utf8')
  } catch {
    return null
  }
}

// DATA-9：场景 revision 的唯一计算入口。
// canonical：.lor 文本；legacy：.lor + Settings/Editor/<id>.scenegraph.json
// （若有已验证的 VNS 导出，再加入剧本源文本）。读盘/写入成功后都用同一函数，
// 保证 GET 返回的 revision 与下一次 PUT 的当前值可比。
async function legacyVnsContentFor(projectRoot, { lorText, lor, sidecar, canonical }) {
  const legacyLink = canonical
    ? (lor ? verifiedCanonicalExport(lor) : null)
    : verifiedLegacyExport(sidecar, lorText)
  return legacyLink ? await readLegacyVnsSource(projectRoot, legacyLink.scriptPath) : null
}

async function readSceneRevision(projectRoot, sceneId) {
  const { graphPath, lorPath } = scenePaths(projectRoot, sceneId)
  const lorText = await readFileOrNull(lorPath)
  const lor = parseLorDocument(lorText)
  const canonical = isCanonicalLorScene(lor)
  const graphText = canonical ? null : await readFileOrNull(graphPath)
  const legacyContent = await legacyVnsContentFor(projectRoot, {
    lorText, lor, sidecar: parseLorDocument(graphText), canonical,
  })
  return sceneRevision(lorText, graphText, legacyContent, canonical)
}

async function readVnsSceneSnapshot(sceneId, projectRoot) {
  const { graphPath, lorPath } = scenePaths(projectRoot, sceneId)
  const lorText = await readFileOrNull(lorPath)
  const lor = parseLorDocument(lorText)
  const vns = getLorVns(lor)
  const canonical = isCanonicalLorScene(lor)
  const graphText = canonical ? null : await readFileOrNull(graphPath)
  const sidecar = parseLorDocument(graphText)
  const legacyContent = await legacyVnsContentFor(projectRoot, { lorText, lor, sidecar, canonical })
  const blank = !sidecar && isBlankLorScene(lorText, sceneId)
  const { vnsExport: _export, ...legacyGraph } = sidecar || {}
  const rawGraph = sidecar ? legacyGraph : (lor && lorDocumentToSceneGraph(sceneId, lor))
  const graph = rawGraph && (canonical || !blank) ? normalizeSceneGraph(rawGraph, sceneId) : null
  return {
    lor, vns, graph, legacyContent, blank,
    revision: sceneRevision(lorText, graphText, legacyContent, canonical),
    sourceOutOfDate: Boolean(vns && vns.graphDigest !== semanticSceneDigest(graph)),
    damaged: (lorText !== null && !lor) || (graphText !== null && !sidecar),
  }
}

function sceneVnsDocument(sceneId, content, graph, revision, embedded, sourceOutOfDate) {
  return {
    sceneId, path: `Scripts/Main/${sceneId}.lor`, content, graph, revision, embedded, sourceOutOfDate,
  }
}

async function readSceneVns(sceneId, state) {
  const projectRoot = state.currentProject?.projectPath
  if (!projectRoot) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const snapshot = await readVnsSceneSnapshot(sceneId, projectRoot)
  if (snapshot.damaged) return apiErrorCode('VNS_SCENE_INVALID', '场景文件无法读取，请先修复场景', 409)
  const graph = snapshot.graph && await hydrateCustomEventScripts(snapshot.graph, projectRoot)
  if (state.currentProject?.projectPath !== projectRoot) return apiError('工程已切换，请重新打开剧本', 409)
  return ok(apiSuccess(sceneVnsDocument(
    sceneId, snapshot.vns?.source ?? snapshot.legacyContent, graph, snapshot.revision,
    Boolean(snapshot.vns), snapshot.sourceOutOfDate,
  )))
}

async function saveSceneVns(sceneId, request, state) {
  const projectRoot = state.currentProject?.projectPath
  if (!projectRoot) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const { content, revision, graph, positions, refreshSource, relayout } = request.data || {}
  const hasGraph = graph !== undefined && graph !== null
  if (!(typeof content === 'string' || (content === null && positions && !hasGraph))
    || (typeof content === 'string' && (Buffer.byteLength(content, 'utf8') > maxScriptBytes || content.includes('\x00')))) {
    return apiError('剧本内容无效或超出文件大小限制', 400)
  }
  if (hasGraph && (!Array.isArray(graph.nodes) || !graph.nodes.length || !Array.isArray(graph.connections) || positions)) {
    return apiError('剧本场景缺少有效的节点或连线', 400)
  }
  if (positions && (typeof positions !== 'object' || Array.isArray(positions)
    || Object.values(positions).some(position => !Number.isFinite(position?.x) || !Number.isFinite(position?.y)))) {
    return apiError('蓝图节点位置无效', 400)
  }

  return queueSceneWrite(projectRoot, async () => {
    if (state.currentProject?.projectPath !== projectRoot) return apiError('工程已切换，请重新保存', 409)
    const snapshot = await readVnsSceneSnapshot(sceneId, projectRoot)
    if (snapshot.damaged) return apiErrorCode('VNS_SCENE_INVALID', '场景文件无法读取，请先修复场景', 409)
    if (snapshot.revision !== revision) {
      return apiErrorCode('VNS_SCENE_CONFLICT', '场景文件已更新，请重新打开剧本', 409)
    }
    if (snapshot.sourceOutOfDate && refreshSource !== true && (hasGraph || content !== snapshot.vns.source)) {
      return apiErrorCode('VNS_SCENE_CONFLICT', '蓝图内容已更新，请先从蓝图更新剧本', 409)
    }
    if (hasGraph && !snapshot.vns && !snapshot.blank && snapshot.legacyContent === null && refreshSource !== true) {
      return apiErrorCode('VNS_SCENE_CONFLICT', '该场景已有蓝图，请先从蓝图打开剧本', 409)
    }
    if (content === null && snapshot.vns) return apiError('此场景需要保留已有剧本内容', 400)

    let nextGraph = snapshot.graph
    if (hasGraph) {
      const compiled = normalizeSceneGraph(graph, sceneId)
      nextGraph = assignVnsNodeIds({
        ...compiled,
        viewport: snapshot.graph?.viewport || compiled.viewport,
        sceneConfig: { ...snapshot.graph?.sceneConfig, ...compiled.sceneConfig },
      }, snapshot.graph, { keepPositions: relayout !== true })
    }
    if (!nextGraph) return apiError('新剧本必须提供场景图', 400)
    if (positions) {
      const knownNodeIds = new Set(nextGraph.nodes.map(node => node.id))
      if (Object.keys(positions).some(id => !knownNodeIds.has(id))) {
        return apiErrorCode('VNS_SCENE_CONFLICT', '场景节点已更新，请重新打开剧本', 409)
      }
      nextGraph = {
        ...nextGraph,
        nodes: nextGraph.nodes.map(node => {
          if (!Object.hasOwn(positions, node.id)) return node
          const { x, y } = positions[node.id]
          return { ...node, position: { x, y } }
        }),
      }
    }
    return writeSceneGraph(sceneId, nextGraph, state, projectRoot, {
      sceneSource: {
        previous: snapshot.lor,
        content,
        align: !snapshot.sourceOutOfDate || refreshSource === true,
      },
    })
  })
}

async function copySceneGraph(sceneId, request, state) {
  const projectRoot = state.currentProject?.projectPath
  if (!projectRoot) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const { sourceSceneId, graph } = request.data || {}
  const sourceId = normalizeSceneId(sourceSceneId)
  if (graph !== undefined && (!Array.isArray(graph?.nodes) || !Array.isArray(graph.connections))) {
    return apiError('待复制的场景图无效', 400)
  }
  return queueCurrentProjectSceneWrite(state, async () => {
    const target = scenePaths(projectRoot, sceneId)
    const [hasLor, hasGraph] = await Promise.all([exists(target.lorPath), exists(target.graphPath)])
    if (hasLor || hasGraph) return apiError('目标场景已存在', 409)

    const snapshot = await readVnsSceneSnapshot(sourceId, projectRoot)
    if (snapshot.revision === null) return apiError('源场景不存在', 404)
    if (snapshot.damaged) return apiErrorCode('VNS_SCENE_INVALID', '源场景文件无法读取，请先修复场景', 409)
    const sourceGraph = snapshot.graph || createBlankSceneGraph(sourceId)
    const copy = normalizeSceneGraph(graph ? {
      ...sourceGraph,
      ...graph,
      edges: graph.connections,
    } : sourceGraph, sceneId)
    return writeSceneGraph(sceneId, copy, state, projectRoot, {
      canonical: true,
      sceneSource: {
        previous: snapshot.lor,
        content: snapshot.vns?.source ?? snapshot.legacyContent,
        align: !snapshot.sourceOutOfDate && semanticSceneDigest(copy) === semanticSceneDigest(sourceGraph),
      },
    })
  })
}

async function writeSceneGraph(sceneId, graph, state, projectRoot, { scriptPath, sceneSource, canonical = false, expectedRevision } = {}) {
  if (!state.currentProject) return apiError('请先打开或创建项目后再保存场景', 409)
  if (state.currentProject.projectPath !== projectRoot) return apiError('工程已切换，请重新保存', 409)
  const normalizedSceneId = normalizeSceneId(sceneId)
  const { graphPath, lorPath } = scenePaths(projectRoot, normalizedSceneId)
  // DATA-9：只有显式携带字符串 revision 的调用（PUT /scenegraphs/:id）才做乐观锁校验。
  // null / undefined（场景没有 revision 或旧客户端）一律视为「未提供」，保持 last-write-wins。
  // 本函数始终在 queueSceneWrite 的临界区内执行，读 revision 与写盘之间不会有其它写插入。
  if (typeof expectedRevision === 'string') {
    const currentRevision = await readSceneRevision(projectRoot, normalizedSceneId)
    if (currentRevision !== expectedRevision) {
      return apiErrorCode('SCENE_CONFLICT', '场景已在其他窗口被修改，请重新加载后再保存', 409)
    }
  }
  const previousLor = sceneSource ? sceneSource.previous : parseLorDocument(await readFileOrNull(lorPath))
  const previousVns = getLorVns(previousLor)
  const previousCanonical = isCanonicalLorScene(previousLor)
  // revision 是协议字段而不是图数据，绝不能混进 .scenegraph.json
  const { vnsExport: _incomingVnsExport, revision: _incomingRevision, ...sourceGraph } = graph || {}
  let vnsExport
  if (scriptPath) {
    vnsExport = await verifyVnsExport(graphPath, lorPath, normalizedSceneId, scriptPath)
    if (!vnsExport) return apiErrorCode('VNS_SCENE_CONFLICT', '该场景已被手工修改，或由其他来源创建。请导出到新的场景 ID。', 409)
  }
  const normalized = normalizeSceneGraph(previousCanonical ? {
    name: previousLor.name,
    sceneConfig: previousLor.sceneConfig,
    viewport: previousLor.viewport,
    ...sourceGraph,
  } : sourceGraph, normalizedSceneId)
  const normalizedGraph = vnsExport ? assignVnsNodeIds(normalized, vnsExport.previous) : normalized
  const sceneGraph = await externalizeCustomEventScripts(normalizedGraph, projectRoot)
  const hydratedSceneGraph = await hydrateCustomEventScripts(sceneGraph, projectRoot)
  const persistedGraph = stripSelfHealMetadata(sceneGraph)
  const vns = sceneSource && typeof sceneSource.content === 'string' ? {
    ...previousVns,
    source: sceneSource.content,
    graphDigest: sceneSource.align ? semanticSceneDigest(persistedGraph) : previousVns?.graphDigest,
  } : previousVns
  const writeCanonical = canonical || previousCanonical || Boolean(vns)
    || (!previousLor && !(await exists(graphPath)))
  const lorContent = sceneGraphToLor(normalizedSceneId, sceneGraph, {
    previous: writeCanonical || sceneSource ? previousLor : null,
    canonical: writeCanonical,
    vns,
    scriptPath,
  })
  if (scriptPath && !writeCanonical) {
    persistedGraph.vnsExport = {
      scriptPath,
      graphDigest: sceneDigest(JSON.stringify(persistedGraph)),
      lorDigest: sceneDigest(lorContent),
    }
  }
  const graphText = writeCanonical ? null : JSON.stringify(persistedGraph, null, 2)
  if (graphText !== null) {
    await backupIfDestructiveOverwrite(graphPath, Array.isArray(sceneGraph.nodes) ? sceneGraph.nodes.length : 0, normalizedSceneId)
    await writeFileAtomicWithBackup(graphPath, graphText)
  } else {
    await backupIfDestructiveOverwrite(lorPath, sceneGraph.nodes.length, normalizedSceneId)
  }
  await writeFileAtomicWithBackup(lorPath, lorContent)
  if (state.currentProject?.projectPath !== projectRoot) return apiError('场景已保存，但当前工程已切换', 409)
  state.sceneGraphs.set(normalizedSceneId, hydratedSceneGraph)
  updateSceneEntry(state, projectRoot, normalizedSceneId, lorPath, lorContent)
  const selfHealActions = Array.isArray(sceneGraph.selfHeal?.actions) ? sceneGraph.selfHeal.actions : []
  if (selfHealActions.length > 0) {
    console.warn(`[Backend] Scene ${normalizedSceneId} self-heal: ${selfHealActions.join('; ')}`)
  }
  const nodes = Array.isArray(sceneGraph.nodes) ? sceneGraph.nodes : []
  const edges = sceneGraph.edges || sceneGraph.connections || []
  await upsertUuidEntries(state, [
    { uuid: normalizedSceneId, entityType: 'Scene', name: normalizedSceneId, displayName: normalizedSceneId, detail: { sceneId: normalizedSceneId } },
    ...nodes.map(node => ({ uuid: node.id, entityType: 'Node', name: node.type || node.id, displayName: node.data?.title || node.type || node.id, detail: node })),
    ...edges.map(edge => ({ uuid: edge.id, entityType: 'Edge', name: edge.id, displayName: edge.id, detail: edge })),
  ])
  // DATA-9：revision 以写盘后的内容为准（写盘文本与磁盘逐字节一致），
  // GET 与保存响应共用同一计算函数，前端可直接拿它做下一次 PUT 的乐观锁。
  const revision = await readSceneRevision(projectRoot, normalizedSceneId)
  const responseData = { ...hydratedSceneGraph }
  if (selfHealActions.length > 0) responseData.selfHeal = { repairedAt: new Date().toISOString(), actions: selfHealActions }
  if (sceneSource) {
    return ok(apiSuccess(sceneVnsDocument(
      normalizedSceneId, vns?.source ?? null, responseData, revision,
      Boolean(vns), Boolean(vns && vns.graphDigest !== semanticSceneDigest(persistedGraph)),
    )))
  }
  responseData.revision = revision
  return ok(apiSuccess(responseData, { message: '场景图已保存', ...(vnsExport ? { action: vnsExport.action } : {}) }))
}

async function importProjectAsset(request, state) {
  if (!state.currentProject) return apiError('当前没有打开的项目', 400)
  const targetDirectory = String(request?.data?.fields?.targetDirectory || '').trim()
  const uploads = [request?.data?.files?.file].flat().filter(Boolean)
  if (!targetDirectory || uploads.length === 0) return apiError('请选择要导入的资产文件', 400)
  const assetsRoot = path.resolve(state.currentProject.projectPath, 'Assets')
  const targetPath = path.resolve(targetDirectory)
  if (targetPath !== assetsRoot && !isPathInsideDirectory(targetPath, assetsRoot)) return apiError('目标目录必须位于 Assets 下', 400)
  const imported = []
  for (const upload of uploads) {
    const uploadPath = String(request?.data?.fields?.relativePath || upload.filename || '').replace(/\\/g, '/')
    const fileName = path.basename(uploadPath)
    if (!fileName || fileName.includes('..')) return apiError('文件名无效', 400)
    const relativeDirectory = path.dirname(uploadPath) === '.' ? '' : path.dirname(uploadPath)
    const destinationDirectory = path.resolve(targetPath, relativeDirectory)
    if (destinationDirectory !== targetPath && !isPathInsideDirectory(destinationDirectory, targetPath)) return apiError('目录路径无效', 400)
    const destinationPath = path.join(destinationDirectory, fileName)
    if (await exists(destinationPath)) return apiError(`目标目录已存在同名资产: ${fileName}`, 409)
    await fs.mkdir(destinationDirectory, { recursive: true })
    await fs.writeFile(destinationPath, upload.buffer)
    imported.push(await buildFolderTree(destinationPath))
  }
  return ok(apiSuccess(imported.length === 1 ? imported[0] : imported))
}

async function ensureVoiceAssetDirectory(projectRoot, directoryParts) {
  let directory = projectRoot
  for (const part of directoryParts) {
    directory = path.join(directory, part)
    try {
      await fs.mkdir(directory)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    if (!(await fs.lstat(directory)).isDirectory()) return null
  }
  return directory
}

const activeVoiceGenerations = new WeakSet()

async function generateProjectVoice(request, state) {
  const project = state.currentProject
  if (!project?.projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '请先打开工程再生成配音', 400)
  const { projectPath, text, textLang, refAudioPath, promptText, promptLang, characterId = '' } = request.data || {}
  if (typeof projectPath !== 'string' || !projectPath) return apiError('缺少当前工程路径', 400)
  const projectChanged = () => apiErrorCode('PROJECT_CHANGED', '工程已切换，请重新生成配音', 409)
  if (projectPath !== project.projectPath) return projectChanged()

  const directoryParts = [...assetCategories.voice]
  if (characterId !== '') {
    try {
      if (typeof characterId !== 'string' || characterId !== assertValidFileName(characterId, '角色 ID')
        || Buffer.byteLength(characterId) > 255 || windowsReservedNames.has(characterId.split('.')[0].toLowerCase())) {
        return apiError('角色 ID 无法用作配音目录名称', 400)
      }
    } catch (error) {
      return apiError(error.message, 400)
    }
    directoryParts.push(characterId)
  }

  if (activeVoiceGenerations.has(state)) return apiErrorCode('VOICE_GENERATION_BUSY', '已有配音正在生成，请稍后再试', 409)
  activeVoiceGenerations.add(state)
  try {
    const wav = await synthesizeVoice({
      baseUrl: process.env.VISUNOVIA_GPT_SOVITS_URL || undefined,
      text,
      textLang,
      refAudioPath,
      promptText,
      promptLang,
    })
    return await queueSceneWrite(projectPath, async () => {
      if (state.currentProject !== project) return projectChanged()
      const directory = await ensureVoiceAssetDirectory(projectPath, directoryParts)
      if (!directory) return apiError('配音资产目录必须是工程内的普通文件夹', 400)
      if (state.currentProject !== project) return projectChanged()

      const name = `generated-${randomUUID()}.wav`
      const filePath = path.join(directory, name)
      await writeFileAtomic(filePath, wav)
      let keepAsset = false
      try {
        const asset = await buildFolderTree(filePath)
        if (state.currentProject !== project) return projectChanged()
        keepAsset = true
        return ok(apiSuccess({ ...asset, relativePath: [...directoryParts, name].join('/') }))
      } finally {
        if (!keepAsset) await fs.rm(filePath, { force: true })
      }
    })
  } catch (error) {
    if (error instanceof GptSovitsError) return apiErrorCode(error.code, error.message, error.status)
    throw error
  } finally {
    activeVoiceGenerations.delete(state)
  }
}

async function deleteProjectAsset(request, state) {
  if (!state.currentProject) return apiError('当前没有打开的项目', 400)
  const targetPath = assertSafePath(getParam(request, 'path'))
  const assetsRoot = path.resolve(state.currentProject.projectPath, 'Assets')
  // DATA-8：Assets 根自身不是资产；旧实现 `targetPath !== assetsRoot && !inside(...)`
  // 会放行根目录，DELETE 一次就递归删掉整棵资源树。这里与 renameProjectAsset 对齐。
  if (targetPath === assetsRoot || !isPathInsideDirectory(targetPath, assetsRoot)) return apiError('资产路径必须位于 Assets 下', 400)
  await fs.rm(targetPath, { recursive: true, force: true })
  return ok({ success: true })
}

async function renameProjectAsset(request, state) {
  if (!state.currentProject) return apiError('当前没有打开的项目', 400)
  const targetPath = assertSafePath(request?.data?.path)
  const newName = String(request?.data?.newName || '').trim()
  if (!newName || /[\\/:*?"<>|]/.test(newName)) return apiError('新名称无效', 400)
  const projectRoot = state.currentProject.projectPath
  const assetsRoot = path.resolve(projectRoot, 'Assets')
  if (targetPath === assetsRoot || !isPathInsideDirectory(targetPath, assetsRoot)) return apiError('资产路径必须位于 Assets 下', 400)
  const builtInFolders = new Set(['backgrounds', 'characters', 'musics', 'sfx', 'voices', 'emoji', 'customscripts', 'scripts'])
  if (path.dirname(targetPath) === assetsRoot && builtInFolders.has(path.basename(targetPath).toLowerCase())) {
    return apiError('可以重命名资源分类中的文件夹，内置分类名称由项目格式固定。', 400)
  }
  const destinationPath = path.join(path.dirname(targetPath), newName)
  if (destinationPath === assetsRoot || !isPathInsideDirectory(destinationPath, assetsRoot)) return apiError('资产路径必须位于 Assets 下', 400)
  return queueSceneWrite(projectRoot, async () => {
    if (state.currentProject?.projectPath !== projectRoot) return apiError('工程已切换，请重新选择资产', 409)
    if (targetPath === destinationPath) return ok(apiSuccess(await buildFolderTree(targetPath)))
    const [realRoot, realTarget] = await Promise.all([fs.realpath(assetsRoot), fs.realpath(targetPath)])
    const stat = await fs.lstat(targetPath)
    if (stat.isSymbolicLink() || realTarget === realRoot || !isPathInsideDirectory(realTarget, realRoot)) return apiError('只能重命名项目内的普通资产', 400)
    if (await exists(destinationPath) && await fs.realpath(destinationPath) !== realTarget) {
      return apiError('目标名称已存在', 409)
    }
    const { planAssetReferenceChanges } = require('./lib/assetReferences.cjs')
    const { lookupKeyword } = require('../../Visunovia.Editor/src/script/vnsLanguage.mjs')
    const { changes, rewrite } = await planAssetReferenceChanges(projectRoot, targetPath, destinationPath, lookupKeyword)
    if (state.currentProject?.projectPath !== projectRoot) return apiError('工程已切换，请重新选择资产', 409)
    await fs.rename(targetPath, destinationPath)
    const written = []
    try {
      for (const change of changes) {
        if (await fs.readFile(change.target, 'utf8') !== change.before) throw new Error(`文件已被修改：${path.relative(projectRoot, change.file)}`)
        await writeFileAtomic(change.target, change.after)
        written.push(change)
      }
    } catch (error) {
      const rolledBack = await Promise.allSettled(written.map((change) => writeFileAtomic(change.target, change.before)))
      await fs.rename(destinationPath, targetPath)
      if (rolledBack.some((item) => item.status === 'rejected')) throw new Error(`重命名中断，部分引用需要重新载入：${error.message}`)
      throw error
    }
    if (state.currentProject?.projectPath === projectRoot) {
      for (const [id, document] of state.sceneGraphs) state.sceneGraphs.set(id, rewrite.json(document))
      state.currentProject.scenes = await readProjectScenes(projectRoot)
    }
    return ok(apiSuccess(await buildFolderTree(destinationPath)))
  })
}

async function exportJson(route, request, state) {
  const sceneId = decodeURIComponent(route.split('/')[3] || '')
  if (!sceneId) return apiError('场景 ID 不能为空', 400)
  const graph = state.sceneGraphs.get(sceneId) || createBlankSceneGraph(sceneId)
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : []
  const edges = graph.edges || graph.connections || []
  await upsertUuidEntries(state, [
    { uuid: sceneId, entityType: 'Scene', name: sceneId, displayName: sceneId, detail: { sceneId } },
    ...nodes.map(node => ({ uuid: node.id, entityType: 'Node', name: node.type || node.id, displayName: node.data?.title || node.type || node.id, detail: node })),
    ...edges.map(edge => ({ uuid: edge.id, entityType: 'Edge', name: edge.id, displayName: edge.id, detail: edge })),
  ])
  return ok(apiSuccess({
    sceneId,
    jsonContent: exportBlueprintJson(sceneId, graph, request.params || {}),
    exportedAt: new Date().toISOString(),
  }))
}

async function importJson(route, request, state) {
  const sceneId = decodeURIComponent(route.split('/')[3] || '')
  if (!sceneId) return apiError('场景 ID 不能为空', 400)
  const graph = importBlueprintJson(sceneId, String(request?.data?.jsonContent || ''))
  await saveSceneGraph(sceneId, graph, state)
  const document = JSON.parse(String(request?.data?.jsonContent || '{}'))
  await upsertUuidEntries(state, (document.uuid_registry || document.uuidRegistry || []).map(entry => ({
    uuid: entry.uuid,
    entityType: entry.entityType || entry.entity_type,
    name: entry.name,
    displayName: entry.displayName || entry.display_name,
    detail: entry,
  })))
  return ok(apiSuccess({ sceneId, nodeCount: graph.nodes?.length || 0, edgeCount: (graph.edges || graph.connections || []).length, importedAt: new Date().toISOString() }))
}

async function uploadJson(route, request, state) {
  const sceneId = decodeURIComponent(route.split('/')[3] || '')
  const upload = request?.data?.files?.file
  if (!upload?.buffer) return apiError('未选择文件', 400)
  const graph = importBlueprintJson(sceneId, upload.buffer.toString('utf8'))
  await saveSceneGraph(sceneId, graph, state)
  return ok(apiSuccess({ sceneId, fileName: upload.filename, nodeCount: graph.nodes?.length || 0, edgeCount: (graph.edges || graph.connections || []).length, importedAt: new Date().toISOString() }))
}

function validateJson(request) {
  try {
    const document = JSON.parse(String(request?.data?.jsonContent || ''))
    const nodes = Array.isArray(document.nodes) ? document.nodes : []
    const edges = Array.isArray(document.edges) ? document.edges : []
    const registry = Array.isArray(document.uuid_registry) ? document.uuid_registry : []
    const errors = []
    const warnings = []
    if (!document.version) warnings.push('缺少版本信息')
    if (!document.metadata?.scene_id && !document.id) errors.push('缺少场景 ID')
    const nodeIds = new Set(nodes.map(node => node.uuid || node.id))
    for (const edge of edges) {
      const source = edge.source_node_uuid || edge.source
      const target = edge.target_node_uuid || edge.target
      if (source && !nodeIds.has(source)) errors.push(`连线 ${edge.uuid || edge.id || ''} 引用了不存在的源节点: ${source}`)
      if (target && !nodeIds.has(target)) errors.push(`连线 ${edge.uuid || edge.id || ''} 引用了不存在的目标节点: ${target}`)
    }
    return ok({ success: true, valid: errors.length === 0, errors, warnings, stats: { nodeCount: nodes.length, edgeCount: edges.length, resourceCount: document.resources?.length || 0, uuidCount: registry.length } })
  } catch (error) {
    return ok({ success: false, valid: false, errors: [`Lor JSON 格式错误: ${error instanceof Error ? error.message : String(error)}`] })
  }
}

const translationSourcePrefix = '#. visunovia-source: '

async function getPoTranslations(state, language) {
  if (/[\\/:*?"<>|\x00]/.test(String(language)) || String(language).includes('..')) {
    return { language, translations: {} }
  }
  // 基础词条（随应用发布）优先，工程自带 Locales 只做覆盖。
  // 早期实现用 find() 取第一个存在的文件，导致工程里只要有一个只含少量
  // 词条的 Locales/xx.po，整个编辑器的界面文案就会退化成原始 key。
  const candidates = [
    path.join(getBundledAppRoot(state), 'Localizations', `${language}.po`),
    path.join(path.resolve(__dirname, '..', '..'), 'Localizations', `${language}.po`),
    path.join(process.cwd(), 'Localizations', `${language}.po`),
  ]
  const projectPo = state.currentProject && path.join(state.currentProject.projectPath, 'Locales', `${language}.po`)
  if (projectPo) candidates.push(projectPo)

  const merged = new Map()
  const sources = new Map()
  for (const poPath of candidates) {
    if (!require('node:fs').existsSync(poPath)) continue
    try {
      const entries = parsePoText(await fs.readFile(poPath, 'utf8'))
      for (const entry of entries) {
        if (!entry.msgid || !entry.msgstr) continue
        const key = entry.msgid.toLowerCase()
        merged.set(key, entry.msgstr)
        const source = poPath === projectPo && entry.comments.find(comment => comment.startsWith(translationSourcePrefix))
        if (source) {
          try {
            const original = JSON.parse(source.slice(translationSourcePrefix.length))
            if (typeof original === 'string') sources.set(key, original)
          } catch { /* Ignore comments that were edited outside the application. */ }
        }
      }
    } catch (error) {
      console.warn('[backend] failed to read locale file:', poPath, error)
    }
  }
  return { language, translations: Object.fromEntries(merged), sources: Object.fromEntries(sources) }
}

async function getAvailableLanguages(state) {
  const roots = [
    path.join(getBundledAppRoot(state), 'Localizations'),
    path.join(path.resolve(__dirname, '..', '..'), 'Localizations'),
    path.join(process.cwd(), 'Localizations'),
  ]
  if (state.currentProject) roots.unshift(path.join(state.currentProject.projectPath, 'Locales'))
  const languageCodes = new Set()
  for (const root of roots) {
    try {
      const files = await fs.readdir(root)
      files.filter(file => file.toLowerCase().endsWith('.po')).forEach(file => languageCodes.add(path.basename(file, '.po')))
    } catch {}
  }

  const currentLanguage = getCurrentLanguage(state)
  const languages = []
  for (const code of Array.from(languageCodes).sort((left, right) => left.localeCompare(right))) {
    const { translations } = await getPoTranslations(state, code)
    const displayName = translations['common.languagedisplayname'] || code
    languages.push({
      code,
      displayName,
      nativeName: displayName,
      isCurrent: code.toLowerCase() === currentLanguage.toLowerCase(),
    })
  }
  return languages
}

async function savePoTranslations(state, language, translations, sources) {
  const safeLanguage = assertValidFileName(language, '语言代码')
  const targetRoot = state.currentProject ? path.join(state.currentProject.projectPath, 'Locales') : path.join(process.cwd(), 'Localizations')
  const poPath = path.join(targetRoot, `${safeLanguage}.po`)
  await fs.mkdir(targetRoot, { recursive: true })
  let entries = []
  if (await exists(poPath)) entries = parsePoText(await fs.readFile(poPath, 'utf8'))
  const byId = new Map(entries.map(entry => [entry.msgid, entry]))
  for (const [msgid, msgstr] of Object.entries(translations || {})) {
    const existing = byId.get(msgid) || { msgid, msgstr: '', comments: [] }
    existing.msgstr = String(msgstr ?? '')
    if (sources && Object.hasOwn(sources, msgid) && typeof sources[msgid] === 'string') {
      existing.comments = existing.comments.filter(comment => !comment.startsWith(translationSourcePrefix))
      existing.comments.push(`${translationSourcePrefix}${JSON.stringify(sources[msgid])}`)
    }
    byId.set(msgid, existing)
  }
  await writeFileAtomic(poPath, writePoText(Array.from(byId.values())))
  return { language, path: poPath, count: byId.size }
}

// P2：文件浏览器每次打开都起一次 PowerShell 枚举驱动器（数百毫秒）。
// 驱动器列表变化很慢，缓存 60 秒足够，且并发请求共享同一个 promise。
let drivesCache = null
let drivesCacheAt = 0
let drivesInFlight = null
const DRIVES_CACHE_MS = 60_000

async function getDrives() {
  if (drivesCache && Date.now() - drivesCacheAt < DRIVES_CACHE_MS) return drivesCache
  if (drivesInFlight) return drivesInFlight
  drivesInFlight = loadDrives().then((drives) => {
    drivesCache = drives
    drivesCacheAt = Date.now()
    return drives
  }).finally(() => { drivesInFlight = null })
  return drivesInFlight
}

async function loadDrives() {
  if (process.platform !== 'win32') return [{ letter: '/', name: 'Root', totalSpace: 0, freeSpace: 0, fileSystem: '' }]
  try {
    const command = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new(); Get-CimInstance Win32_LogicalDisk | Where-Object { $_.Size -ne $null } | Select-Object DeviceID,VolumeName,FileSystem,Size,FreeSpace | ConvertTo-Json -Compress'
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true })
    const parsed = JSON.parse(stdout.trim() || '[]')
    return (Array.isArray(parsed) ? parsed : [parsed]).map(drive => ({
      letter: String(drive.DeviceID || ''),
      name: String(drive.VolumeName || drive.DeviceID || ''),
      totalSpace: Number(drive.Size || 0),
      freeSpace: Number(drive.FreeSpace || 0),
      fileSystem: String(drive.FileSystem || ''),
    })).filter(drive => drive.letter)
  } catch {}

  const drives = []
  for (let code = 65; code <= 90; code++) {
    const letter = `${String.fromCharCode(code)}:`
    try {
      const root = `${letter}\\`
      await fs.access(root)
      const stats = await fs.statfs(root, { bigint: true })
      drives.push({
        letter,
        name: letter,
        totalSpace: Number(stats.bsize * stats.blocks),
        freeSpace: Number(stats.bsize * stats.bavail),
        fileSystem: '',
      })
    } catch {}
  }
  return drives
}

async function getEntries(request) {
  const targetPath = assertSafePath(getParam(request, 'path'))
  const stat = await fs.stat(targetPath)
  if (!stat.isDirectory()) return apiError(`路径不是目录: ${targetPath}`, 400)
  const names = await fs.readdir(targetPath)
  const entries = []
  for (const name of names) {
    const entryPath = path.join(targetPath, name)
    try {
      const entryStat = await fs.stat(entryPath)
      entries.push({ name, path: entryPath, isDirectory: entryStat.isDirectory(), size: entryStat.isDirectory() ? 0 : entryStat.size, lastModified: entryStat.mtime.toISOString(), extension: entryStat.isDirectory() ? '' : path.extname(name).toLowerCase() })
    } catch {}
  }
  entries.sort((left, right) => left.isDirectory !== right.isDirectory ? (left.isDirectory ? -1 : 1) : left.name.localeCompare(right.name))
  return ok(apiSuccess({ currentPath: targetPath, parentPath: path.dirname(targetPath), entries }))
}

async function createFolder(request) {
  const parentPath = assertSafePath(request?.data?.parentPath)
  const folderName = String(request?.data?.folderName || '').trim()
  if (!folderName) return apiError('文件夹名称不能为空', 400)
  if (/[\\/:*?"<>|]/.test(folderName) || folderName.includes('..')) return apiError('文件夹名称包含非法字符', 400)
  const targetPath = path.join(parentPath, folderName)
  await fs.mkdir(targetPath)
  return ok(apiSuccess({ path: targetPath }))
}

async function createTextFile(request) {
  const parentPath = assertSafePath(request?.data?.parentPath)
  const fileName = String(request?.data?.fileName || '').trim()
  if (!fileName) return apiError('文件名不能为空', 400)
  if (/[\\/:*?"<>|]/.test(fileName) || fileName.includes('..')) return apiError('文件名包含非法字符', 400)
  const targetPath = path.join(parentPath, fileName)
  if (/\.lor$/i.test(fileName)) return apiError('请使用新建场景脚本，在 Scripts/Main 中创建场景', 400)
  let content = ''
  if (/\.resona$/i.test(fileName)) {
    const folder = path.basename(parentPath).toLowerCase()
    const config = folder === 'characters' ? { characters: [] } : folder === 'emoji' ? { expressions: [] } : {}
    content = JSON.stringify(config, null, 2) + '\n'
  }
  try {
    await fs.writeFile(targetPath, content, { flag: 'wx' })
  } catch (error) {
    if (error.code === 'EEXIST') return apiError('文件已存在', 409)
    throw error
  }
  return ok(apiSuccess({ path: targetPath }))
}

function getSpecialFolders() {
  const home = os.homedir()
  return [
    { id: 'desktop', name: '桌面', path: path.join(home, 'Desktop') },
    { id: 'documents', name: '文档', path: path.join(home, 'Documents') },
    { id: 'pictures', name: '图片', path: path.join(home, 'Pictures') },
    { id: 'userProfile', name: '用户主目录', path: home },
  ]
}

async function readText(request) {
  const targetPath = assertSafePath(getParam(request, 'path'))
  if (!(await exists(targetPath))) return apiError('文件不存在', 404)
  const extension = path.extname(targetPath).toLowerCase()
  if (!textExtensions.has(extension)) return apiError('不支持的文本文件格式', 400)
  const stat = await fs.stat(targetPath)
  if (stat.size > 1024 * 1024) return apiError('文件过大，无法读取', 400)
  const content = await fs.readFile(targetPath, 'utf8')
  return ok(apiSuccess({ path: targetPath, name: path.basename(targetPath), content }))
}

// ---------------------------------------------------------------------------
// 剧本脚本（VNS）
//
// 「脚本」是独立资产：只存在于项目内 Assets/Scripts 下的 .vns 文件。
// 这里刻意不碰 sceneGraphs —— 脚本编辑器不会读写任何蓝图，反之亦然。
// ---------------------------------------------------------------------------
const scriptExtension = '.vns'
const scriptDirectorySegments = ['Assets', 'Scripts']
const maxScriptBytes = 1024 * 1024

function scriptRootForProject(projectPath) {
  return path.join(String(projectPath || ''), ...scriptDirectorySegments)
}

/** 把「Assets/Scripts/x.vns」或「x.vns」解析成受限于 Assets/Scripts 的绝对路径 */
function resolveScriptPathForProject(projectPath, rawPath) {
  if (!projectPath) throw new Error('当前没有打开的项目')
  const root = scriptRootForProject(projectPath)
  const raw = String(rawPath || '').trim()
  if (!raw) throw new Error('脚本路径不能为空')
  if (raw.includes('\x00')) throw new Error('路径包含空字节')
  const normalized = raw.replace(/\\/g, '/')
  // POSIX 上 path.isAbsolute('C:/x') 为 false；显式拒绝盘符路径，避免跨平台工程
  // 在 Linux/macOS 被当成工程内相对路径。
  if (path.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized)) {
    throw new Error('脚本路径必须位于 Assets/Scripts 内')
  }
  const prefix = 'Assets/Scripts/'
  const relative = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized
  if (!relative || relative.split('/').some((segment) => segment === '..' || segment === '.')) {
    throw new Error('脚本路径必须位于 Assets/Scripts 内')
  }
  const absolute = path.resolve(root, relative)
  if (!isPathInsideDirectory(absolute, root)) throw new Error('脚本路径必须位于 Assets/Scripts 内')
  if (path.extname(absolute).toLowerCase() !== scriptExtension) {
    throw new Error(`剧本脚本只支持 ${scriptExtension} 文件`)
  }
  return { absolute, relative: `${prefix}${relative}`, name: path.basename(absolute) }
}

async function listScripts(state) {
  const projectPath = state.currentProject?.projectPath
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const root = scriptRootForProject(projectPath)
  let entries = []
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch {
    return ok(apiSuccess({ root: 'Assets/Scripts', scripts: [] }))
  }
  const scripts = []
  for (const entry of entries) {
    if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== scriptExtension) continue
    const stat = await fs.stat(path.join(root, entry.name)).catch(() => null)
    if (!stat) continue
    scripts.push({
      name: entry.name,
      path: `Assets/Scripts/${entry.name}`,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
    })
  }
  scripts.sort((left, right) => left.name.localeCompare(right.name))
  return ok(apiSuccess({ root: 'Assets/Scripts', scripts }))
}

async function readScript(request, state) {
  const resolved = resolveScriptPathForProject(state.currentProject?.projectPath, getParam(request, 'path'))
  if (!(await exists(resolved.absolute))) return apiError('脚本不存在', 404)
  const stat = await fs.stat(resolved.absolute)
  if (stat.size > maxScriptBytes) return apiError('脚本过大，无法读取', 400)
  return ok(apiSuccess({ ...resolved, content: await fs.readFile(resolved.absolute, 'utf8') }))
}

async function saveScript(request, state) {
  const body = request?.data || {}
  const resolved = resolveScriptPathForProject(state.currentProject?.projectPath, body.path)
  const content = String(body.content ?? '')
  if (content.length > maxScriptBytes) return apiError('脚本过大，无法保存', 400)
  if (content.includes('\x00')) return apiError('脚本包含空字节', 400)
  await fs.mkdir(path.dirname(resolved.absolute), { recursive: true })
  // DATA-10：剧本写入同样原子化，避免进程中断时留下截断的 .vns
  await writeFileAtomic(resolved.absolute, content)
  const stat = await fs.stat(resolved.absolute)
  return ok(apiSuccess({ ...resolved, size: stat.size, updatedAt: stat.mtime.toISOString() }))
}

async function createScript(request, state) {
  const projectPath = state.currentProject?.projectPath
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const rawName = assertValidFileName(request?.data?.name || '', '脚本名')
  const fileName = rawName.toLowerCase().endsWith(scriptExtension) ? rawName : `${rawName}${scriptExtension}`
  const resolved = resolveScriptPathForProject(projectPath, fileName)
  await fs.mkdir(path.dirname(resolved.absolute), { recursive: true })
  const content = String(request?.data?.content ?? '')
  if (content.length > maxScriptBytes) return apiError('脚本过大，无法保存', 400)
  try {
    await fs.writeFile(resolved.absolute, content, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (error?.code === 'EEXIST') return apiError('同名脚本已存在', 409)
    throw error
  }
  return ok(apiSuccess({ ...resolved }))
}

async function deleteScript(request, state) {
  const resolved = resolveScriptPathForProject(state.currentProject?.projectPath, getParam(request, 'path'))
  if (!(await exists(resolved.absolute))) return apiError('脚本不存在', 404)
  await fs.unlink(resolved.absolute)
  return ok(apiSuccess({ ...resolved }))
}

async function scanResources(projectRoot) {
  const result = { sprites: [], backgrounds: [], bgm: [], voice: [], sfx: [] }
  if (!projectRoot) return result
  const fsp = require('node:fs/promises')
  try { await fsp.access(projectRoot) } catch { return result }
  for (const [category, parts] of Object.entries(assetCategories)) {
    const root = path.join(projectRoot, ...parts)
    try { await fsp.access(root) } catch { continue }
    const stack = [root]
    while (stack.length > 0) {
      const current = stack.pop()
      try {
        for (const entry of await fsp.readdir(current, { withFileTypes: true })) {
          const fullPath = path.join(current, entry.name)
          if (entry.isDirectory()) stack.push(fullPath)
          else if (mediaExtensions.has(path.extname(entry.name).toLowerCase())) result[category].push(path.relative(projectRoot, fullPath).replace(/\\/g, '/'))
        }
      } catch { /* 跳过无权限或已删除的目录 */ }
    }
  }
  return result
}

function resolveProjectResourcePath(state, resourcePath) {
  if (!state.currentProject?.projectPath) return null
  const projectRoot = path.resolve(state.currentProject.projectPath)
  const fullPath = path.resolve(projectRoot, resourcePath.replace(/[\\/]+/g, path.sep))
  if (fullPath !== projectRoot && !isPathInsideDirectory(fullPath, projectRoot)) return null
  return fullPath
}

async function getConfigFile(state, folder, fallback) {
  if (!state.currentProject) return apiError('当前没有打开的项目', 400)
  const configPath = path.join(state.currentProject.projectPath, 'Assets', folder, 'Manifest.resona')
  if (!(await exists(configPath))) return ok(apiSuccess(fallback))
  return ok(apiSuccess(JSON.parse(await fs.readFile(configPath, 'utf8'))))
}

function normalizeMcpCharacterName(value) {
  return String(value || '').trim().toLocaleLowerCase('zh-CN')
}

function matchMcpCharacter(characters, query) {
  const normalizedQuery = normalizeMcpCharacterName(query)
  if (!normalizedQuery) return null
  const exact = characters.find(character => [character.id, character.displayId, character.name]
    .some(value => normalizeMcpCharacterName(value) === normalizedQuery))
  if (exact) return exact
  const partialMatches = characters.filter(character => [character.id, character.displayId, character.name, character.note]
    .some(value => normalizeMcpCharacterName(value).includes(normalizedQuery) || normalizedQuery.includes(normalizeMcpCharacterName(value))))
  return partialMatches.length === 1 ? partialMatches[0] : null
}

async function getMcpCharacters(state, query = '') {
  if (!state.currentProject) return { characters: [], match: null }
  const config = await getConfigFile(state, 'Characters', { characters: [] })
  if (!config.data?.success) throw new Error(config.data?.error || '无法读取角色配置')
  const configured = Array.isArray(config.data.data?.characters) ? config.data.data.characters : []
  const configuredById = new Map(configured.map(character => [String(character.id || ''), character]))
  const charactersRoot = path.join(state.currentProject.projectPath, 'Assets', 'Characters')
  const entries = await exists(charactersRoot) ? await fs.readdir(charactersRoot, { withFileTypes: true }) : []
  const characters = entries
    .filter(entry => entry.isDirectory())
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
    .map(entry => {
      const configEntry = configuredById.get(entry.name) || {}
      return {
        id: entry.name,
        name: entry.name,
        displayId: String(configEntry.displayId || entry.name),
        affiliation: String(configEntry.affiliation || ''),
        note: String(configEntry.note || ''),
        avatar: String(configEntry.avatar || ''),
        sprites: Array.isArray(configEntry.sprites) ? configEntry.sprites : [],
      }
    })
  return { characters, match: matchMcpCharacter(characters, query) }
}

async function saveConfigFile(state, folder, data) {
  if (!state.currentProject) return apiError('当前没有打开的项目', 400)
  const configRoot = path.join(state.currentProject.projectPath, 'Assets', folder)
  await fs.mkdir(configRoot, { recursive: true })
  // DATA-10：Manifest.resona 是编辑器与播放器共用的配置，直接 writeFile 覆盖
  // 在写一半崩溃/断电时会留下无法解析的 JSON；临时文件 + rename 保证原子性。
  await writeFileAtomic(path.join(configRoot, 'Manifest.resona'), JSON.stringify(data, null, 2))
  return ok(apiSuccess(data))
}

// —— VNScript（真 C# 脚本）——
// 宿主进程按需拉起；没装 .NET 或没编译 bundle 时返回结构化错误码，
// 让面板能显示「怎么修」，而不是让编辑器整体报错。
function getVnScriptService(state) {
  if (!state.vnScriptService) {
    state.vnScriptService = new VnScriptService({
      appPath: state.appPath,
      logger: (level, message) => {
        if (level === 'error') console.error(message)
        else console.warn(message)
      },
    })
  }
  return state.vnScriptService
}

function vnScriptProjectPath(state) {
  return state.currentProject?.projectPath || ''
}

function vnScriptFailure(error) {
  if (error instanceof VnScriptError) {
    return { status: error.status, data: { success: false, error: error.message, code: error.code } }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { status: 500, data: { success: false, error: message, code: 'VNSCRIPT_ERROR' } }
}

async function vnScriptList(request, state) {
  const projectPath = vnScriptProjectPath(state, request)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  try {
    return ok(apiSuccess(await getVnScriptService(state).list(projectPath)))
  } catch (error) {
    const failure = vnScriptFailure(error)
    return ok(failure.data, failure.status)
  }
}

async function vnScriptSchema(request, state) {
  const projectPath = vnScriptProjectPath(state, request)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const script = String(getParam(request, 'script') || request?.data?.script || '')
  if (!script) return apiError('缺少 script 参数', 400)
  try {
    return ok(apiSuccess(await getVnScriptService(state).schema(projectPath, script)))
  } catch (error) {
    const failure = vnScriptFailure(error)
    return ok(failure.data, failure.status)
  }
}

async function vnScriptSetValues(request, state) {
  const projectPath = vnScriptProjectPath(state, request)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const body = request?.data || {}
  const script = String(body.script || getParam(request, 'script') || '')
  if (!script) return apiError('缺少 script 参数', 400)
  try {
    return ok(apiSuccess(await getVnScriptService(state).setValues(projectPath, script, body.values)))
  } catch (error) {
    const failure = vnScriptFailure(error)
    return ok(failure.data, failure.status)
  }
}

async function vnScriptReload(request, state) {
  const projectPath = vnScriptProjectPath(state, request)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  try {
    return ok(apiSuccess(await getVnScriptService(state).reload(projectPath)))
  } catch (error) {
    const failure = vnScriptFailure(error)
    return ok(failure.data, failure.status)
  }
}

async function vnScriptCompile(request, state) {
  const projectPath = vnScriptProjectPath(state, request)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  try {
    return ok(apiSuccess(await getVnScriptService(state).compile(projectPath)))
  } catch (error) {
    const failure = vnScriptFailure(error)
    return ok(failure.data, failure.status)
  }
}

async function vnScriptFormat(request, state) {
  const projectPath = vnScriptProjectPath(state)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  try {
    return ok(apiSuccess(await getVnScriptService(state).format(projectPath, request?.data?.content)))
  } catch (error) {
    const failure = vnScriptFailure(error)
    return ok(failure.data, failure.status)
  }
}

async function vnScriptReadContent(request, state) {
  const projectPath = vnScriptProjectPath(state, request)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const script = String(getParam(request, 'script') || request?.data?.script || '')
  if (!script) return apiError('缺少 script 参数', 400)
  try {
    return ok(apiSuccess(await getVnScriptService(state).readScript(projectPath, script)))
  } catch (error) {
    const failure = vnScriptFailure(error)
    return ok(failure.data, failure.status)
  }
}

async function vnScriptWriteContent(request, state) {
  const projectPath = vnScriptProjectPath(state, request)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const body = request?.data || {}
  const script = String(body.script || getParam(request, 'script') || '')
  if (!script) return apiError('缺少 script 参数', 400)
  try {
    return ok(apiSuccess(await getVnScriptService(state).writeScript(projectPath, script, body.content)))
  } catch (error) {
    const failure = vnScriptFailure(error)
    return ok(failure.data, failure.status)
  }
}

async function vnScriptCreateScript(request, state) {
  const projectPath = vnScriptProjectPath(state, request)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  const body = request?.data || {}
  const name = String(body.name || '')
  if (!name.trim()) return apiError('缺少 name 参数', 400)
  try {
    return ok(apiSuccess(await getVnScriptService(state).createScript(projectPath, name, body.content)))
  } catch (error) {
    const failure = vnScriptFailure(error)
    return ok(failure.data, failure.status)
  }
}

async function vnScriptStatus(request, state) {
  const projectPath = vnScriptProjectPath(state, request)
  if (!projectPath) return apiErrorCode('PROJECT_NOT_OPEN', '当前没有打开的项目', 400)
  return ok(apiSuccess(getVnScriptService(state).status()))
}

async function handleBackendRequest(request, app, state = getBackendState()) {
  await ensureBackendState(state, app)
  const method = String(request?.method || 'GET').toUpperCase()
  const route = normalizeRoute(request?.url)

  try {
    if (method === 'GET' && route === '/system/health') return ok({ success: true, status: 'ok' })
    if (method === 'POST' && route === '/system/quit') {
      try { await state.vnScriptService?.dispose() } catch { /* 退出时不阻塞 */ }
      app.quit()
      return ok({ success: true })
    }
    if (method === 'GET' && route === '/mcp/status') return ok(apiSuccess(getMcpStatus(state)))
    if (method === 'POST' && route === '/mcp/curl-test') {
      const result = await runMcpCurlTest(state)
      appendMcpLog(state, result.failed ? 'error' : 'success', `cURL tools/list ${result.failed ? 'failed' : 'completed'}`)
      return ok(apiSuccess(result))
    }
    if (method === 'GET' && route === '/mcp/characters') return ok(apiSuccess(await getMcpCharacters(state, getParam(request, 'query'))))

    if (method === 'POST' && route === '/project/new') return await newProject(request, state)
    if (method === 'POST' && route === '/project/import') return await importProject(request, state)
    if (method === 'GET' && route === '/project/currentProject') return await getCurrentProject(state)
    if (method === 'GET' && route === '/project/recentProjects') return ok(apiSuccess(getRecentProjects(state)))
    if (method === 'GET' && route === '/project/scenes') return await getProjectScenes(request, state)
    if (method === 'POST' && route === '/project/scenes') {
      return await queueCurrentProjectSceneWrite(state, () => createScene(request, state))
    }
    if (method === 'PUT' && route.startsWith('/project/scenes/') && route.endsWith('/rename')) {
      return await queueCurrentProjectSceneWrite(state, () => renameScene(route, request, state))
    }
    if (method === 'GET' && route.startsWith('/project/scenes/') && route.endsWith('/references')) {
      return await queueCurrentProjectSceneWrite(state, () => renameScene(route, request, state, true))
    }
    if (method === 'DELETE' && route.startsWith('/project/scenes/')) {
      return await queueCurrentProjectSceneWrite(state, () => deleteScene(route, state))
    }
    if (method === 'GET' && route === '/project/scene') return await getSceneContent(request)
    if (method === 'GET' && route === '/project/folder-tree') return ok(apiSuccess(await buildFolderTree(assertSafePath(getParam(request, 'projectPath')))))
    if (method === 'GET' && route === '/project/file-content') return await getProjectFileContent(request)
    if (method === 'GET' && route === '/project/theme') return await getProjectTheme(request, state)
    if (method === 'PUT' && route === '/project/theme') return await saveProjectTheme(request, state)
    if (method === 'GET' && route === '/project/theme/resource') return await getProjectThemeResource(request, state)
    if ((method === 'GET' || method === 'PUT') && route === '/project/player-interface') {
      return await handlePlayerInterface(method, request, state)
    }
    if (method === 'POST' && route === '/project/assets/import') return await importProjectAsset(request, state)
    if (method === 'POST' && route === '/project/voices/generate') return await generateProjectVoice(request, state)
    if (method === 'DELETE' && route === '/project/assets') return await deleteProjectAsset(request, state)
    if (method === 'PUT' && route === '/project/assets/rename') return await renameProjectAsset(request, state)
    if (method === 'PUT' && route === '/project/settings') return await queueCurrentProjectSceneWrite(state, () => updateProjectSettings(request, state))
    if (method === 'GET' && route === '/project/characters/config') return await getConfigFile(state, 'Characters', { characters: [] })
    if (method === 'PUT' && route === '/project/characters/config') return await saveConfigFile(state, 'Characters', request.data || { characters: [] })
    if (method === 'GET' && route === '/project/expressions/config') return await getConfigFile(state, 'Emoji', { expressions: [] })
    if (method === 'PUT' && route === '/project/expressions/config') return await saveConfigFile(state, 'Emoji', request.data || { expressions: [] })

    if (method === 'GET' && route === '/scenegraphs/list') return ok(apiSuccess(Array.from(state.sceneGraphs.keys())))
    if ((method === 'GET' || method === 'PUT') && /^\/scenegraphs\/[^/]+\/vns$/.test(route)) {
      const sceneId = normalizeSceneId(decodeURIComponent(route.split('/')[2]))
      return method === 'GET' ? await readSceneVns(sceneId, state) : await saveSceneVns(sceneId, request, state)
    }
    if (method === 'POST' && /^\/scenegraphs\/[^/]+\/copy$/.test(route)) {
      return await copySceneGraph(normalizeSceneId(decodeURIComponent(route.split('/')[2])), request, state)
    }
    if (method === 'GET' && route.startsWith('/scenegraphs/')) return await getSceneGraph(decodeURIComponent(route.split('/')[2]), state)
    if (method === 'PUT' && /^\/scenegraphs\/[^/]+\/vns-export$/.test(route)) {
      if (!state.currentProject) return apiError('当前没有打开的项目', 400)
      const { graph, scriptPath } = request.data || {}
      if (!Array.isArray(graph?.nodes) || !graph.nodes.length || !Array.isArray(graph.connections)) {
        return apiError('导出的场景缺少有效的节点或连线', 400)
      }
      const source = resolveScriptPathForProject(state.currentProject.projectPath, scriptPath)
      return await saveSceneGraph(decodeURIComponent(route.split('/')[2]), graph, state, { scriptPath: source.relative })
    }
    if (method === 'PUT' && route.startsWith('/scenegraphs/')) {
      // DATA-9：可选乐观锁。显式传 data.revision 时校验，缺失时保持旧的 last-write-wins
      const data = request?.data && typeof request.data === 'object' ? request.data : {}
      return await saveSceneGraph(decodeURIComponent(route.split('/')[2]), data, state, { expectedRevision: data.revision })
    }

    if (method === 'GET' && route === '/resources') return ok(await scanResources(state.currentProject?.projectPath || ''))
    if (method === 'GET' && route.startsWith('/resources/')) return ok([])

    if (method === 'GET' && route.startsWith('/json/export/')) return await exportJson(route, request, state)
    if (method === 'POST' && route.startsWith('/json/import/')) return await importJson(route, request, state)
    if (method === 'POST' && route.startsWith('/json/upload/')) return await uploadJson(route, request, state)
    if (method === 'POST' && route === '/json/validate') return validateJson(request)
    if (method === 'GET' && route === '/json/uuid-registry') return ok(apiSuccess(state.uuidRegistry || []))
    if (method === 'GET' && route.startsWith('/json/uuid-registry/detail/')) {
      const uuid = decodeURIComponent(route.split('/')[4] || '')
      const entry = (state.uuidRegistry || []).find(item => item.uuid === uuid)
      return entry ? ok(apiSuccess(entry)) : apiError(`UUID ${uuid} 不存在`, 404)
    }
    if (method === 'GET' && route.startsWith('/json/uuid-registry/')) {
      const entityType = decodeURIComponent(route.split('/')[3] || '')
      return ok(apiSuccess((state.uuidRegistry || []).filter(item => String(item.entityType).toLowerCase() === entityType.toLowerCase())))
    }
    if (method === 'GET' && route.startsWith('/json/snapshot/')) {
      const sceneId = decodeURIComponent(route.split('/')[3] || '')
      const graph = state.sceneGraphs.get(sceneId)
      if (!graph) return apiError(`场景 ${sceneId} 没有 JSON 快照`, 404)
      return ok(apiSuccess({ sceneId, jsonContent: exportBlueprintJson(sceneId, graph) }))
    }

    if (method === 'GET' && route === '/FileBrowser/drives') return ok(apiSuccess(await getDrives()))
    if (method === 'GET' && route === '/FileBrowser/entries') return await getEntries(request)
    if (method === 'POST' && route === '/FileBrowser/create-folder') return await createFolder(request)
    if (method === 'POST' && route === '/FileBrowser/create-text-file') return await createTextFile(request)
    if (method === 'GET' && route === '/FileBrowser/special-folders') return ok(apiSuccess(getSpecialFolders()))
    if (method === 'GET' && route === '/FileBrowser/read-text') return await readText(request)

    // 剧本脚本（VNS）：独立资产，与场景图/蓝图完全分离
    if (method === 'GET' && route === '/scripts') return await listScripts(state)
    if (method === 'GET' && route === '/scripts/content') return await readScript(request, state)
    if (method === 'PUT' && route === '/scripts/content') return await saveScript(request, state)
    if (method === 'POST' && route === '/scripts') return await createScript(request, state)
    if (method === 'DELETE' && route === '/scripts') return await deleteScript(request, state)

    // VNScript（真 C# 脚本）：宿主进程 + 检查器
    if (method === 'GET' && route === '/vnscript/scripts') return await vnScriptList(request, state)
    if (method === 'GET' && route === '/vnscript/schema') return await vnScriptSchema(request, state)
    if (method === 'PUT' && route === '/vnscript/values') return await vnScriptSetValues(request, state)
    if (method === 'POST' && route === '/vnscript/reload') return await vnScriptReload(request, state)
    if (method === 'POST' && route === '/vnscript/compile') return await vnScriptCompile(request, state)
    if (method === 'POST' && route === '/vnscript/format') return await vnScriptFormat(request, state)
    if (method === 'GET' && route === '/vnscript/status') return await vnScriptStatus(request, state)
    if (method === 'GET' && route === '/vnscript/content') return await vnScriptReadContent(request, state)
    if (method === 'PUT' && route === '/vnscript/content') return await vnScriptWriteContent(request, state)
    if (method === 'POST' && route === '/vnscript/scripts') return await vnScriptCreateScript(request, state)

    if (method === 'GET' && route === '/settings') return ok(apiSuccess({ settings: state.settings, isRemoteSession: false }))
    if (method === 'PUT' && route === '/settings') {
      const rawSettings = request?.data?.settings || request?.data || {}
      const safeSettings = Object.fromEntries(
        Object.entries(rawSettings).filter(([key]) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype')
      )
      const wasMcpEnabled = state.settings.McpEnabled
      const settings = normalizeSettings({ ...state.settings, ...safeSettings })
      state.settings = settings
      if (wasMcpEnabled && !settings.McpEnabled) {
        // Loaded lazily because MCP tool registration also uses this backend.
        await require('./mcp.cjs').closeMcpSessions(state)
      }
      await saveEditorSettings(state)
      return ok(apiSuccess({ updatedCount: Object.keys(safeSettings).length, invalidKeys: [] }))
    }

    if (method === 'GET' && route === '/localization/languages') return ok(apiSuccess(await getAvailableLanguages(state)))
    if (method === 'POST' && route === '/localization/language') {
      state.settings.Language = request?.data?.language || defaultSettings.Language
      await saveEditorSettings(state)
      return ok(apiSuccess({ success: true, newLanguage: state.settings.Language }))
    }
    if (method === 'GET' && route === '/localization/translations') return ok(apiSuccess(await getPoTranslations(state, getParam(request, 'lang') || getCurrentLanguage(state))))
    if ((method === 'PUT' || method === 'POST') && route === '/localization/translations') {
      const language = request?.data?.language || getParam(request, 'lang') || getCurrentLanguage(state)
      return ok(apiSuccess(await savePoTranslations(state, language, request?.data?.translations || {}, request?.data?.sources)))
    }
    if (method === 'GET' && (route === '/currentLang' || route === '/localization/currentLang')) {
      const msgId = String(getParam(request, 'msgId') || '')
      const translations = await getPoTranslations(state, getCurrentLanguage(state))
      return ok(translations.translations[msgId.toLowerCase()] || msgId)
    }

    // 项目级 Editor/ 扩展（仅编辑器运行时；Player 不加载）
    if (method === 'GET' && route === '/editor-extensions') return ok(apiSuccess(state.editorExtensions.list()))
    if (method === 'POST' && route === '/editor-extensions/reload') return ok(apiSuccess(await state.editorExtensions.refresh()))
    if (method === 'POST' && route === '/editor-extensions/enable') {
      if (!state.currentProject) return apiError('当前没有打开的项目', 400)
      return ok(apiSuccess(await state.editorExtensions.enable(String(request?.data?.id || ''))))
    }
    if (method === 'POST' && route === '/editor-extensions/disable') {
      return ok(apiSuccess(await state.editorExtensions.disable(String(request?.data?.id || ''))))
    }
    if (method === 'POST' && route === '/editor-extensions/invoke') {
      if (!state.currentProject) return apiError('当前没有打开的项目', 400)
      const result = await state.editorExtensions.invoke(
        String(request?.data?.id || ''),
        String(request?.data?.command || ''),
        Array.isArray(request?.data?.args) ? request.data.args : [],
      )
      return ok(apiSuccess(result))
    }

    if (method === 'GET' && route === '/plugins') return await pluginRoute(state, (registry) => registry.list())
    if (method === 'GET' && route === '/plugins/audit') return ok(apiSuccess(getPluginRegistry(state).getAuditLog()))
    if (method === 'GET' && route === '/plugins/logs') return ok(apiSuccess(getPluginRegistry(state).getLogs(String(getParam(request, 'id') || ''))))
    if (method === 'POST' && route === '/plugins/scan') return await pluginRoute(state, (registry) => registry.scanSource(String(request?.data?.sourcePath || '')))
    if (method === 'POST' && route === '/plugins/install') return await pluginRoute(state, (registry) => registry.install(String(request?.data?.sourcePath || '')))
    if (method === 'POST' && route === '/plugins/uninstall') return await pluginRoute(state, (registry) => registry.uninstall(String(request?.data?.id || '')))
    if (method === 'POST' && route === '/plugins/enable') return await pluginRoute(state, (registry) => registry.enable(String(request?.data?.id || ''), { acceptPermissions: request?.data?.acceptPermissions === true }))
    if (method === 'POST' && route === '/plugins/disable') return await pluginRoute(state, (registry) => registry.disable(String(request?.data?.id || '')))
    if (method === 'POST' && route === '/plugins/invoke') {
      return await pluginRoute(state, (registry) => registry.invoke(
        String(request?.data?.id || ''),
        request?.data?.command == null ? '' : String(request.data.command),
        Array.isArray(request?.data?.args) ? request.data.args : [],
      ))
    }

    return apiError(`Electron backend handler is not implemented for ${method} ${route}`, 501)
  } catch (error) {
    return apiError(error instanceof Error ? error.message : String(error), 500)
  }
}

module.exports = { handleBackendRequest, createBackendState, ensureBackendState, resolveProjectResourcePath, getContentType, resolveScriptPathForProject, getVnScriptService }
