'use strict'

const { constants } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const PLAYER_INTERFACE_FILE = 'PlayerInterface.json'
const MAX_PLAYER_INTERFACE_BYTES = 256 * 1024
const MAX_PLAYER_INTERFACE_ELEMENTS = 128
const MAX_SOURCE_LENGTH = 64 * 1024
const DOCUMENT_KEYS = ['version', 'elements', 'css', 'script']
const ELEMENT_ID = /^[A-Z][A-Z0-9_-]{0,47}$/i
const STYLE_TYPES = new Map([
  ['x', 'number'],
  ['y', 'number'],
  ['width', 'number'],
  ['height', 'number'],
  ['fontSize', 'number'],
  ['borderRadius', 'number'],
  ['opacity', 'number'],
  ['color', 'string'],
  ['background', 'string'],
  ['hidden', 'boolean'],
])

class PlayerInterfaceError extends Error {
  constructor(message) {
    super(message)
    this.name = 'PlayerInterfaceError'
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object'
    && [null, Object.prototype].includes(Object.getPrototypeOf(value))
}

function validatePlayerInterface(document) {
  if (!isRecord(document) || Object.keys(document).length !== DOCUMENT_KEYS.length
    || !DOCUMENT_KEYS.every((key) => Object.hasOwn(document, key))
    || document.version !== 1 || !isRecord(document.elements)
    || typeof document.css !== 'string' || typeof document.script !== 'string') {
    throw new PlayerInterfaceError('PlayerInterface.json 的格式或版本无效')
  }
  const elements = Object.entries(document.elements)
  if (elements.length > MAX_PLAYER_INTERFACE_ELEMENTS) {
    throw new PlayerInterfaceError(`Player 界面元素不能超过 ${MAX_PLAYER_INTERFACE_ELEMENTS} 个`)
  }
  for (const [id, style] of elements) {
    if (!ELEMENT_ID.test(id) || Object.hasOwn(Object.prototype, id) || !isRecord(style)) {
      throw new PlayerInterfaceError('Player 界面元素格式无效')
    }
    for (const [property, value] of Object.entries(style)) {
      const type = STYLE_TYPES.get(property)
      if (!type || typeof value !== type || (type === 'number' && !Number.isFinite(value))) {
        throw new PlayerInterfaceError('Player 界面元素样式无效')
      }
    }
  }
  if (document.css.length > MAX_SOURCE_LENGTH || document.script.length > MAX_SOURCE_LENGTH) {
    throw new PlayerInterfaceError('Player 界面的 CSS 和 JavaScript 各限 65,536 个字符')
  }
  if (Buffer.byteLength(document.css, 'utf8') + Buffer.byteLength(document.script, 'utf8') > MAX_PLAYER_INTERFACE_BYTES) {
    throw new PlayerInterfaceError('PlayerInterface.json 超过 256 KiB')
  }
  return document
}

function requireBoundedSize(size) {
  if (size > MAX_PLAYER_INTERFACE_BYTES) throw new PlayerInterfaceError('PlayerInterface.json 超过 256 KiB')
}

function parsePlayerInterface(bytes) {
  requireBoundedSize(bytes.length)
  let document
  try {
    document = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new PlayerInterfaceError('PlayerInterface.json 不是有效的 JSON')
  }
  return validatePlayerInterface(document)
}

function serializePlayerInterface(document) {
  validatePlayerInterface(document)
  let json
  try {
    json = JSON.stringify(document)
  } catch {
    throw new PlayerInterfaceError('Player 界面数据不是有效的 JSON')
  }
  requireBoundedSize(Buffer.byteLength(json, 'utf8'))
  return json
}

async function getFileStat(filePath) {
  try {
    const stat = await fs.lstat(filePath)
    if (!stat.isFile() || stat.nlink !== 1) {
      throw new PlayerInterfaceError('PlayerInterface.json 必须是项目目录下的普通文件')
    }
    return stat
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function readPlayerInterfaceFile(projectRoot) {
  const root = await fs.realpath(projectRoot)
  const filePath = path.join(root, PLAYER_INTERFACE_FILE)
  const entry = await getFileStat(filePath)
  if (!entry) return null
  requireBoundedSize(entry.size)
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const handle = await fs.open(filePath, flags)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== entry.ino || stat.dev !== entry.dev) {
      throw new PlayerInterfaceError('读取时 PlayerInterface.json 已更改，请重试')
    }
    requireBoundedSize(stat.size)
    const bytes = Buffer.allocUnsafe(stat.size + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== stat.size) throw new PlayerInterfaceError('读取时 PlayerInterface.json 已更改，请重试')
    return parsePlayerInterface(bytes.subarray(0, length))
  } finally {
    await handle.close()
  }
}

async function writePlayerInterfaceFile(projectRoot, document) {
  const json = serializePlayerInterface(document)
  const root = await fs.realpath(projectRoot)
  const filePath = path.join(root, PLAYER_INTERFACE_FILE)
  const temporary = path.join(root, `.${PLAYER_INTERFACE_FILE}.${randomUUID()}.tmp`)
  await getFileStat(filePath)
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(json, 'utf8')
    } finally {
      await handle.close()
    }
    await fs.rename(temporary, filePath)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  return JSON.parse(json)
}

module.exports = {
  PLAYER_INTERFACE_FILE,
  MAX_PLAYER_INTERFACE_BYTES,
  PlayerInterfaceError,
  parsePlayerInterface,
  readPlayerInterfaceFile,
  serializePlayerInterface,
  writePlayerInterfaceFile,
}
