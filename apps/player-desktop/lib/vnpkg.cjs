// VNPKG v1 —— Visunovia 加密项目容器。
//
// 威胁模型与设计：
// - 内容以 AES-256-GCM 逐文件加密（每文件独立 nonce + AAD 绑定路径，防换位/重排），
//   文件名与目录结构同样在加密的 entries 表中，落盘后整包为高熵密文。
// - 内容密钥 CEK 用「Player 内嵌 X25519 私钥 × 包内临时公钥」的 ECDH 信封封装
//   （HKDF-SHA256 派生 KEK 后 AES-256-GCM 包裹）。独立发行每次生成新的接收密钥，
//   离线播放器仍持有本版解密能力。通用 v1 工具使用共享的兼容密钥。
// - 可选口令层：scrypt(N=2^15, r=8, p=1) 内存困难 KDF，作为发布者自愿追加的第二道信封。
// - 校验值 VERIFY = HMAC(cek, ...) 使错误密钥/口令快速失败；GCM 标签提供完整性，
//   头部也被作为 AAD 纳入认证，任何头部篡改都会导致解封失败。
//
// 布局（小端）：
//   [0..3]   magic 'VNP1'  [4] version=1  [5] flags(bit0=有口令层)
//   [6..37]  临时公钥(32)  [38..53] scrypt 盐(16)  [54..65] 信封 nonce(12)
//   [66..69] 信封长度 u32  [70..]  信封 = AESGCM(KEK, [cek|entriesKey|verify]) || tag16, AAD=header[0..69]
//   [..+12]  entries nonce [..+4]  entries 密文长度 u32
//   [..]     entries 密文 || tag16（AESGCM(entriesKey)，AAD=header 前缀），明文为 JSON
//   [..]     各文件 密文||tag16 顺序拼接，偏移记录于 entries
'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { MediaRangeCache } = require('./mediaRangeCache.cjs')
// 程序集静态安全扫描（与编辑器插件系统共用同一套扫描器）：
// 加密容器是理想的恶意载体（杀软无法透视密文），因此打包与加载两个时点
// 都要解出明文重扫，混淆/危险 API 的程序集一律拒绝。
const { scanEntry } = require('../../editor-desktop/lib/plugins/scanner.cjs')
const { BUNDLE_INDEX, compileReleaseScripts, isScriptProjectFile } = require('./vnscript-release.cjs')
const { PLAYER_INTERFACE_FILE, readPlayerInterfaceFile, serializePlayerInterface } = require('./playerInterface.cjs')
const { MAIN_SCENE_DIRECTORY, collectSceneFiles, isSceneFilename, readProjectEntryScene, resolveProjectEntryScene } = require('./projectScenes.cjs')
// P0-6b：scriptRef 的候选生成与 source.cjs 的运行时解析共用一份实现，
// 避免扫描端和运行端算出不同的文件。
const { customScriptCandidates, isVnScriptRef, scriptRefBase } = require('./scriptRefs.cjs')

const MAGIC = Buffer.from('VNP1', 'ascii')
const FORMAT_VERSION = 1
const FORMAT_VERSION_V2 = 2
const FLAG_PASSPHRASE = 1
const FLAG_SIGNED = 2
const FLAG_CHUNKED_MEDIA = 4
const HEADER_FIXED_SIZE = 70
const GCM_TAG_LENGTH = 16
const ED25519_SIGNATURE_LENGTH = 64
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const MEDIA_CHUNK_BYTES = 128 * 1024
// 信封明文恒为 cek(32)+entriesKey(32)+verify(32)=96，加 tag 恒 112
const ENVELOPE_EXPECTED_LENGTH = 96 + GCM_TAG_LENGTH
// PKG-2：所有来自（可伪造的）entries 表/头部的长度字段的上限
const MAX_ENTRY_BYTES = 2 * 1024 * 1024 * 1024 // 单条目 ≤2GB
const MAX_PLAINTEXT_BYTES = 512 * 1024 * 1024 // 解压后 ≤512MB
const MAX_ENTRIES_BYTES = 64 * 1024 * 1024 // entries 表 ≤64MB
const SCRYPT_PARAMS = { N: 2 ** 15, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }
const COMPRESSIBLE_EXTENSIONS = new Set(['.json', '.lor', '.css', '.js', '.mjs', '.html', '.svg', '.txt', '.po', '.xml', '.resona', '.actelia', '.tlor', '.md'])
const MEDIA_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.oga', '.flac', '.m4a', '.aac', '.opus', '.weba', '.mp4', '.webm', '.m4v', '.mov', '.ogv', '.avi', '.mkv'])
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_STRIP_CHUNKS = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf'])
const EDITOR_ONLY_NODE_KEYS = new Set(['position', 'measured', 'selected', 'dragging', 'editorNotes', 'comment'])

// Editor/ 是 Unity 风格的编辑器专用目录：属于 EditorRuntime，不进 Player 包体。
const EXCLUDED_DIRECTORIES = new Set(['settings', 'saves', 'editor', 'obj', 'bin', '.git', 'node_modules'])
const EXCLUDED_FILES = new Set(['thumbs.db', 'desktop.ini', '.ds_store'])

class PackageError extends Error {
  constructor(message, code = 'ENOTPACKAGE') {
    super(message)
    this.name = 'PackageError'
    this.code = code
  }
}

// P0-6a：程序集入口允许的扩展名。播放器拿到 /api/player/assembly/<id> 的 code 后
// 不校验扩展名就直接 new Function 执行，所以入口白名单必须在打包和加载两端 fail-closed：
// 未知扩展名一律拒绝，而不是「不认识就不扫描」。
const ASSEMBLY_ENTRY_EXTENSIONS = Object.freeze(['.js', '.mjs', '.wasm', '.dll'])

function runtimeForAssemblyEntry(entry) {
  const extension = path.extname(String(entry || '')).toLowerCase()
  if (extension === '.js' || extension === '.mjs') return 'js'
  if (extension === '.wasm') return 'wasm'
  if (extension === '.dll') return 'il'
  return null
}

// 打包/加载时对 Assemblies/* 入口做静态安全审查；拒绝级结论直接抛错。
// 入口扩展名不在白名单内同样抛错（旧实现返回 null 直接放行 → 扫描被绕过）。
function assertAssemblySafety(entry, bytes, phase) {
  const extension = path.extname(String(entry || '')).toLowerCase()
  const runtime = runtimeForAssemblyEntry(entry)
  if (!runtime || !ASSEMBLY_ENTRY_EXTENSIONS.includes(extension)) {
    throw new PackageError(
      `程序集入口必须是 ${ASSEMBLY_ENTRY_EXTENSIONS.join('/')} 之一，拒绝${phase}（${entry}）`,
      'EUNSAFEASSEMBLY',
    )
  }
  const report = scanEntry(runtime, bytes, entry)
  if (report.verdict !== 'allow') {
    const critical = report.reasons
      .filter((item) => item.severity === 'critical')
      .map((item) => `${item.code} ${item.detail}`)
      .join('；')
    throw new PackageError(`程序集安全扫描拒绝${phase}（${entry}）: ${critical}`, 'EUNSAFEASSEMBLY')
  }
  return report
}

// SEC-4：扫描所有「会在播放器里被执行」的包内容：
//   - manifest.theme.js（GUI 主题脚本）
//   - Assets/CustomScripts/*（CustomEventNode 脚本文件）
//   - Scripts/Main/*.lor 场景 JSON 里内联的 CustomEventNode data.code
function assertJsScriptSafety(entry, source, phase) {
  const report = scanEntry('js', Buffer.from(String(source || ''), 'utf8'), entry)
  if (report.verdict !== 'allow') {
    const critical = report.reasons
      .filter((item) => item.severity === 'critical')
      .map((item) => `${item.code} ${item.detail}`)
      .join('；')
    throw new PackageError(`脚本安全扫描拒绝${phase}（${entry}）: ${critical}`, 'EUNSAFEASSEMBLY')
  }
  return report
}

