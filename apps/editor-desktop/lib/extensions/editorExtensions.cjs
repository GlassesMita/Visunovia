// 项目级 Editor 扩展宿主。
//
// Unity 约定：项目根目录下的 Editor/ 只属于编辑器运行时。这里的实现刻意
// 不进入 Player：player-desktop 不会加载本模块，打包器也会把 Editor/ 排除。
//
// 支持两种形态：
//   Editor/hello.js                    单文件脚本（命令 id: local.hello.run）
//   Editor/hello/extension.json + 入口  带清单的目录扩展
//
// 脚本由 plugins/jsRuntime.cjs 的 worker + vm 沙箱执行，默认不启用；用户在
// 扩展管理器里显式启用后才激活。启用状态按项目持久化在用户数据目录。
'use strict'

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

const { JsPluginSandbox } = require('../plugins/jsRuntime.cjs')
const { scanJavaScript } = require('../plugins/scanner.cjs')

const MAX_EXTENSIONS = 200
const MAX_SOURCE_BYTES = 2 * 1024 * 1024
const MAX_STORAGE_BYTES = 256 * 1024
const ALLOWED_PERMISSIONS = new Set(['project:info', 'scene:read', 'storage'])
const ALLOWED_MENUS = new Set(['extensions', 'file', 'edit', 'view', 'help', 'tools'])
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/
const EXPORT_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]{0,80}$/
const STATE_FILE = 'editor-extensions.json'

function normalizeRelative(value) {
  return String(value || '').replace(/\\/g, '/').replace(/^\/+/, '')
}

function isInside(root, candidate) {
  const resolvedRoot = path.resolve(root)
  const resolved = path.resolve(candidate)
  return resolved === resolvedRoot || resolved.startsWith(`${resolvedRoot}${path.sep}`)
}

function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .toLowerCase()
    .slice(0, 64)
}

function projectKey(projectPath) {
  return crypto.createHash('sha256').update(path.resolve(projectPath)).digest('hex').slice(0, 20)
}

function normalizeCommand(raw, fallbackTitle) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id || '').trim()
  if (!ID_PATTERN.test(id)) return null
  const menu = String(raw.menu || 'extensions')
  return {
    id,
    title: String(raw.title || fallbackTitle || id).trim().slice(0, 120),
    menu: ALLOWED_MENUS.has(menu) ? menu : 'extensions',
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : 100,
  }
}

