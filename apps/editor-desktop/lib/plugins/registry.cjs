// 插件注册表 —— 生命周期编排：扫描 → 安装 → 启用 → 调用 → 停用/卸载。
//
// 与 Ren'Py 藏毒事件对立的设计原则：
//   - 没有隐式自动执行：安装后默认禁用，enable() 必须由用户显式触发；
//   - 没有免检通道：安装、启用、打包三个时点各做一次静态扫描，
//     启用前还校验入口文件哈希（防止「扫描后换文件」的 TOCTOU）；
//   - 权限最小化：清单权限词表之外的能力不存在于宿主侧（fail-closed），
//     JS/WASM 超时由 worker terminate 强制终止。
'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')

const { parsePluginManifest, ManifestError, normalizeEntry } = require('./manifest.cjs')
const { scanEntry } = require('./scanner.cjs')
const { JsPluginSandbox } = require('./jsRuntime.cjs')
const { WasmPluginSandbox, scanWasmBytes } = require('./wasmRuntime.cjs')
const { IlPluginInstance } = require('./ilRuntime.cjs')

const MAX_PLUGIN_FILES = 200
const MAX_PLUGIN_TOTAL_BYTES = 50 * 1024 * 1024
const MAX_AUDIT_ENTRIES = 200
const DEFAULT_INVOKE_TIMEOUT_MS = 5_000

class PluginRegistryError extends Error {
  constructor(message, code = 'EPLUGIN') {
    super(message)
    this.name = 'PluginRegistryError'
    this.code = code
  }
}