// SEC-4（补）：CustomEventNode 实际执行的是 scriptRef 指向的文件，而不是节点
// data.code。旧实现只扫 Assets/CustomScripts/ 与内联 code，脚本一旦写到别的目录
// （例如 Assets/evil/x.actelia）就完全绕过扫描器。这里按运行时的解析顺序
// （原始路径 → 换扩展名）列出候选，扫描每一个真实存在的候选——候选顺序由
// scriptRefs.cjs 统一提供，扫描端和 source.cjs 的运行时不会再算出不同的文件。
function collectCustomEventScriptRefs(document) {
  const refs = []
  for (const node of Array.isArray(document?.nodes) ? document.nodes : []) {
    if (String(node?.type || '') !== 'CustomEventNode') continue
    // node.id 原样传递：运行时的默认脚本名是 `Assets/CustomScripts/${node.id}.actelia`，
    // 缺 id 时也会拼出 "undefined"，扫描端必须跟着拼同一串。
    refs.push({ nodeId: node.id, scriptRef: node?.data?.scriptRef })
  }
  return refs
}

async function assertPackageScriptsSafety(reader) {
  const theme = reader.manifest.theme || {}
  if (theme.js) assertJsScriptSafety('UI/Theme/dialogue.js', theme.js, '加载')
  const scannedScripts = new Set()
  const scanEntryOnce = async (entryPath) => {
    if (scannedScripts.has(entryPath)) return
    scannedScripts.add(entryPath)
    assertJsScriptSafety(entryPath, await reader.readText(entryPath), '加载')
  }
  for (const entryPath of reader.list()) {
    if (entryPath.startsWith('Assets/CustomScripts/') && /\.(actelia|js|mjs|csx)$/i.test(entryPath)) {
      await scanEntryOnce(entryPath)
    }
  }
  // 场景 JSON 中内联的自定义脚本 + scriptRef 指向的真实脚本文件
  for (const entryPath of reader.list()) {
    if (!entryPath.startsWith('Scripts/Main/') || !entryPath.toLowerCase().endsWith('.lor')) continue
    let document
    try {
      document = JSON.parse(await reader.readText(entryPath))
    } catch {
      continue // 场景损坏由场景读取路径报错
    }
    for (const node of Array.isArray(document?.nodes) ? document.nodes : []) {
      if (String(node?.type || '') !== 'CustomEventNode') continue
      const code = String(node?.data?.code || '')
      if (code.trim() && !isVnScriptRef(node.data?.scriptRef)) assertJsScriptSafety(`${entryPath}#${node.id || ''}`, code, '加载')
    }
    for (const { nodeId, scriptRef } of collectCustomEventScriptRefs(document)) {
      // 扫描全部真实存在的候选（不 break）：候选之间的取舍依赖包内文件是否存在，
      // 只扫第一个存在的候选会让「后面那个候选」在文件增减后变成漏网之鱼。
      for (const candidate of customScriptCandidates(scriptRef, nodeId)) {
        let normalized
        try {
          normalized = normalizeEntryPath(candidate)
        } catch {
          continue
        }
        if (!reader.has(normalized)) continue
        await scanEntryOnce(normalized)
      }
    }
  }
}

function hkdf(keyMaterial, info, length = 32, salt = Buffer.alloc(32)) {
  return Buffer.from(crypto.hkdfSync('sha256', keyMaterial, salt, info, length))
}

function normalizeEntryPath(relativePath) {
  const normalized = String(relativePath).replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized || normalized.endsWith('/')) throw new PackageError(`无效的打包路径: ${relativePath}`)
  const segments = normalized.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\0'))) {
    throw new PackageError(`打包路径包含非法段: ${relativePath}`)
  }
  return segments.join('/')
}

function deriveFileKey(contentKey, entriesKey, entryPath) {
  return hkdf(contentKey, Buffer.concat([Buffer.from('VNPKG/v1/file:', 'utf8'), Buffer.from(entryPath, 'utf8')]), 32, entriesKey)
}

function encryptBlob(key, nonce, plaintext, aad) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: GCM_TAG_LENGTH })
  cipher.setAAD(aad)
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
}

function decryptBlob(key, nonce, data, aad) {
  const ciphertext = data.subarray(0, data.length - GCM_TAG_LENGTH)
  const tag = data.subarray(data.length - GCM_TAG_LENGTH)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: GCM_TAG_LENGTH })
  decipher.setAAD(aad)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

// SEC-7：口令层必须与 X25519 因子叠加，而不是取代它。
// 旧实现把 KEK 完全建立在口令上（sharedSecret 被丢弃），导致攻击者仅凭
// 公开头部 + 口令即可离线解封。现在 KEK = HKDF(envelopeKey ‖ scrypt(pass))：
// 两个因子缺一不可。注意：与旧版口令包不兼容（会以 EWRONGKEY 明确失败）。
function deriveKek(sharedSecret, salt, passphrase) {
  const envelopeKey = hkdf(sharedSecret, Buffer.from('VNPKG/v1/cek', 'utf8'), 32, salt)
  if (!passphrase) return envelopeKey
  const stretched = crypto.scryptSync(String(passphrase), Buffer.concat([salt, Buffer.from([FLAG_PASSPHRASE])]), 32, SCRYPT_PARAMS)
  const combined = Buffer.concat([envelopeKey, stretched])
  try {
    return hkdf(combined, Buffer.from('VNPKG/v1/pass-wrap', 'utf8'), 32, salt)
  } finally {
    combined.fill(0)
    stretched.fill(0)
    envelopeKey.fill(0)
  }
}

// BUG-PKGID-1：packageId 同时是存档目录名（savesRoot/<packageId>）。
// 旧实现每次打包都 crypto.randomUUID()，于是「发一个补丁」= 换了一个存档目录，
// 玩家的存档与跨周目解锁全部看起来消失了（S-2 的存档迁移也就失去意义）。
// 稳定 id 存在项目内 Settings/Editor/（Settings 不进包体），打包与开发模式复用。
const PACKAGE_ID_FILE = path.join('Settings', 'Editor', 'PackageId.txt')
const PACKAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

function readOrCreatePackageId(projectDir) {
  const filePath = path.join(projectDir, PACKAGE_ID_FILE)
  try {
    const existing = fs.readFileSync(filePath, 'utf8').trim()
    if (PACKAGE_ID_PATTERN.test(existing)) return existing
  } catch {
    // 首次打包：下面生成并落盘
  }
  const generated = crypto.randomUUID()
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, generated, 'utf8')
  } catch {
    // 只读目录：仍返回生成的 id（本次打包可继续），只是无法在项目内记住
  }
  return generated
}

