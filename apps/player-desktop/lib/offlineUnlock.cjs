'use strict'

const crypto = require('node:crypto')
const { promisify } = require('node:util')
const scrypt = promisify(crypto.scrypt)
const PARAMS = Object.freeze({ N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 })
// 当前发行使用 PKCS#8 X25519 私钥 (48) + 分片密钥 (32) + 界面密钥 (32)。
const SECRET_SIZE = 48 + 32 + 32

function invalidEnvelope() {
  return Object.assign(new Error('离线解锁数据格式无效'), { code: 'EBINDING' })
}

function validatePassphrase(value) {
  if (typeof value !== 'string' || !value.length || value.length > 1024 || /[\r\n]/.test(value)) {
    throw Object.assign(new Error('认证字符串须为 1 至 1024 个字符的单行文本'), { code: 'EPASSPHRASE' })
  }
}

function context(releaseId) {
  if (!/^[0-9a-f]{64}$/.test(releaseId)) throw invalidEnvelope()
  return Buffer.from('Visunovia/desktop/offline/v1/' + releaseId)
}

async function sealOfflineKeys(passphrase, releaseId, { privateKeyDer, metaKey32, uiKey32 }) {
  validatePassphrase(passphrase)
  if (privateKeyDer.length !== 48 || metaKey32.length !== 32 || uiKey32.length !== 32) throw invalidEnvelope()
  const salt = crypto.randomBytes(16)
  const nonce = crypto.randomBytes(12)
  const key = await scrypt(passphrase, salt, 32, PARAMS)
  const plain = Buffer.concat([privateKeyDer, metaKey32, uiKey32])
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(context(releaseId))
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
    return { version: 1, data: Buffer.concat([salt, nonce, ciphertext, cipher.getAuthTag()]).toString('base64') }
  } finally {
    plain.fill(0)
    key.fill(0)
  }
}

// 只有密钥信封、分片、包签名和 UI 全部通过验证后，才允许写入系统保护的缓存。
async function withOfflineKeys({ envelope, releaseId, passphrase, cache }, open) {
  if (envelope?.version !== 1 || typeof envelope.data !== 'string') throw invalidEnvelope()
  const bytes = Buffer.from(envelope.data, 'base64')
  if (bytes.length !== 16 + 12 + SECRET_SIZE + 16 || bytes.toString('base64') !== envelope.data) throw invalidEnvelope()
  const aad = context(releaseId)
  const supplied = passphrase != null
  if (supplied) validatePassphrase(passphrase)
  const key = supplied ? await scrypt(passphrase, bytes.subarray(0, 16), 32, PARAMS) : await cache?.load()
  if (!key) throw Object.assign(new Error('此发行版需要离线认证字符串'), { code: 'EPASSPHRASE' })
  let plain
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(16, 28), { authTagLength: 16 })
    decipher.setAAD(aad)
    decipher.setAuthTag(bytes.subarray(-16))
    plain = decipher.update(bytes.subarray(28, -16))
    try {
      decipher.final()
    } catch {
      throw Object.assign(new Error('认证字符串不正确或解锁数据损坏'), { code: supplied ? 'EWRONGKEY' : 'EPASSPHRASE' })
    }
    const result = await open({
      privateKeyDer: plain.subarray(0, 48),
      metaKey32: plain.subarray(48, 80),
      uiKey32: plain.subarray(80),
    })
    if (supplied && cache && !await cache.save(key)) {
      console.warn('[Player] 本机安全存储不可用，下次启动需要重新输入认证字符串。')
    }
    return result
  } finally {
    key.fill(0)
    plain?.fill(0)
  }
}

module.exports = { validatePassphrase, sealOfflineKeys, withOfflineKeys }
