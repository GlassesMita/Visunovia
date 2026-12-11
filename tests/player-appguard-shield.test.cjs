'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

const { buildPerGameWasmVault, instantiateWasmVault, vnArx256Reference } = require('../apps/player-desktop/lib/wasmVaultBuilder.cjs')
const { shardPackageFile, openShardedHandle } = require('../apps/player-desktop/lib/shardedStore.cjs')
const { generateProjectKeys } = require('../apps/player-desktop/lib/projectKeys.cjs')
const { packProject, FORMAT_VERSION_V2 } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { openSource } = require('../apps/player-desktop/lib/source.cjs')
const { createPlayerServer, SESSION_HEADER } = require('../apps/player-desktop/lib/contentServer.cjs')
const {
  stripJsComments,
  encryptRuntimeBundle,
} = require('../apps/player-desktop/lib/obfuscateBuild.cjs')

for (const preferClangAot of [true, false]) {
  const compilerMode = preferClangAot ? '优先 Clang' : 'JS 生成器'
  test(`WASM Vault（${compilerMode}）保留流变换并拒绝无效凭证`, () => {
    const secretA = crypto.randomBytes(48)
    const secretB = crypto.randomBytes(32)
    const proof = 0x3b8c91e7
    const built = buildPerGameWasmVault({
      secrets: [secretA, secretB],
      proofTokenU32: proof,
      preferClangAot,
    })
    assert.equal(WebAssembly.validate(built.wasmBytes), true)
    const vault = instantiateWasmVault(built.wasmBytes, built.exportNames)
    const { unlock, transform, memory } = built.exportNames
    assert.deepEqual(Object.keys(vault.exports).sort(), [unlock, transform, memory].sort())

    const key = crypto.randomBytes(32)
    const nonce = crypto.randomBytes(16)
    const sample = crypto.randomBytes(140000)
    const encRef = vnArx256Reference(sample, key, nonce, 519)
    const encWasm = vault.transformBuffer(sample, key, nonce, 519)
    assert.equal(encWasm.equals(encRef), true)
    assert.equal(vault.transformBuffer(encWasm, key, nonce, 519).equals(sample), true)

    assert.deepEqual(vault.unlockSecret(0, proof), secretA)
    assert.deepEqual(vault.unlockSecret(1, proof), secretB)

    assert.equal(vault.exports[unlock](0, proof), secretA.length)
    const output = Buffer.from(vault.exports[memory].buffer, built.mem.OUT_SECRET, built.mem.OUT_SECRET_CAP)
    assert.deepEqual(output.subarray(0, secretA.length), secretA)
    assert.equal(vault.exports[unlock](0, proof ^ 0x10), 0)
    assert.deepEqual(output, Buffer.alloc(output.length))
    assert.equal(vault.unlockSecret(2, proof).length, 0)
    assert.deepEqual(vault.unlockSecret(1, proof), secretB)
  })
}

