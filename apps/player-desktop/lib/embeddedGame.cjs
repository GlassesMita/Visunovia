'use strict'

const fs = require('node:fs')
const path = require('node:path')

const GAME_DIRECTORY = 'visunovia-game'
const GAME_PACKAGE = 'game.vnpkg'
const GAME_SHARDED_META = 'meta.idx'
const GAME_METADATA = 'game.json'

function embeddedGame(resourcesPath) {
  const directory = path.join(resourcesPath, GAME_DIRECTORY)
  try {
    if (!fs.lstatSync(directory).isDirectory()) return null
    const packagePath = path.join(directory, GAME_PACKAGE)
    const metaPath = path.join(directory, GAME_SHARDED_META)
    const metadataPath = path.join(directory, GAME_METADATA)
    const hasSingle = fs.lstatSync(packagePath, { throwIfNoEntry: false })?.isFile() === true
    const hasSharded = fs.lstatSync(metaPath, { throwIfNoEntry: false })?.isFile() === true
    if (!hasSingle && !hasSharded) return null
    const metadataFile = fs.lstatSync(metadataPath)
    if (!metadataFile.isFile() || metadataFile.size > 4096) return null
    const { packageId } = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
    if (typeof packageId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(packageId)) return null
    if (hasSharded) {
      return { packagePath: metaPath, shardedDir: directory, sharded: true, packageId }
    }
    return { packagePath, packageId }
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError || error instanceof TypeError) return null
    throw error
  }
}

function loadEmbeddedBinding() {
  if (fs.existsSync(path.join(__dirname, 'release.json'))) {
    // 独立版的绑定校验失败必须中止启动，不能降级为通用播放器。
    const { openReleaseBinding } = require('./releaseBinding.cjs')
    return openReleaseBinding(process.resourcesPath, require('./release.json'))
  }
  // 通用 Player 无绑定，兼容早期模板中的独立绑定文件。
  if (!fs.existsSync(path.join(__dirname, 'embeddedBinding.cjs'))) return null
  const binding = require('./embeddedBinding.cjs')
  if (!binding || !Buffer.isBuffer(binding.publisherPublicKeyRaw)
    || (typeof binding.openEmbeddedSource !== 'function' && typeof binding.getPrivateKeyDer !== 'function')) {
    throw Object.assign(new Error('游戏内置绑定无效'), { code: 'EBINDING' })
  }
  return binding
}

module.exports = {
  embeddedGame,
  loadEmbeddedBinding,
  GAME_DIRECTORY,
  GAME_PACKAGE,
  GAME_SHARDED_META,
  GAME_METADATA,
}
