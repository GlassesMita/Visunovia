'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { sealOfflineKeys, withOfflineKeys, validatePassphrase } = require('../apps/player-desktop/lib/offlineUnlock.cjs')
const { PUBLIC_SLOTS } = require('../apps/player-desktop/lib/releaseBinding.cjs')

const releaseId = crypto.randomBytes(32).toString('hex')
const passphrase = '  雨上がりの午後 / 42  '
const keys = { privateKeyDer: crypto.randomBytes(48), metaKey32: crypto.randomBytes(32), uiKey32: crypto.randomBytes(32) }

test('认证版绑定只保留公开字段，空认证字符串不能降级到免认证', () => {
  assert.deepEqual(PUBLIC_SLOTS, ['publisherPublicKeyRaw', 'metaSha256', 'packageId', 'uiSha256'])
  for (const value of ['', 'ab\ncd', 'a'.repeat(1025), null, 7]) {
    assert.throws(() => validatePassphrase(value), { code: 'EPASSPHRASE' })
  }
})

test('离线解锁只在作品验证成功后记住当前发行版，失败和取消不改缓存', async () => {
  const envelope = await sealOfflineKeys(passphrase, releaseId, keys)
  const payload = Buffer.from(envelope.data, 'base64')
  for (const value of Object.values(keys)) assert.equal(payload.includes(value), false)
  assert.equal(payload.includes(passphrase), false)
  let saved = null
  let saves = 0
  let opened = 0
  let borrowed = null
  const cache = {
    async load() { return saved && Buffer.from(saved) },
    async save(key) { saved = Buffer.from(key); saves++; return true },
  }
  const open = async (actual) => {
    assert.deepEqual(actual, keys)
    borrowed = actual
    return ++opened
  }
  const options = { releaseId, envelope, cache }
  await assert.rejects(withOfflineKeys(options, open), { code: 'EPASSPHRASE' })
  await assert.rejects(withOfflineKeys({ ...options, passphrase: passphrase.trim() }, open), { code: 'EWRONGKEY' })
  assert.equal(opened, 0)
  await assert.rejects(withOfflineKeys({ ...options, passphrase }, async () => { throw new Error('拒绝损坏的作品') }), /拒绝损坏/)
  assert.equal(saves, 0)
  assert.equal(await withOfflineKeys({ ...options, passphrase }, open), 1)
  assert.equal(saved.length, 32)
  for (const field of Object.values(borrowed)) assert.deepEqual(field, Buffer.alloc(field.length))
  assert.equal(await withOfflineKeys(options, open), 2)
  assert.equal(saves, 1)
  const other = crypto.randomBytes(32).toString('hex')
  await assert.rejects(withOfflineKeys({ ...options, releaseId: other }, open), { code: 'EPASSPHRASE' })
  payload[32] ^= 1
  const damaged = { ...envelope, data: payload.toString('base64') }
  await assert.rejects(withOfflineKeys({ ...options, envelope: damaged }, open), { code: 'EPASSPHRASE' })
  await assert.rejects(withOfflineKeys({ ...options, envelope: { version: 99 } }, open), { code: 'EBINDING' })
  assert.equal(opened, 2)
  assert.equal(saves, 1)
})
