'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const http = require('node:http')

const { packSealedContainerFile, SealedContainerReader } = require('../apps/player-desktop/lib/sealedContainer.cjs')
const { JIT_INVOKE_PARAMETER, extractProtectedMethods, createJitMethodRuntime } = require('../apps/player-desktop/lib/jitMethodVault.cjs')
const { generateProjectKeys } = require('../apps/player-desktop/lib/projectKeys.cjs')
const { buildPerGameWasmVault, instantiateWasmVault } = require('../apps/player-desktop/lib/wasmVaultBuilder.cjs')
const { createPlayerServer, SESSION_HEADER } = require('../apps/player-desktop/lib/contentServer.cjs')
const { openSource } = require('../apps/player-desktop/lib/source.cjs')

test('JIT 方法体动态解密与即时卸载：同步/异步函数与类方法全通过且空闲常驻为 0', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-jit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const keys = generateProjectKeys()
  const methodKey32 = crypto.randomBytes(32)

  const src = `
const SECRET_FACTOR = 7;
function syncCalc(x, { offset = 2 } = {}) {
  return x * SECRET_FACTOR + offset;
}
class VaultWorker {
  constructor(bias) { this.bias = bias; }
  async asyncCompute(v) {
    await Promise.resolve();
    return syncCalc(v, { offset: this.bias });
  }
}
module.exports = { syncCalc, VaultWorker };
`
  const methodStore = Object.create(null)
  const extracted = extractProtectedMethods(
    src,
    [
      { name: 'syncCalc', kind: 'function' },
      { name: 'asyncCompute', kind: 'method' },
    ],
    methodStore,
  )
  assert.equal(extracted.extracted.length, 2)
  // 源码中不再包含原方法体实现
  assert.equal(extracted.source.includes('SECRET_FACTOR + offset'), false)
  assert.equal(extracted.source.includes('await Promise.resolve()'), false)
  assert.doesNotMatch(extracted.source, /\bglobalThis\b|\bSymbol\.for\b/)

  // 打包进签名加密容器 methods.pak，并经 WASM Vault 解密
  const pakPath = path.join(dir, 'methods.pak')
  const packed = await packSealedContainerFile({
    outputPath: pakPath,
    entries: methodStore,
    containerKey32: methodKey32,
    signingPrivateKeyDer: keys.signing.privateKeyDer,
  })
  const proof = 0x99887766
  const built = buildPerGameWasmVault({ secrets: [methodKey32], proofTokenU32: proof })
  const vault = instantiateWasmVault(built.wasmBytes, built.exportNames)

  const reader = new SealedContainerReader({
    filePath: pakPath,
    containerKey32: vault.unlockSecret(0, proof),
    publisherPublicKeyRaw: keys.signing.publicKeyRaw,
    expectedSha256: packed.sha256,
    transformBuffer: vault.transformBuffer,
    signed: true,
  })
  t.after(() => reader.close())

  const runtime = createJitMethodRuntime(reader)
  const mod = { exports: {} }
  new Function('module', 'exports', JIT_INVOKE_PARAMETER, extracted.source)(mod, mod.exports, runtime.i)

  assert.equal(mod.exports.syncCalc(6), 44)
  assert.equal(mod.exports.syncCalc(6, { offset: 10 }), 52)
  const worker = new mod.exports.VaultWorker(5)
  assert.equal(await worker.asyncCompute(3), 26)

  const stats = runtime.stats()
  assert.equal(stats.totalInvocations, 4) // syncCalc×2 + asyncCompute×1 + 内部 syncCalc×1
  assert.equal(stats.totalUnloads, 4)
  assert.equal(stats.activeMethods, 0) // 空闲时 0 方法体常驻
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
  const uiReader = new SealedContainerReader({
    filePath: uiPak,
    containerKey32: uiKey32,
    publisherPublicKeyRaw: keys.signing.publicKeyRaw,
    expectedSha256: packed.sha256,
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
