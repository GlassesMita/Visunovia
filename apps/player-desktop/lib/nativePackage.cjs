'use strict'

// Authoring only. The matching reader is NativePackage.cs. Do not stage loose
// game files or persist the passphrase in the template or package.
const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const zlib = require('node:zlib')
const { promisify } = require('node:util')
const deflate = promisify(zlib.deflateRaw)
const derive = promisify(crypto.pbkdf2)
const { splitPayload, defaultVolumeKiB, validateVolumes } = require('./nativeVolumes.cjs')
const maxEntry = 256 * 1024 * 1024
const maxIndex = 16 * 1024 * 1024
const chunkBytes = 256 * 1024

const slotPrefix = Buffer.from('Visunovia.ReleaseSlot.v4:')
const slot = Buffer.concat([slotPrefix, Buffer.alloc(128, '.'), Buffer.from(':EndSlot')])

function parseRecipient(text) {
  const fail = () => { throw new Error('接收方必须是播放器生成的单个 RSA-2048 公钥文件（SPKI PEM）。') }
  if (typeof text !== 'string' || text.length > 2048 ||
      !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/.test(text.trim())) fail()
  let key
  try { key = crypto.createPublicKey(text.trim()) } catch { fail() }
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 2048 ||
      key.asymmetricKeyDetails.publicExponent !== 65537n ||
      key.export({ type: 'spki', format: 'pem' }).replace(/\s/g,'') !== text.replace(/\s/g,'')) fail()
  return key
}

// The template has one fixed-size NativeAOT manifest resource, reserved at
// build time. Personalise only the staged copy, before publisher signing.
async function bindPlayer(executable, publicKey, material, hostDigest) {
  const file = await fs.open(executable, 'r+')
  let exe
  try {
    exe = await file.readFile()
    const pe = exe.length >= 64 ? exe.readUInt32LE(60) : -1
    const start = exe.indexOf(slot)
    if (pe < 64 || pe + 176 > exe.length || exe.readUInt16LE(0) !== 0x5a4d ||
        exe.readUInt32LE(pe) !== 0x4550 || exe.readUInt16LE(pe + 4) !== 0x8664 ||
        exe.readUInt16LE(pe + 24) !== 0x20b || start < pe + 176 ||
        exe.indexOf(slot, start + slot.length) !== -1)
      throw new Error('模板缺少唯一的发行区，请重新构建 Windows x64 模板。')
    // PE32+ certificate table, data directory 4.
    if (exe.readUInt32LE(pe + 168) || exe.readUInt32LE(pe + 172))
      throw new Error('请使用未签名的原生模板，完成导出后再为发行文件签名。')
    const offset = start + slotPrefix.length
    const { x, y } = publicKey.export({ format: 'jwk' })
    Buffer.from(x,'base64url').copy(exe, offset)
    Buffer.from(y,'base64url').copy(exe, offset + 32)
    material.copy(exe, offset + 64)
    const pin = hostDigest ? Buffer.from(hostDigest, 'hex') : Buffer.alloc(32)
    pin.copy(exe, offset + 96)
    const result = await file.write(exe, offset, 128, offset)
    if (result.bytesWritten !== 128) throw new Error('播放器与游戏包绑定写入不完整。')
    // The staged unsigned image is the KDF context. Exclude PE checksum,
    // certificate directory and appended certificates for post-export signing.
    exe.fill(0, pe + 88, pe + 92)
    return crypto.createHash('sha256').update(exe).update(Buffer.alloc((8 - exe.length % 8) % 8)).digest()
  } finally {
    exe?.fill(0)
    await file.close()
  }
}

