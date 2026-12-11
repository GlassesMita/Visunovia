// 通用轻量级加密容器（用于 ui.pak / core.pak / methods.pak / app.asar 逐模块密文包）：
//   布局（零明文魔数、全高熵密文）：
//     [0..15]      16B indexNonce
//     [16..19]     4B  u32 LE indexCipherLen
//     [20..20+L]   VN-ARX256(containerKey32, indexNonce, gzip(indexJSON))
//     [+0..+64]    64B Ed25519 签名（覆盖 [0..20+L]，仅当 signed 时存在）
//     [payload..]  各条目独立加密块顺序拼接（每条各自 16B nonce + 独立派生密钥 HMAC(containerKey32, entryName)）
//   特点：
//     - 支持按条目 O(1) 按需解密单个资源/模块/方法体；
//     - 读取完成后调用方立即擦除明文 Buffer，不在内存中保留整包明文；
//     - 既可用于磁盘文件（ui.pak / core.pak / methods.pak），也可用于内存 Buffer（app.asar .bin）。
'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const crypto = require('node:crypto')
const zlib = require('node:zlib')

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const ED25519_SIG_LEN = 64

function deriveEntryKey(containerKey32, entryName) {
  return crypto.createHmac('sha256', containerKey32).update(`VN-CONT:${entryName}`).digest()
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function packSealedContainerBuffer({ entries, containerKey32, signingPrivateKeyDer = null }) {
  const { vnArx256Reference } = require('./wasmVaultBuilder.cjs')
  const payloadParts = []
  const indexMap = Object.create(null)
  let offset = 0

  for (const [rawName, rawValue] of Object.entries(entries)) {
    const name = String(rawName).replace(/\\/g, '/').replace(/^\/+/, '')
    const plain = Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue), 'utf8')
    const compressed = zlib.gzipSync(plain, { level: 9 })
    const entryNonce = crypto.randomBytes(16)
    const entryKey = deriveEntryKey(containerKey32, name)
    const cipher = vnArx256Reference(compressed, entryKey, entryNonce, 0)
    const entryBlob = Buffer.concat([entryNonce, cipher])
    payloadParts.push(entryBlob)
    indexMap[name] = { o: offset, s: entryBlob.length, u: plain.length }
    offset += entryBlob.length
  }

  const indexJson = Buffer.from(JSON.stringify({ v: 1, s: Boolean(signingPrivateKeyDer), e: indexMap }), 'utf8')
  const indexComp = zlib.gzipSync(indexJson, { level: 9 })
  const indexNonce = crypto.randomBytes(16)
  const indexCipher = vnArx256Reference(indexComp, containerKey32, indexNonce, 0)
  const indexLenBuf = Buffer.alloc(4)
  indexLenBuf.writeUInt32LE(indexCipher.length, 0)
  const headerBody = Buffer.concat([indexNonce, indexLenBuf, indexCipher])

  let sig = Buffer.alloc(0)
  if (signingPrivateKeyDer) {
    const priv = crypto.createPrivateKey({ key: signingPrivateKeyDer, format: 'der', type: 'pkcs8' })
    sig = crypto.sign(null, headerBody, priv)
  }

  const full = Buffer.concat([headerBody, sig, ...payloadParts])
  return { buffer: full, sha256: sha256Hex(full), entryCount: Object.keys(indexMap).length }
}

async function packSealedContainerFile({ outputPath, entries, containerKey32, signingPrivateKeyDer = null }) {
  const result = packSealedContainerBuffer({ entries, containerKey32, signingPrivateKeyDer })
  await fsp.writeFile(outputPath, result.buffer)
  return { outputPath, sha256: result.sha256, entryCount: result.entryCount, bytes: result.buffer.length }
}