test('v4 发行分片使用独立认证加密，支持内层媒体 Range 读取并验证分片摘要', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-shard-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const projectDir = path.join(dir, 'proj')
  const shardedDir = path.join(dir, 'dist-game')
  fs.mkdirSync(path.join(projectDir, 'Scripts', 'Main'), { recursive: true })
  fs.mkdirSync(path.join(projectDir, 'Assets', 'Musics'), { recursive: true })
  fs.writeFileSync(path.join(projectDir, 'Project.tlor'), '<project version="1.1"><metadata><title>分包测试</title><version>1.0</version></metadata><entryScene>start</entryScene></project>')
  fs.writeFileSync(path.join(projectDir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({
    id: 'start',
    nodes: [{ id: 's1', type: 'StartNode', data: { bgm: 'Assets/Musics/big.wav' } }],
    connections: [],
  }))
  const audioPlain = crypto.randomBytes(1200 * 1024) // ~1.2 MB 触发多分片 + 多分块 AEAD
  fs.writeFileSync(path.join(projectDir, 'Assets', 'Musics', 'big.wav'), audioPlain)

  const keys = generateProjectKeys()
  const stagingPkg = path.join(dir, 'staging.vnpkg')
  const packed = await packProject({
    projectDir,
    outputPath: stagingPkg,
    formatVersion: FORMAT_VERSION_V2,
    recipientPublicKeyRaw: keys.encryption.publicKeyRaw,
    signingPrivateKeyDer: keys.signing.privateKeyDer,
    chunkedMedia: true,
    pruneUnusedAssets: true,
  })

  const metaKey32 = crypto.randomBytes(32)
  const sharded = await shardPackageFile({
    sourcePackagePath: stagingPkg,
    targetDirectory: shardedDir,
    packageId: packed.packageId,
    metaKey32,
    signingPrivateKeyDer: keys.signing.privateKeyDer,
    targetShardCount: 4,
  })
  assert.ok(sharded.shardCount >= 2)

  assert.equal(sharded.shardVersion, 4)
  // 检查文件头，随机密文内部偶然出现四个相同字节不表示泄漏。
  const metaBytes = fs.readFileSync(sharded.metaPath)
  assert.equal(metaBytes.subarray(16, 20).toString(), 'VNS4')
  for (const rel of sharded.shards) {
    const b = fs.readFileSync(path.join(shardedDir, rel))
    assert.notEqual(b.subarray(0, 4).toString(), 'VNP1')
  }

  // v4 不依赖旧的 WASM 自研流变换。
  const proof = 0x1234abcd
  const builtVault = buildPerGameWasmVault({
    secrets: [keys.encryption.privateKeyDer, keys.signing.publicKeyRaw, metaKey32],
    proofTokenU32: proof,
  })
  const vault = instantiateWasmVault(builtVault.wasmBytes, builtVault.exportNames)

  const source = await openSource({
    shardedDir,
    metaKey32: vault.unlockSecret(2, proof),
    publisherPublicKeyRaw: vault.unlockSecret(1, proof),
    privateKeyDer: vault.unlockSecret(0, proof),
    expectedMetaSha256: sharded.metaSha256,
    expectedShardVersion: 4,
    transformBuffer: () => assert.fail('v4 不应调用旧分片变换'),
    requireSignature: true,
  })
  t.after(() => source.close())

  assert.equal(source.manifest.title, '分包测试')
  const startOff = 500000
  const endOff = 700000
  const { stream, length } = await source.readAssetRange('Assets/Musics/big.wav', startOff, endOff)
  const parts = []
  for await (const c of stream) parts.push(c)
  assert.equal(length, endOff - startOff + 1)
  assert.ok(Buffer.concat(parts).equals(audioPlain.subarray(startOff, endOff + 1)))

  const token = crypto.randomBytes(16).toString('hex')
  const server = await createPlayerServer({ port: 0, staticRoot: dir, source, sessionToken: token })
  t.after(() => server.close())
  const get = (route, headers = {}) => fetch(new URL('/api/player/' + route, server.url), {
    headers: { [SESSION_HEADER]: token, ...headers },
  })
  for (const name of ['Scripts/Main/start.lor', 'manifest.json']) {
    const denied = await get('asset/' + name, { Range: 'bytes=0-80' })
    assert.equal(denied.status, 404)
    await denied.arrayBuffer()
  }
  assert.equal((await (await get('scenes/start')).json()).data.id, 'start')
  const media = await get('asset/Assets/Musics/big.wav', { Range: 'bytes=500000-700000' })
  assert.equal(media.status, 206)
  assert.equal(media.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), audioPlain.subarray(startOff, endOff + 1))

  // 篡改任一分片 1 字节必须触发 EBADHASH
  const firstShardPath = path.join(shardedDir, sharded.shards[0])
  const tampered = Buffer.from(fs.readFileSync(firstShardPath))
  tampered[tampered.length - 1] ^= 0xff
  fs.writeFileSync(firstShardPath, tampered)
  const { handle: h2 } = await openShardedHandle({
    directory: shardedDir,
    metaKey32,
    publisherPublicKeyRaw: keys.signing.publicKeyRaw,
    transformBuffer: vault.transformBuffer,
  })
  t.after(() => h2.close())
  await assert.rejects(h2.read(Buffer.alloc(16), 0, 16, 0), { code: 'EBADHASH' })
})

test('注释剥离和加密模块包往返读取', () => {
  const sample = `// 单行注释\n/* 块注释 */\nconst re = /https:\\/\\/a\\/b/g;\nconst s = "/* keep */ // keep";\nconst t = \`a \${1 + /* inner */ 2} b\`;\n`
  const stripped = stripJsComments(sample)
  assert.equal(stripped.includes('单行注释'), false)
  assert.equal(stripped.includes('块注释'), false)
  assert.equal(stripped.includes('/* keep */ // keep'), true)
  assert.equal(stripped.includes('/https:\\/\\/a\\/b/g'), true)

  const key32 = crypto.randomBytes(32)
  const enc = encryptRuntimeBundle({ 'a.cjs': sample }, key32)
  assert.equal(enc.includes(Buffer.from('https://a/b')), false)
  const { SealedContainerReader } = require('../apps/player-desktop/lib/sealedContainer.cjs')
  const cont = new SealedContainerReader({ buffer: enc, containerKey32: key32, signed: false })
  assert.equal(cont.readEntry('a.cjs').toString('utf8'), stripped)
  cont.close()
})
