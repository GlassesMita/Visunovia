// 桌面发行存储。v4 将签名的 v2 逻辑包按页再加密，允许按需读取媒体。
// meta.idx = 随机盐(16) || VNS4 || 加密索引及 GCM 标签 || Ed25519 签名。
// chunks/*.dat 每页为密文 || GCM 标签。仅为既有发行保留 v3 读取。
'use strict'

const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const META_FILENAME = 'meta.idx'
const SHARDS_SUBDIR = 'chunks'
const SHARD_VERSION = 4
const V4_MARKER = Buffer.from('VNS4')
const PAGE_BYTES = 128 * 1024
const TAG_BYTES = 16
const ED25519_SIG_LEN = 64
const MAX_META_BYTES = 1024 * 1024
const MIN_SHARD_BYTES = 512 * 1024
const MAX_SHARDS = 1024

function fail(code, message) {
  throw Object.assign(new Error(message), { code })
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function deriveShardKey(root, salt, purpose) {
  if (!Buffer.isBuffer(root) || root.length !== 32) fail('EWRONGKEY', '分片密钥无效')
  return Buffer.from(crypto.hkdfSync('sha256', root, salt, 'Visunovia/shards/v4/' + purpose, 32))
}

// 每次写入有独立随机盐，索引和每片分别派生密钥。每把密钥的页号从 0 开始且只用一次。
function pageNonce(number) {
  const nonce = Buffer.alloc(12)
  nonce.writeBigUInt64BE(BigInt(number), 4)
  return nonce
}

function shardContext(packageId, shard) {
  return Buffer.from(JSON.stringify([SHARD_VERSION, packageId, shard.f, shard.vOff, shard.len, PAGE_BYTES]))
}

function seal(key, number, aad, bytes) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, pageNonce(number), { authTagLength: TAG_BYTES })
  cipher.setAAD(aad)
  return Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()])
}

function unseal(key, number, aad, bytes) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, pageNonce(number), { authTagLength: TAG_BYTES })
  decipher.setAAD(aad)
  decipher.setAuthTag(bytes.subarray(-TAG_BYTES))
  const plain = decipher.update(bytes.subarray(0, -TAG_BYTES))
  try {
    decipher.final()
    return plain
  } catch {
    plain.fill(0)
    fail('EBADCRYPT', '分片或索引认证失败，密钥错误或数据已损坏')
  }
}

async function readExactly(handle, length, position) {
  const bytes = Buffer.allocUnsafe(length)
  let used = 0
  while (used < length) {
    const { bytesRead } = await handle.read(bytes, used, length - used, position + used)
    if (!bytesRead) fail('ETRUNCATED', '分片数据被截断')
    used += bytesRead
  }
  return bytes
}

async function shardPackageFile({
  sourcePackagePath, targetDirectory, packageId, metaKey32, signingPrivateKeyDer, targetShardCount = 8,
}) {
  if (!Number.isSafeInteger(targetShardCount) || targetShardCount < 1 || targetShardCount > MAX_SHARDS) {
    fail('EBADFORMAT', '分片数无效')
  }
  const signingKey = crypto.createPrivateKey({ key: signingPrivateKeyDer, format: 'der', type: 'pkcs8' })
  if (signingKey.asymmetricKeyType !== 'ed25519') fail('EBADSIGNATURE', '分片需要 Ed25519 签名密钥')
  const salt = crypto.randomBytes(16)
  const header = Buffer.concat([salt, V4_MARKER])
  const hash = crypto.createHash('sha256')
  const shards = []
  await fsp.mkdir(path.join(targetDirectory, SHARDS_SUBDIR), { recursive: true })
  const source = await fsp.open(sourcePackagePath, 'r')
  let totalSize
  try {
    totalSize = (await source.stat()).size
    if (!Number.isSafeInteger(totalSize) || totalSize <= 0) fail('EBADFORMAT', '待分片文件大小无效')
    const count = Math.min(targetShardCount, Math.ceil(totalSize / MIN_SHARD_BYTES))
    const shardBytes = Math.ceil(totalSize / count)
    for (let vOff = 0; vOff < totalSize; vOff += shardBytes) {
      const f = SHARDS_SUBDIR + '/' + crypto.randomBytes(16).toString('hex') + '.dat'
      const shard = { f, vOff, len: Math.min(shardBytes, totalSize - vOff) }
      const diskHash = crypto.createHash('sha256')
      const key = deriveShardKey(metaKey32, salt, f)
      const aad = shardContext(packageId, shard)
      const output = await fsp.open(path.join(targetDirectory, f), 'wx')
      try {
        for (let off = 0; off < shard.len; off += PAGE_BYTES) {
          const bytes = await readExactly(source, Math.min(PAGE_BYTES, shard.len - off), vOff + off)
          hash.update(bytes)
          const page = seal(key, off / PAGE_BYTES, aad, bytes)
          diskHash.update(page)
          await output.writeFile(page)
        }
      } finally {
        key.fill(0)
        await output.close()
      }
      shards.push({ ...shard, h: diskHash.digest('hex') })
    }
  } finally {
    await source.close()
  }
  const logicalSha256 = hash.digest('hex')
  const metaJson = Buffer.from(JSON.stringify({ v: SHARD_VERSION, packageId, totalSize, logicalSha256, shards }))
  const indexKey = deriveShardKey(metaKey32, salt, 'index')
  const body = Buffer.concat([header, seal(indexKey, 0, header, metaJson)])
  indexKey.fill(0)
  const blob = Buffer.concat([body, crypto.sign(null, body, signingKey)])
  const metaPath = path.join(targetDirectory, META_FILENAME)
  await fsp.writeFile(metaPath, blob, { flag: 'wx' })
  return {
    metaPath, metaSha256: sha256Buffer(blob), logicalSha256, totalSize,
    shardVersion: SHARD_VERSION, shardCount: shards.length, shards: shards.map((s) => s.f),
  }
}