async function writeNativePackage(target, { saveId, scripted, entries, passphrase = null, executable,
  recipient, hostDigest, split = true, volumeKiB = defaultVolumeKiB, dataDir = 'Game.Data' }) {
  if (!executable) throw new Error('发行需要配套原生播放器。')
  if (split) validateVolumes(volumeKiB, dataDir)
  const password = passphrase !== null
  if (password && (recipient || typeof passphrase !== 'string' || !passphrase.trim())) throw new Error('口令或接收方选项无效。')
  if (scripted ? !/^[A-F0-9]{64}$/.test(hostDigest ?? '') : hostDigest !== undefined)
    throw new Error('脚本宿主摘要与发行清单不匹配。')
  if (!entries.length || entries.length > 65536) throw new Error('原生包条目数超出范围')
  const header = crypto.randomBytes(32)
  header.write('VNPN', 0, 'ascii')
  header.writeUInt32LE(4, 4)
  header[24] = recipient ? 2 : password ? 1 : 0
  const salt = header.subarray(8, 24)
  const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const seed = password ? await derive(passphrase, salt, 600000, 32, 'sha256') : crypto.randomBytes(32)
  const records = [], ends = []
  const seen = new Set()
  let output, key, total = 0
  try {
    const envelope = recipient ? crypto.publicEncrypt({
      key: recipient, oaepHash: 'sha256', padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    }, seed) : Buffer.alloc(0)
    const material = recipient ? Buffer.alloc(32) : password ? crypto.randomBytes(32) : seed
    const image = await bindPlayer(executable, signer.publicKey, material, hostDigest)
    const info = Buffer.alloc(36)
    image.copy(info)
    // HKDF separates the catalogue (0) and each asset (1..N) by ordinal.
    // The nonce counter is monotonic over the entire release, including volumes.
    function selectAsset(ordinal) {
      key?.fill(0)
      info.writeUInt32BE(ordinal, 32)
      key = Buffer.from(crypto.hkdfSync('sha256', seed, salt, info, 32))
    }
    output = await fs.open(target, 'wx+')
    await output.writeFile(header)
    if (envelope.length) await output.writeFile(envelope)
    async function seal(id, bytes) {
      const nonce = Buffer.alloc(12)
      header.copy(nonce, 0, 24, 32)
      nonce.writeUInt32BE(id, 8)
      const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 })
      cipher.setAAD(header)
      const encrypted = cipher.update(bytes)
      if (cipher.final().length || encrypted.length !== bytes.length) throw new Error('分片加密长度错误。')
      const tag = cipher.getAuthTag()
      if (id === 0) return { encrypted, tag }
      if (encrypted.length) await output.writeFile(encrypted)
      total += encrypted.length
      const digest = crypto.createHash('sha256').update(encrypted).digest()
      return Buffer.concat([tag, digest]).toString('base64')
    }
    let number = 0
    async function encode(relative, bytes) {
      let payload = bytes
      let compressed
      try {
        if (bytes.length > 96 && !/\.(png|mp3)$/i.test(relative)) {
          compressed = await deflate(bytes, { level: 9 })
          if (compressed.length < bytes.length) payload = compressed
        }
        if (number >= 0xffffffff) throw new Error('原生包分片数超出范围')
        const tag = await seal(++number, payload)
        return [payload.length, tag]
      } finally {
        compressed?.fill(0)
      }
    }
    // Keep the theme contiguous before assigning asset ordinals. Its eventual
    // volume boundary depends on compressed lengths, not on source file sizes.
    const { game = [], theme = [] } = Object.groupBy(entries,
      entry => split && entry.relative.startsWith('Theme/') ? 'theme' : 'game')
    for (const { relative, source, data } of game.concat(theme)) {
      if (/\.(dll|exe|pdb|vnscript|cs)$/i.test(relative)) throw new Error('发行包不允许脚本源码、调试符号或程序集。')
      selectAsset(records.length + 1)
      if (seen.has(relative.toLowerCase()) || /[\\:\0]|(^|\/)\.{0,2}(\/|$)/.test(relative))
        throw new Error('非法或重复的包内路径 ' + relative)
      seen.add(relative.toLowerCase())
      const input = source ? await fs.open(source, 'r') : null
      try {
        const bytes = source ? null : Buffer.from(data)
        const size = input ? (await input.stat()).size : bytes.length
        if (size > maxEntry) throw new Error('单个素材超过 256 MiB ' + relative)
        const step = chunkBytes
        const chunks = []
        const scratch = input ? Buffer.allocUnsafe(Math.min(step, size)) : null
        try {
          for (let pos = 0; pos < size || pos === 0; pos += step) {
            const end = Math.min(pos + step, size)
            const block = input ? scratch.subarray(0, end - pos) : bytes.subarray(pos, end)
            if (input) {
              let filled = 0
              while (filled < block.length) {
                const { bytesRead } = await input.read(block, filled, block.length - filled, pos + filled)
                if (!bytesRead) throw new Error('导出期间素材大小发生变化 ' + relative)
                filled += bytesRead
              }
            }
            chunks.push(await encode(relative, block))
          }
          if (input && (await input.stat()).size !== size) throw new Error('导出期间素材大小发生变化 ' + relative)
          records.push([relative, size, chunks])
          ends.push(total)
        } finally {
          scratch?.fill(0)
          bytes?.fill(0)
        }
      } finally { await input?.close() }
    }
    const prefix = header.length + envelope.length
    const volumes = split ? await splitPayload(target, output, prefix, total, ends, volumeKiB, dataDir, game.length) : undefined
    const indexStart = prefix + (volumes?.first ?? total)
    const directory = JSON.stringify({ volumes: volumes?.table, dataDir: volumes ? dataDir : undefined,
      saveId, scripted, rid: 'win-x64', chunkBytes, hostDigest, records })
    // Resolve an accidental physical size tie with authenticated JSON whitespace,
    // before sealing the index. Never re-encrypt an index under the same nonce.
    const masterSize = indexStart + Buffer.byteLength(directory) + 16 + 64 + 4
    let pad = 0
    while (volumes?.physicalSizes.has(masterSize + pad)) pad++
    const index = Buffer.from(directory + ' '.repeat(pad))
    try {
      if (index.length > maxIndex) throw new Error('原生包索引过大')
      selectAsset(0)
      seed.fill(0)
      const { encrypted, tag } = await seal(0, index)
      const size = Buffer.alloc(4)
      size.writeUInt32LE(index.length)
      const signature = crypto.createSign('sha256').update(header).update(envelope)
        .update(encrypted).update(tag).update(size).sign({ key: signer.privateKey, dsaEncoding: 'ieee-p1363' })
      // A truncated staging file retains its old cursor. Always use positional writes.
      let position = indexStart
      for (const field of [encrypted, tag, signature, size]) {
        for (let offset = 0; offset < field.length;) {
          const { bytesWritten } = await output.write(field, offset, field.length - offset, position)
          if (!bytesWritten) throw new Error('签名索引写入不完整。')
          offset += bytesWritten
          position += bytesWritten
        }
      }
      return volumes?.table.length ?? 0
    } finally { index.fill(0) }
  } finally {
    seed.fill(0)
    key?.fill(0)
    await output?.close()
  }
}

module.exports = { writeNativePackage, parseRecipient }