function buildManifest(projectDir, sceneIds) {
  const tlorPath = path.join(projectDir, 'Project.tlor')
  let title = path.basename(projectDir)
  let version = '1.0'
  let versionCode = '1'
  let companyName = ''
  let ratingSystem = ''
  let ratingValue = ''
  let projectEntryScene = ''
  try {
    const xml = fs.readFileSync(tlorPath, 'utf8')
    const read = (tag, fallback) => {
      const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'))
      return match ? match[1].trim() : fallback
    }
    title = read('title', title)
    version = read('version', version)
    versionCode = read('versionCode', versionCode)
    companyName = read('companyName', companyName)
    ratingSystem = read('ratingSystem', ratingSystem)
    ratingValue = read('ratingValue', ratingValue)
    projectEntryScene = readProjectEntryScene(xml)
  } catch {
    // Project.tlor 缺失时按目录名兜底，仍允许打包
  }

  const readIfExists = (relativePath) => {
    try {
      return fs.readFileSync(path.join(projectDir, relativePath), 'utf8')
    } catch {
      return null
    }
  }

  const assemblies = []
  const assembliesRoot = path.join(projectDir, 'Assemblies')
  if (fs.existsSync(assembliesRoot)) {
    for (const entry of fs.readdirSync(assembliesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const manifestRelative = `Assemblies/${entry.name}/assembly.json`
      const raw = readIfExists(manifestRelative)
      if (!raw) continue
      try {
        const parsed = JSON.parse(raw)
        const entryRelative = String(parsed.entry || `Assemblies/${entry.name}/index.js`)
        const entryPath = path.join(projectDir, entryRelative)
        if (!fs.existsSync(entryPath)) {
          throw new PackageError(`程序集入口不存在: ${entryRelative}`)
        }
        const entryBytes = fs.readFileSync(entryPath)
        assertAssemblySafety(entryRelative, entryBytes, '打包')
        assemblies.push({
          id: String(parsed.id || entry.name),
          version: String(parsed.version || '1.0.0'),
          entry: entryRelative,
          description: String(parsed.description || ''),
          permissions: Array.isArray(parsed.permissions) ? parsed.permissions : [],
          runtime: runtimeForAssemblyEntry(entryRelative),
          scanVerdict: 'allow',
        })
      } catch (error) {
        if (error instanceof PackageError) throw error
        throw new PackageError(`程序集清单解析失败: ${manifestRelative}`)
      }
    }
  }

  const releaseManifest = readIfExists('manifest.json')
  const releaseSettings = releaseManifest ? JSON.parse(releaseManifest) : null
  const uiLayout = readIfExists('UI/Theme/layout.json')
  const gallery = readIfExists('Settings/Player/gallery.json')
  const animations = readIfExists('Settings/Player/animations.json')
  return {
    formatVersion: FORMAT_VERSION,
    packageId: readOrCreatePackageId(projectDir),
    title,
    version,
    versionCode,
    companyName,
    rating: { system: ratingSystem, value: ratingValue },
    builtAt: new Date().toISOString(),
    engine: { minPlayerVersion: '1.0.0', format: 'vnpkg' },
    entryScene: resolveProjectEntryScene(sceneIds, projectEntryScene || releaseSettings?.entryScene),
    scenes: sceneIds,
    theme: {
      css: readIfExists('UI/Theme/theme.css'),
      js: readIfExists('UI/Theme/dialogue.js'),
      html: readIfExists('UI/Theme/index.html'),
      ...(uiLayout ? { layout: JSON.parse(uiLayout) } : {}),
    },
    assemblies,
    ...(gallery ? { gallery: normalizeGallery(JSON.parse(gallery)) } : {}),
    ...(animations ? { animations: JSON.parse(animations) } : {}),
    ...(releaseSettings?.saveAliases === undefined ? {} : { saveAliases: normalizeSaveAliases(releaseSettings.saveAliases, sceneIds) }),
  }
}

function normalizeGallery(value) {
  if (!Array.isArray(value)) throw new PackageError('画廊配置必须是数组', 'EBADMANIFEST')
  const seen = new Set()
  return value.map((entry) => {
    const id = String(entry?.id || '').trim()
    const image = normalizeEntryPath(String(entry?.image || ''))
    if (!id || seen.has(id) || !/^Assets\//i.test(image)) throw new PackageError(`画廊项目无效：${id || '缺少 id'}`, 'EBADMANIFEST')
    seen.add(id)
    const title = String(entry.title || id)
    const unlockKey = String(entry.unlockKey || '').trim()
    return { id, title, image, ...(unlockKey ? { unlockKey } : {}) }
  })
}

function normalizeSaveAliases(aliases, sceneIds) {
  const isRecord = (value) => value && typeof value === 'object' && !Array.isArray(value)
  const isNodeId = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 256
  if (!isRecord(aliases)) throw new PackageError('manifest.json 的 saveAliases 必须是按场景分组的对象', 'EBADMANIFEST')
  return Object.fromEntries(Object.entries(aliases).map(([sceneId, mappings]) => {
    if (!sceneIds.includes(sceneId) || !isRecord(mappings)) throw new PackageError(`存档映射的场景无效：${sceneId}`, 'EBADMANIFEST')
    for (const [from, to] of Object.entries(mappings)) {
      if (!isNodeId(from) || !isNodeId(to)) throw new PackageError(`存档映射需要有效的节点 ID：${sceneId}`, 'EBADMANIFEST')
    }
    return [sceneId, Object.fromEntries(Object.entries(mappings))]
  }))
}

function collectProjectFiles(projectDir) {
  const root = path.resolve(projectDir)
  const files = []
  const visit = async (absolutePath, relativePath) => {
    const entries = await fsp.readdir(absolutePath, { withFileTypes: true })
    for (const entry of entries) {
      const childAbsolute = path.join(absolutePath, entry.name)
      const childRelative = relativePath ? `${relativePath}/${entry.name}` : entry.name
      if (isScriptProjectFile(childRelative)) continue
      if (childRelative.toLowerCase() === PLAYER_INTERFACE_FILE.toLowerCase()) continue
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRECTORIES.has(entry.name.toLowerCase()) || entry.name.startsWith('.vnpkg-')) continue
        await visit(childAbsolute, childRelative)
      } else if (entry.isFile()) {
        // 编辑器签名身份及其备份即使被复制到了工程的其他目录也不应交付。
        if (/^releasekeys\.json(?:\..+)?$/i.test(entry.name)) continue
        const isProjectScene = relativePath === MAIN_SCENE_DIRECTORY && isSceneFilename(entry.name)
        if (!isProjectScene && (EXCLUDED_FILES.has(entry.name.toLowerCase()) || entry.name.startsWith('.')
          || /\.(prev|tmp)$/i.test(entry.name) || /\.backup/i.test(entry.name))) continue
        files.push({ absolutePath: childAbsolute, relativePath: normalizeEntryPath(childRelative) })
      }
    }
  }
  return visit(root, '').then(() => files.sort((left, right) => left.relativePath.localeCompare(right.relativePath)))
}

function scanSceneIds(projectDir) {
  const scriptsDir = path.join(projectDir, MAIN_SCENE_DIRECTORY)
  try {
    return collectSceneFiles(scriptsDir, fs.readdirSync(scriptsDir, { withFileTypes: true })).map(scene => scene.id)
  } catch {
    return []
  }
}

function deriveChunkNonce(baseNonce, chunkIndex) {
  const nonce = Buffer.from(baseNonce)
  const last = (nonce.readUInt32BE(8) ^ (chunkIndex >>> 0)) >>> 0
  nonce.writeUInt32BE(last, 8)
  return nonce
}

function sanitizeLorForRelease(rawText) {
  let doc
  try {
    doc = JSON.parse(rawText)
  } catch {
    return Buffer.from(rawText, 'utf8')
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return Buffer.from(rawText, 'utf8')
  const cleaned = { ...doc }
  // 发行包不携带可读 VNS 原始剧本源与编辑器画布辅助字段，仅保留 Player 运行所需图数据
  delete cleaned.vns
  if (Array.isArray(cleaned.nodes)) {
    cleaned.nodes = cleaned.nodes.map((node) => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return node
      const next = {}
      for (const [key, value] of Object.entries(node)) {
        if (!EDITOR_ONLY_NODE_KEYS.has(key)) next[key] = value
      }
      return next
    })
  }
  return Buffer.from(JSON.stringify(cleaned), 'utf8')
}

function sanitizeCharactersManifestForRelease(rawText) {
  let parsed
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return Buffer.from(rawText, 'utf8')
  }
  if (!parsed || !Array.isArray(parsed.characters)) return Buffer.from(rawText, 'utf8')
  const cleaned = {
    ...parsed,
    characters: parsed.characters.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry
      const next = { ...entry }
      delete next.note
      return next
    }),
  }
  return Buffer.from(JSON.stringify(cleaned), 'utf8')
}

function stripPngMetadataChunks(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return buffer
  }
  const chunks = [PNG_SIGNATURE]
  let offset = 8
  let modified = false
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const end = offset + 12 + length
    if (end > buffer.length) return buffer
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii')
    if (PNG_STRIP_CHUNKS.has(type)) {
      modified = true
    } else {
      chunks.push(buffer.subarray(offset, end))
    }
    offset = end
    if (type === 'IEND') break
  }
  return modified ? Buffer.concat(chunks) : buffer
}