function validateIndex(meta, version) {
  if (meta?.v !== version || !Array.isArray(meta.shards) || !meta.shards.length || meta.shards.length > MAX_SHARDS
    || !Number.isSafeInteger(meta.totalSize) || meta.totalSize <= 0
    || typeof meta.packageId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(meta.packageId)) {
    fail('EBADFORMAT', '分片索引格式无效')
  }
  const paths = new Set()
  let cursor = 0
  for (const s of meta.shards) {
    if (typeof s?.f !== 'string' || !/^chunks\/[0-9a-f]{10,32}\.dat$/.test(s.f) || paths.has(s.f)
      || !/^[0-9a-f]{64}$/.test(s.h) || s.vOff !== cursor || !Number.isSafeInteger(s.len) || s.len <= 0
      || s.len > meta.totalSize - cursor
      || (version === 3 && (!Number.isSafeInteger(s.pLen) || s.pLen < 0 || s.pLen > 319
        || typeof s.n !== 'string' || Buffer.from(s.n, 'base64').length !== 16))) {
      fail('EBADFORMAT', '分片路径、长度或顺序无效')
    }
    paths.add(s.f)
    cursor += s.len
  }
  if (cursor !== meta.totalSize) fail('EBADFORMAT', '分片总长度不匹配')
}

