'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { createOfflineUnlockCache } = require('../apps/player-desktop/lib/offlineUnlockCache.cjs')

function mockStorage(tag = 'v10', backend = 'gnome_libsecret') {
  const records = new Map()
  return {
    getSelectedStorageBackend: () => backend,
    isAsyncEncryptionAvailable: async () => true,
    async encryptStringAsync(text) {
      const blob = Buffer.concat([Buffer.from(tag), crypto.randomBytes(32)])
      records.set(blob.toString('hex'), text)
      return blob
    },
    async decryptStringAsync(blob) {
      const result = records.get(blob.toString('hex'))
      if (!result) throw new Error('storage unavailable')
      return { result, shouldReEncrypt: false }
    },
  }
}

async function fixture(t) {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-unlock-'))
  t.after(() => fs.rm(userData, { recursive: true, force: true }))
  const releaseId = 'ab'.repeat(32)
  const safeStorage = mockStorage()
  const options = { safeStorage, userData, releaseId, platform: 'win32' }
  const directory = path.join(userData, 'offline-unlocks')
  return {
    cache: (overrides) => createOfflineUnlockCache({ ...options, ...overrides }),
    key: crypto.randomBytes(32),
    releaseId,
    safeStorage,
    directory,
    filename: path.join(directory, releaseId + '.bin'),
  }
}

test('离线凭据跨启动可读，不在磁盘存放明文，换账户或发行版后无效', async (t) => {
  const { cache, key, releaseId, directory, filename } = await fixture(t)
  assert.equal(await cache().load(), null)
  assert.equal(await cache().save(key), true)
  const saved = await fs.readFile(filename)
  assert.equal(saved.includes(key), false)
  assert.equal(saved.includes(key.toString('hex')), false)
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(directory)).mode & 0o077, 0)
    assert.equal((await fs.stat(filename)).mode & 0o077, 0)
  }
  const reloaded = await cache({ releaseId: releaseId.toUpperCase() }).load()
  assert.deepEqual(reloaded, key)
  reloaded.fill(0)
  assert.deepEqual(await cache().load(), key)
  assert.equal(await cache({ safeStorage: mockStorage() }).load(), null)
  const otherId = 'cd'.repeat(32)
  const other = cache({ releaseId: otherId })
  assert.equal(await other.load(), null)
  await fs.copyFile(filename, path.join(directory, otherId + '.bin'))
  assert.equal(await other.load(), null)
})

test('系统加密不可用、输入无效或响应为明文时拒绝缓存且保留旧文件', async (t) => {
  const { cache, key, filename, directory, safeStorage } = await fixture(t)
  assert.equal(await cache().save(key), true)
  const before = await fs.readFile(filename)
  const badOptions = [
    { releaseId: '../bad' },
    { safeStorage: undefined },
    { safeStorage: { ...safeStorage, isAsyncEncryptionAvailable: async () => false } },
    { safeStorage: { ...safeStorage, encryptStringAsync: async () => { throw new Error('busy') } } },
    { safeStorage: { ...safeStorage, encryptStringAsync: async (text) => Buffer.from(text) } },
  ]
  for (const options of badOptions) assert.equal(await cache(options).save(key), false)
  assert.equal(await cache().save(Buffer.alloc(31)), false)
  assert.equal(await cache().save(key.toString('hex')), false)
  assert.deepEqual(await fs.readFile(filename), before)
  assert.deepEqual(await fs.readdir(directory), [path.basename(filename)])
  assert.deepEqual(await cache().load(), key)
})

test('缓存损坏时保留原文件，下一次验证成功后可以替换', async (t) => {
  const { cache, key, filename, safeStorage } = await fixture(t)
  assert.equal(await cache().save(key), true)
  const malformed = { ...safeStorage, decryptStringAsync: async () => ({ result: 'bad' }) }
  assert.equal(await cache({ safeStorage: malformed }).load(), null)
  for (const corrupt of [Buffer.alloc(0), Buffer.from('corrupt'), Buffer.alloc(64 * 1024)]) {
    await fs.writeFile(filename, corrupt)
    assert.equal(await cache().load(), null)
    assert.deepEqual(await fs.readFile(filename), corrupt)
  }
  assert.equal(await cache().save(key), true)
  assert.deepEqual(await cache().load(), key)
})

test('Linux 拒绝 basic_text、未知后端及 POSIX v10 回退，允许密钥环与 Portal', async (t) => {
  const { cache, key, filename } = await fixture(t)
  const linux = (tag, backend) => cache({ platform: 'linux', safeStorage: mockStorage(tag, backend) })
  for (const provider of [linux('v11', 'basic_text'), linux('v11', 'unknown'), linux('v10'), linux('xxx')]) {
    assert.equal(await provider.save(key), false)
  }
  await assert.rejects(fs.stat(filename), { code: 'ENOENT' })
  for (const provider of [linux('v11', 'kwallet6'), linux('v12')]) {
    assert.equal(await provider.save(key), true)
    assert.deepEqual(await provider.load(), key)
  }
  assert.equal(await cache().save(key), true)
  assert.equal(await cache({ platform: 'linux' }).load(), null)
})
