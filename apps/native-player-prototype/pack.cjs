'use strict'
// Local Windows x64 measurements only. Publish the player separately before --pack-only.
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { exportNative } = require('../player-desktop/lib/exportNative.cjs')
const { resolveHostLaunch } = require('../editor-desktop/lib/vnscript/host.cjs')
const prepareWeather = require('./prepare-script.cjs')
const { nightProject, checkNightSource, checkNightVolumes } = require('./nightFixture.cjs')
const repo = path.resolve(__dirname, '../..')
const build = path.join(repo, 'build')
const work = path.join(build, 'native-player-poc')
const staging = path.join(work, 'game-staging')
const rid = 'win-x64'
const scriptHost = 'Script.Host/VNScriptHost.exe'
const gameHost = 'Visunovia.Native.exe'
const games = ['sample', 'scripted', 'canteen', 'night']
const password = process.argv.includes('--encrypted')
const loose = process.argv.includes('--loose')
const split = process.argv.includes('--split')
const sevenZip = process.argv.includes('--7z')
check([password, loose, process.argv.includes('--auto')].filter(Boolean).length <= 1,
  'Choose one of --auto (default), --encrypted or --loose')
check(!split || !loose, '--loose cannot use --split')
const packageFolder = (password ? 'encrypted' : loose ? 'packages' : 'auto') + (split ? '-split' : '')
const hasScripts = name => name === 'scripted' || name === 'night'
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const mkdir = dir => fs.mkdirSync(dir, { recursive: true })
function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit', windowsHide: true, cwd: repo })
}
function check(value, message) {
  if (!value) throw new Error(message)
}
function copy(file, dest) {
  check(fs.lstatSync(file).isFile(), 'Expected a regular file: ' + file)
  mkdir(path.dirname(dest))
  fs.copyFileSync(file, dest)
}
function renameDir(source, destination) {
  // Windows may briefly hold newly published executables open.
  for (let attempt = 0; ; attempt++) {
    try { return fs.renameSync(source, destination) }
    catch (error) {
      if (attempt >= 10 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * (attempt + 1))
    }
  }
}
function installDir(source, destination) {
  let previous
  if (fs.existsSync(destination)) {
    check(fs.realpathSync(destination) === destination && path.relative(work, destination).split(path.sep)[0] !== '..',
      'Unexpected output path ' + destination)
    const backup = fs.mkdtempSync(path.join(work, 'previous-'))
    previous = path.join(backup, path.basename(destination))
    renameDir(destination, previous)
  }
  try { renameDir(source, destination) }
  catch (error) {
    if (previous && !fs.existsSync(destination)) renameDir(previous, destination)
    throw error
  }
}
function includeNotices(assets, name, dest) {
  const id = name.toLowerCase()
  const dependency = Object.values(assets.project.frameworks)
    .flatMap(f => f.downloadDependencies || []).find(p => p.name.toLowerCase() === id)
  const library = Object.values(assets.libraries).find(p => p.path?.startsWith(id + '/'))
  const version = library?.path.split('/')[1] || dependency?.version.match(/\d+\.\d+\.\d+/)?.[0]
  check(version?.startsWith('10.'), 'Missing .NET 10 runtime pack ' + name)
  const source = Object.keys(assets.packageFolders).map(base => path.join(base, id, version))
    .find(dir => fs.existsSync(path.join(dir, 'THIRD-PARTY-NOTICES.TXT')))
  check(source, 'Missing runtime notices ' + id)
  for (const file of ['LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT']) {
    if (file === 'LICENSE.TXT' && !fs.existsSync(path.join(source, file)) && id.includes('ilcompiler')) continue
    copy(path.join(source, file), path.join(dest, file))
  }
  return version
}
function prepareGames(stage) {
  const projects = path.join(stage, 'game-staging')
  const sample = path.join(projects, 'sample')
  const scripted = path.join(projects, 'scripted')
  run(process.execPath, [path.join(repo, 'scripts/make-sample-project.cjs'), sample])
  fs.cpSync(sample, scripted, { recursive: true })
  prepareWeather(scripted)
  installDir(projects, staging)
}

