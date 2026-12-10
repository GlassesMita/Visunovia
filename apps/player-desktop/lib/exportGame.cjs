'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { promisify } = require('node:util')
const { execFile } = require('node:child_process')
const { GAME_DIRECTORY, GAME_PACKAGE, GAME_METADATA } = require('./embeddedGame.cjs')
const { packProject, PackageError } = require('./vnpkg.cjs')
const { hasLegacyTheme, hasLegacyThemeSandbox } = require('./playerInterfaceSandboxPath.cjs')

const run = promisify(execFile)
const templateName = 'VisunoviaPlayer'

function fileExists(filename) {
  return fs.statSync(filename, { throwIfNoEntry: false })?.isFile() === true
}

function packagedTemplate(directory) {
  if (process.platform === 'darwin') {
    const bundle = directory.endsWith('.app') ? directory : path.join(directory, `${templateName}.app`)
    const resources = path.join(bundle, 'Contents', 'Resources')
    const executable = path.join(bundle, 'Contents', 'MacOS', templateName)
    return fileExists(executable) && fileExists(path.join(resources, 'app.asar'))
      ? { directory: bundle, resources, executable }
      : null
  }
  const executable = path.join(directory, process.platform === 'win32' ? `${templateName}.exe` : 'visunovia-player')
  const resources = path.join(directory, 'resources')
  return fileExists(executable) && fileExists(path.join(resources, 'app.asar'))
    ? { directory, executable, resources }
    : null
}

function resolvePlayerTemplate(playerTemplateDir) {
  const configured = playerTemplateDir || process.env.VISUNOVIA_PLAYER_TEMPLATE
  const dist = path.resolve(__dirname, '../../../dist-player-desktop')
  const targetName = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform]
  if (!targetName) throw new PackageError('当前平台没有桌面播放器模板', 'EPLAYERPLATFORM')
  const platformDirectories = process.platform === 'darwin'
    ? (process.arch === 'arm64' ? ['mac-arm64'] : ['mac'])
    : (process.arch === 'x64' ? [`${targetName}-unpacked`] : [`${targetName}-${process.arch}-unpacked`])
  const candidates = configured ? [configured] : [
    ...(process.resourcesPath ? [path.join(process.resourcesPath, 'player-template')] : []),
    ...platformDirectories.map((name) => path.join(dist, name)),
  ]
  for (const candidate of candidates) {
    const found = packagedTemplate(path.resolve(candidate))
    if (found) return found
  }
  throw new PackageError('未找到当前平台的解包播放器，请运行 npm run player:desktop:pack:local 或选择播放器模板目录', 'EPLAYER_TEMPLATE_MISSING')
}

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}

function safeGameName(title) {
  const name = String(title).normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim().slice(0, 80).replace(/[. ]+$/, '')
  return name && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? name : 'Visual Novel'
}

function gameIcon(project, extension) {
  const candidate = path.join(project, 'UI', 'Images', `icon.${extension}`)
  if (!fileExists(candidate)) return null
  const real = fs.realpathSync(candidate)
  if (!isWithin(project, real)) throw new PackageError('游戏图标需位于工程内', 'EEXPORTICON')
  return real
}

async function brandWindows(executable, project, manifest) {
  const candidates = [
    process.resourcesPath && path.join(process.resourcesPath, 'release-tools', 'rcedit.exe'),
    path.resolve(__dirname, '../../../node_modules/electron-winstaller/vendor/rcedit.exe'),
  ].filter(Boolean)
  const rcedit = candidates.find(fileExists)
  const icon = gameIcon(project, 'ico')
  if (!rcedit) {
    if (icon) throw new PackageError('缺少 Windows 程序图标写入工具，请使用已构建的编辑器发行版或安装项目依赖。', 'EEXPORTICON')
    return
  }
  const segments = String(manifest.version).match(/^\d+(?:\.\d+){0,3}/)?.[0].split('.') || ['1']
  const version = Array.from({ length: 4 }, (_, index) => Math.min(65535, Number(segments[index] || 0))).join('.')
  const args = [path.basename(executable), '--set-file-version', version, '--set-product-version', version,
    '--set-version-string', 'FileDescription', manifest.title, '--set-version-string', 'ProductName', manifest.title]
  if (manifest.companyName) args.push('--set-version-string', 'CompanyName', manifest.companyName)
  const cwd = path.dirname(executable)
  const iconDir = icon ? await fsp.mkdtemp(path.join(cwd, '.release-icon-')) : null
  try {
    if (iconDir) {
      const stagedIcon = path.join(iconDir, 'game.ico')
      await fsp.copyFile(icon, stagedIcon)
      args.push('--set-icon', path.relative(cwd, stagedIcon))
    }
    await run(rcedit, args, { cwd })
  } finally {
    if (iconDir) {
      await fsp.unlink(path.join(iconDir, 'game.ico')).catch(() => {})
      await fsp.rmdir(iconDir).catch(() => {})
    }
  }
}

