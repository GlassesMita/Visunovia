'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const http = require('node:http')

const { packSealedContainerFile, SealedContainerReader } = require('../apps/player-desktop/lib/sealedContainer.cjs')
const { generateProjectKeys } = require('../apps/player-desktop/lib/projectKeys.cjs')
const { buildPerGameWasmVault, instantiateWasmVault } = require('../apps/player-desktop/lib/wasmVaultBuilder.cjs')
const { createPlayerServer, SESSION_HEADER } = require('../apps/player-desktop/lib/contentServer.cjs')
const { openSource } = require('../apps/player-desktop/lib/source.cjs')

test('发行界面绑定拒绝错误摘要或签名公钥', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-ui-binding-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const keys = generateProjectKeys()
  const containerKey32 = crypto.randomBytes(32)
  const filePath = path.join(dir, 'ui.pak')
  const packed = await packSealedContainerFile({
    outputPath: filePath,
    entries: { 'index.html': '<title>Player</title>' },
    containerKey32,
    signingPrivateKeyDer: keys.signing.privateKeyDer,
  })
  const options = { filePath, containerKey32, expectedSha256: packed.sha256, publisherPublicKeyRaw: keys.signing.publicKeyRaw }
  assert.throws(() => new SealedContainerReader({ ...options, expectedSha256: '00'.repeat(32) }), { code: 'EBADHASH' })
  const other = generateProjectKeys()
  assert.throws(() => new SealedContainerReader({ ...options, publisherPublicKeyRaw: other.signing.publicKeyRaw }), { code: 'EBADSIGNATURE' })
})

test('加密容器 ui.pak 直接驱动本地内容服务器，磁盘无需 www_player_build', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-uipak-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const projDir = path.join(dir, 'proj')
  fs.mkdirSync(path.join(projDir, 'Scripts', 'Main'), { recursive: true })
  fs.writeFileSync(path.join(projDir, 'Project.tlor'), '<project version="1.1"><metadata><title>UI测试</title><version>1.0</version></metadata><entryScene>start</entryScene></project>')
  fs.writeFileSync(path.join(projDir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes: [], connections: [] }))

  const keys = generateProjectKeys()
  const uiKey32 = crypto.randomBytes(32)
  const uiPak = path.join(dir, 'ui.pak')
  const packed = await packSealedContainerFile({
    outputPath: uiPak,
    entries: {
      'index.html': '<!doctype html><html><body>SEALED_UI_OK</body></html>',
      'assets/app.js': 'console.log("sealed-js")',
    },
    containerKey32: uiKey32,
    signingPrivateKeyDer: keys.signing.privateKeyDer,
  })
  const vault = buildPerGameWasmVault({ secrets: [uiKey32], proofTokenU32: 123, preferClangAot: false })
  const { transformBuffer } = instantiateWasmVault(vault.wasmBytes, vault.exportNames)
  const uiReader = new SealedContainerReader({
    filePath: uiPak,
    containerKey32: uiKey32,
    publisherPublicKeyRaw: keys.signing.publicKeyRaw,
    expectedSha256: packed.sha256,
    transformBuffer,
    signed: true,
  })
  t.after(() => uiReader.close())

  const source = await openSource({ projectPath: projDir })
  t.after(() => source.close())
  const token = crypto.randomBytes(16).toString('hex')
  const server = await createPlayerServer({
    port: 0,
    staticRoot: path.join(dir, 'non-existent-www'),
    source,
    sessionToken: token,
    staticContainer: uiReader,
  })
  t.after(() => server.close())

  const get = (p, headers = {}) => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port: server.port, path: p, headers }, (res) => {
      const chunks = []
      res.on('data', (d) => chunks.push(d))
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }))
    }).on('error', reject)
  })

  const r1 = await get('/', { [SESSION_HEADER]: token })
  assert.equal(r1.status, 200)
  assert.match(r1.text, /SEALED_UI_OK/)
  const r2 = await get('/assets/app.js', { [SESSION_HEADER]: token })
  assert.equal(r2.status, 200)
  assert.match(r2.text, /sealed-js/)
  const rUnauth = await get('/')
  assert.equal(rUnauth.status, 403)
})
