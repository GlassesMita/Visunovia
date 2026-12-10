// 插件清单（plugin.json / assembly.json）校验与权限词表。
//
// 安全模型：插件默认不可执行，只有通过静态安全扫描（见 il/scanner.cjs 与
// js/wasm 运行时的装载检查）后才会被注册；清单里声明过的权限是插件
// 能从宿主拿到的全部能力，未实现为可授予能力的权限在装载时被剥离并告警，
// 未知权限字符串直接拒绝安装（fail-closed）。
'use strict'

const path = require('node:path')

const API_VERSION = 1

// v1 可授予宿主能力。IL/WASM 解释器只提供纯计算门面，声明这两种运行时
// 无法兑现的权限会在装载时被剥离（仍写入扫描报告作为 warning）。
const KNOWN_PERMISSIONS = new Set([
  'project:info', // 读取项目元数据（标题、路径）
  'scene:read', // 读取场景图 JSON
  'scene:write', // 写入场景图 JSON
  'events:emit', // 向舞台窗口广播扩展事件（当前后端未接线，装载时剥离）
  'storage', // 插件私有键值存储
])

const RUNTIMES = new Set(['js', 'wasm', 'il'])

const ENTRY_EXTENSIONS = {
  js: new Set(['.js', '.mjs']),
  wasm: new Set(['.wasm']),
  il: new Set(['.dll']),
}

const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_DESCRIPTION_LENGTH = 500

class ManifestError extends Error {
  constructor(message, code = 'MANIFEST_INVALID') {
    super(message)
    this.name = 'ManifestError'
    this.code = code
  }
}

function normalizeId(raw) {
  const value = String(raw || '').trim().toLowerCase()
  if (!value) throw new ManifestError('插件 id 不能为空', 'MANIFEST_ID_MISSING')
  if (value.length > 96) throw new ManifestError('插件 id 过长（上限 96 字符）', 'MANIFEST_ID_INVALID')
  if (!/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/.test(value)) {
    throw new ManifestError(`插件 id 必须是反向域名格式（例如 com.example.plugin），收到: ${value}`, 'MANIFEST_ID_INVALID')
  }
  const segments = value.split('.')
  if (segments.some((segment) => segment === 'visunovia')) {
    throw new ManifestError('插件 id 不允许使用保留域 visunovia', 'MANIFEST_ID_RESERVED')
  }
  return value
}

function normalizeVersion(raw) {
  const value = String(raw || '').trim()
  if (!/^\d+\.\d+\.\d+$/.test(value)) {
    throw new ManifestError(`version 必须是 semver 三段式数字（例如 1.0.0），收到: ${value}`, 'MANIFEST_VERSION_INVALID')
  }
  return value
}

function normalizeEntry(raw, runtime) {
  const value = String(raw || '').trim().replace(/\\/g, '/')
  if (!value) throw new ManifestError('entry 不能为空', 'MANIFEST_ENTRY_MISSING')
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) {
    throw new ManifestError('entry 必须是插件目录内的相对路径', 'MANIFEST_ENTRY_INVALID')
  }
  if (value.split('/').some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\0'))) {
    throw new ManifestError(`entry 包含非法路径段: ${value}`, 'MANIFEST_ENTRY_INVALID')
  }
  const extension = path.extname(value).toLowerCase()
  if (!ENTRY_EXTENSIONS[runtime].has(extension)) {
    throw new ManifestError(`runtime=${runtime} 的 entry 必须是 ${[...ENTRY_EXTENSIONS[runtime]].join('/')} 文件`, 'MANIFEST_ENTRY_EXTENSION')
  }
  return value
}

function normalizePermissions(raw) {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw new ManifestError('permissions 必须是字符串数组', 'MANIFEST_PERMISSIONS_INVALID')
  const permissions = []
  for (const item of raw) {
    const value = String(item || '').trim()
    if (!value) continue
    if (!KNOWN_PERMISSIONS.has(value)) {
      throw new ManifestError(`未知权限 "${value}"（允许的权限: ${[...KNOWN_PERMISSIONS].sort().join(', ')}）`, 'MANIFEST_PERMISSION_UNKNOWN')
    }
    if (!permissions.includes(value)) permissions.push(value)
  }
  return permissions
}

// manifestJson: Buffer | string —— 解析并校验，返回规范化清单。
function parsePluginManifest(manifestJson) {
  const raw = Buffer.isBuffer(manifestJson) ? manifestJson.toString('utf8') : String(manifestJson || '')
  if (!raw.trim()) throw new ManifestError('清单文件为空', 'MANIFEST_EMPTY')
  if (Buffer.byteLength(raw, 'utf8') > MAX_MANIFEST_BYTES) {
    throw new ManifestError('清单文件过大', 'MANIFEST_TOO_LARGE')
  }
  let parsed
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (error) {
    throw new ManifestError(`清单不是合法 JSON: ${error.message}`, 'MANIFEST_JSON_INVALID')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ManifestError('清单根节点必须是 JSON 对象', 'MANIFEST_JSON_INVALID')
  }

  const runtime = String(parsed.runtime || '').trim().toLowerCase()
  if (!RUNTIMES.has(runtime)) {
    throw new ManifestError(`runtime 必须是 ${[...RUNTIMES].join(' / ')} 之一，收到: ${runtime || '(空)'}`, 'MANIFEST_RUNTIME_INVALID')
  }

  const manifest = {
    id: normalizeId(parsed.id),
    name: String(parsed.name || '').trim() || normalizeId(parsed.id),
    version: normalizeVersion(parsed.version),
    apiVersion: parsed.apiVersion == null ? API_VERSION : Number(parsed.apiVersion),
    runtime,
    entry: normalizeEntry(parsed.entry, runtime),
    permissions: normalizePermissions(parsed.permissions),
    description: String(parsed.description || '').slice(0, MAX_DESCRIPTION_LENGTH),
  }
  if (manifest.name.length > 64) throw new ManifestError('插件名过长（上限 64 字符）', 'MANIFEST_NAME_INVALID')
  if (manifest.apiVersion !== API_VERSION) {
    throw new ManifestError(`不支持的插件 API 版本: ${manifest.apiVersion}（当前支持 ${API_VERSION}）`, 'MANIFEST_API_VERSION')
  }
  return manifest
}

module.exports = {
  ManifestError,
  parsePluginManifest,
  normalizeEntry,
  KNOWN_PERMISSIONS,
  ENTRY_EXTENSIONS,
  API_VERSION,
  MAX_MANIFEST_BYTES,
}