function collectReferencedAssetPaths(value, sink) {
  if (typeof value === 'string') {
    const matches = value.match(/(?:Assets|UI)\/[A-Za-z0-9_\-./\u4e00-\u9fff% ()+@]+/g)
    if (matches) {
      for (const raw of matches) {
        const cleaned = raw.replace(/['"),;]+$/, '')
        try {
          sink.add(normalizeEntryPath(decodeURIComponent(cleaned)))
        } catch {
          try { sink.add(normalizeEntryPath(cleaned)) } catch { /* ignore */ }
        }
      }
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectReferencedAssetPaths(item, sink)
    return
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) collectReferencedAssetPaths(entry, sink)
  }
}

function collectCssUrlPaths(cssText, cssRelativePath, sink) {
  const cssDir = path.posix.dirname(cssRelativePath)
  const re = /url\(\s*['"]?([^'")]+)['"]?\s*\)/gi
  let m
  while ((m = re.exec(cssText)) !== null) {
    const raw = m[1].trim()
    if (!raw || /^(data:|https?:|blob:|#)/i.test(raw)) continue
    const stripped = raw.split(/[?#]/)[0].replace(/^\/api\/player\/asset\//i, '').replace(/^\/+/, '')
    const candidates = [
      stripped,
      path.posix.normalize(path.posix.join(cssDir, stripped)),
      path.posix.normalize(path.posix.join('UI', stripped)),
    ]
    for (const candidate of candidates) {
      try {
        sink.add(normalizeEntryPath(decodeURIComponent(candidate)))
      } catch {
        try { sink.add(normalizeEntryPath(candidate)) } catch { /* ignore */ }
      }
    }
  }
}

async function pruneUnusedProjectFiles(files, manifest, playerInterface) {
  const referenced = new Set()
  collectReferencedAssetPaths(manifest, referenced)
  if (playerInterface) collectReferencedAssetPaths(playerInterface, referenced)
  for (const file of files) {
    const lower = file.relativePath.toLowerCase()
    if (lower.startsWith('scripts/main/') && lower.endsWith('.lor')
      || lower === 'assets/characters/manifest.resona'
      || lower === 'assets/emoji/manifest.resona'
      || lower.startsWith('ui/theme/')
      || lower.startsWith('locales/')
      || lower === 'project.tlor') {
      const text = file.data ? file.data.toString('utf8') : await fsp.readFile(file.absolutePath, 'utf8')
      collectReferencedAssetPaths(text, referenced)
      if (lower.endsWith('.css')) collectCssUrlPaths(text, file.relativePath, referenced)
    }
  }
  const kept = []
  const pruned = []
  for (const file of files) {
    const p = file.relativePath
    const lower = p.toLowerCase()
    // 工程说明已编译进 manifest，剧本已转换为场景图。原稿、制作工程和旧包不交付。
    if (lower === 'project.tlor' || /\.(?:vns|vnpkg|psd|psb|kra|xcf|blend|aep|prproj|pdb|(?:[cm]?js|css)\.map)$/i.test(p)) {
      pruned.push(p)
      continue
    }
    const isPrunableAsset = (lower.startsWith('assets/') && !['assets/characters/manifest.resona', 'assets/emoji/manifest.resona'].includes(lower) && !lower.startsWith('assets/customscripts/'))
      || (lower.startsWith('ui/') && !lower.startsWith('ui/theme/') && !/^ui\/images\/icon\.(ico|icns|png)$/i.test(p))
    if (!isPrunableAsset || referenced.has(p)) {
      kept.push(file)
    } else {
      pruned.push(p)
    }
  }
  return { files: kept, pruned }
}

async function readFileBytesForPack(file) {
  const raw = file.data ? Buffer.from(file.data) : await fsp.readFile(file.absolutePath)
  const lower = file.relativePath.toLowerCase()
  if (lower.startsWith('scripts/main/') && lower.endsWith('.lor')) {
    return sanitizeLorForRelease(raw.toString('utf8'))
  }
  if (lower === 'assets/characters/manifest.resona') {
    return sanitizeCharactersManifestForRelease(raw.toString('utf8'))
  }
  if (lower.endsWith('.png')) {
    return stripPngMetadataChunks(raw)
  }
  return raw
}

async function writeChunkedMediaEntry({ fileKey, baseNonce, relativePath, sourceBuffer, payloadPath }) {
  const rawSize = sourceBuffer.length
  if (rawSize > MAX_ENTRY_BYTES - GCM_TAG_LENGTH) {
    throw new PackageError(`文件超过 VNPKG 单条目上限：${relativePath}`, 'EENTRYTOOLARGE')
  }
  const chunkCount = Math.max(1, Math.ceil(rawSize / MEDIA_CHUNK_BYTES))
  const handle = await fsp.open(payloadPath, 'a')
  let encryptedBytes = 0
  try {
    for (let index = 0; index < chunkCount; index += 1) {
      const start = index * MEDIA_CHUNK_BYTES
      const slice = sourceBuffer.subarray(start, Math.min(rawSize, start + MEDIA_CHUNK_BYTES))
      const nonce = deriveChunkNonce(baseNonce, index)
      const aad = Buffer.from(`VNPKG/v2/c:${relativePath}:${index}`, 'utf8')
      const blob = encryptBlob(fileKey, nonce, slice, aad)
      await handle.write(blob)
      encryptedBytes += blob.length
    }
  } finally {
    await handle.close()
  }
  return { encryptedBytes, rawSize, chunkSize: MEDIA_CHUNK_BYTES }
}

async function writePackageFiles({ files, outputPath, manifest, headerPrefix, envelope, contentKey, entriesKey, verify, signingPrivateKeyDer = null, chunkedMedia = false }) {
  const outputDirectory = path.dirname(path.resolve(outputPath))
  await fsp.mkdir(outputDirectory, { recursive: true })
  const workspace = await fsp.mkdtemp(path.join(outputDirectory, '.vnpkg-'))
  const payloadPath = path.join(workspace, 'payload')
  const stagedPackage = path.join(workspace, 'package')
  const entryRecords = []
  let offset = 0
  try {
    for (const file of files) {
      const nonce = crypto.randomBytes(12)
      const ext = path.extname(file.relativePath).toLowerCase()
      const compressed = COMPRESSIBLE_EXTENSIONS.has(ext)
      const useChunkedMedia = Boolean(chunkedMedia && !compressed && MEDIA_EXTENSIONS.has(ext))
      const fileKey = deriveFileKey(contentKey, entriesKey, file.relativePath)

      if (useChunkedMedia) {
        const plainBytes = await readFileBytesForPack(file)
        const { encryptedBytes, rawSize, chunkSize } = await writeChunkedMediaEntry({
          fileKey,
          baseNonce: nonce,
          relativePath: file.relativePath,
          sourceBuffer: plainBytes,
          payloadPath,
        })
        entryRecords.push({ p: file.relativePath, n: nonce.toString('base64'), o: String(offset), s: encryptedBytes, z: 0, u: rawSize, c: chunkSize })
        offset += encryptedBytes
        continue
      }

      const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, nonce)
      cipher.setAAD(Buffer.from(`VNPKG/v1/f:${file.relativePath}`, 'utf8'))
      const needsTransform = !file.data && (
        (file.relativePath.toLowerCase().startsWith('scripts/main/') && ext === '.lor')
        || file.relativePath.toLowerCase() === 'assets/characters/manifest.resona'
        || ext === '.png'
      )
      const source = file.data
        ? Readable.from([file.data])
        : (needsTransform ? Readable.from([await readFileBytesForPack(file)]) : fs.createReadStream(file.absolutePath))
      let rawSize = 0
      const count = new Transform({
        transform(chunk, _encoding, done) {
          rawSize += chunk.length
          const limit = compressed ? MAX_PLAINTEXT_BYTES : MAX_ENTRY_BYTES - GCM_TAG_LENGTH
          done(rawSize > limit ? new PackageError(`文件超过 VNPKG 单条目上限：${file.relativePath}`, 'EENTRYTOOLARGE') : null, chunk)
        },
      })
      const target = fs.createWriteStream(payloadPath, { flags: 'a' })
      await pipeline(source, count, ...(compressed ? [zlib.createGzip({ level: 9 })] : []), cipher, target)
      const tag = cipher.getAuthTag()
      await fsp.appendFile(payloadPath, tag)
      entryRecords.push({ p: file.relativePath, n: nonce.toString('base64'), o: String(offset), s: target.bytesWritten, z: compressed ? 1 : 0, u: rawSize })
      offset += target.bytesWritten + tag.length
    }

    const directory = Buffer.from(JSON.stringify({ packageId: manifest.packageId, verify: verify.toString('base64'), entries: entryRecords }), 'utf8')
    const directoryNonce = crypto.randomBytes(12)
    const ciphertext = encryptBlob(entriesKey, directoryNonce, directory, Buffer.concat([headerPrefix, Buffer.from('VNPKG/v1/entries')]))
    if (ciphertext.length > MAX_ENTRIES_BYTES) throw new PackageError('文件清单超过 VNPKG 容量上限', 'EENTRIESTOOLARGE')
    const directorySize = Buffer.alloc(4)
    directorySize.writeUInt32LE(ciphertext.length)
    const headerCore = Buffer.concat([headerPrefix, envelope, directoryNonce, directorySize, ciphertext])
    let signature = Buffer.alloc(0)
    if (signingPrivateKeyDer) {
      const signingKey = crypto.createPrivateKey({ key: signingPrivateKeyDer, format: 'der', type: 'pkcs8' })
      signature = crypto.sign(null, headerCore, signingKey)
    }
    const header = signature.length > 0 ? Buffer.concat([headerCore, signature]) : headerCore
    await fsp.writeFile(stagedPackage, header)
    await pipeline(fs.createReadStream(payloadPath), fs.createWriteStream(stagedPackage, { flags: 'a' }))
    await fsp.rename(stagedPackage, outputPath)
    return { fileCount: entryRecords.length, totalBytes: header.length + offset }
  } finally {
    await fsp.rm(workspace, { recursive: true, force: true }).catch(() => {})
  }
}

async function packProject({
  projectDir,
  outputPath,
  passphrase = null,
  manifest: manifestOverride = null,
  rid,
  formatVersion = null,
  recipientPublicKeyRaw = null,
  signingPrivateKeyDer = null,
  chunkedMedia = false,
  pruneUnusedAssets = false,
}) {
  const root = path.resolve(projectDir)
  if (!(await fsp.stat(path.join(root, 'Project.tlor')).then(() => true).catch(() => false))) {
    throw new PackageError(`目标目录不是 Visunovia 项目（缺少 Project.tlor）: ${root}`)
  }

  const sceneIds = scanSceneIds(root)
  let manifest = buildManifest(root, sceneIds)
  const projectEntryScene = manifest.entryScene
  const resolvedOutput = path.resolve(outputPath)
  let files = (await collectProjectFiles(root)).filter((file) => file.absolutePath !== resolvedOutput)
  const playerInterface = await readPlayerInterfaceFile(root)
  const embeddedManifestIndex = files.findIndex((file) => file.relativePath === 'manifest.json')
  if (embeddedManifestIndex >= 0) {
    const [entry] = files.splice(embeddedManifestIndex, 1)
    const authored = JSON.parse(await fsp.readFile(entry.absolutePath, 'utf8'))
    if (!authored || typeof authored !== 'object' || Array.isArray(authored)) throw new PackageError('manifest.json 必须是对象', 'EBADMANIFEST')
    manifest = { ...manifest, ...authored, theme: { ...manifest.theme, ...authored.theme } }
  }
  if (manifestOverride) manifest = { ...manifest, ...manifestOverride }
  manifest.scenes = sceneIds
  manifest.entryScene = manifestOverride?.entryScene ?? projectEntryScene
  if (!PACKAGE_ID_PATTERN.test(String(manifest.packageId || '')) || !Array.isArray(manifest.scenes)
    || new Set(manifest.scenes).size !== manifest.scenes.length || manifest.scenes.some((id) => !sceneIds.includes(id))
    || (manifest.scenes.length > 0 && !manifest.scenes.includes(manifest.entryScene))
    || typeof manifest.title !== 'string' || typeof manifest.version !== 'string') {
    throw new PackageError('发行清单的包标识、标题、版本或入口场景无效', 'EBADMANIFEST')
  }
  if (manifest.saveAliases !== undefined) manifest.saveAliases = normalizeSaveAliases(manifest.saveAliases, manifest.scenes)
  if (manifest.gallery !== undefined) manifest.gallery = normalizeGallery(manifest.gallery)
  const vnscriptFiles = await compileReleaseScripts(root, { rid })
  const scriptIndex = vnscriptFiles.find((file) => file.relativePath === BUNDLE_INDEX)
  const scriptRefs = new Set(Object.keys(scriptIndex ? JSON.parse(scriptIndex.data.toString('utf8')).refs : {}))
  // SEC-4：打包时扫描全部可执行内容（主题 JS / CustomScripts / 场景内联脚本 /
  // scriptRef 指向的真实脚本文件）。
  const fileIndex = new Map(files.map((file) => [file.relativePath, file]))
  const scannedScripts = new Set()
  const scanScriptOnce = async (entryPath, target) => {
    if (scannedScripts.has(entryPath)) return
    scannedScripts.add(entryPath)
    assertJsScriptSafety(entryPath, await fsp.readFile(target.absolutePath, 'utf8'), '打包')
  }
  for (const file of files) {
    if (/^UI\/Theme\/[^/]+\.js$/i.test(file.relativePath)) {
      assertJsScriptSafety(file.relativePath, await fsp.readFile(file.absolutePath, 'utf8'), '打包')
    }
    if (file.relativePath.startsWith('Assets/CustomScripts/') && /\.(actelia|js|mjs|csx)$/i.test(file.relativePath)) {
      await scanScriptOnce(file.relativePath, file)
    }
    if (file.relativePath.startsWith('Scripts/Main/') && file.relativePath.toLowerCase().endsWith('.lor')) {
      let document = null
      try { document = JSON.parse(await fsp.readFile(file.absolutePath, 'utf8')) } catch { continue }
      for (const node of Array.isArray(document?.nodes) ? document.nodes : []) {
        if (String(node?.type || '') !== 'CustomEventNode') continue
        const code = String(node?.data?.code || '')
        if (code.trim() && !isVnScriptRef(node.data?.scriptRef)) assertJsScriptSafety(`${file.relativePath}#${node.id || ''}`, code, '打包')
      }
      for (const { nodeId, scriptRef } of collectCustomEventScriptRefs(document)) {
        if (isVnScriptRef(scriptRef)) {
          if (!scriptRefs.has(String(scriptRef).replace(/\\/g, '/'))) {
            throw new PackageError(`${file.relativePath} 的事件 ${nodeId} 引用了未编译的 VNScript：${scriptRef}`, 'EVNSCRIPTREF')
          }
          continue
        }
        for (const candidate of customScriptCandidates(scriptRef, nodeId)) {
          let normalized
          try {
            normalized = normalizeEntryPath(candidate)
          } catch {
            continue
          }
          const target = fileIndex.get(normalized)
          if (!target) continue
          await scanScriptOnce(normalized, target)
        }
      }
    }
  }
  let prunedAssets = []
  if (pruneUnusedAssets) {
    const prunedResult = await pruneUnusedProjectFiles(files, manifest, playerInterface)
    files = prunedResult.files
    prunedAssets = prunedResult.pruned
  }
  files.unshift({ relativePath: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') })
  if (playerInterface) {
    const data = Buffer.from(serializePlayerInterface(playerInterface), 'utf8')
    files.push({ relativePath: PLAYER_INTERFACE_FILE, data })
  }
  files.push(...vnscriptFiles)

  const resolvedVersion = formatVersion ?? ((recipientPublicKeyRaw || signingPrivateKeyDer || chunkedMedia) ? FORMAT_VERSION_V2 : FORMAT_VERSION)
  const contentKey = crypto.randomBytes(32)
  const entriesKey = crypto.randomBytes(32)
  const verify = crypto.createHmac('sha256', contentKey).update('VNPKG/v1/verify').digest()
  const scryptSalt = crypto.randomBytes(16)
  const ephemeral = crypto.generateKeyPairSync('x25519')
  const ephemeralPublicRaw = ephemeral.publicKey.export({ type: 'spki', format: 'der' }).subarray(12)
  const targetPublicKeyRaw = recipientPublicKeyRaw || require('./keys.cjs').PUBLIC_KEY_RAW
  const recipientPublic = crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), targetPublicKeyRaw]),
    format: 'der',
    type: 'spki',
  })
  const sharedSecret = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipientPublic })

  let headerFlags = passphrase ? FLAG_PASSPHRASE : 0
  if (resolvedVersion >= FORMAT_VERSION_V2 && signingPrivateKeyDer) headerFlags |= FLAG_SIGNED
  if (resolvedVersion >= FORMAT_VERSION_V2 && chunkedMedia) headerFlags |= FLAG_CHUNKED_MEDIA
  const headerPrefix = Buffer.alloc(HEADER_FIXED_SIZE)
  MAGIC.copy(headerPrefix, 0)
  headerPrefix[4] = resolvedVersion
  headerPrefix[5] = headerFlags
  ephemeralPublicRaw.copy(headerPrefix, 6)
  scryptSalt.copy(headerPrefix, 38)

  const kek = deriveKek(sharedSecret, scryptSalt, passphrase)
  const envelopeNonce = crypto.randomBytes(12)
  envelopeNonce.copy(headerPrefix, 54)
  // 信封明文恒为 cek(32)+entriesKey(32)+verify(32)=96，密文长度可先写进头部参与 AAD
  headerPrefix.writeUInt32LE(96 + GCM_TAG_LENGTH, 66)
  const envelopePlain = Buffer.concat([contentKey, entriesKey, verify])
  let written
  try {
    const envelope = encryptBlob(kek, envelopeNonce, envelopePlain, headerPrefix)
    written = await writePackageFiles({
      files,
      outputPath: resolvedOutput,
      manifest,
      headerPrefix,
      envelope,
      contentKey,
      entriesKey,
      verify,
      signingPrivateKeyDer: resolvedVersion >= FORMAT_VERSION_V2 ? signingPrivateKeyDer : null,
      chunkedMedia: resolvedVersion >= FORMAT_VERSION_V2 && Boolean(chunkedMedia),
    })
  } finally {
    for (const key of [sharedSecret, kek, envelopePlain, contentKey, entriesKey]) key.fill(0)
  }
  return {
    outputPath: resolvedOutput,
    packageId: manifest.packageId,
    formatVersion: resolvedVersion,
    signed: Boolean(resolvedVersion >= FORMAT_VERSION_V2 && signingPrivateKeyDer),
    chunkedMedia: Boolean(resolvedVersion >= FORMAT_VERSION_V2 && chunkedMedia),
    prunedAssets,
    ...written,
    requiresScriptHost: scriptRefs.size > 0,
    manifest,
  }
}