class SealedContainerReader {
  constructor({ buffer = null, filePath = null, containerKey32, publisherPublicKeyRaw = null, expectedSha256 = null, transformBuffer = null, signed = true }) {
    this._xform = transformBuffer || require('./wasmVaultBuilder.cjs').vnArx256Reference
    this._key = Buffer.from(containerKey32)
    this._signed = Boolean(signed)
    this._filePath = filePath
    this._fd = null
    this._buffer = buffer

    if (!this._buffer && filePath) {
      if (expectedSha256) {
        const whole = fs.readFileSync(filePath)
        const actual = sha256Hex(whole)
        if (actual.toLowerCase() !== String(expectedSha256).toLowerCase()) {
          const err = new Error(`加密容器哈希校验失败: ${filePath}`)
          err.code = 'EBADHASH'
          throw err
        }
        // 只保留 fd，释放整文件缓冲，避免常驻内存
        this._parseHeaderFromBuffer(whole, publisherPublicKeyRaw)
      } else {
        const fd = fs.openSync(filePath, 'r')
        try {
          const head20 = Buffer.alloc(20)
          fs.readSync(fd, head20, 0, 20, 0)
          const idxLen = head20.readUInt32LE(16)
          const totalHeader = 20 + idxLen + (this._signed ? ED25519_SIG_LEN : 0)
          const headerBuf = Buffer.alloc(totalHeader)
          fs.readSync(fd, headerBuf, 0, totalHeader, 0)
          this._parseHeaderFromBuffer(headerBuf, publisherPublicKeyRaw)
        } finally {
          fs.closeSync(fd)
        }
      }
      this._fd = fs.openSync(filePath, 'r')
    } else if (this._buffer) {
      if (expectedSha256 && sha256Hex(this._buffer).toLowerCase() !== String(expectedSha256).toLowerCase()) {
        const err = new Error('内存加密容器哈希校验失败')
        err.code = 'EBADHASH'
        throw err
      }
      this._parseHeaderFromBuffer(this._buffer, publisherPublicKeyRaw)
    } else {
      throw new Error('SealedContainerReader requires buffer or filePath')
    }
  }

  _parseHeaderFromBuffer(buf, publisherPublicKeyRaw) {
    if (buf.length < 20) {
      const err = new Error('加密容器头部截断')
      err.code = 'EBADFORMAT'
      throw err
    }
    const indexNonce = buf.subarray(0, 16)
    const indexLen = buf.readUInt32LE(16)
    const sigLen = this._signed ? ED25519_SIG_LEN : 0
    if (indexLen <= 0 || 20 + indexLen + sigLen > buf.length) {
      const err = new Error('加密容器索引长度非法')
      err.code = 'EBADFORMAT'
      throw err
    }
    const headerBody = buf.subarray(0, 20 + indexLen)
    if (this._signed && publisherPublicKeyRaw) {
      const sig = buf.subarray(20 + indexLen, 20 + indexLen + ED25519_SIG_LEN)
      const pubKey = crypto.createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, publisherPublicKeyRaw]),
        format: 'der',
        type: 'spki',
      })
      if (!crypto.verify(null, headerBody, pubKey, sig)) {
        const err = new Error('加密容器 Ed25519 签名校验失败')
        err.code = 'EBADSIGNATURE'
        throw err
      }
    }
    const indexCipher = buf.subarray(20, 20 + indexLen)
    const indexComp = this._xform(indexCipher, this._key, indexNonce, 0)
    const indexPlain = zlib.gunzipSync(indexComp)
    const parsed = JSON.parse(indexPlain.toString('utf8'))
    indexPlain.fill(0)
    indexComp.fill(0)
    this._entries = parsed.e || Object.create(null)
    this._payloadOffset = 20 + indexLen + sigLen
  }

  list() {
    return Object.keys(this._entries)
  }

  has(rawName) {
    const name = String(rawName).replace(/\\/g, '/').replace(/^\/+/, '')
    return Object.prototype.hasOwnProperty.call(this._entries, name)
  }

  // 按需解密单一条目：返回独立 Buffer（调用方用完应立即 fill(0) 卸载）
  readEntry(rawName) {
    const name = String(rawName).replace(/\\/g, '/').replace(/^\/+/, '')
    const meta = this._entries[name]
    if (!meta) return null
    let blob
    if (this._buffer) {
      blob = this._buffer.subarray(this._payloadOffset + meta.o, this._payloadOffset + meta.o + meta.s)
    } else {
      blob = Buffer.allocUnsafe(meta.s)
      const n = fs.readSync(this._fd, blob, 0, meta.s, this._payloadOffset + meta.o)
      if (n !== meta.s) throw new Error(`加密容器条目读取截断: ${name}`)
    }
    const entryNonce = blob.subarray(0, 16)
    const entryCipher = blob.subarray(16)
    const entryKey = deriveEntryKey(this._key, name)
    const comp = this._xform(entryCipher, entryKey, entryNonce, 0)
    entryKey.fill(0)
    try {
      return zlib.gunzipSync(comp)
    } finally {
      comp.fill(0)
    }
  }

  close() {
    if (this._fd !== null) {
      try { fs.closeSync(this._fd) } catch { /* ignore */ }
      this._fd = null
    }
    this._key.fill(0)
  }
}

module.exports = {
  packSealedContainerBuffer,
  packSealedContainerFile,
  SealedContainerReader,
}