// Only the editor needs the compiler. Each game builds its own static host
// during export, so the template never contains a generic script runtime.
function prepareCompiler() {
  if (!resolveHostLaunch({ appPath: repo })) {
    run(process.execPath, [path.join(repo, 'scripts/publish-script-host.cjs'), 'editor', rid])
  }
}

function distributionNotices(assets, dir) {
  for (const file of ['LICENSE', 'LICENSE-PLAYER']) copy(path.join(repo, file), path.join(dir, file))
  const root = path.join(dir, 'licenses/Microsoft.NETCore.App')
  const version = includeNotices(assets, 'Microsoft.NETCore.App.Runtime.win-x64', root)
  // Retain differing NativeAOT third-party notices.
  const extra = (source, target, file) => {
    const original = path.join(source, file)
    if (!fs.readFileSync(original).equals(fs.readFileSync(path.join(root, file))))
      copy(original, path.join(dir, target, file))
  }
  const compiler = Object.values(assets.libraries)
    .find(p => p.path?.startsWith('runtime.win-x64.microsoft.dotnet.ilcompiler/'))
  check(compiler, 'Expected the NativeAOT compiler in project.assets.json')
  const compilerDir = Object.keys(assets.packageFolders).map(base => path.join(base, compiler.path))
    .find(folder => fs.existsSync(path.join(folder, 'THIRD-PARTY-NOTICES.TXT')))
  check(compilerDir, 'Missing NativeAOT notices')
  extra(compilerDir, 'licenses/NativeAOT', 'THIRD-PARTY-NOTICES.TXT')
  return version
}

function measure(dir, archive) {
  const parts = { host: 0, aot: 0, game: 0, config: 0, licenses: 0 }
  for (const file of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!file.isFile()) continue
    const full = path.join(file.parentPath, file.name)
    const relative = path.relative(dir, full).split(path.sep).join('/')
    const group = relative === gameHost ? 'host'
      : relative === scriptHost ? 'aot'
      : relative === 'native.json' ? 'config'
      : relative.startsWith('game/') || relative.startsWith('Game.Data/') || relative === 'game.vnpkg' ? 'game' : 'licenses'
    parts[group] += fs.statSync(full).size
  }
  const bytes = Object.values(parts).reduce((a, b) => a + b, 0)
  const zipBytes = fs.statSync(archive).size
  const mib = value => Number((value / 1048576).toFixed(3))
  return { bytes, zipBytes, mib: mib(bytes), zipMiB: mib(zipBytes), parts }
}

