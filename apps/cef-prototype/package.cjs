'use strict'

// Local Windows compatibility builds only. Inputs are prepared by the prototype,
// never pulled from the user's current editor session or a release directory.
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const { execFileSync } = require('node:child_process')
const archiveFiles = require('node:util').promisify(require('node:child_process').execFile)
const repo = path.resolve(__dirname, '../..')
const work = path.join(repo, 'build', 'cef-poc')
const packages = path.join(work, 'packages')
const mib = bytes => Number((bytes / 1048576).toFixed(3))
const relative = (base, item) => path.relative(base, item).split(path.sep).join('/')
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, windowsHide: true, stdio: 'inherit' })

const entries = {
  editor: ['apps/editor-desktop/server.cjs', 'apps/editor-desktop/lib/assetReferences.cjs'],
  player: ['apps/player-desktop/lib/source.cjs', 'apps/player-desktop/lib/contentServer.cjs'],
}

function copyTree(source, target, allow = () => true) {
  fs.cpSync(source, target, {
    recursive: true,
    filter(input) {
      const item = fs.lstatSync(input)
      if (item.isSymbolicLink()) throw new Error('Refusing a linked input: ' + input)
      return allow(relative(source, input), item.isDirectory())
    },
  })
}

// Follow npm's nested package resolution. Start with the two runtime imports of
// mcp.cjs and its tools, omitting the repository's Electron packaging toolchain.
function editorDependencies(out) {
  const lock = read(path.join(repo, 'package-lock.json')).packages
  const visited = new Set()
  function install(parent, name) {
    const resolve = createRequire(path.join(repo, parent, 'package.json')).resolve
    const key = resolve.paths(name).map(dir => relative(repo, path.join(dir, name)))
      .find(candidate => Object.hasOwn(lock, candidate))
    if (!key || !key.startsWith('node_modules/') || /(^|\/)(@?electron)(\/|$)/i.test(key))
      throw new Error('Unexpected dependency: ' + name)
    if (visited.has(key)) return
    visited.add(key)
    const item = lock[key]
    const source = path.join(repo, key)
    if (read(path.join(source, 'package.json')).version !== item.version)
      throw new Error('Installed version differs from package-lock.json: ' + key)
    copyTree(source, path.join(out, key), (file, dir) => {
      if (dir) return !/^(node_modules|tests?|__tests__|examples?|docs?|\.git)$/i.test(path.basename(file))
      return /\.(?:[cm]?js|json|node)$/i.test(file) || /^(license|notice|copying)/i.test(path.basename(file))
    })
    for (const child of Object.keys({ ...item.dependencies, ...item.peerDependencies })) {
      if (!item.peerDependenciesMeta?.[child]?.optional) install(key, child)
    }
  }
  for (const name of ['@modelcontextprotocol/sdk', 'zod']) install('', name)
}