class VnpkgReader {
  #material

  constructor(filePath, handle, payloadOffset, entries, keyMaterial, { fileSize = Number.POSITIVE_INFINITY } = {}) {
    this.filePath = filePath
    this.handle = handle
    this.packageId = entries.packageId
    this.verify = Buffer.from(entries.verify, 'base64')
    this.payloadOffset = payloadOffset
    this.fileSize = fileSize
    this.entryMap = new Map(entries.entries.map((entry) => [entry.p, entry]))
    this.#material = keyMaterial
    this._mediaCache = new MediaRangeCache((name, filename) => this._decryptMediaToFile(name, filename))
  }

  list() {
    return Array.from(this.entryMap.keys()).sort()
  }

  has(entryPath) {
    return this.entryMap.has(normalizeEntryPath(entryPath))
  }

  _entry(entryPath) {
    const normalized = normalizeEntryPath(entryPath)
    const entry = this.entryMap.get(normalized)
    if (!entry) throw new PackageError(`包内不存在: ${normalized}`, 'ENOENTRY')
    return { normalized, entry }
  }

  _entryExtent(normalized, entry) {
    // BUG-PKG-OFFSET-1：偏移也来自可伪造的 entries 表。NaN/负数在旧实现里能穿过
    // 下面两个范围比较（NaN 比较恒为 false），把异常值直接送进 fs.read。
    const entryOffset = Number(entry.o)
    if (!Number.isInteger(entryOffset) || entryOffset < 0) {
      throw new PackageError(`条目偏移字段非法: ${normalized}`, 'EBADENTRY')
    }
    const blobStart = this.payloadOffset + entryOffset
    const isChunked = Number(entry.c) > 0
    const blobLength = isChunked ? Number(entry.s) : Number(entry.s) + GCM_TAG_LENGTH
    // PKG-2：长度字段来自（可伪造的）entries 表，必须先对账文件大小
    if (!Number.isSafeInteger(blobLength) || blobLength < GCM_TAG_LENGTH || blobLength > MAX_ENTRY_BYTES) {
      throw new PackageError(`条目长度字段非法: ${normalized}`, 'EBADENTRY')
    }
    if (blobStart < this.payloadOffset || blobStart + blobLength > this.fileSize) {
      throw new PackageError(`条目长度超出文件范围: ${normalized}`, 'ETRUNCATED')
    }
    return { blobStart, blobLength, isChunked }
  }

