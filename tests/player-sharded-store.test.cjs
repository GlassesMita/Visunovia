'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { shardPackageFile, openShardedHandle } = require('../apps/player-desktop/lib/shardedStore.cjs')
const { generateProjectKeys } = require('../apps/player-desktop/lib/projectKeys.cjs')
const { vnArx256Reference } = require('../apps/player-desktop/lib/wasmVaultBuilder.cjs')

const PAGE = 128 * 1024
const digest = (data) => crypto.createHash('sha256').update(data).digest('hex')

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-shards-'))
  const { signing } = generateProjectKeys()
  const options = { directory, publisherPublicKeyRaw: signing.publicKeyRaw, metaKey32: crypto.randomBytes(32) }
  const handles = []
  t.after(async () => {
    await Promise.all(handles.map((handle) => handle.close()))
    await fs.rm(directory, { recursive: true, force: true })
  })
  const open = async (overrides = {}) => {
    const result = await openShardedHandle({ ...options, ...overrides })
    handles.push(result.handle)
    return result
  }
  return { directory, signing, metaKey32: options.metaKey32, open }
}

async function makeV4(t) {
  const { directory, signing, metaKey32, open } = await fixture(t)
  const data = crypto.randomBytes(9 * PAGE + 38) // 两片等长，各自最后一页不满
  const sourcePackagePath = path.join(directory, 'source')
  await fs.writeFile(sourcePackagePath, data)
  const info = await shardPackageFile({
    sourcePackagePath, targetDirectory: directory, packageId: 'test.v4', targetShardCount: 2,
    metaKey32, signingPrivateKeyDer: signing.privateKeyDer,
  })
  assert.equal(info.shardCount, 2)
  assert.equal(info.logicalSha256, digest(data))
  return { open, data, info, files: info.shards.map((name) => path.join(directory, name)) }
}

test('v4 拒绝错钥、缺失或错误的信任公钥、错误索引摘要和错误版本', async (t) => {
  const { open, info } = await makeV4(t)
  await assert.rejects(open({ metaKey32: crypto.randomBytes(32) }), { code: 'EBADCRYPT' })
  await assert.rejects(open({ publisherPublicKeyRaw: null }), { code: 'EBADSIGNATURE' })
  await assert.rejects(open({ publisherPublicKeyRaw: generateProjectKeys().signing.publicKeyRaw }),
    { code: 'EBADSIGNATURE' })
  await assert.rejects(open({ expectedMetaSha256: '0'.repeat(64) }), { code: 'EBADHASH' })
  await assert.rejects(open({ expectedShardVersion: 3 }), { code: 'EBADVERSION' })
  const blob = await fs.readFile(info.metaPath)
  blob[blob.length - 1] ^= 1
  await fs.writeFile(info.metaPath, blob)
  await assert.rejects(open(), { code: 'EBADSIGNATURE' })
})

test('v4 并发读取跨页、跨片和文件末尾，保持目标缓冲区边界', async (t) => {
  const { open, data, info } = await makeV4(t)
  const { handle, meta } = await open({ expectedMetaSha256: info.metaSha256, expectedShardVersion: 4 })
  const split = meta.shards[1].vOff
  const ranges = [[0, 1], [PAGE - 9, 42], [split - 31, PAGE + 98], [split, PAGE],
    [data.length - 10, 50], [data.length, 15], [0, data.length]]
  await Promise.all(ranges.map(async ([position, length]) => {
    const out = Buffer.alloc(length + 8, 0xab)
    const { bytesRead } = await handle.read(out, 4, length, position)
    const expected = data.subarray(position, position + length)
    assert.equal(bytesRead, expected.length)
    assert.deepEqual(out.subarray(4, 4 + bytesRead), expected)
    assert.deepEqual(out.subarray(0, 4), Buffer.alloc(4, 0xab))
    assert.deepEqual(out.subarray(4 + bytesRead), Buffer.alloc(length + 4 - bytesRead, 0xab))
  }))
  await handle.close()
  await assert.rejects(handle.read(Buffer.alloc(1), 0, 1, 0), { code: 'EBADF' })
})

test('v4 整片摘要通过后仍逐页认证，损坏页不向调用者返回明文', async (t) => {
  const { open, files } = await makeV4(t)
  const { handle } = await open()
  await handle.read(Buffer.alloc(1), 0, 1, 0)
  const bytes = await fs.readFile(files[0])
  bytes[PAGE + 16 + 7] ^= 1
  await fs.writeFile(files[0], bytes)
  const out = Buffer.alloc(32, 0xac)
  await assert.rejects(handle.read(out, 0, out.length, PAGE), { code: 'EBADCRYPT' })
  assert.deepEqual(out, Buffer.alloc(32, 0xac))
})

test('v4 首次读取时拒绝截断的分片和等长错片', async (t) => {
  const { open, files } = await makeV4(t)
  const first = await fs.readFile(files[0])
  assert.equal(first.length, (await fs.stat(files[1])).size)
  await fs.truncate(files[0], first.length - 1)
  await fs.writeFile(files[1], first)
  const { handle, meta } = await open()
  for (const shard of meta.shards) {
    await assert.rejects(handle.read(Buffer.alloc(1), 0, 1, shard.vOff), { code: 'EBADHASH' })
  }
})

test('合成的 v3 签名索引和带前缀分片支持按偏移读取，要求 v4 时拒绝旧版', async (t) => {
  const { directory, signing, metaKey32, open } = await fixture(t)
  const data = crypto.randomBytes(235)
  const f = 'chunks/0123456789.dat'
  const nonce = crypto.randomBytes(16)
  const key = crypto.createHmac('sha256', metaKey32).update('VN-SHARD:' + f).digest()
  const disk = Buffer.concat([crypto.randomBytes(64), vnArx256Reference(data, key, nonce, 0)])
  await fs.mkdir(path.join(directory, 'chunks'))
  await fs.writeFile(path.join(directory, f), disk)
  const meta = Buffer.from(JSON.stringify({
    v: 3, packageId: 'test.v3', totalSize: data.length, logicalSha256: digest(data),
    shards: [{ f, len: data.length, vOff: 0, pLen: 64, n: nonce.toString('base64'), h: digest(disk) }],
  }))
  const salt = crypto.randomBytes(16)
  const body = Buffer.concat([salt, vnArx256Reference(meta, metaKey32, salt, 0)])
  const sig = crypto.sign(null, body, { key: signing.privateKeyDer, format: 'der', type: 'pkcs8' })
  await fs.writeFile(path.join(directory, 'meta.idx'), Buffer.concat([body, sig]))
  await assert.rejects(open({ expectedShardVersion: 4 }), { code: 'EBADVERSION' })
  const { handle } = await open()
  const out = Buffer.alloc(107)
  await handle.read(out, 0, out.length, 53)
  assert.deepEqual(out, data.subarray(53, 53 + out.length))
})
