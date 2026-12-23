'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const MAX_BYTES = 16 * 1024
const LINUX_BACKENDS = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'])

// 仅在 Electron ready 后使用。缓存属于当前 OS 用户，按签名索引的摘要区分每次发行。
function createOfflineUnlockCache({ safeStorage, userData, releaseId, platform = process.platform }) {
  if (!safeStorage || typeof userData !== 'string' || !path.isAbsolute(userData)
    || typeof releaseId !== 'string' || !/^[a-f0-9]{64}$/i.test(releaseId)) {
    return { async load() { return null }, async save() { return false } }
  }
  const id = releaseId.toLowerCase()
  const directory = path.join(userData, 'offline-unlocks')
  const filename = path.join(directory, id + '.bin')
  const prefix = 'visunovia:offline:1:' + id + ':'

  async function available() {
    if (platform === 'linux' && !LINUX_BACKENDS.has(safeStorage.getSelectedStorageBackend())) return false
    return (await safeStorage.isAsyncEncryptionAvailable()) === true
  }

  function protectedBlob(blob) {
    if (!Buffer.isBuffer(blob) || !blob.length || blob.length > MAX_BYTES) return false
    // Electron 45 在 Linux 上可能异步回退到 POSIX v10。只接受系统密钥环或 Secret Portal。
    return platform !== 'linux' || ['v11', 'v12'].includes(blob.toString('latin1', 0, 3))
  }

  async function load() {
    try {
      if (!(await fs.lstat(directory)).isDirectory()) return null
      const stat = await fs.lstat(filename)
      if (!stat.isFile() || !stat.size || stat.size > MAX_BYTES || !await available()) return null
      const blob = await fs.readFile(filename)
      if (!protectedBlob(blob)) return null
      const { result } = await safeStorage.decryptStringAsync(blob)
      if (typeof result !== 'string' || !result.startsWith(prefix)) return null
      const hex = result.slice(prefix.length)
      return /^[a-f0-9]{64}$/.test(hex) ? Buffer.from(hex, 'hex') : null
    } catch {
      // 文件损坏、账户变化和系统密钥环暂不可用时保留原文件，交给正常解锁流程。
      return null
    }
  }

  async function save(key32) {
    if (!Buffer.isBuffer(key32) || key32.length !== 32) return false
    let staging
    try {
      if (!await available()) return false
      const hex = key32.toString('hex')
      const blob = await safeStorage.encryptStringAsync(prefix + hex)
      if (!protectedBlob(blob) || blob.includes(hex) || blob.includes(key32)) return false
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      if (!(await fs.lstat(directory)).isDirectory()) return false
      const temp = filename + '.' + randomUUID() + '.tmp'
      const handle = await fs.open(temp, 'wx', 0o600)
      staging = temp
      try {
        await handle.writeFile(blob)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await fs.rename(staging, filename)
      return true
    } catch {
      if (staging) await fs.unlink(staging).catch(() => {})
      return false
    }
  }

  return { load, save }
}

module.exports = { createOfflineUnlockCache }