  _chunkLayout(normalized, entry, blobStart, blobLength) {
    const chunkSize = Number(entry.c)
    const rawSize = Number(entry.u)
    if (!Number.isInteger(chunkSize) || chunkSize < 1024 || chunkSize > 16 * 1024 * 1024
      || !Number.isSafeInteger(rawSize) || rawSize < 0) {
      throw new PackageError(`分块条目元数据非法: ${normalized}`, 'EBADENTRY')
    }
    const chunkCount = Math.max(1, Math.ceil(rawSize / chunkSize))
    const expectedEncrypted = rawSize + chunkCount * GCM_TAG_LENGTH
    if (blobLength !== expectedEncrypted) {
      throw new PackageError(`分块条目长度与声明不符: ${normalized}`, 'EBADENTRY')
    }
    return { chunkSize, rawSize, chunkCount, blobStart }
  }

  async _decryptMediaChunk(normalized, entry, layout, chunkIndex, fileKey, baseNonce) {
    const plainStart = chunkIndex * layout.chunkSize
    const plainLen = Math.min(layout.chunkSize, Math.max(0, layout.rawSize - plainStart))
    const encStart = layout.blobStart + chunkIndex * (layout.chunkSize + GCM_TAG_LENGTH)
    const encLen = plainLen + GCM_TAG_LENGTH
    const blob = Buffer.alloc(encLen)
    const { bytesRead } = await this.handle.read(blob, 0, encLen, encStart)
    if (bytesRead !== encLen) throw new PackageError(`包数据被截断: ${normalized}`, 'ETRUNCATED')
    const nonce = deriveChunkNonce(baseNonce, chunkIndex)
    const aad = Buffer.from(`VNPKG/v2/c:${normalized}:${chunkIndex}`, 'utf8')
    try {
      return decryptBlob(fileKey, nonce, blob, aad)
    } catch {
      throw new PackageError(`媒体分块解密失败或数据被篡改: ${normalized}`, 'EBADCRYPT')
    }
  }