// 签名索引中的摘要把整片绑定到发行者。首次访问验证同一文件句柄，之后每次读取仍认证各页。
async function openVerifiedShard(shard) {
  const handle = await fsp.open(shard.diskPath, 'r')
  try {
    const size = shard.legacy ? shard.pLen + shard.len : shard.len + Math.ceil(shard.len / PAGE_BYTES) * TAG_BYTES
    if ((await handle.stat()).size !== size) fail('EBADHASH', '分片长度不匹配')
    const hash = crypto.createHash('sha256')
    for await (const bytes of handle.createReadStream({ autoClose: false, start: 0 })) hash.update(bytes)
    if (hash.digest('hex') !== shard.h) fail('EBADHASH', '分片完整性校验失败')
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

class ShardedFileHandle {
  #shards
  #closed = false

  constructor(directory, meta, root, salt, legacyTransform) {
    this.totalSize = meta.totalSize
    this.#shards = meta.shards.map((s) => ({
      ...s,
      diskPath: path.join(directory, s.f),
      legacy: legacyTransform,
      key: legacyTransform
        ? crypto.createHmac('sha256', root).update('VN-SHARD:' + s.f).digest()
        : deriveShardKey(root, salt, s.f),
      aad: legacyTransform ? Buffer.from(s.n, 'base64') : shardContext(meta.packageId, s),
      pending: null,
    }))
  }

  async stat() {
    return { size: this.totalSize }
  }

  async read(buffer, offset, length, position) {
    if (this.#closed) fail('EBADF', '分片已经关闭')
    if (![offset, length, position].every((n) => Number.isSafeInteger(n) && n >= 0)
      || length > buffer.length - offset) fail('ERANGE', '读取范围无效')
    let bytesRead = 0
    for (const shard of this.#shards) {
      if (bytesRead >= length || position >= this.totalSize) break
      if (position >= shard.vOff + shard.len) continue
      // 并发 Range 请求共用第一次打开与校验，避免重复打开或漏关句柄。
      shard.pending ??= openVerifiedShard(shard)
      const handle = await shard.pending
      while (position < shard.vOff + shard.len && bytesRead < length) {
        const local = position - shard.vOff
        let plain, start
        if (shard.legacy) {
          const raw = await readExactly(handle, Math.min(length - bytesRead, shard.len - local), shard.pLen + local)
          plain = shard.legacy(raw, shard.key, shard.aad, local)
          start = 0
        } else {
          const page = Math.floor(local / PAGE_BYTES)
          const size = Math.min(PAGE_BYTES, shard.len - page * PAGE_BYTES)
          const blob = await readExactly(handle, size + TAG_BYTES, page * (PAGE_BYTES + TAG_BYTES))
          plain = unseal(shard.key, page, shard.aad, blob)
          start = local % PAGE_BYTES
        }
        const take = Math.min(length - bytesRead, plain.length - start)
        plain.copy(buffer, offset + bytesRead, start, start + take)
        plain.fill(0)
        bytesRead += take
        position += take
      }
    }
    return { bytesRead, buffer }
  }

  async close() {
    if (this.#closed) return
    this.#closed = true
    await Promise.all(this.#shards.map(async (shard) => {
      shard.key.fill(0)
      const handle = await shard.pending?.catch(() => null)
      if (handle) await handle.close()
    }))
  }
}

async function openShardedHandle({
  directory, metaKey32, publisherPublicKeyRaw, expectedMetaSha256 = null, expectedShardVersion = null, transformBuffer = null,
}) {
  if (!Buffer.isBuffer(publisherPublicKeyRaw) || publisherPublicKeyRaw.length !== 32) {
    fail('EBADSIGNATURE', '分片需要可信的发行者公钥')
  }
  const file = await fsp.open(path.join(directory, META_FILENAME), 'r')
  let blob
  try {
    const { size } = await file.stat()
    if (size <= 16 + ED25519_SIG_LEN || size > MAX_META_BYTES) fail('EBADFORMAT', '分片索引长度无效')
    blob = await readExactly(file, size, 0)
  } finally {
    await file.close()
  }
  if (expectedMetaSha256 && sha256Buffer(blob) !== String(expectedMetaSha256).toLowerCase()) {
    fail('EBADHASH', '分片索引与当前发行版不匹配')
  }
  const body = blob.subarray(0, -ED25519_SIG_LEN)
  const pub = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, publisherPublicKeyRaw]), format: 'der', type: 'spki' })
  if (!crypto.verify(null, body, pub, blob.subarray(-ED25519_SIG_LEN))) fail('EBADSIGNATURE', '分片索引签名校验失败')
  const version = body.subarray(16, 20).equals(V4_MARKER) ? SHARD_VERSION : 3
  if (expectedShardVersion !== null && version !== expectedShardVersion) fail('EBADVERSION', '发行分片版本不匹配')
  const salt = body.subarray(0, 16)
  let legacy = null, plain
  if (version === SHARD_VERSION) {
    if (body.length <= 20 + TAG_BYTES) fail('EBADFORMAT', '分片索引被截断')
    const key = deriveShardKey(metaKey32, salt, 'index')
    try { plain = unseal(key, 0, body.subarray(0, 20), body.subarray(20)) }
    finally { key.fill(0) }
  } else {
    legacy = transformBuffer || require('./wasmVaultBuilder.cjs').vnArx256Reference
    plain = legacy(body.subarray(16), metaKey32, salt, 0)
  }
  let meta
  try { meta = JSON.parse(plain.toString('utf8')) }
  catch { fail('EBADFORMAT', '无法解析分片索引') }
  finally { plain.fill(0) }
  validateIndex(meta, version)
  return { meta, handle: new ShardedFileHandle(directory, meta, metaKey32, salt, legacy) }
}

module.exports = {
  META_FILENAME,
  SHARDS_SUBDIR,
  SHARD_VERSION,
  shardPackageFile,
  openShardedHandle,
  ShardedFileHandle,
}