function createPluginRegistry({ baseDir, hostServices = {}, timeoutMs = DEFAULT_INVOKE_TIMEOUT_MS } = {}) {
  if (!baseDir) throw new PluginRegistryError('插件目录未配置', 'EBASEDIR')
  const statePath = path.join(baseDir, 'plugin-state.json')
  const state = { plugins: {} }
  const runtimeInstances = new Map() // id -> sandbox/instance
  const auditLog = []

  const audit = (level, pluginId, message) => {
    auditLog.push({ timestamp: new Date().toISOString(), level, pluginId: pluginId || null, message })
    if (auditLog.length > MAX_AUDIT_ENTRIES) auditLog.splice(0, auditLog.length - MAX_AUDIT_ENTRIES)
  }

  async function ensureBaseDir() {
    await fs.mkdir(baseDir, { recursive: true })
  }

  async function loadState() {
    try {
      const raw = JSON.parse(await fs.readFile(statePath, 'utf8'))
      if (raw && typeof raw === 'object' && raw.plugins && typeof raw.plugins === 'object') {
        state.plugins = raw.plugins
      }
    } catch {
      // 状态文件缺失或损坏 → 空状态（插件目录本身仍是事实来源）
    }
    return state
  }

  async function saveState() {
    await ensureBaseDir()
    const temporaryPath = `${statePath}.${process.pid}.tmp`
    await fs.writeFile(temporaryPath, JSON.stringify(state, null, 2), 'utf8')
    await fs.rename(temporaryPath, statePath)
  }

  function pluginDir(id) {
    if (String(id).includes('/') || String(id).includes('\\') || String(id).includes('..')) {
      throw new PluginRegistryError(`非法插件 id: ${id}`, 'EPLUGINID')
    }
    return path.join(baseDir, String(id))
  }

  // 读取待扫描/待安装目录中的清单与入口字节
  async function readCandidate(sourcePath) {
    const resolved = path.resolve(String(sourcePath || ''))
    let stats
    try {
      stats = await fs.lstat(resolved)
    } catch {
      throw new PluginRegistryError(`插件源目录不存在: ${resolved}`, 'ESOURCE')
    }
    if (!stats.isDirectory()) throw new PluginRegistryError(`插件源必须是目录: ${resolved}`, 'ESOURCE')

    let manifestRaw
    try {
      manifestRaw = await fs.readFile(path.join(resolved, 'plugin.json'))
    } catch {
      throw new PluginRegistryError(`目录中缺少 plugin.json: ${resolved}`, 'EMANIFEST')
    }
    const manifest = parsePluginManifest(manifestRaw)
    const entryPath = path.join(resolved, manifest.entry)
    let entryBytes
    try {
      const entryStat = await fs.lstat(entryPath)
      if (entryStat.isSymbolicLink()) throw new PluginRegistryError('入口文件不允许是符号链接', 'ESYMLINK')
      entryBytes = await fs.readFile(entryPath)
    } catch (error) {
      if (error instanceof PluginRegistryError) throw error
      throw new PluginRegistryError(`入口文件读取失败: ${entryPath}`, 'EENTRY')
    }
    const report = scanEntry(manifest.runtime, entryBytes, manifest.entry)
    return { manifest, manifestRaw, report, entryBytes, sourcePath: resolved, entryPath }
  }

  async function scanSource(sourcePath) {
    const { manifest, report } = await readCandidate(sourcePath)
    return { id: manifest.id, manifest, report }
  }

  // 递归拷贝插件目录（拒绝符号链接，限制文件数与总大小）
  async function copyPluginDirectory(sourcePath, targetPath) {
    let totalBytes = 0
    let fileCount = 0
    const visit = async (fromDir, toDir) => {
      await fs.mkdir(toDir, { recursive: true })
      const entries = await fs.readdir(fromDir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isSymbolicLink()) throw new PluginRegistryError('插件目录包含符号链接，拒绝安装', 'ESYMLINK')
        const from = path.join(fromDir, entry.name)
        const to = path.join(toDir, entry.name)
        if (++fileCount > MAX_PLUGIN_FILES) throw new PluginRegistryError(`插件文件数超过 ${MAX_PLUGIN_FILES}`, 'ETOOLARGE')
        if (entry.isDirectory()) {
          await visit(from, to)
        } else if (entry.isFile()) {
          const stat = await fs.lstat(from)
          totalBytes += stat.size
          if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) throw new PluginRegistryError(`插件总大小超过 ${MAX_PLUGIN_TOTAL_BYTES} 字节`, 'ETOOLARGE')
          await fs.copyFile(from, to)
        }
      }
    }
    await visit(sourcePath, targetPath)
    return { fileCount, totalBytes }
  }

  async function install(sourcePath) {
    await loadState()
    const { manifest, manifestRaw, report, entryBytes, sourcePath: resolved } = await readCandidate(sourcePath)
    if (report.verdict !== 'allow') {
      const critical = report.reasons.filter((item) => item.severity === 'critical')
      audit('error', manifest.id, `安装被拒绝: ${critical.map((item) => item.code).join(', ')}`)
      throw new PluginRegistryError(`安全扫描拒绝安装 ${manifest.id}: ${critical.map((item) => `${item.code} ${item.detail}`).join('；')}`, 'EREJECTED')
    }
    if (state.plugins[manifest.id]?.enabled) {
      throw new PluginRegistryError(`插件 ${manifest.id} 正在启用，请先停用再安装`, 'EENABLED')
    }
    await disableLocal(manifest.id)

    // PLG-6：升级/重装必须有权限差异可见——「停用→装新版→启用」不能成为
    // 静默提权通道。旧版本已确认过的权限保留，新增权限留待启用时再确认。
    const previousPermissions = Array.isArray(state.plugins[manifest.id]?.manifest?.permissions)
      ? state.plugins[manifest.id].manifest.permissions
      : []
    const previousGranted = Array.isArray(state.plugins[manifest.id]?.grantedPermissions)
      ? state.plugins[manifest.id].grantedPermissions
      : []
    const addedPermissions = manifest.permissions.filter((permission) => !previousPermissions.includes(permission))
    const removedPermissions = previousPermissions.filter((permission) => !manifest.permissions.includes(permission))
    const carriedGrants = previousGranted.filter((permission) => manifest.permissions.includes(permission))

    const target = pluginDir(manifest.id)
    await fs.rm(target, { recursive: true, force: true })
    const copied = await copyPluginDirectory(resolved, target)

    state.plugins[manifest.id] = {
      manifest,
      scanReport: report,
      entrySha256: crypto.createHash('sha256').update(entryBytes).digest('hex'),
      // PLG-6：清单也纳入哈希——防止安装后只改 plugin.json 事后提权
      manifestSha256: crypto.createHash('sha256').update(manifestRaw).digest('hex'),
      enabled: false,
      // 已获用户确认的权限。安装本身不授予能力，启用时才授权。
      grantedPermissions: carriedGrants,
      installedAt: new Date().toISOString(),
      installBytes: copied.totalBytes,
      lastError: null,
    }
    if (addedPermissions.length > 0) {
      audit('warn', manifest.id, `新版本新增权限，需在启用时再次确认: ${addedPermissions.join(', ')}`)
    }
    await saveState()
    audit('success', manifest.id, `安装成功（${copied.fileCount} 个文件，默认停用）`)
    return {
      ...summarize(manifest.id),
      permissionDiff: { added: addedPermissions, removed: removedPermissions },
    }
  }

  async function uninstall(id) {
    await loadState()
    if (!state.plugins[id]) throw new PluginRegistryError(`插件未安装: ${id}`, 'ENOTFOUND')
    await disableLocal(id)
    delete state.plugins[id]
    await saveState()
    await fs.rm(pluginDir(id), { recursive: true, force: true })
    audit('info', id, '已卸载')
    return true
  }

  // 权限门 + 宿主服务分派（JS 沙箱 hostcall 与未来 IL/WASM 扩展共用）
  function makeHostcallHandler(entry) {
    return async (name, args) => {
      const permission = HOSTCALL_PERMISSIONS[name]
      if (!permission) throw new PluginRegistryError(`未知宿主调用: ${name}`, 'EHOSTCALL')
      if (!entry.manifest.permissions.includes(permission)) {
        throw new PluginRegistryError(`插件未声明权限 ${permission}，宿主调用 ${name} 被拒绝`, 'EPERMISSION')
      }
      const service = hostServices[name]
      if (typeof service !== 'function') {
        throw new PluginRegistryError(`宿主服务 ${name} 在当前进程不可用`, 'ENOSERVICE')
      }
      // 首参固定为插件 id：宿主侧用它做存储命名空间隔离与审计
      return service(entry.id, ...args)
    }
  }

  async function enable(id, { acceptPermissions = false, force = false } = {}) {
    await loadState()
    const entry = state.plugins[id]
    if (!entry) throw new PluginRegistryError(`插件未安装: ${id}`, 'ENOTFOUND')
    if (entry.enabled && !force) return summarize(id)

    const dir = pluginDir(id)
    const manifestRaw = await fs.readFile(path.join(dir, 'plugin.json'))
    const manifest = parsePluginManifest(manifestRaw)
    if (manifest.id !== id) throw new PluginRegistryError(`清单 id 与安装目录不一致: ${manifest.id} ≠ ${id}`, 'EMISMATCH')

    // PLG-6：清单哈希必须与安装时一致——否则「安装后改 plugin.json 提权」可行
    if (entry.manifestSha256) {
      const manifestHash = crypto.createHash('sha256').update(manifestRaw).digest('hex')
      if (manifestHash !== entry.manifestSha256) {
        entry.enabled = false
        entry.lastError = '清单文件（plugin.json）与安装时的版本不一致（哈希不匹配），请重新安装'
        await saveState()
        audit('error', id, entry.lastError)
        throw new PluginRegistryError(`插件 ${id} 的清单在安装后被修改，拒绝启用`, 'EMANIFESTCHANGED')
      }
    }

    // TOCTOU 防护：入口文件哈希必须与安装时一致，否则拒绝启用并要求重装
    const entryBytes = await fs.readFile(path.join(dir, manifest.entry))
    const currentHash = crypto.createHash('sha256').update(entryBytes).digest('hex')
    if (currentHash !== entry.entrySha256) {
      entry.enabled = false
      entry.lastError = '入口文件与安装时扫描的版本不一致（哈希不匹配），请重新安装'
      await saveState()
      audit('error', id, entry.lastError)
      throw new PluginRegistryError(`插件 ${id} 的入口文件在安装后被修改，拒绝启用`, 'EHASHCHANGED')
    }

    // 启用前重扫（扫描器规则可能已升级）
    const report = scanEntry(manifest.runtime, entryBytes, manifest.entry)
    if (report.verdict !== 'allow') {
      entry.enabled = false
      entry.lastError = `重扫失败: ${report.reasons.filter((item) => item.severity === 'critical').map((item) => item.code).join(', ')}`
      await saveState()
      audit('error', id, entry.lastError)
      throw new PluginRegistryError(`插件 ${id} 未通过启用前重扫`, 'EREJECTED')
    }
    entry.manifest = manifest
    entry.scanReport = report

    // PLG-6：真正的权限授权点在「启用」，不在「安装」。
    //   - 全新安装：所有权限都待确认 → 首次启用必须显式同意；
    //   - 升级新增权限：旧权限沿用，新增项必须再次同意；
    //   - 拒绝 → 抛 EPERMISSIONREVIEW，并把待确认项写进 lastError 便于 UI 展示。
    const previouslyGranted = Array.isArray(entry.grantedPermissions) ? entry.grantedPermissions : []
    const pendingPermissions = manifest.permissions.filter((permission) => !previouslyGranted.includes(permission))
    if (pendingPermissions.length > 0 && !acceptPermissions) {
      entry.lastError = `需要确认权限: ${pendingPermissions.join(', ')}`
      await saveState()
      const error = new PluginRegistryError(
        `插件 ${id} 申请以下权限，需要用户确认后才能启用: ${pendingPermissions.join(', ')}`,
        'EPERMISSIONREVIEW'
      )
      error.pendingPermissions = pendingPermissions
      throw error
    }

    const logs = []
    const pushLog = (line) => {
      logs.push({ level: 'info', line: String(line), timestamp: new Date().toISOString(), pluginId: id })
    }
    let instance = null
    try {
      if (manifest.runtime === 'js') {
        instance = new JsPluginSandbox({ pluginId: id, source: entryBytes.toString('utf8'), fileName: manifest.entry, permissions: manifest.permissions })
        instance.onHostcall(makeHostcallHandler(entry))
        const activation = await instance.activate()
        entry.commands = activation.commands || []
      } else if (manifest.runtime === 'wasm') {
        const wasmScan = scanWasmBytes(entryBytes)
        if (wasmScan.reasons.some((item) => item.severity === 'critical')) {
          throw new PluginRegistryError('WASM 模块未通过结构审查', 'EREJECTED')
        }
        instance = new WasmPluginSandbox({ pluginId: id, bytes: entryBytes, permissions: manifest.permissions })
        const activation = await instance.activate()
        entry.commands = activation.exports || []
      } else {
        instance = new IlPluginInstance({ pluginId: id, bytes: entryBytes, permissions: manifest.permissions, log: pushLog })
        const activation = instance.activate()
        entry.commands = ['Main（程序集入口方法，可用 Type::Method 指定其它静态方法）']
        entry.ilSummary = activation.summary
      }
      runtimeInstances.set(id, instance)
      entry.enabled = true
      entry.lastError = null
      // 授权记录：只记本次用户确认过的清单权限
      entry.grantedPermissions = [...manifest.permissions]
      await saveState()
      audit('success', id, `已启用（runtime=${manifest.runtime}）`)
      return summarize(id)
    } catch (error) {
      // PLG-7：启用失败时实例可能已经创建了 worker/上下文——必须 terminate，
      // 否则每次失败的启用都孤立一个带活跃 vm 上下文的工作线程
      entry.enabled = false
      entry.lastError = error instanceof Error ? error.message : String(error)
      if (typeof instance?.terminate === 'function') {
        await instance.terminate().catch(() => {})
      }
      await saveState()
      audit('error', id, `启用失败: ${entry.lastError}`)
      if (error instanceof PluginRegistryError) throw error
      throw new PluginRegistryError(`插件 ${id} 启用失败: ${entry.lastError}`, 'EENABLE')
    }
  }

  async function disableLocal(id) {
    const instance = runtimeInstances.get(id)
    if (instance) {
      await instance.terminate().catch(() => {})
      runtimeInstances.delete(id)
    }
  }

  async function disable(id) {
    await loadState()
    const entry = state.plugins[id]
    if (!entry) throw new PluginRegistryError(`插件未安装: ${id}`, 'ENOTFOUND')
    await disableLocal(id)
    entry.enabled = false
    await saveState()
    audit('info', id, '已停用')
    return summarize(id)
  }

  /**
   * PLG-4：应用重启后把上次处于「启用」状态的插件重新挂载。
   *
   * 旧实现只在内存里保存运行时实例，进程一退出就全丢，用户下次打开编辑器时
   * 插件状态显示「已启用」但实际不工作。这里逐个 best-effort 重挂：
   * 单个插件失败（文件被改、被删、扫描不再通过、新增权限未确认）只记录错误，
   * 绝不连坐其它插件；授权记录仍沿用上次确认的结果，因此不会绕过权限确认。
   */
  async function rehydrate() {
    await loadState()
    const ids = Object.keys(state.plugins).filter((id) => state.plugins[id]?.enabled)
    if (ids.length === 0) return { restored: [], failed: [] }
    const restored = []
    const failed = []
    for (const id of ids) {
      try {
        // force：状态文件里已经是 enabled，但本进程没有运行时实例，
        // 需要真正走一遍挂载流程（而非在 enable 开头的早退分支返回）。
        await enable(id, { force: true })
        restored.push(id)
      } catch (error) {
        failed.push({ id, error: error instanceof Error ? error.message : String(error) })
      }
    }
    audit('info', null, `启动重挂插件：成功 ${restored.length} 个，失败 ${failed.length} 个`)
    return { restored, failed }
  }

  async function invoke(id, command, args, { timeoutMs = timeoutMsFlag() } = {}) {    await loadState()
    const entry = state.plugins[id]
    if (!entry) throw new PluginRegistryError(`插件未安装: ${id}`, 'ENOTFOUND')
    if (!entry.enabled) throw new PluginRegistryError(`插件未启用: ${id}`, 'EDISABLED')
    const instance = runtimeInstances.get(id)
    if (!instance) throw new PluginRegistryError(`插件运行时实例不存在（请重新启用）`, 'ENOINSTANCE')
    if (Array.isArray(args) && args.length > 32) throw new PluginRegistryError('参数个数超限（≤32）', 'EARGS')
    const started = Date.now()
    try {
      let outcome
      if (instance instanceof IlPluginInstance) {
        outcome = await instance.invoke(command || '', args || [], { timeoutMs })
      } else {
        if (!command) throw new PluginRegistryError('JS/WASM 插件调用必须提供 command（导出/注册的命令名）', 'ECOMMAND')
        outcome = await instance.invoke(String(command), Array.isArray(args) ? args : [], { timeoutMs })
      }
      audit('info', id, `调用 ${command || 'Main'} 成功（${Date.now() - started}ms）`)
      return { ok: true, result: outcome.result ?? null, logs: outcome.logs || [], elapsedMs: Date.now() - started }
    } catch (error) {
      // 沙箱线程超时被终止后必须标停，否则实例处于半死状态。
      // PLG-14：不用字符串匹配判定——沙箱实例被终止时自带 terminated 标记
      const terminated = instance.terminated === true
        || (error instanceof Error && error.code === 'EILBUDGET' && /截止时间/.test(error.message))
        || /截止时间|terminate/i.test(error instanceof Error ? error.message : String(error))
      if (terminated) {
        entry.enabled = false
        entry.lastError = `调用超时被终止: ${error.message}`
        runtimeInstances.delete(id)
        await saveState()
      }
      audit('error', id, `调用 ${command || 'Main'} 失败: ${error.message}`)
      throw new PluginRegistryError(`插件调用失败: ${error.message}`, 'EINVOKE')
    }
  }

  function timeoutMsFlag() {
    return DEFAULT_INVOKE_TIMEOUT_MS
  }

  function summarize(id) {
    const entry = state.plugins[id]
    const instance = runtimeInstances.get(id)
    return {
      id,
      ...entry.manifest,
      enabled: entry.enabled,
      installedAt: entry.installedAt,
      installBytes: entry.installBytes,
      lastError: entry.lastError,
      commands: entry.commands || [],
      scanReport: entry.scanReport,
      ilSummary: entry.ilSummary || null,
      active: Boolean(instance),
      grantedPermissions: Array.isArray(entry.grantedPermissions) ? entry.grantedPermissions : [],
      // UI 用它决定是否弹「确认权限」；空数组表示可直接启用
      pendingPermissions: (entry.manifest?.permissions || []).filter(
        (permission) => !(Array.isArray(entry.grantedPermissions) ? entry.grantedPermissions : []).includes(permission)
      ),
    }
  }

  async function list() {
    await loadState()
    return Object.keys(state.plugins).sort().map(summarize)
  }

  function getAuditLog() {
    return [...auditLog]
  }

  function getLogs(id) {
    const instance = runtimeInstances.get(id)
    return instance && instance.logs ? [...instance.logs] : []
  }

  return { scanSource, install, uninstall, enable, disable, invoke, list, getAuditLog, getLogs, rehydrate }
}

const HOSTCALL_PERMISSIONS = {
  'project.info': 'project:info',
  'scene.list': 'scene:read',
  'scene.get': 'scene:read',
  'scene.write': 'scene:write',
  'storage.get': 'storage',
  'storage.set': 'storage',
}

module.exports = { createPluginRegistry, PluginRegistryError, HOSTCALL_PERMISSIONS }
