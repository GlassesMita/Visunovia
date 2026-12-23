'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { GAME_DIRECTORY, GAME_SHARDED_META } = require('./embeddedGame.cjs')
const { SealedContainerReader } = require('./sealedContainer.cjs')
const { instantiateWasmVault } = require('./wasmVaultRuntime.cjs')
const { withOfflineKeys } = require('./offlineUnlock.cjs')

// 认证版只把公开信息写入 WASM。免认证版还需携带本次发行的解密材料。
const PUBLIC_SLOTS = Object.freeze(['publisherPublicKeyRaw', 'metaSha256', 'packageId', 'uiSha256'])
const RELEASE_SLOTS = Object.freeze([...PUBLIC_SLOTS, 'privateKeyDer', 'metaKey32', 'uiKey32'])

function openReleaseBinding(resourcesPath, { wasmName, exportNames, proofMask, proofTarget, offlineUnlock }) {
  const directory = path.join(resourcesPath, GAME_DIRECTORY)
  const metaPath = path.join(directory, GAME_SHARDED_META)
  const metaHead = fs.readFileSync(metaPath).readUInt32LE(0)
  const proof = (metaHead ^ proofMask ^ proofTarget) >>> 0
  const wasm = fs.readFileSync(path.join(__dirname, wasmName))
  const { transformBuffer, unlockSecret } = instantiateWasmVault(wasm, exportNames)
  function read(name) {
    const value = unlockSecret(RELEASE_SLOTS.indexOf(name), proof)
    if (!value.length) throw Object.assign(new Error('游戏内置绑定凭证无效'), { code: 'EBINDINGPROOF' })
    return value
  }

  const publisherPublicKeyRaw = read('publisherPublicKeyRaw')
  const packageId = read('packageId').toString('utf8')
  const metaSha256 = read('metaSha256').toString('hex')
  const uiSha256 = read('uiSha256').toString('hex')
  const protectedRelease = offlineUnlock !== undefined
  let ui = null

  async function openEmbeddedSource({ passphrase, savesRoot, cache }) {
    const { openSource } = require('./source.cjs')
    async function open({ privateKeyDer, metaKey32, uiKey32 }) {
      const reader = new SealedContainerReader({
        filePath: path.join(directory, 'ui.pak'),
        containerKey32: uiKey32,
        publisherPublicKeyRaw,
        expectedSha256: uiSha256,
        transformBuffer,
        signed: true,
      })
      try {
        const source = await openSource({
          shardedDir: directory, packagePath: metaPath, savesRoot,
          privateKeyDer, metaKey32, publisherPublicKeyRaw, requireSignature: true,
          expectedMetaSha256: metaSha256, expectedPackageId: packageId, expectedShardVersion: 4,
        })
        ui?.close()
        ui = reader
        return source
      } catch (error) {
        reader.close()
        throw error
      }
    }
    if (protectedRelease) {
      return withOfflineKeys({ envelope: offlineUnlock, releaseId: metaSha256, passphrase, cache }, open)
    }
    const keys = {}
    try {
      for (const name of ['privateKeyDer', 'metaKey32', 'uiKey32']) keys[name] = read(name)
      return await open(keys)
    } finally {
      for (const value of Object.values(keys)) value.fill(0)
    }
  }

  return Object.freeze({
    hardened: true,
    sharded: true,
    sealed: true,
    packageId,
    unlockId: protectedRelease ? metaSha256 : null,
    openEmbeddedSource,
    uiContainer: Object.freeze({ readEntry: (name) => ui.readEntry(name) }),
    closeContainers: () => ui?.close(),
  })
}

module.exports = { PUBLIC_SLOTS, RELEASE_SLOTS, openReleaseBinding }