async function readManifest(dir) {
  const manifestPath = path.join(dir, 'extension.json')
  let text
  try {
    text = await fsp.readFile(manifestPath, 'utf8')
  } catch {
    return null
  }
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new Error(`extension.json 不是合法 JSON: ${error.message}`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('extension.json 必须是对象')
  return raw
}

function buildDescriptor({ root, kind, id, name, version, description, entryPath, manifest, issues }) {
  const commands = []
  if (Array.isArray(manifest?.commands)) {
    for (const item of manifest.commands) {
      const command = normalizeCommand(item, name)
      if (command) commands.push(command)
      else issues.push(`命令声明无效: ${JSON.stringify(item)}`)
    }
  }
  if (commands.length === 0) {
    commands.push({ id: `${id}.run`, title: name || id, menu: 'extensions', order: 100 })
  }
  return {
    id,
    name: String(name || id).slice(0, 120),
    version: String(version || '0.0.0').slice(0, 40),
    description: String(description || '').slice(0, 500),
    kind,
    entry: normalizeRelative(path.relative(root, entryPath)),
    sourcePath: entryPath,
    manifestPath: manifest ? path.join(path.dirname(entryPath), 'extension.json') : null,
    exportName: typeof manifest?.export === 'string' && EXPORT_PATTERN.test(manifest.export) ? manifest.export : '',
    permissions: Array.isArray(manifest?.permissions)
      ? manifest.permissions.map(String).filter((permission) => ALLOWED_PERMISSIONS.has(permission))
      : ['project:info', 'scene:read'],
    commands,
    issues,
  }
}

async function discoverEditorExtensions(projectPath) {
  const root = path.join(path.resolve(projectPath), 'Editor')
  const extensions = []
  let rootExists = true
  try {
    const stat = await fsp.stat(root)
    rootExists = stat.isDirectory()
  } catch {
    rootExists = false
  }
  if (!rootExists) return { root, exists: false, extensions }

  const entries = await fsp.readdir(root, { withFileTypes: true })
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (extensions.length >= MAX_EXTENSIONS) break
    if (entry.name.startsWith('.')) continue

    if (entry.isFile() && /\.(m?js)$/i.test(entry.name)) {
      const base = entry.name.replace(/\.(m?js)$/i, '')
      const id = `local.${slugify(base) || 'script'}`
      const issues = []
      const descriptor = buildDescriptor({
        root,
        kind: 'script',
        id,
        name: base,
        version: '0.0.0',
        description: '',
        entryPath: path.join(root, entry.name),
        manifest: null,
        issues,
      })
      descriptor.permissions = ['project:info', 'scene:read', 'storage']
      extensions.push(descriptor)
      continue
    }

    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    let manifest
    try {
      manifest = await readManifest(dir)
    } catch (error) {
      extensions.push({
        id: `local.${slugify(entry.name) || 'extension'}`,
        name: entry.name,
        version: '0.0.0',
        description: '',
        kind: 'package',
        entry: '',
        sourcePath: dir,
        manifestPath: path.join(dir, 'extension.json'),
        permissions: [],
        commands: [],
        issues: [error instanceof Error ? error.message : String(error)],
        invalid: true,
      })
      continue
    }
    if (!manifest) continue

    const issues = []
    const id = String(manifest.id || `local.${slugify(entry.name)}`).trim()
    if (!ID_PATTERN.test(id)) {
      issues.push('扩展 id 非法（仅允许字母、数字、点、下划线、连字符）')
    }
    const entryRelative = normalizeRelative(manifest.entry || 'index.js')
    const entryPath = path.resolve(dir, entryRelative)
    if (!isInside(dir, entryPath)) {
      issues.push('entry 必须位于扩展目录内')
    }
    let sourceExists = true
    try {
      const stat = await fsp.stat(entryPath)
      sourceExists = stat.isFile()
    } catch {
      sourceExists = false
    }
    if (!sourceExists) issues.push(`入口文件不存在: ${entryRelative}`)

    extensions.push({
      ...buildDescriptor({
        root,
        kind: 'package',
        id,
        name: manifest.name || entry.name,
        version: manifest.version,
        description: manifest.description,
        entryPath,
        manifest,
        issues,
      }),
      invalid: !ID_PATTERN.test(id) || !sourceExists || !isInside(dir, entryPath),
    })
  }

  extensions.sort((left, right) => left.name.localeCompare(right.name))
  return { root, exists: true, extensions }
}

