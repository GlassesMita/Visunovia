'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const http = require('node:http')

const {
  packProject,
  loadPackage,
  computeFileSha256,
  stripPngMetadataChunks,
  FORMAT_VERSION_V2,
} = require('../apps/player-desktop/lib/vnpkg.cjs')
const { generateProjectKeys } = require('../apps/player-desktop/lib/projectKeys.cjs')
const { openSource } = require('../apps/player-desktop/lib/source.cjs')
const { createPlayerServer, SESSION_HEADER } = require('../apps/player-desktop/lib/contentServer.cjs')

function makePngWithTextChunk() {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const t = Buffer.from(type, 'ascii')
    const crc = Buffer.alloc(4) // synthetic test chunk
    return Buffer.concat([len, t, data, crc])
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', Buffer.alloc(13)),
    chunk('tEXt', Buffer.from('Software\0AuthorSecretPath C:\\Users\\Alice\\draft.psd')),
    chunk('IDAT', Buffer.from([1, 2, 3, 4])),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function makeRichProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vnpkg-harden-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'Scripts', 'Main'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'Assets', 'Backgrounds'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'Assets', 'Characters', 'Hero'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'Assets', 'Musics'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'UI', 'Theme'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'UI', 'Fonts'), { recursive: true })

  fs.writeFileSync(path.join(dir, 'Project.tlor'), '<project version="1.1"><metadata><title>安全测试</title><version>1.0</version></metadata><entryScene>start</entryScene></project>')
  fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({
    id: 'start',
    nodes: [
      { id: 'n1', type: 'StartNode', position: { x: 100, y: 200 }, comment: '内部注释' },
      { id: 'n2', type: 'BackgroundNode', position: { x: 300, y: 200 }, data: { background: 'Assets/Backgrounds/used.png', bgm: 'Assets/Musics/theme.wav' } },
    ],
    connections: [{ source: 'n1', target: 'n2' }],
    sceneGraphAuthority: 'lor',
    vns: { source: '# 绝密原稿注释\n旁白: 你好\n', graphDigest: 'deadbeef' },
  }))
  fs.writeFileSync(path.join(dir, 'Assets', 'Characters', 'Manifest.resona'), JSON.stringify({
    characters: [{
      id: 'Hero',
      displayId: '主角',
      avatar: 'Assets/Characters/Hero/avatar.png',
      sprites: ['Assets/Characters/Hero/normal.png'],
      expressions: { 默认: 'Assets/Characters/Hero/normal.png' },
      note: '原著原型备注不应泄露',
    }],
  }))
  fs.writeFileSync(path.join(dir, 'Assets', 'Backgrounds', 'used.png'), makePngWithTextChunk())
  fs.writeFileSync(path.join(dir, 'Assets', 'Backgrounds', 'unused_draft.png'), Buffer.from('draft-secret'))
  fs.writeFileSync(path.join(dir, 'Assets', 'Characters', 'Hero', 'avatar.png'), makePngWithTextChunk())
  fs.writeFileSync(path.join(dir, 'Assets', 'Characters', 'Hero', 'normal.png'), makePngWithTextChunk())
  fs.writeFileSync(path.join(dir, 'Assets', 'Characters', 'Hero', 'unused_alt.png'), Buffer.from('alt-secret'))
  // 超过 1 个分块（300 KiB > 128 KiB）用于验证多分块内存 Range 流式解密
  fs.writeFileSync(path.join(dir, 'Assets', 'Musics', 'theme.wav'), crypto.randomBytes(300 * 1024))
  fs.writeFileSync(path.join(dir, 'UI', 'Theme', 'theme.css'), '@font-face { src: url("/api/player/asset/UI/Fonts/game.ttf"); }')
  fs.writeFileSync(path.join(dir, 'UI', 'Fonts', 'game.ttf'), Buffer.from('font-bytes'))
  return dir
}

