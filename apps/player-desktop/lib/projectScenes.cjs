'use strict'

const path = require('node:path')

const MAIN_SCENE_DIRECTORY = 'Scripts/Main'

function isSceneFilename(name) {
  return name.length > 4 && /\.lor$/i.test(name)
}

function collectSceneFiles(scriptsDirectory, entries) {
  return entries.filter(entry => entry.isFile() && isSceneFilename(entry.name))
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right))
    .map(fileName => ({
      id: path.basename(fileName, path.extname(fileName)),
      lorFilePath: path.join(scriptsDirectory, fileName),
    }))
}

function isCanonicalLorScene(document) {
  return document?.sceneGraphAuthority === 'lor' || typeof document?.vns?.source === 'string'
}

function readProjectEntryScene(xml) {
  const match = /<entryScene>([^<]*)<\/entryScene>/i.exec(xml)
  return match?.[1].trim()
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&') ?? ''
}

function resolveProjectEntryScene(sceneIds, preferred) {
  if (sceneIds.includes(preferred)) return preferred
  return sceneIds.includes('start') ? 'start' : (sceneIds[0] ?? null)
}

module.exports = {
  MAIN_SCENE_DIRECTORY,
  collectSceneFiles,
  isCanonicalLorScene,
  isSceneFilename,
  readProjectEntryScene,
  resolveProjectEntryScene,
}