  async _decryptEntry(entryPath, { maxBytes } = {}) {
    const { normalized, entry } = this._entry(entryPath)
    const { blobStart, blobLength, isChunked } = this._entryExtent(normalized, entry)
    const declaredSize = Number(entry.u)
    if (isChunked) {
      const layout = this._chunkLayout(normalized, entry, blobStart, blobLength)
      if (maxBytes !== undefined && layout.rawSize > maxBytes) {
        throw new PackageError(`条目超过读取上限: ${normalized}`, 'EBADENTRY')
      }
      const fileKey = deriveFileKey(this.#material.contentKey, this.#material.entriesKey, normalized)
      const baseNonce = Buffer.from(entry.n, 'base64')
      const chunks = []
      for (let i = 0; i < layout.chunkCount; i += 1) {
        chunks.push(await this._decryptMediaChunk(normalized, entry, layout, i, fileKey, baseNonce))
      }
      return Buffer.concat(chunks, layout.rawSize)
    }
    // gzip output can be marginally larger than its source, including gzip headers.
    if (maxBytes !== undefined && (blobLength > maxBytes + GCM_TAG_LENGTH + (entry.z ? 1024 : 0)
      || !Number.isSafeInteger(declaredSize) || declaredSize <= 0 || declaredSize > maxBytes)) {
      throw new PackageError(`条目超过读取上限: ${normalized}`, 'EBADENTRY')
    }
    const blob = Buffer.alloc(blobLength)
    const { bytesRead } = await this.handle.read(blob, 0, blobLength, blobStart)
    if (bytesRead !== blobLength) throw new PackageError(`包数据被截断: ${normalized}`, 'ETRUNCATED')
    const contentKeyMaterial = this.#material
    const fileKey = deriveFileKey(contentKeyMaterial.contentKey, contentKeyMaterial.entriesKey, normalized)
    const aad = Buffer.concat([Buffer.from(`VNPKG/v1/f:${normalized}`, 'utf8')])
    let plain
    try {
      plain = decryptBlob(fileKey, Buffer.from(entry.n, 'base64'), blob, aad)
    } catch {
      throw new PackageError(`解密失败或数据被篡改: ${normalized}`, 'EBADCRYPT')
    }
    // PKG-4：gzip 炸弹防线——解压上限取条目声明的原始大小（u），且解压结果必须对得上
    if (!entry.z) return plain
    const cap = Number.isFinite(declaredSize) && declaredSize > 0 ? declaredSize : MAX_PLAINTEXT_BYTES
    if (cap > MAX_PLAINTEXT_BYTES) throw new PackageError(`条目声明大小超过上限: ${normalized}`, 'EBADENTRY')
    let plainBuffer
    try {
      plainBuffer = zlib.gunzipSync(plain, { maxOutputLength: cap })
    } catch {
      throw new PackageError(`解压失败（数据损坏或声明大小不符）: ${normalized}`, 'EBADCRYPT')
    }
    if (Number.isFinite(declaredSize) && declaredSize > 0 && plainBuffer.length !== declaredSize) {
      throw new PackageError(`条目解压后大小与声明不符: ${normalized}`, 'EBADENTRY')
    }
    return plainBuffer
  }

  async read(entryPath, options) {
    return this._decryptEntry(entryPath, options)
  }

  async readText(entryPath) {
    return (await this._decryptEntry(entryPath)).toString('utf8')
  }

  async readJson(entryPath) {
    return JSON.parse(await this.readText(entryPath))
  }

  // Range 读取（媒体流式播放），[start, end] 为闭区间，与 HTTP Range 语义一致。
  // GCM 认证覆盖整段密文，前缀无法独立认证，因此按整体解密后切片：
  // 对包内数 MB 量级的音频/图片成本可接受；超大视频的 seek 会退化为线性解密。
  async readRange(entryPath, start, end) {
    const { normalized } = this._entry(entryPath)
    const whole = await this._decryptEntry(normalized)
    // PKG-12：裁剪请求范围到条目实际大小，避免越界切片放大内存
    const safeStart = Math.max(0, Math.min(Number(start) || 0, whole.length - 1))
    const safeEnd = Math.max(safeStart, Math.min(Number(end) || 0, whole.length - 1))
    return whole.subarray(safeStart, safeEnd + 1)
  }

  async _decryptMediaToFile(name, filename) {
    const { normalized, entry } = this._entry(name)
    const { blobStart, blobLength } = this._entryExtent(normalized, entry)
    const ciphertextSize = blobLength - GCM_TAG_LENGTH
    const tag = Buffer.alloc(GCM_TAG_LENGTH)
    const tagOffset = blobStart + ciphertextSize
    const { bytesRead } = await this.handle.read(tag, 0, tag.length, tagOffset)
    if (bytesRead !== tag.length) throw new PackageError(`包数据被截断: ${normalized}`, 'ETRUNCATED')
    const key = deriveFileKey(this.#material.contentKey, this.#material.entriesKey, normalized)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(entry.n, 'base64'))
    decipher.setAAD(Buffer.from(`VNPKG/v1/f:${normalized}`, 'utf8'))
    decipher.setAuthTag(tag)
    const handle = this.handle
    const read = async function* () {
      let position = blobStart
      while (position < tagOffset) {
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, tagOffset - position))
        const result = await handle.read(chunk, 0, chunk.length, position)
        if (result.bytesRead === 0) throw new PackageError(`包数据被截断: ${normalized}`, 'ETRUNCATED')
        position += result.bytesRead
        yield chunk.subarray(0, result.bytesRead)
      }
    }
    try {
      // Only return a cache file after the entire entry's GCM tag has verified.
      await pipeline(Readable.from(read()), decipher, fs.createWriteStream(filename, { flags: 'wx', mode: 0o600 }))
    } catch (error) {
      if (error.code) throw error
      throw new PackageError(`媒体解密失败或数据被篡改: ${normalized}`, 'EBADCRYPT')
    }
    return ciphertextSize
  }

