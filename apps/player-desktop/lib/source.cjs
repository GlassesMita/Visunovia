// Player 数据源适配层：把「加密 .vnpkg 包」与「开发项目目录」抽象成同一接口，
// 上层 contentServer / main 无需关心内容来自解密流还是普通文件。
'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { Readable } = require('node:stream')
const { loadPackage, PackageError, buildManifest, scanSceneIds } = require('./vnpkg.cjs')
const { openShardedHandle } = require('./shardedStore.cjs')
const { translationsFromPo } = require('./po.cjs')
const { PLAYER_INTERFACE_FILE, MAX_PLAYER_INTERFACE_BYTES, parsePlayerInterface, readPlayerInterfaceFile } = require('./playerInterface.cjs')
const { MAIN_SCENE_DIRECTORY, collectSceneFiles, isCanonicalLorScene, isSceneFilename } = require('./projectScenes.cjs')
const { customScriptCandidates } = require('./scriptRefs.cjs')

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.apng': 'image/apng',
  '.avif': 'image/avif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.weba': 'audio/webm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.ttc': 'font/collection',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.eot': 'application/vnd.ms-fontobject',
}

function contentTypeFor(relativePath) {
  return CONTENT_TYPES[path.extname(relativePath).toLowerCase()] || 'application/octet-stream'
}

function normalizeRelative(relativePath) {
  const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized || normalized.includes('\0')) return null
  const segments = normalized.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null
  return segments.join('/')
}

// CustomEventNode 脚本扩展名解析顺序（与编辑器 .actelia 主格式 + 旧 .csx 兼容）
// 候选生成与扫描端（vnpkg.cjs）共用 scriptRefs.cjs，避免「扫描的文件」和
// 「运行时真正读取的文件」出现两套规则。
const LOCALE_CODE = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/

function localizedAssetPath(source, relativePath, language) {
  const asset = normalizeRelative(relativePath)
  if (!asset || !language || !LOCALE_CODE.test(language) || !/^(Assets|UI)\//.test(asset)) return relativePath
  const variant = `Locales/${language}/${asset}`
  return source.hasAsset(variant) ? variant : relativePath
}

function sanitizeSceneGraph(graph, sceneId) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  return {
    id: graph?.id || sceneId,
    sceneConfig: graph?.sceneConfig || {},
    viewport: graph?.viewport || { x: 0, y: 0, zoom: 1 },
    nodes,
    connections: graph?.connections || graph?.edges || [],
  }
}

// Web releases embed the same data as the desktop characters endpoint. The
// optional expression manifest remains usable even without a character file.
async function readCharacterManifests(source) {
  const read = async folder => {
    try {
      return JSON.parse((await source.readAsset('Assets/' + folder + '/Manifest.resona')).toString('utf8'))
    } catch {
      return null
    }
  }
  const [actors, emoji] = await Promise.all([read('Characters'), read('Emoji')])
  const result = Array.isArray(actors?.characters) ? actors : { characters: [] }
  if (Array.isArray(emoji?.expressions)) result.expressionPresets = emoji.expressions
  return result
}

class PackageSource {
  constructor(reader, { savesDir, passphrase, shardVersion = null } = {}) {
    this.kind = 'package'
    this.reader = reader
    this.manifest = reader.manifest
    this.packageId = reader.packageId
    this.shardVersion = shardVersion
    this.savesDir = savesDir
    this.passphrase = passphrase
  }

  async readScene(sceneId) {
    if (!normalizeRelative(String(sceneId)) || /[\\/]/.test(String(sceneId))) throw new PackageError(`场景不存在: ${sceneId}`)
    const preferredPath = `${MAIN_SCENE_DIRECTORY}/${sceneId}.lor`
    const scenePath = this.reader.has(preferredPath) ? preferredPath : this.reader.list().find(entry => {
      const fileName = path.posix.basename(entry)
      return path.posix.dirname(entry) === MAIN_SCENE_DIRECTORY && isSceneFilename(fileName)
        && fileName.slice(0, -4) === sceneId
    })
    if (!scenePath) throw new PackageError(`场景不存在: ${sceneId}`)
    const document = JSON.parse(await this.reader.readText(scenePath))
    const graph = sanitizeSceneGraph(document, sceneId)
    await hydrateCustomScripts(graph, {
      readScript: async (scriptRef) => {
        // 运行时顺序固定为「原始路径 → 依次换扩展名」，第一个存在的候选即被执行
        for (const candidate of customScriptCandidates(scriptRef)) {
          const entry = normalizeRelative(candidate)
          if (entry && this.reader.has(entry)) return this.reader.readText(entry)
        }
        return ''
      },
    })
    return graph
  }