test('VNPKG v2 加固：一游一密 + Ed25519 验签 + 去敏 + 废稿裁剪 + 零落盘分块媒体流', async (t) => {
  const dir = makeRichProject(t)
  const keys = generateProjectKeys()
  const wrongKeys = generateProjectKeys()
  const pkgPath = path.join(dir, 'hardened.vnpkg')
  fs.writeFileSync(path.join(dir, 'draft.psd'), 'draft')
  fs.writeFileSync(path.join(dir, 'old.vnpkg'), 'old export')
  fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.vns'), 'original')

  const packed = await packProject({
    projectDir: dir,
    outputPath: pkgPath,
    formatVersion: FORMAT_VERSION_V2,
    recipientPublicKeyRaw: keys.encryption.publicKeyRaw,
    signingPrivateKeyDer: keys.signing.privateKeyDer,
    chunkedMedia: true,
    pruneUnusedAssets: true,
  })
  assert.equal(packed.formatVersion, 2)
  assert.equal(packed.signed, true)
  assert.equal(packed.chunkedMedia, true)
  assert.ok(packed.prunedAssets.includes('Assets/Backgrounds/unused_draft.png'))
  assert.ok(packed.prunedAssets.includes('Assets/Characters/Hero/unused_alt.png'))

  // 1. 旧版仓库共享默认密钥无法解开
  await assert.rejects(loadPackage({ packagePath: pkgPath }), { code: 'EWRONGKEY' })

  // 2. 错误的发行者公钥拒载（防重打包）
  await assert.rejects(loadPackage({
    packagePath: pkgPath,
    privateKeyDer: keys.encryption.privateKeyDer,
    requireSignature: true,
  }), { code: 'EBADSIGNATURE' })
  await assert.rejects(loadPackage({
    packagePath: pkgPath,
    privateKeyDer: keys.encryption.privateKeyDer,
    publisherPublicKeyRaw: wrongKeys.signing.publicKeyRaw,
    requireSignature: true,
  }), { code: 'EBADSIGNATURE' })

  // 3. 篡改哈希拒载
  await assert.rejects(loadPackage({
    packagePath: pkgPath,
    privateKeyDer: keys.encryption.privateKeyDer,
    publisherPublicKeyRaw: keys.signing.publicKeyRaw,
    expectedSha256: '0'.repeat(64),
  }), { code: 'EBADHASH' })

  // 4. 正确密钥 + 签名 + SHA256 正常加载
  const sha256 = await computeFileSha256(pkgPath)
  const reader = await loadPackage({
    packagePath: pkgPath,
    privateKeyDer: keys.encryption.privateKeyDer,
    publisherPublicKeyRaw: keys.signing.publicKeyRaw,
    requireSignature: true,
    expectedSha256: sha256,
  })
  t.after(() => reader.close())
  assert.equal(reader._material, undefined)
  assert.equal(reader._keyMaterial, undefined)
  for (const name of ['draft.psd', 'old.vnpkg', 'Scripts/Main/start.vns', 'Project.tlor']) {
    assert.equal(reader.has(name), false, name)
    assert.ok(packed.prunedAssets.includes(name))
  }

  // 5. 验证去敏：vns.source、节点 position/comment、角色 note、PNG tEXt、未引用资源全部清除
  const lor = JSON.parse(await reader.readText('Scripts/Main/start.lor'))
  assert.equal(lor.vns, undefined)
  assert.equal(lor.nodes[0].position, undefined)
  assert.equal(lor.nodes[0].comment, undefined)

  const charManifest = JSON.parse(await reader.readText('Assets/Characters/Manifest.resona'))
  assert.equal(charManifest.characters[0].note, undefined)

  const pngBytes = await reader.read('Assets/Backgrounds/used.png')
  assert.equal(pngBytes.includes(Buffer.from('AuthorSecretPath')), false)
  assert.equal(stripPngMetadataChunks(pngBytes).equals(pngBytes), true)

  assert.equal(reader.has('Assets/Backgrounds/unused_draft.png'), false)
  assert.equal(reader.has('Assets/Characters/Hero/unused_alt.png'), false)
  assert.equal(reader.has('UI/Fonts/game.ttf'), true)

  // 6. 验证分块 AEAD 媒体纯内存 Range 读取（不触发磁盘临时缓存）
  let diskCacheCalled = false
  reader._decryptMediaToFile = () => {
    diskCacheCalled = true
    throw new Error('v2 分块媒体不应落盘')
  }
  const expectedWav = fs.readFileSync(path.join(dir, 'Assets', 'Musics', 'theme.wav'))
  const start = 128 * 1024 - 17
  const end = 256 * 1024 + 31
  const { stream, length } = await reader.openMediaRange('Assets/Musics/theme.wav', start, end)
  const chunks = []
  for await (const c of stream) chunks.push(c)
  const got = Buffer.concat(chunks)
  assert.equal(diskCacheCalled, false)
  assert.equal(length, end - start + 1)
  assert.ok(got.equals(expectedWav.subarray(start, end + 1)))
})

test('本地内容服务器开启 sessionToken 后拒绝无令牌的本机进程访问', async (t) => {
  const dir = makeRichProject(t)
  const source = await openSource({ projectPath: dir })
  t.after(() => source.close())
  const token = crypto.randomBytes(16).toString('hex')
  const server = await createPlayerServer({ port: 0, staticRoot: dir, source, sessionToken: token })
  t.after(() => server.close())

  const req = (pathname, headers = {}) => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port: server.port, path: pathname, headers }, (res) => {
      const body = []
      res.on('data', (d) => body.push(d))
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(body).toString('utf8') }))
    }).on('error', reject)
  })

  const unauth = await req('/api/player/manifest')
  assert.equal(unauth.status, 403)
  const wrongToken = await req('/api/player/manifest', { [SESSION_HEADER]: '0'.repeat(32) })
  assert.equal(wrongToken.status, 403)
  const auth = await req('/api/player/manifest', { [SESSION_HEADER]: token })
  assert.equal(auth.status, 200)
  assert.equal(JSON.parse(auth.text).success, true)
})
