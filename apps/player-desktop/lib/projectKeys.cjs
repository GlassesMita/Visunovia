// 项目只需要持久保存 Ed25519 发行者身份。每次导出都使用新的 X25519 接收密钥。
// 旧版 ReleaseKeys.json 保持原样，继续使用其中的签名密钥，忽略旧的解密密钥。
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const RELEASE_KEYS_FILE = path.join('Settings', 'Editor', 'ReleaseKeys.json')
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

function generateKeyPair(algorithm, prefix) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync(algorithm)
  return {
    algorithm,
    publicKeyRaw: publicKey.export({ type: 'spki', format: 'der' }).subarray(prefix.length),
    privateKeyDer: privateKey.export({ type: 'pkcs8', format: 'der' }),
  }
}

function generateProjectKeys() {
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    encryption: generateKeyPair('x25519', X25519_SPKI_PREFIX),
    signing: generateKeyPair('ed25519', ED25519_SPKI_PREFIX),
  }
}

function invalidSigningIdentity() {
  const error = new Error('ReleaseKeys.json 格式无效或 Ed25519 签名密钥不匹配，请从备份恢复。')
  error.code = 'ERELEASEKEYS'
  return error
}

function readSigningIdentity(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw invalidSigningIdentity()
  }
  const signing = parsed?.signing
  if ((parsed?.version !== 1 && parsed?.version !== 2) || signing?.algorithm !== 'ed25519'
    || typeof signing.publicKeyRaw !== 'string' || typeof signing.privateKeyDer !== 'string') {
    throw invalidSigningIdentity()
  }
  const publicKeyRaw = Buffer.from(signing.publicKeyRaw, 'base64')
  const privateKeyDer = Buffer.from(signing.privateKeyDer, 'base64')
  // Buffer.from 和部分 DER 解析器允许无效后缀。只接受规范编码，核对私钥推导出的公钥。
  if (publicKeyRaw.length !== 32 || publicKeyRaw.toString('base64') !== signing.publicKeyRaw
    || privateKeyDer.toString('base64') !== signing.privateKeyDer) throw invalidSigningIdentity()
  let key
  try {
    key = crypto.createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' })
  } catch {
    throw invalidSigningIdentity()
  }
  if (key.asymmetricKeyType !== 'ed25519'
    || !key.export({ type: 'pkcs8', format: 'der' }).equals(privateKeyDer)
    || !crypto.createPublicKey(key).export({ type: 'spki', format: 'der' })
      .equals(Buffer.concat([ED25519_SPKI_PREFIX, publicKeyRaw]))) throw invalidSigningIdentity()
  return { createdAt: parsed.createdAt || '', signing: { algorithm: 'ed25519', publicKeyRaw, privateKeyDer } }
}

function publishSigningIdentity(staging, filePath) {
  try {
    fs.linkSync(staging, filePath)
  } catch (error) {
    // exFAT 和部分网络盘不支持硬链接，仍需排他创建，不能改写已有身份。
    if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(error.code)) throw error
    fs.copyFileSync(staging, filePath, fs.constants.COPYFILE_EXCL)
  }
}

function readOrCreateSigningIdentity(projectDir) {
  const filePath = path.join(projectDir, RELEASE_KEYS_FILE)
  try {
    return readSigningIdentity(filePath)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const signing = generateKeyPair('ed25519', ED25519_SPKI_PREFIX)
  const createdAt = new Date().toISOString()
  const serialized = JSON.stringify({
    version: 2,
    createdAt,
    signing: {
      algorithm: signing.algorithm,
      publicKeyRaw: signing.publicKeyRaw.toString('base64'),
      privateKeyDer: signing.privateKeyDer.toString('base64'),
    },
  }, null, 2)
  // 先完整写入同目录临时文件，再以不覆盖的方式发布。并发导出时所有进程使用同一身份。
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const staging = filePath + '.' + crypto.randomUUID() + '.tmp'
  const fd = fs.openSync(staging, 'wx', 0o600)
  try {
    try {
      fs.writeFileSync(fd, serialized, 'utf8')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    try {
      publishSigningIdentity(staging, filePath)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      return readSigningIdentity(filePath)
    }
    return { createdAt, signing }
  } finally {
    fs.unlinkSync(staging)
  }
}

function createReleaseKeys(projectDir) {
  const identity = readOrCreateSigningIdentity(projectDir)
  return { version: 2, ...identity, encryption: generateKeyPair('x25519', X25519_SPKI_PREFIX) }
}

// 兼容原有调用入口，同样禁止跨发行复用接收密钥。
const readOrCreateProjectKeys = createReleaseKeys

function encodeKeyShares(secretBuffer) {
  const s0 = crypto.randomBytes(secretBuffer.length)
  const s1 = crypto.randomBytes(secretBuffer.length)
  const s2 = Buffer.alloc(secretBuffer.length)
  for (let i = 0; i < secretBuffer.length; i += 1) {
    s2[i] = secretBuffer[i] ^ s0[i] ^ s1[i]
  }
  return [s0.toString('base64'), s1.toString('base64'), s2.toString('base64')]
}

function renderEmbeddedBindingModule({ packageId, packageSha256, encryptionPrivateKeyDer, publisherPublicKeyRaw }) {
  const shares = encodeKeyShares(encryptionPrivateKeyDer)
  const pubB64 = publisherPublicKeyRaw.toString('base64')
  return `'use strict'
// 自动生成的独立发行绑定模块（随 app.asar 一起受 PE ASAR 完整性保护）。
const _s = ${JSON.stringify([shares[1], shares[2], shares[0]])}
const _o = [2, 0, 1]
function getPrivateKeyDer() {
  const parts = _o.map((i) => Buffer.from(_s[i], 'base64'))
  const out = Buffer.alloc(parts[0].length)
  for (let i = 0; i < out.length; i += 1) out[i] = parts[0][i] ^ parts[1][i] ^ parts[2][i]
  return out
}
module.exports = Object.freeze({
  hardened: true,
  packageId: ${JSON.stringify(String(packageId))},
  packageSha256: ${JSON.stringify(String(packageSha256))},
  publisherPublicKeyRaw: Buffer.from(${JSON.stringify(pubB64)}, 'base64'),
  getPrivateKeyDer,
})
`
}

module.exports = {
  RELEASE_KEYS_FILE,
  X25519_SPKI_PREFIX,
  ED25519_SPKI_PREFIX,
  generateProjectKeys,
  createReleaseKeys,
  readOrCreateProjectKeys,
  encodeKeyShares,
  renderEmbeddedBindingModule,
}