  hasAsset(relativePath) {
    const normalized = normalizeRelative(relativePath)
    return Boolean(normalized) && this.reader.has(normalized)
  }

  async readAsset(relativePath) {
    const normalized = normalizeRelative(relativePath)
    if (!normalized) throw new PackageError(`非法资源路径: ${relativePath}`)
    return this.reader.read(normalized)
  }

  async readAssetRange(relativePath, start, end) {
    const normalized = normalizeRelative(relativePath)
    if (!normalized) throw new PackageError(`非法资源路径: ${relativePath}`)
    if (/^(audio|video)\//.test(contentTypeFor(normalized))) return this.reader.openMediaRange(normalized, start, end)
    const buffer = await this.reader.readRange(normalized, start, end)
    return { stream: Readable.from(buffer), length: buffer.length }
  }

  assetSize(relativePath) {
    const normalized = normalizeRelative(relativePath)
    if (!normalized) throw new PackageError(`非法资源路径: ${relativePath}`)
    return this.reader.assetSize(normalized)
  }

  async readLocalization(language) {
    const entry = normalizeRelative(`Locales/${language}.po`)
    if (!entry || !this.reader.has(entry)) return {}
    return translationsFromPo(await this.reader.readText(entry))
  }

  async listLocalizationLanguages() {
    const po = this.reader.list()
      .filter((entry) => /^Locales\/[^/]+\.po$/i.test(entry))
      .map((entry) => path.basename(entry).slice(0, -3))
    return [...new Set([...po, ...await this.listAssetLanguages()])]
  }

  async listAssetLanguages() {
    return [...new Set(this.reader.list().flatMap((name) => {
      const match = /^Locales\/([^/]+)\/(?:Assets|UI)\//.exec(name)
      return match && LOCALE_CODE.test(match[1]) ? [match[1]] : []
    }))]
  }

  async readCharacters() {
    return readCharacterManifests(this)
  }

  async readPlayerInterface() {
    if (!this.reader.has(PLAYER_INTERFACE_FILE)) return null
    const bytes = await this.reader.read(PLAYER_INTERFACE_FILE, { maxBytes: MAX_PLAYER_INTERFACE_BYTES })
    return parsePlayerInterface(bytes)
  }

  async close() {
    await this.reader.close()
  }
}

class ProjectSource {
  constructor(projectRoot, { savesDir } = {}) {
    this.kind = 'project'
    this.projectRoot = path.resolve(projectRoot)
    this.savesDir = savesDir || path.join(this.projectRoot, 'Saves')
    this.manifest = buildManifest(this.projectRoot, scanSceneIds(this.projectRoot))
    this.packageId = this.manifest.packageId
  }

  _resolve(relativePath) {
    const normalized = normalizeRelative(relativePath)
    if (!normalized) return null
    // EditorRuntime 边界：Player 即使收到显式路径，也不能读取项目 Editor/。
    if (normalized.split('/').some((segment) => segment.toLowerCase() === 'editor')) return null
    const absolute = path.resolve(this.projectRoot, normalized)
    const root = path.resolve(this.projectRoot)
    if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) return null
    return { normalized, absolute }
  }

