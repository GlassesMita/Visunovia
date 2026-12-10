'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { Readable } = require('node:stream')
const { finished } = require('node:stream/promises')

const MAX_IDLE_FILES = 2
// 解密后的媒体明文放在系统临时目录。正常 close() 会删目录；进程崩溃/被杀时
// 目录会残留，因此启动时清理超过 24 小时的旧目录。
const MEDIA_CACHE_PREFIX = 'visunovia-media-'
const STALE_MEDIA_CACHE_AGE_MS = 24 * 60 * 60 * 1000

class MediaRangeCache {
  constructor(materialize) {
    this.materialize = materialize
    this.files = new Map()
    this.streams = new Set()
    this.closing = false
  }

  async prepare(name) {
    this.directory ??= fsp.mkdtemp(path.join(os.tmpdir(), 'visunovia-media-'))
    const filePath = path.join(await this.directory, randomUUID())
    try {
      const size = await this.materialize(name, filePath)
      return { filePath, size }
    } catch (error) {
      await fsp.rm(filePath, { force: true }).catch(() => {})
      throw error
    }
  }

  release(entry) {
    entry.references -= 1
    const idle = [...this.files].filter(([, file]) => file.references === 0)
    for (const [name, file] of idle.slice(0, Math.max(0, idle.length - MAX_IDLE_FILES))) {
      this.files.delete(name)
      void file.ready.then(({ filePath }) => fsp.rm(filePath, { force: true })).catch(() => {})
    }
  }

  async open(name, start, end) {
    if (this.closing) throw new Error('播放器资源已经关闭')
    const entry = this.files.get(name) || { references: 0, ready: this.prepare(name) }
    this.files.delete(name)
    this.files.set(name, entry)
    entry.references += 1

    try {
      const { filePath, size } = await entry.ready
      if (this.closing) throw new Error('播放器资源已经关闭')
      if (!size) {
        this.release(entry)
        return { stream: Readable.from([]), length: 0 }
      }
      const first = Math.max(0, Math.min(Math.trunc(Number(start)) || 0, size - 1))
      const last = Math.max(first, Math.min(Math.trunc(Number(end)) || 0, size - 1))
      const stream = fs.createReadStream(filePath, { start: first, end: last })
      this.streams.add(stream)
      stream.once('close', () => {
        this.streams.delete(stream)
        this.release(entry)
      })
      return { stream, length: last - first + 1 }
    } catch (error) {
      if (this.files.get(name) === entry) this.files.delete(name)
      this.release(entry)
      throw error
    }
  }

  async close() {
    this.closing = true
    await Promise.allSettled([...this.files.values()].map(({ ready }) => ready))
    await Promise.all([...this.streams].map((stream) => {
      const completion = finished(stream, { cleanup: true }).catch(() => {})
      stream.destroy()
      return completion
    }))
    if (this.directory) {
      await this.directory.then((directory) => fsp.rm(directory, { recursive: true, force: true, maxRetries: 2 })).catch(() => {})
    }
    this.files.clear()
  }
}

/**
 * 清理系统临时目录中超过 maxAgeMs 的 visunovia-media-* 目录（解密明文）。
 * 任何失败都忽略：清理是尽力而为，不能影响播放器启动。
 * @returns {Promise<string[]>} 实际删除的目录
 */
async function cleanupStaleMediaCaches({ tempDir = os.tmpdir(), maxAgeMs = STALE_MEDIA_CACHE_AGE_MS, now = Date.now() } = {}) {
  const removed = []
  let entries
  try {
    entries = await fsp.readdir(tempDir, { withFileTypes: true })
  } catch {
    return removed
  }
  await Promise.all(entries.map(async (entry) => {
    if (!entry.isDirectory() || !entry.name.startsWith(MEDIA_CACHE_PREFIX)) return
    const directory = path.join(tempDir, entry.name)
    try {
      // lstat：不跟随符号链接，避免借临时目录里的链接删除别处文件。
      const stats = await fsp.lstat(directory)
      if (!stats.isDirectory() || now - stats.mtimeMs <= maxAgeMs) return
      await fsp.rm(directory, { recursive: true, force: true, maxRetries: 2 })
      removed.push(directory)
    } catch {
      // 可能被另一个播放器并发删除，或文件仍被占用：忽略
    }
  }))
  return removed
}

module.exports = { MediaRangeCache, cleanupStaleMediaCaches, STALE_MEDIA_CACHE_AGE_MS }