async function pack(templateOnly) {
  const exe = path.join(work, 'publish', gameHost)
  check(fs.existsSync(exe), 'Run publish.ps1 first (NativeAOT executable not found)')
  const pins = json(path.join(work, 'publish/module-build.json'))
  check(pins.templateVersion === 7, 'Rebuild the native playback engine before refreshing the template.')
  const marker = Buffer.from('Visunovia.ReleaseSlot.v4:' + '.'.repeat(128) + ':EndSlot')
  const image = fs.readFileSync(exe)
  check(image.includes(marker) && image.indexOf(marker) === image.lastIndexOf(marker),
    'Expected a unique VNPN/4 release slot. Run build.ps1 again.')
  const modules = [gameHost]
  if (fs.existsSync(path.join(work, 'sdl3/SDL3.dll'))) modules.push('sdl3/SDL3.dll')
  for (const relative of modules) {
    const file = relative === gameHost ? exe : path.join(work, relative)
    const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    check(digest === pins[relative]?.toLowerCase(), relative + ' changed since player publication. Run build.ps1 again.')
  }
  const assets = json(path.join(__dirname, 'obj/project.assets.json'))
  const template = fs.mkdtempSync(path.join(work, 'template-'))
  copy(exe, path.join(template, gameHost))
  const runtime = distributionNotices(assets, template)
  if (fs.existsSync(path.join(work, 'sdl3/SDL3.dll'))) {
    for (const file of ['SDL3.dll', 'LICENSE.txt'])
      copy(path.join(work, 'sdl3', file), path.join(template, 'sdl3', file))
  }
  fs.writeFileSync(path.join(template, 'native-template.json'), JSON.stringify({
    version: pins.templateVersion, packageFormat: 'VNPN4', themeSchema: pins.themeSchema, rid, runtime,
  }))
  installDir(template, path.join(work, 'template'))
  console.log('Windows player template:', path.join(work, 'template'))
  if (templateOnly) return
  const packages = fs.mkdtempSync(path.join(work, 'packages-'))
  const sizes = {}
  const players = new Set([pins[gameHost].toLowerCase()])
  for (const name of games) {
    if (loose && hasScripts(name)) continue
    const from = name === 'night' ? nightProject
      : name === 'canteen' ? path.join(build, 'night-canteen-stage-test') : path.join(staging, name)
    if (!fs.existsSync(path.join(from, 'Project.tlor')) && (name === 'canteen' || name === 'night')) {
      console.log('Skipping unavailable local project:', name, from)
      continue
    }
    if (name === 'night') await checkNightSource(from)
    const out = path.join(packages, name)
    // Public test fixtures only. User exports never take a password from this script.
    const result = await exportNative({ projectDir: from, outputDir: out, templateDir: path.join(work, 'template'),
      split: !loose, ...(split ? { volumeKiB: 16384 } : {}), loose, passphrase: password ? 'NativeDemo-41-测试' : null })
    if (!loose) {
      const player = fs.readFileSync(path.join(out, gameHost))
      const hash = createHash('sha256').update(player).digest('hex')
      check(player.length === fs.statSync(exe).size && !players.has(hash), 'Expected a distinct bound player for ' + name)
      players.add(hash)
    }
    check(Boolean(result.scripts) === hasScripts(name), 'Unexpected script content in ' + name)
    const expected = hasScripts(name) ? 'aot' : 'none'
    check(result.runtime === expected, 'Unexpected runtime for ' + name + ': ' + result.runtime)
    check(fs.existsSync(path.join(out, scriptHost)) === hasScripts(name), 'Unexpected AOT host for ' + name)
    if (name === 'night') checkNightVolumes(out, split)
    else check(!fs.existsSync(path.join(out, 'Game.Data')), 'Unexpected fixture volume layout for ' + name)
    const archive = out + '.zip'
    run('tar.exe', ['-a', '-cf', archive, '-C', out, '.'])
    const item = sizes[name] = { runtime: result.runtime, ...measure(out, archive) }
    console.log(name, result.runtime, item.mib, 'MiB; ZIP', item.zipMiB, 'MiB')
    if (sevenZip) {
      run('tar.exe', ['--format', '7zip', '-cf', out + '.7z', '-C', out, '.'])
      item.sevenZipBytes = fs.statSync(out + '.7z').size
      item.sevenZipMiB = Number((item.sevenZipBytes / 1048576).toFixed(3))
      console.log(name, '7z', item.sevenZipMiB, 'MiB')
    }
  }
  fs.writeFileSync(path.join(packages, 'sizes.json'), JSON.stringify(sizes, null, 2) + '\n')
  installDir(packages, path.join(work, packageFolder))
}

const modes = process.argv.slice(2).filter(arg => !['--auto', '--split', '--encrypted', '--loose', '--7z'].includes(arg))
const mode = modes[0] || '--all'
check(modes.length <= 1 && ['--prepare-compiler', '--prepare-games', '--prepare-only', '--pack-only', '--template-only', '--refresh-template', '--all'].includes(mode), 'Invalid native pack mode')
check(process.platform === 'win32' && process.arch === 'x64', 'Requires a Windows x64 build machine')
mkdir(work)
check(fs.realpathSync(work) === path.join(fs.realpathSync(repo), 'build/native-player-poc'), 'Unexpected build directory')
if (['--prepare-compiler', '--prepare-only', '--template-only', '--all'].includes(mode)) prepareCompiler()
if (['--prepare-games', '--prepare-only', '--all'].includes(mode)) {
  const stage = fs.mkdtempSync(path.join(work, 'prep-'))
  prepareGames(stage)
  fs.rmdirSync(stage)
}
if (!mode.startsWith('--prepare-')) pack(mode === '--template-only' || mode === '--refresh-template').catch(error => {
  console.error(error)
  process.exitCode = 1
})
