'use strict'

const fs = require('node:fs')
const path = require('node:path')

const GAME_DIRECTORY = 'visunovia-game'
const GAME_PACKAGE = 'game.vnpkg'
const GAME_METADATA = 'game.json'

function embeddedGame(resourcesPath) {
  const directory = path.join(resourcesPath, GAME_DIRECTORY)
  try {
    if (!fs.lstatSync(directory).isDirectory()) return null
    const packagePath = path.join(directory, GAME_PACKAGE)
    const metadataPath = path.join(directory, GAME_METADATA)
    if (!fs.lstatSync(packagePath).isFile()) return null
    const metadataFile = fs.lstatSync(metadataPath)
    if (!metadataFile.isFile() || metadataFile.size > 4096) return null
    const { packageId } = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
    return typeof packageId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(packageId)
      ? { packagePath, packageId }
      : null
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError || error instanceof TypeError) return null
    throw error
  }
}

module.exports = { embeddedGame, GAME_DIRECTORY, GAME_PACKAGE, GAME_METADATA }