  async openMediaRange(entryPath, start, end) {
    const { normalized, entry } = this._entry(entryPath)
    if (Number(entry.c) > 0) {
      // VNPKG v2 分块 AEAD：纯内存按块流式解密，零明文落盘到系统 Temp 目录
      const { blobStart, blobLength } = this._entryExtent(normalized, entry)
      const layout = this._chunkLayout(normalized, entry, blobStart, blobLength)
      if (layout.rawSize === 0) return { stream: Readable.from([]), length: 0 }
      const safeStart = Math.max(0, Math.min(Math.trunc(Number(start) || 0), layout.rawSize - 1))
      const safeEnd = Math.max(safeStart, Math.min(Math.trunc(Number(end) || 0), layout.rawSize - 1))
      const firstChunk = Math.floor(safeStart / layout.chunkSize)
      const lastChunk = Math.floor(safeEnd / layout.chunkSize)
      const fileKey = deriveFileKey(this.#material.contentKey, this.#material.entriesKey, normalized)
      const baseNonce = Buffer.from(entry.n, 'base64')
      const reader = this
      const stream = Readable.from((async function* () {
        for (let i = firstChunk; i <= lastChunk; i += 1) {
          const plain = await reader._decryptMediaChunk(normalized, entry, layout, i, fileKey, baseNonce)
          const chunkStart = i * layout.chunkSize
          const sliceStart = i === firstChunk ? safeStart - chunkStart : 0
          const sliceEnd = i === lastChunk ? safeEnd - chunkStart + 1 : plain.length
          yield plain.subarray(sliceStart, sliceEnd)
        }
      })())
      return { stream, length: safeEnd - safeStart + 1 }
    }
    if (!entry.z) return this._mediaCache.open(normalized, start, end)
    const buffer = await this.readRange(normalized, start, end)
    return { stream: Readable.from(buffer), length: buffer.length }
  }

  async close() {
    await this._mediaCache.close()
    this.#material?.contentKey.fill(0)
    this.#material?.entriesKey.fill(0)
    this.#material = null
    if (this.handle) {
      await this.handle.close().catch(() => {})
      this.handle = null
    }
  }

  // 原始（解压后）大小：打包时已记录于条目
  assetSize(entryPath) {
    const { entry } = this._entry(entryPath)
    return Number(entry.u ?? entry.s)
  }
}

function unwrapEnvelope(header, passphrase, privateKeyDer = null) {
  const { headerPrefix, envelope } = header
  const ephemeralPublicRaw = headerPrefix.subarray(6, 38)
  const scryptSalt = headerPrefix.subarray(38, 54)
  const envelopeNonce = headerPrefix.subarray(54, 66)
  const recipientPrivate = crypto.createPrivateKey({
    key: privateKeyDer || require('./keys.cjs').PRIVATE_KEY_DER(),
    format: 'der',
    type: 'pkcs8',
  })
  const ephemeralPublic = crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), ephemeralPublicRaw]),
    format: 'der',
    type: 'spki',
  })
  const sharedSecret = crypto.diffieHellman({ privateKey: recipientPrivate, publicKey: ephemeralPublic })
  const kek = deriveKek(sharedSecret, scryptSalt, passphrase)
  let plain
  try {
    plain = decryptBlob(kek, envelopeNonce, envelope, headerPrefix)
  } catch {
    throw new PackageError('无法解开封装密钥：这不是本 Player 可加载的包，或口令错误', 'EWRONGKEY')
  } finally {
    sharedSecret.fill(0)
    kek.fill(0)
  }
  return { contentKey: plain.subarray(0, 32), entriesKey: plain.subarray(32, 64), verify: plain.subarray(64, 96) }
}

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function loadPackage({
  packagePath,
  passphrase = null,
  privateKeyDer = null,
  publisherPublicKeyRaw = null,
  requireSignature = false,
  expectedSha256 = null,
  customHandle = null,
}) {
  const resolved = path.resolve(packagePath)
  if (expectedSha256 && !customHandle) {
    const actualSha256 = await computeFileSha256(resolved)
    if (actualSha256.toLowerCase() !== String(expectedSha256).toLowerCase()) {
      throw new PackageError('游戏包哈希校验失败，文件可能已被篡改或替换', 'EBADHASH')
    }
  }
  const handle = customHandle || await fsp.open(resolved, 'r')
  let unwrapped
  try {
    if ((requireSignature || publisherPublicKeyRaw != null)
      && (!Buffer.isBuffer(publisherPublicKeyRaw) || publisherPublicKeyRaw.length !== 32)) {
      throw new PackageError('验签需要可信的发行者公钥', 'EBADSIGNATURE')
    }
    const { size } = await handle.stat()
    if (size < HEADER_FIXED_SIZE + 16 + GCM_TAG_LENGTH) {
      throw new PackageError(`文件太小，不是 VNPKG 包: ${resolved}`)
    }
    const headerPrefix = Buffer.alloc(HEADER_FIXED_SIZE)
    await handle.read(headerPrefix, 0, HEADER_FIXED_SIZE, 0)
    if (!headerPrefix.subarray(0, 4).equals(MAGIC)) {
      throw new PackageError(`魔数不匹配，不是 VNPKG 包: ${resolved}`)
    }
    const version = headerPrefix[4]
    if (version !== FORMAT_VERSION && version !== FORMAT_VERSION_V2) {
      throw new PackageError(`不支持的包格式版本: ${version}（Player 支持 ${FORMAT_VERSION}~${FORMAT_VERSION_V2}）`, 'EBADVERSION')
    }
    const flags = headerPrefix[5]
    const needsPassphrase = (flags & FLAG_PASSPHRASE) !== 0
    const isSigned = version >= FORMAT_VERSION_V2 && (flags & FLAG_SIGNED) !== 0
    if (needsPassphrase && passphrase == null) {
      throw new PackageError('该包受口令保护，需要提供口令', 'EPASSPHRASE')
    }
    if ((requireSignature || publisherPublicKeyRaw) && !isSigned) {
      throw new PackageError('该包缺少发行者数字签名，拒绝加载', 'EBADSIGNATURE')
    }
    // PKG-2：信封明文恒为 96 字节（cek+entriesKey+verify）+ 16 字节 tag，
    // 长度字段必须恰好等于 112——这是在任何密钥校验之前就能完成的强校验
    const envelopeLength = headerPrefix.readUInt32LE(66)
    if (envelopeLength !== ENVELOPE_EXPECTED_LENGTH) {
      throw new PackageError(`信封长度字段非法（应为 ${ENVELOPE_EXPECTED_LENGTH}，实际 ${envelopeLength}）`, 'EBADFORMAT')
    }
    const signatureLength = isSigned ? ED25519_SIGNATURE_LENGTH : 0
    if (size < HEADER_FIXED_SIZE + envelopeLength + 16 + GCM_TAG_LENGTH + signatureLength) {
      throw new PackageError(`文件在信封/entries 区域被截断: ${resolved}`, 'ETRUNCATED')
    }
    const envelope = Buffer.alloc(envelopeLength)
    await handle.read(envelope, 0, envelopeLength, HEADER_FIXED_SIZE)

    const entriesOffset = HEADER_FIXED_SIZE + envelopeLength
    const entriesNonce = Buffer.alloc(12)
    await handle.read(entriesNonce, 0, 12, entriesOffset)
    const entriesLengthRaw = Buffer.alloc(4)
    await handle.read(entriesLengthRaw, 0, 4, entriesOffset + 12)
    const entriesLength = entriesLengthRaw.readUInt32LE(0)
    // PKG-2：entries 长度必须与文件实际大小对账，拒绝分配炸弹
    if (entriesLength <= 0 || entriesLength > MAX_ENTRIES_BYTES
      || HEADER_FIXED_SIZE + envelopeLength + 16 + entriesLength + signatureLength > size) {
      throw new PackageError(`entries 表长度字段与文件大小不符: ${entriesLength}`, 'ETRUNCATED')
    }
    const entriesBlob = Buffer.alloc(entriesLength)
    await handle.read(entriesBlob, 0, entriesBlob.length, entriesOffset + 16)

    if (isSigned) {
      const signature = Buffer.alloc(ED25519_SIGNATURE_LENGTH)
      await handle.read(signature, 0, ED25519_SIGNATURE_LENGTH, entriesOffset + 16 + entriesBlob.length)
      if (publisherPublicKeyRaw) {
        const pubKey = crypto.createPublicKey({
          key: Buffer.concat([ED25519_SPKI_PREFIX, publisherPublicKeyRaw]),
          format: 'der',
          type: 'spki',
        })
        const signedBody = Buffer.concat([headerPrefix, envelope, entriesNonce, entriesLengthRaw, entriesBlob])
        if (!crypto.verify(null, signedBody, pubKey, signature)) {
          throw new PackageError('发行者数字签名校验失败，包可能被重打包或篡改', 'EBADSIGNATURE')
        }
      }
    }

    const header = {
      headerPrefix,
      envelope,
      entriesNonce,
      entriesBlob,
      payloadOffset: entriesOffset + 16 + entriesBlob.length + signatureLength,
    }
    unwrapped = unwrapEnvelope(header, passphrase, privateKeyDer)
    const expectedVerify = crypto.createHmac('sha256', unwrapped.contentKey).update('VNPKG/v1/verify').digest()
    if (!expectedVerify.equals(unwrapped.verify)) {
      throw new PackageError('包校验值不匹配', 'EBADVERIFY')
    }
    const entriesAad = Buffer.concat([headerPrefix, Buffer.from('VNPKG/v1/entries', 'utf8')])
    let entries
    try {
      entries = JSON.parse(decryptBlob(unwrapped.entriesKey, entriesNonce, entriesBlob, entriesAad).toString('utf8'))
    } catch {
      throw new PackageError('包目录解密失败，数据可能被篡改', 'EBADENTRIES')
    }
    if (!expectedVerify.equals(Buffer.from(entries.verify, 'base64'))) {
      throw new PackageError('包校验值不匹配', 'EBADVERIFY')
    }

    const reader = new VnpkgReader(resolved, handle, header.payloadOffset, entries, {
      contentKey: unwrapped.contentKey,
      entriesKey: unwrapped.entriesKey,
    }, { fileSize: size })
    reader.manifest = await reader.readJson('manifest.json')
    // 装载前重扫：包内程序集即使打包时干净，也可能在分发链路上被替换
    // （或直接由第三方工具打包）。加密容器对外是黑盒，加载端必须自己把关。
    const assemblies = Array.isArray(reader.manifest.assemblies) ? reader.manifest.assemblies : []
    for (const assembly of assemblies) {
      const entryPath = String(assembly.entry || '')
      // P0-6a：入口扩展名先于「文件是否存在」校验——第三方工具打包的清单可能声明
      // 一个 .txt 入口；播放器照旧会用 new Function 执行它，不能靠「不存在」放行。
      if (!runtimeForAssemblyEntry(entryPath)) {
        throw new PackageError(
          `程序集入口必须是 ${ASSEMBLY_ENTRY_EXTENSIONS.join('/')} 之一，拒绝加载（${entryPath}）`,
          'EUNSAFEASSEMBLY',
        )
      }
      if (!reader.has(entryPath)) continue // 打包端已拒绝入口缺失的声明
      const bytes = await reader.read(entryPath)
      assertAssemblySafety(entryPath, bytes, '加载')
    }
    // SEC-4：不只是声明的 Assemblies——主题 JS、CustomScripts、场景内联脚本
    // 全都是可执行内容，加载时统一过一遍 JS 扫描器。
    await assertPackageScriptsSafety(reader)
    return reader
  } catch (error) {
    unwrapped?.contentKey.fill(0)
    unwrapped?.entriesKey.fill(0)
    await handle.close().catch(() => {})
    throw error
  }
}

module.exports = {
  PackageError,
  packProject,
  loadPackage,
  buildManifest,
  normalizeSaveAliases,
  scanSceneIds,
  normalizeEntryPath,
  // P0-6a：供测试直接验证入口白名单与 fail-closed 扫描
  runtimeForAssemblyEntry,
  assertAssemblySafety,
  // P0-6b：与 source.cjs 运行时共用的 scriptRef 解析（供测试直接验证候选顺序）
  customScriptCandidates,
  scriptRefBase,
  FORMAT_VERSION,
  FORMAT_VERSION_V2,
  computeFileSha256,
  sanitizeLorForRelease,
  sanitizeCharactersManifestForRelease,
  stripPngMetadataChunks,
}
