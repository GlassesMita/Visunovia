'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const repo = path.resolve(__dirname, '../..')
const work = path.join(repo, 'build', 'cef-poc')
const read = file => fs.readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))

// The Windows Node installer and the Vue devtools API npm tarball omit these files.
function upstreamLicense(project, version, filename) {
  if (!/^v\d+\.\d+\.\d+$/.test(version)) throw Error('Expected a release tag for ' + project)
  const cache = path.join(work, filename)
  const text = fs.existsSync(cache) ? read(cache) : execFileSync('curl.exe',
    ['-fsSL', '--retry', '2', '--max-time', '45', '--proto', '=https',
      'https://raw.githubusercontent.com/' + project + '/' + version + '/LICENSE'],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
  if (!text.includes('Permission is hereby granted') || !text.includes('THE SOFTWARE IS PROVIDED') ||
      (project === 'nodejs/node' && !text.includes('Node.js contributors')))
    throw Error('Unexpected license content for ' + project + ' ' + version)
  if (!fs.existsSync(cache)) fs.writeFileSync(cache, text)
  return text
}

// Collect the production dependency tree as a conservative superset of the Vite bundle.
function frontendNotices(mode) {
  const base = path.join(repo, mode === 'editor' ? 'Visunovia.Editor' : 'Visunovia.Player')
  const lock = json(path.join(base, 'package-lock.json'))
  const notices = []
  for (const [key, item] of Object.entries(lock.packages)) {
    if (!key || item.dev || item.devOptional) continue
    if (!key.startsWith('node_modules/') || key.includes('..') || key.includes('\\')) throw Error('Unexpected npm path: ' + key)
    const dir = path.join(base, key)
    if (item.optional && !fs.existsSync(dir)) continue
    const pkg = json(path.join(dir, 'package.json'))
    if (pkg.version !== item.version) throw Error('Installed version differs from frontend lock: ' + key)
    const files = fs.readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /^(licen[cs]e|notice|copyright|copying|third.?party)/i.test(entry.name))
      .map(entry => read(path.join(dir, entry.name)))
    if (!files.length && pkg.name === '@vue/devtools-api') {
      files.push(upstreamLicense('vuejs/vue-devtools', 'v' + pkg.version, 'vue-devtools-LICENSE-v' + pkg.version + '.txt'))
    }
    if (!files.length && fs.existsSync(path.join(dir, 'README.md'))) {
      const doc = read(path.join(dir, 'README.md'))
      if (doc.includes('Permission is hereby granted')) files.push(doc)
    }
    if (!files.length) throw Error('Review missing frontend license: ' + key)
    notices.push(pkg.name + ' ' + pkg.version + '\n\n' + files.join('\n'))
  }
  return notices.join('\n\n' + '-'.repeat(72) + '\n\n')
}

module.exports = function includeLicenses(out, mode, runtime) {
  const assets = json(path.join(__dirname, 'obj', 'project.assets.json'))
  const licenses = path.join(out, 'licenses')
  fs.mkdirSync(licenses, { recursive: true })
  function include(folder, relative, files) {
    const src = Object.keys(assets.packageFolders).map(base => path.join(base, relative))
      .find(dir => fs.existsSync(path.join(dir, files[0])))
    if (!src) throw Error('Missing NuGet notices: ' + relative)
    const dest = path.join(licenses, folder)
    fs.mkdirSync(dest, { recursive: true })
    for (const file of files) fs.copyFileSync(path.join(src, file), path.join(dest, file))
  }
  function library(name) {
    const lib = Object.values(assets.libraries).find(entry => entry.path?.startsWith(name + '/'))
    if (!lib) throw Error('Missing NuGet dependency: ' + name)
    return lib.path
  }
  include('CefSharp', library('cefsharp.winforms.netcore'), ['LICENSE'])
  include('CEF', library('chromiumembeddedframework.runtime.win-x64'), ['LICENSE.txt', 'README.txt'])
  const credits = path.join(work, 'CREDITS.html')
  if (fs.statSync(credits).size < 100000 || !/Chromium/i.test(read(credits))) throw Error('Incomplete Chromium credits')
  fs.copyFileSync(credits, path.join(licenses, 'CEF', 'CREDITS.html'))
  if (runtime === 'standalone') {
    // The published runtime patch may differ from the latest SDK installed on this machine.
    const { includedFrameworks } = json(path.join(out, 'Visunovia.Cef.runtimeconfig.json')).runtimeOptions
    for (const name of ['Microsoft.NETCore.App', 'Microsoft.WindowsDesktop.App']) {
      const framework = includedFrameworks.find(item => item.name === name)
      if (!framework) throw Error('Missing published runtime: ' + name)
      include(name, name.toLowerCase() + '.runtime.win-x64/' + framework.version,
        name === 'Microsoft.NETCore.App' ? ['LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT'] : ['LICENSE'])
    }
  }
  if (fs.existsSync(path.join(out, 'node.exe'))) {
    const file = 'node-LICENSE-' + process.version + '.txt'
    fs.writeFileSync(path.join(licenses, file), upstreamLicense('nodejs/node', process.version, file))
  }
  fs.writeFileSync(path.join(licenses, 'Frontend-NOTICES.txt'), frontendNotices(mode))
}