  async readScene(sceneId) {
    if (!normalizeRelative(`${sceneId}`) || /[\\/]/.test(String(sceneId))) throw new PackageError(`场景不存在: ${sceneId}`)
    const editorGraph = path.join(this.projectRoot, 'Settings', 'Editor', `${sceneId}.scenegraph.json`)
    const scriptsDir = path.join(this.projectRoot, MAIN_SCENE_DIRECTORY)
    let lor = path.join(scriptsDir, `${sceneId}.lor`)
    const hasEditorGraph = fs.existsSync(editorGraph)
    if (!fs.existsSync(lor)) {
      const entries = await fsp.readdir(scriptsDir, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      lor = collectSceneFiles(scriptsDir, entries).find(scene => scene.id === sceneId)?.lorFilePath
    }
    let document = null
    if (lor) {
      try {
        document = JSON.parse(await fsp.readFile(lor, 'utf8'))
      } catch (error) {
        if (!hasEditorGraph || !(error instanceof SyntaxError)) throw error
      }
    }
    if (hasEditorGraph && !isCanonicalLorScene(document)) {
      document = JSON.parse(await fsp.readFile(editorGraph, 'utf8'))
    } else if (!lor) throw new PackageError(`场景不存在: ${sceneId}`)
    const graph = sanitizeSceneGraph(document, sceneId)
    await hydrateCustomScripts(graph, {
      readScript: async (scriptRef) => {
        for (const candidate of customScriptCandidates(scriptRef)) {
          const resolved = this._resolve(candidate)
          if (resolved && fs.existsSync(resolved.absolute)) return fsp.readFile(resolved.absolute, 'utf8')
        }
        return ''
      },
    })
    return graph
  }

  hasAsset(relativePath) {
    return Boolean(this._resolve(relativePath)) && fs.existsSync(this._resolve(relativePath).absolute)
  }

  async readAsset(relativePath) {
    const resolved = this._resolve(relativePath)
    if (!resolved) throw new PackageError(`非法资源路径: ${relativePath}`)
    return fsp.readFile(resolved.absolute)
  }

  async readAssetRange(relativePath, start, end) {
    const resolved = this._resolve(relativePath)
    if (!resolved) throw new PackageError(`非法资源路径: ${relativePath}`)
    const stat = await fsp.stat(resolved.absolute)
    if (stat.size === 0) return { stream: Readable.from([]), length: 0 }
    const safeStart = Math.max(0, Math.min(start, stat.size - 1))
    const safeEnd = Math.max(safeStart, Math.min(end, stat.size - 1))
    const stream = fs.createReadStream(resolved.absolute, { start: safeStart, end: safeEnd })
    return { stream, length: safeEnd - safeStart + 1 }
  }

  async assetSize(relativePath) {
    const resolved = this._resolve(relativePath)
    if (!resolved) throw new PackageError(`非法资源路径: ${relativePath}`)
    const stat = await fsp.stat(resolved.absolute)
    return stat.size
  }

  async readLocalization(language) {
    const resolved = this._resolve(`Locales/${language}.po`)
    if (!resolved || !fs.existsSync(resolved.absolute)) return {}
    return translationsFromPo(await fsp.readFile(resolved.absolute, 'utf8'))
  }

  async listLocalizationLanguages() {
    const dir = path.join(this.projectRoot, 'Locales')
    try {
      const po = (await fsp.readdir(dir)).filter((name) => name.toLowerCase().endsWith('.po')).map((name) => name.slice(0, -3))
      return [...new Set([...po, ...await this.listAssetLanguages()])]
    } catch {
      return []
    }
  }

  async listAssetLanguages() {
    const dir = path.join(this.projectRoot, 'Locales')
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])
    return entries.filter((entry) => entry.isDirectory() && LOCALE_CODE.test(entry.name)
      && ['Assets', 'UI'].some((category) => fs.existsSync(path.join(dir, entry.name, category)))).map((entry) => entry.name)
  }

  async readCharacters() {
    return readCharacterManifests(this)
  }

  async readPlayerInterface() {
    return readPlayerInterfaceFile(this.projectRoot)
  }

  async close() {}
}