async function brandMac(bundle, project, manifest) {
  const plist = path.join(bundle, 'Contents', 'Info.plist')
  const version = String(manifest.version).match(/^\d+(?:\.\d+){0,2}/)?.[0] || '1.0'
  const icon = gameIcon(project, 'icns')
  // 只改展示名，不改 CFBundleName：Electron 在 macOS 上按 CFBundleName 查找
  // `Contents/Frameworks/<CFBundleName> Helper.app`，改掉会让导出的 .app 启动即
  // FATAL "Unable to find helper app"（helper 仍是模板里的 VisunoviaPlayer Helper）。
  const fields = { CFBundleDisplayName: manifest.title, CFBundleShortVersionString: version }
  if (icon) {
    await fsp.copyFile(icon, path.join(bundle, 'Contents/Resources/game.icns'))
    fields.CFBundleIconFile = 'game.icns'
  }
  for (const [key, value] of Object.entries(fields)) {
    try { await run('/usr/bin/plutil', ['-replace', key, '-string', value, plist]) }
    catch { await run('/usr/bin/plutil', ['-insert', key, '-string', value, plist]) }
  }
}

async function exportGame({ projectDir, outputDir, playerTemplateDir, passphrase = null }) {
  const project = await fsp.realpath(projectDir)
  if (!fileExists(path.join(project, 'Project.tlor'))) throw new PackageError('项目缺少 Project.tlor', 'ENOTPROJECT')
  const template = resolvePlayerTemplate(playerTemplateDir)
  const templateRoot = await fsp.realpath(template.directory)
  const output = path.resolve(outputDir)
  const target = path.join(await fsp.realpath(path.dirname(output)), path.basename(output))
  if (isWithin(project, target) || isWithin(templateRoot, target)) {
    throw new PackageError('输出目录需要位于工程和播放器模板目录之外', 'EEXPORTPATH')
  }
  await fsp.mkdir(target)

  try {
    const macBundle = process.platform === 'darwin'
    const destination = macBundle ? path.join(target, path.basename(template.directory)) : target
    await fsp.cp(template.directory, destination, { recursive: true, verbatimSymlinks: true })
    const resources = path.join(destination, path.relative(template.directory, template.resources))
    if (!(await fsp.lstat(resources)).isDirectory()) throw new PackageError('无效的播放器资源目录', 'EPLAYERTEMPLATE')
    const embedded = path.join(resources, GAME_DIRECTORY)
    await fsp.mkdir(embedded)
    const packed = await packProject({ projectDir: project, outputPath: path.join(embedded, GAME_PACKAGE), passphrase })
    if (!packed.manifest.entryScene) throw new PackageError('工程没有可发行的入口场景', 'ENOENTRYSCENE')
    if (hasLegacyTheme(packed.manifest.theme) && !await hasLegacyThemeSandbox(path.join(resources, 'www_player_build'))) {
      throw new PackageError('桌面播放器模板缺少旧版主题沙箱，请重新构建播放器模板', 'EPLAYER_TEMPLATE_THEME_SANDBOX_MISSING')
    }
    const scriptHost = path.join(resources, 'vnscript-host', process.platform === 'win32' ? 'VNScriptHost.exe' : 'VNScriptHost')
    if (packed.requiresScriptHost && !fileExists(scriptHost)) {
      throw new PackageError('模板不含 VNScript 宿主，请运行 npm run player:build:script-host 后重新构建播放器模板', 'EVNSCRIPT_PLAYER_HOST_MISSING')
    }
    const { title, version } = packed.manifest
    await fsp.writeFile(path.join(embedded, GAME_METADATA), JSON.stringify({ packageId: packed.packageId, title, version }))

    const gameName = safeGameName(title)
    const relativeExecutable = path.relative(template.directory, template.executable)
    const relativePackage = path.relative(destination, packed.outputPath)
    if (macBundle) {
      const namedBundle = path.join(target, `${gameName}.app`)
      if (namedBundle !== destination) await fsp.rename(destination, namedBundle)
      await brandMac(namedBundle, project, packed.manifest)
      await run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', namedBundle])
      return { outputDir: target, packagePath: path.join(namedBundle, relativePackage), executablePath: path.join(namedBundle, relativeExecutable), platform: process.platform, arch: process.arch, title }
    }

    const originalExecutable = path.join(target, relativeExecutable)
    if (process.platform === 'win32') await brandWindows(originalExecutable, project, packed.manifest)
    let executablePath = path.join(target, process.platform === 'win32' ? `${gameName}.exe` : gameName)
    if (process.platform === 'win32' && originalExecutable.toLowerCase() === executablePath.toLowerCase()) {
      executablePath = originalExecutable
    } else if (originalExecutable !== executablePath) {
      await fsp.rename(originalExecutable, executablePath)
    }
    if (process.platform === 'linux') {
      const icon = gameIcon(project, 'png')
      if (icon) await fsp.copyFile(icon, path.join(embedded, 'icon.png'))
    }
    return { outputDir: target, packagePath: packed.outputPath, executablePath, platform: process.platform, arch: process.arch, title }
  } catch (error) {
    await fsp.rm(target, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

module.exports = { exportGame, resolvePlayerTemplate }