// Load the service in isolation so that different targets cannot contaminate
// each other's require.cache. No Electron main/preload or release keys are used.
function serviceFiles(mode, dir, node) {
  const code = `
    for (const entry of process.argv.slice(1)) require('./' + entry)
    process.stdout.write(JSON.stringify(Object.keys(require.cache)))
  `
  const files = JSON.parse(execFileSync(node, ['--no-global-search-paths', '-e', code, ...entries[mode]],
    { cwd: dir, windowsHide: true, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' } }))
  return files.map(file => {
    const name = relative(dir, file)
    if (!/^(apps|Visunovia\.Core|Visunovia\.Editor|node_modules)\//.test(name)
      || /\/(?:keys|main|preload)\.cjs$/i.test(name))
      throw new Error('Unexpected sidecar dependency: ' + file)
    return name
  })
}

function desktop(out, mode) {
  const node = path.join(out, 'node.exe')
  fs.copyFileSync(process.execPath, node)
  fs.copyFileSync(path.join(__dirname, 'sidecar.cjs'), path.join(out, 'sidecar.cjs'))
  for (const file of serviceFiles(mode, repo, node)) {
    if (!file.startsWith('node_modules/')) copyTree(path.join(repo, file), path.join(out, file))
  }
  if (mode === 'editor') {
    editorDependencies(out)
    for (const folder of ['Visunovia.Core/src', 'Visunovia.Editor/src/graph', 'Visunovia.Editor/src/script'])
      copyTree(path.join(repo, folder), path.join(out, folder), (file, dir) => dir || file.endsWith('.mjs'))
    copyTree(path.join(repo, 'Localizations'), path.join(out, 'Localizations'), (file, dir) => dir || file.endsWith('.po'))
  }
  const sample = path.join(work, 'sample')
  if (!fs.readFileSync(path.join(sample, 'Project.tlor'), 'utf8').includes('<author>Visunovia Test</author>'))
    throw new Error('Expected scripts/make-sample-project.cjs output')
  // Only ship the generated fixture. Existing saves, editor state and key
  // material are deliberately excluded, even after an interactive test.
  const fixture = new Set([
    'Project.tlor', 'Scripts/Main/start.lor', 'Scripts/Main/second.lor',
    'Assets/Backgrounds/classroom.png', 'Assets/Backgrounds/sunset.png',
    'Assets/Characters/ayase/normal.png', 'Assets/Musics/theme.wav', 'Assets/Sfx/bell.wav',
    'Assets/CustomScripts/ce_clock.actelia', 'Assemblies/greeting/assembly.json',
    'Assemblies/greeting/index.js', 'UI/Theme/theme.css', 'Locales/zh-CN.po',
    'Settings/Editor/PackageId.txt',
  ])
  copyTree(sample, path.join(out, 'sample'), (file, dir) => dir || fixture.has(file))
  serviceFiles(mode, out, node) // detect missing dependencies falling through to repo/node_modules
}

function measure(out, archive) {
  const parts = { host: 0, cef: 0, licenses: 0, node: 0, modules: 0, ui: 0, sample: 0, backend: 0 }
  for (const item of fs.readdirSync(out, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue
    const full = path.join(item.parentPath, item.name)
    const root = relative(out, full).split('/')[0]
    const group = /^(?:CefSharp\.|chrome_|d3dcompiler_|dxcompiler\.|libcef\.|v8_context_snapshot\.|vulkan-|vk_swiftshader|ijwhost\.|icudtl\.|locales$|resources\.pak$)/i.test(root)
      ? 'cef' : /^license/i.test(root) ? 'licenses' : root === 'node.exe' ? 'node' : root === 'node_modules' ? 'modules'
      : ['ui', 'sample'].includes(root) ? root
      : /^(apps|Localizations|Visunovia\.Core|Visunovia\.Editor|sidecar\.cjs)$/.test(root) ? 'backend' : 'host'
    parts[group] += fs.statSync(full).size
  }
  const bytes = Object.values(parts).reduce((sum, n) => sum + n, 0)
  const zipBytes = fs.statSync(archive).size
  return { bytes, zipBytes, mib: mib(bytes), zipMiB: mib(zipBytes), parts }
}

async function pack(host, mode, runtime) {
  const name = mode + '-' + runtime
  const out = path.join(packages, name)
  const archive = out + '.zip'
  const marker = path.join(out, 'mode.txt')
  if (fs.existsSync(out)) {
    if (fs.realpathSync(out) !== path.join(fs.realpathSync(packages), name)
      || fs.readFileSync(marker, 'utf8') !== mode || !fs.existsSync(path.join(out, 'Visunovia.Cef.exe')))
      throw new Error('Not a previous prototype build: ' + out)
    fs.rmSync(out, { recursive: true })
  }
  copyTree(host, out)
  fs.writeFileSync(marker, mode)
  copyTree(path.join(work, mode), path.join(out, 'ui'))
  if (mode !== 'web') desktop(out, mode)
  for (const file of ['LICENSE', 'LICENSE-PLAYER']) fs.copyFileSync(path.join(repo, file), path.join(out, file))
  require('./licenses.cjs')(out, mode, runtime)
  if (fs.existsSync(archive)) fs.unlinkSync(archive)
  await archiveFiles('tar.exe', ['-a', '-cf', archive, '-C', out, '.'], { cwd: packages, windowsHide: true })
  const sizes = measure(out, archive)
  const report = path.join(packages, 'sizes.json')
  const table = fs.existsSync(report) ? read(report) : {}
  table[name] = sizes
  fs.writeFileSync(report, JSON.stringify(table, null, 2) + '\n')
  console.log(name, sizes.mib, 'MiB, zip', sizes.zipMiB, 'MiB')
}

function select(value, allowed) {
  if (!value || value === 'all') return allowed
  if (allowed.includes(value)) return [value]
  throw new Error('Usage: node package.cjs [editor|player|web|all] [framework|standalone|all]')
}

const modes = select(process.argv[2], ['editor', 'player', 'web'])
const runtimes = select(process.argv[3], ['framework', 'standalone'])
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires Windows x64 Node')
fs.mkdirSync(packages, { recursive: true })
if (fs.realpathSync(packages) !== path.join(fs.realpathSync(repo), 'build', 'cef-poc', 'packages'))
  throw new Error('Unexpected output path')
async function publish(runtime) {
  const host = fs.mkdtempSync(path.join(work, 'publish-' + runtime + '-'))
  try {
    run('dotnet', ['publish', path.join(__dirname, 'Prototype.csproj'), '-c', 'Release', '-r', 'win-x64',
      '--self-contained', String(runtime === 'standalone'), '-o', host], __dirname)
    run(path.join(host, 'Visunovia.Cef.exe'), ['--credits', '--out', work], host)
    await Promise.all(modes.map(mode => pack(host, mode, runtime)))
  } finally {
    if (fs.realpathSync(host) === path.join(fs.realpathSync(work), path.basename(host)))
      fs.rmSync(host, { recursive: true })
  }
}

async function main() {
  for (const runtime of runtimes) await publish(runtime)
}
main().catch(error => { console.error(error); process.exitCode = 1 })