async function hydrateCustomScripts(graph, { readScript }) {
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : []
  // ENG-12：脚本缺失是正常情况（source 的 readScript 会返回空串），
  // 但「解密/完整性校验失败」绝不能降级成「脚本是空的、运行成功」——
  // 那会把「包被篡改」伪装成「一切正常」，headless 校验也照报 ok:true。
  const failures = []
  for (const node of nodes) {
    if (String(node?.type || '') !== 'CustomEventNode') continue
    const data = node.data || (node.data = {})
    if (data.vnScript || /\.vnscript$/i.test(String(data.scriptRef ?? ''))) {
      data.code = ''
      continue
    }
    const scriptRef = String(data.scriptRef || `Assets/CustomScripts/${node.id}.actelia`)
    data.scriptRef = scriptRef
    try {
      data.code = await readScript(scriptRef)
    } catch (error) {
      data.code = ''
      const message = error instanceof Error ? error.message : String(error)
      data.scriptError = message
      failures.push(`${node.id || '<匿名节点>'}[${scriptRef}]: ${message}`)
    }
  }
  if (failures.length > 0) {
    const error = new Error(`场景脚本读取失败（资源包可能已被篡改）：${failures.join('；')}`)
    error.code = 'EBADSCRIPT'
    throw error
  }
  return graph
}

// PKG-3：packageId 来自（可伪造的）entries 表，直接拼接 savesDir 会目录穿越。
// 只接受严格白名单；不合规的 id 一律降级为其 SHA-256 摘要。
const PACKAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

function sanitizePackageId(packageId) {
  const raw = String(packageId || '')
  if (PACKAGE_ID_PATTERN.test(raw)) return raw
  const digest = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24)
  return `pkg-${digest}`
}

async function openSource({
  packagePath,
  projectPath,
  passphrase = null,
  savesRoot = null,
  privateKeyDer = null,
  publisherPublicKeyRaw = null,
  requireSignature = false,
  expectedSha256 = null,
  shardedDir = null,
  metaKey32 = null,
  expectedMetaSha256 = null,
  transformBuffer = null,
  expectedPackageId = null,
  expectedShardVersion = null,
  openEmbeddedSource = null,
}) {
  if (openEmbeddedSource) return openEmbeddedSource({ passphrase, savesRoot })
  if (shardedDir && metaKey32) {
    const { handle, meta } = await openShardedHandle({
      directory: shardedDir,
      metaKey32,
      publisherPublicKeyRaw,
      expectedMetaSha256,
      expectedShardVersion,
      ...(transformBuffer ? { transformBuffer } : {}),
    })
    const reader = await loadPackage({
      packagePath: packagePath || path.join(shardedDir, 'meta.idx'),
      passphrase,
      privateKeyDer,
      publisherPublicKeyRaw,
      requireSignature,
      customHandle: handle,
    })
    const packageId = reader.packageId
    if (packageId !== meta.packageId || packageId !== reader.manifest.packageId
      || (expectedPackageId !== null && packageId !== expectedPackageId)) {
      await reader.close()
      throw new PackageError('分片索引、清单和发行绑定的作品标识不匹配', 'EBINDING')
    }
    const safeId = sanitizePackageId(packageId)
    const savesDir = savesRoot ? path.join(savesRoot, safeId) : path.join(path.resolve(shardedDir), 'Saves')
    return new PackageSource(reader, { savesDir, shardVersion: meta.v })
  }
  if (packagePath) {
    const reader = await loadPackage({
      packagePath,
      passphrase,
      privateKeyDer,
      publisherPublicKeyRaw,
      requireSignature,
      expectedSha256,
    })
    const packageId = reader.packageId
    const safeId = sanitizePackageId(packageId)
    const savesDir = savesRoot ? path.join(savesRoot, safeId) : path.join(path.dirname(path.resolve(packagePath)), 'Saves')
    return new PackageSource(reader, { savesDir })
  }
  if (projectPath) {
    const root = path.resolve(projectPath)
    if (!fs.existsSync(path.join(root, 'Project.tlor'))) {
      throw new PackageError(`目标目录不是 Visunovia 项目（缺少 Project.tlor）: ${root}`)
    }
    return new ProjectSource(root)
  }
  throw new PackageError('未提供要加载的包或项目')
}

module.exports = {
  openSource,
  localizedAssetPath,
  PackageSource,
  ProjectSource,
  PackageError,
  contentTypeFor,
  normalizeRelative,
  sanitizePackageId,
  // P0-6b：运行时读取 scriptRef 的候选顺序（与扫描端共用）
  customScriptCandidates,
}