async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await fsp.readFile(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

async function writeJsonFile(filePath, value) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${process.pid}.tmp`
  await fsp.writeFile(tempPath, JSON.stringify(value, null, 2), 'utf8')
  await fsp.rename(tempPath, filePath)
}

class EditorExtensionHost {
  constructor({ userDataDir, getProjectInfo, getSceneGraph, listScenes }) {
    this.userDataDir = userDataDir
    this.getProjectInfo = getProjectInfo
    this.getSceneGraph = getSceneGraph
    this.listScenes = listScenes
    this.projectPath = null
    this.root = null
    this.exists = false
    this.descriptors = new Map()
    this.instances = new Map()
    this.errors = new Map()
    this.statePath = path.join(userDataDir, STATE_FILE)
    this.state = { projects: {} }
    this._stateLoaded = false
  }

  async _loadState() {
    if (this._stateLoaded) return
    const parsed = await readJsonFile(this.statePath, { projects: {} })
    this.state = parsed && typeof parsed === 'object' && parsed.projects ? parsed : { projects: {} }
    this._stateLoaded = true
  }

  async _saveState() {
    this._stateLoaded = true
    await writeJsonFile(this.statePath, this.state)
  }

  _enabledIds() {
    if (!this.projectPath) return []
    const record = this.state.projects[projectKey(this.projectPath)]
    return Array.isArray(record?.enabled) ? record.enabled.filter((id) => typeof id === 'string') : []
  }

  async _setEnabled(id, enabled) {
    await this._loadState()
    const key = projectKey(this.projectPath)
    const record = this.state.projects[key] || { enabled: [] }
    const set = new Set(Array.isArray(record.enabled) ? record.enabled : [])
    if (enabled) set.add(id)
    else set.delete(id)
    record.enabled = Array.from(set)
    this.state.projects[key] = record
    await this._saveState()
  }

  _projectRecord() {
    return this.state.projects[projectKey(this.projectPath)] || {}
  }

  _storagePath(id) {
    return path.join(this.userDataDir, 'editor-extensions-storage', projectKey(this.projectPath), `${slugify(id) || 'extension'}.json`)
  }

  async _hostcall(id, name, args = []) {
    const callArgs = Array.isArray(args) ? args : []
    const requiredPermission = name.startsWith('storage.')
      ? 'storage'
      : name === 'project.info'
        ? 'project:info'
        : name.startsWith('scene.')
          ? 'scene:read'
          : null
    const descriptor = this.descriptors.get(id)
    if (!requiredPermission || !descriptor || !descriptor.permissions.includes(requiredPermission)) {
      throw new Error(`扩展未申请宿主能力: ${name}`)
    }
    switch (name) {
      case 'project.info':
        return this.getProjectInfo ? this.getProjectInfo() : null
      case 'scene.list':
        return this.listScenes ? this.listScenes() : []
      case 'scene.get': {
        const sceneId = String(callArgs[0] || '').trim()
        if (!/^[A-Za-z0-9._-]+$/.test(sceneId)) throw new Error('场景 id 非法')
        return this.getSceneGraph ? this.getSceneGraph(sceneId) : null
      }
      case 'storage.get': {
        const bag = await readJsonFile(this._storagePath(id), {})
        const key = String(callArgs[0] || '')
        return key ? bag[key] ?? null : bag
      }
      case 'storage.set': {
        const key = String(callArgs[0] || '').trim()
        if (!key || key.length > 128) throw new Error('storage key 非法')
        const value = callArgs[1]
        const bag = await readJsonFile(this._storagePath(id), {})
        bag[key] = value
        const serialized = JSON.stringify(bag)
        if (serialized.length > MAX_STORAGE_BYTES) throw new Error('扩展存储超过大小上限')
        await writeJsonFile(this._storagePath(id), bag)
        return true
      }
      default:
        throw new Error(`未知宿主能力: ${name}`)
    }
  }

  async setProject(projectPath) {
    await this.disposeAll()
    this.projectPath = projectPath ? path.resolve(projectPath) : null
    this.descriptors.clear()
    this.errors.clear()
    if (!this.projectPath) return this.list()
    await this._loadState()
    const discovered = await discoverEditorExtensions(this.projectPath)
    this.root = discovered.root
    this.exists = discovered.exists
    for (const descriptor of discovered.extensions) this.descriptors.set(descriptor.id, descriptor)
    for (const id of this._enabledIds()) {
      const descriptor = this.descriptors.get(id)
      if (!descriptor || descriptor.invalid) continue
      try {
        await this.enable(id, { persist: false })
      } catch (error) {
        this.errors.set(id, error instanceof Error ? error.message : String(error))
      }
    }
    return this.list()
  }

  async refresh() {
    if (!this.projectPath) return this.list()
    // 重扫时既恢复当前活动实例，也重试「持久化为启用但上次激活失败」的扩展。
    const enabled = new Set([...this.instances.keys(), ...this._enabledIds()])
    await this.disposeAll()
    this.descriptors.clear()
    this.errors.clear()
    const discovered = await discoverEditorExtensions(this.projectPath)
    this.root = discovered.root
    this.exists = discovered.exists
    for (const descriptor of discovered.extensions) this.descriptors.set(descriptor.id, descriptor)
    for (const id of enabled) {
      if (!this.descriptors.has(id)) continue
      try {
        await this.enable(id, { persist: false })
      } catch (error) {
        this.errors.set(id, error instanceof Error ? error.message : String(error))
      }
    }
    return this.list()
  }

  list() {
    const enabled = new Set(this.instances.keys())
    const persisted = new Set(this._enabledIds())
    return {
      projectPath: this.projectPath,
      root: this.root,
      exists: Boolean(this.exists),
      extensions: Array.from(this.descriptors.values()).map((descriptor) => {
        const instance = this.instances.get(descriptor.id)
        return {
          ...descriptor,
          enabled: enabled.has(descriptor.id) || persisted.has(descriptor.id),
          active: enabled.has(descriptor.id),
          error: this.errors.get(descriptor.id) || null,
          registeredCommands: instance ? instance.commands.slice(0) : [],
          menuItems: instance ? instance.menuItems.slice(0) : [],
        }
      }),
    }
  }

  async enable(id, { persist = true } = {}) {
    const descriptor = this.descriptors.get(String(id || ''))
    if (!descriptor) throw new Error('扩展不存在')
    if (descriptor.invalid) throw new Error(descriptor.issues.join('；') || '扩展配置无效')
    if (this.instances.has(descriptor.id)) {
      if (persist) await this._setEnabled(descriptor.id, true)
      return this.list()
    }

    let source
    try {
      const stat = await fsp.stat(descriptor.sourcePath)
      if (!stat.isFile()) throw new Error('扩展入口不是文件')
      if (stat.size > MAX_SOURCE_BYTES) throw new Error('扩展源码超过 2 MiB 上限')
      source = await fsp.readFile(descriptor.sourcePath, 'utf8')
    } catch (error) {
      this.errors.set(descriptor.id, error instanceof Error ? error.message : String(error))
      throw error
    }

    const report = scanJavaScript(source, descriptor.entry || descriptor.id)
    if (report.verdict === 'reject') {
      const message = `静态安全检查拒绝: ${report.reasons.filter((item) => item.severity === 'critical').map((item) => item.detail).join('；')}`
      this.errors.set(descriptor.id, message)
      throw new Error(message)
    }

    const sandbox = new JsPluginSandbox({
      pluginId: `editor-extension:${descriptor.id}`,
      source,
      fileName: descriptor.entry || descriptor.id,
      permissions: descriptor.permissions,
      runtime: 'editor',
    })
    sandbox.onHostcall((name, args) => this._hostcall(descriptor.id, name, args))

    try {
      const activated = await sandbox.activate({
        timeoutMs: 10_000,
        entryExport: descriptor.exportName || '',
      })
      const commands = Array.isArray(activated?.commands) ? activated.commands.map(String) : []
      const menuItems = Array.isArray(activated?.menuItems)
        ? activated.menuItems
            .filter((item) => item && typeof item === 'object' && commands.includes(String(item.command)))
            .map((item) => ({
              command: String(item.command),
              menu: ALLOWED_MENUS.has(String(item.menu)) ? String(item.menu) : 'extensions',
              label: String(item.label || item.command).slice(0, 120),
              order: Number.isFinite(Number(item.order)) ? Number(item.order) : 100,
            }))
        : []
      this.instances.set(descriptor.id, { sandbox, commands, menuItems })
      this.errors.delete(descriptor.id)
      if (persist) await this._setEnabled(descriptor.id, true)
    } catch (error) {
      await sandbox.terminate().catch(() => {})
      const message = error instanceof Error ? error.message : String(error)
      this.errors.set(descriptor.id, message)
      throw error
    }
    return this.list()
  }

  async disable(id) {
    const extensionId = String(id || '')
    const instance = this.instances.get(extensionId)
    if (instance) {
      this.instances.delete(extensionId)
      await instance.sandbox.terminate().catch(() => {})
    }
    if (this.descriptors.has(extensionId)) await this._setEnabled(extensionId, false)
    return this.list()
  }

  async invoke(id, command, args = []) {
    const extensionId = String(id || '')
    const instance = this.instances.get(extensionId)
    if (!instance) throw new Error('扩展未启用')
    const commandId = String(command || '')
    if (!instance.commands.includes(commandId)) throw new Error(`扩展未注册命令: ${commandId}`)
    return instance.sandbox.invoke(commandId, Array.isArray(args) ? args : [args])
  }

  async disposeAll() {
    const instances = Array.from(this.instances.values())
    this.instances.clear()
    await Promise.all(instances.map((instance) => instance.sandbox.terminate().catch(() => {})))
  }

  async dispose() {
    await this.disposeAll()
    this.projectPath = null
    this.root = null
    this.exists = false
    this.descriptors.clear()
    this.errors.clear()
  }
}

module.exports = {
  EditorExtensionHost,
  discoverEditorExtensions,
  projectKey,
  ALLOWED_PERMISSIONS,
  ALLOWED_MENUS,
}
