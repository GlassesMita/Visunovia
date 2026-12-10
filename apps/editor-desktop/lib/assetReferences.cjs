'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { getLorVns, semanticSceneDigest } = require('./lorVns.cjs')

const PROPERTY_FOLDERS = {
  background: 'Backgrounds', imagePath: 'Backgrounds', moviePath: 'Backgrounds',
  bgmPath: 'Musics', bgmFile: 'Musics', modPath: 'Musics', bgm: 'Musics',
  sfxPath: 'Sfx', soundFile: 'Sfx', voicePath: 'Voices', voice: 'Voices',
  sprite: 'Characters', sprites: 'Characters', expressions: 'Characters',
  expressionIcon: 'Emoji', expressionBalloon: 'Emoji',
}
const SCRIPT_FOLDERS = {
  background: 'Backgrounds', movie: 'Backgrounds', bgm: 'Musics', sfx: 'Sfx', voice: 'Voices',
}
const asPosix = (value) => value.replace(/\\/g, '/')

function createAssetReferenceRewrite(projectRoot, sourcePath, destinationPath) {
  const from = asPosix(path.relative(projectRoot, sourcePath))
  const to = asPosix(path.relative(projectRoot, destinationPath))
  const assets = 'Assets/'
  const compare = process.platform === 'win32' ? (value) => value.toLowerCase() : (value) => value
  const oldPrefix = compare(from)
  const replace = (candidate) => {
    const normalized = compare(candidate)
    return normalized === oldPrefix || normalized.startsWith(`${oldPrefix}/`)
      ? to + candidate.slice(from.length) : null
  }

  function asset(value, folder) {
    if (typeof value !== 'string' || /^(?:https?:|data:|blob:)/i.test(value)) return value
    const normalized = asPosix(value)
    if (path.isAbsolute(value)) {
      const relative = asPosix(path.relative(projectRoot, value))
      const updated = replace(relative)
      return updated === null ? value : path.join(projectRoot, updated)
    }
    if (/^assets\//i.test(normalized)) return replace(normalized) ?? value
    if (normalized.includes('/')) {
      const updated = replace(assets + normalized)
      if (updated !== null) return updated.slice(assets.length)
    }
    if (!folder) return value
    const prefix = `${assets}${folder}/`
    const updated = replace(prefix + normalized)
    return updated === null ? value : (updated.startsWith(prefix) ? updated.slice(prefix.length) : updated)
  }

  function json(value, key = '', folder, resourceType) {
    if (Array.isArray(value)) return value.map((item) => json(item, key, folder, resourceType))
    if (value && typeof value === 'object') {
      const inheritedFolder = ['expressions', 'sprites', 'bgm'].includes(key) ? folder ?? PROPERTY_FOLDERS[key] : undefined
      return Object.fromEntries(Object.entries(value).map(([name, child]) => [
        name, json(child, name, inheritedFolder, value.resourceType),
      ]))
    }
    if (['text', 'speaker', 'name', 'labelName', 'targetLabel', 'code'].includes(key)) return value
    if (key === 'characterControlsJson' && typeof value === 'string' && value.trim()) {
      try {
        const controls = JSON.parse(value)
        const updated = json(controls)
        return JSON.stringify(updated) === JSON.stringify(controls) ? value : JSON.stringify(updated)
      } catch {
        return value
      }
    }
    const defaultFolder = folder ?? PROPERTY_FOLDERS[key]
      ?? (/^voice\d+$/.test(key) ? 'Voices' : /^sprite\d+$/.test(key) ? 'Characters' : undefined)
      ?? (key === 'resourcePath' ? ({ audio: 'Musics', bgm: 'Musics', voice: 'Voices', image: 'Backgrounds', video: 'Backgrounds' })[resourceType] : undefined)
    if (defaultFolder || ['path', 'resourcePath', 'scriptRef', 'entry', 'icon'].includes(key)
      || (folder === undefined && typeof value === 'string' && /^assets\//i.test(value))) {
      return asset(value, defaultFolder)
    }
    return value
  }

  return { asset, json }
}

function rewriteVnsAssets(text, rewrite, lookupKeyword) {
  const commands = text.replace(/^(\s*)([^\s#]+)([ \t]+)(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s'"\r\n]+))/gm,
    (line, indent, command, gap, double, single, plain) => {
      const folder = SCRIPT_FOLDERS[lookupKeyword(command)?.kind]
      if (!folder) return line
      const value = double ?? single ?? plain
      const updated = rewrite.asset(value, folder)
      if (updated === value) return line
      if (single !== undefined && !updated.includes("'")) return `${indent}${command}${gap}'${updated}'`
      if (double !== undefined || /[\s']/.test(updated)) return `${indent}${command}${gap}"${updated}"`
      return `${indent}${command}${gap}${updated}`
    })
  return commands.replace(/^([ \t]*#[ \t]*@vns[ \t]+)(\{[^\r\n]*\})([ \t]*)$/gm, (line, prefix, json, trailing) => {
    try {
      const metadata = JSON.parse(json)
      if (!Array.isArray(metadata?.voices)) return line
      const voices = metadata.voices.map(voice => rewrite.asset(voice, 'Voices'))
      if (voices.every((voice, index) => voice === metadata.voices[index])) return line
      return prefix + JSON.stringify({ ...metadata, voices }) + trailing
    } catch {
      return line
    }
  })
}

async function matchingFiles(directory, include) {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return (await Promise.all(entries.map((entry) => {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) return matchingFiles(file, include)
    return entry.isFile() && include(entry.name) ? [file] : []
  }))).flat()
}

async function planAssetReferenceChanges(root, source, destination, lookupKeyword) {
  const rewrite = createAssetReferenceRewrite(root, source, destination)
  const scan = [
    ['Scripts/Main', /\.lor$/i], ['Settings/Editor', /\.scenegraph\.json$/i],
    ['Assets', /(?:^Manifest\.resona$|\.vns$)/i], ['VNScripts', /\.values\.json$/i],
  ]
  const discovered = await Promise.all(scan.map(([folder, includes]) => matchingFiles(path.join(root, folder), (name) => includes.test(name))))
  const changes = []
  for (const file of discovered.flat()) {
    const before = await fs.readFile(file, 'utf8')
    let after
    if (file.toLowerCase().endsWith('.vns')) {
      after = rewriteVnsAssets(before, rewrite, lookupKeyword)
    } else {
      const document = JSON.parse(before.replace(/^\uFEFF/, ''))
      const updated = rewrite.json(document)
      const vns = getLorVns(document)
      if (vns) {
        updated.vns.source = rewriteVnsAssets(vns.source, rewrite, lookupKeyword)
        if (vns.graphDigest === semanticSceneDigest(document)) updated.vns.graphDigest = semanticSceneDigest(updated)
      }
      if (JSON.stringify(updated) === JSON.stringify(document)) continue
      after = JSON.stringify(updated, null, 2)
    }
    if (before === after) continue
    const relative = path.relative(source, file)
    const fileMoved = !path.isAbsolute(relative) && !relative.startsWith('..')
    changes.push({ file, target: fileMoved ? path.join(destination, relative) : file, before, after })
  }
  return { changes, rewrite }
}

module.exports = { createAssetReferenceRewrite, rewriteVnsAssets, planAssetReferenceChanges }
