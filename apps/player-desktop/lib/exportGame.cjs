'use strict'

// 编辑器本身也运行在 Electron 内。复制和重写外部模板时须把 app.asar 当作普通文件。
const fs = process.versions.electron ? require('original-fs') : require('node:fs')
const fsp = fs.promises
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { promisify } = require('node:util')
const { execFile } = require('node:child_process')
const { GAME_DIRECTORY, GAME_PACKAGE, GAME_METADATA } = require('./embeddedGame.cjs')
const { packProject, PackageError } = require('./vnpkg.cjs')
const { createReleaseKeys } = require('./projectKeys.cjs')
const { buildPerGameWasmVault } = require('./wasmVaultBuilder.cjs')
const { shardPackageFile } = require('./shardedStore.cjs')
const { packSealedContainerFile } = require('./sealedContainer.cjs')
const { PUBLIC_SLOTS, RELEASE_SLOTS } = require('./releaseBinding.cjs')
const { validatePassphrase, sealOfflineKeys } = require('./offlineUnlock.cjs')
const { stripJsComments } = require('./stripJsComments.cjs')
const { hasLegacyTheme, hasLegacyThemeSandbox } = require('./playerInterfaceSandboxPath.cjs')
const { includePlayerLicenses } = require('./playerLicenses.cjs')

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
  const gameExeName = `${safeGameName(manifest.title)}.exe`
  const args = [path.basename(executable), '--set-file-version', version, '--set-product-version', version,
    '--set-version-string', 'FileDescription', manifest.title, '--set-version-string', 'ProductName', manifest.title,
    '--set-version-string', 'OriginalFilename', gameExeName]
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

function isRealAsarArchive(asarPath) {
  try {
    const fd = fs.openSync(asarPath, 'r')
    try {
      const head = Buffer.alloc(16)
      if (fs.readSync(fd, head, 0, 16, 0) < 16) return false
      // Electron ASAR header starts with Chromium Pickle u32 payloadSize = 4
      return head.readUInt32LE(0) === 4 && head.readUInt32LE(4) > 0 && head.readUInt32LE(12) > 0
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

// 按仓库布局写入静态模块，保持 require、ESM 相对导入和两个 preload 路径一致。
// 只收录运行时依赖，导出工具、默认密钥和编辑器插件执行器不进入游戏。
const PLAYER_MODULES = [
  'main.cjs', 'preload.cjs',
  'lib/contentServer.cjs', 'lib/embeddedGame.cjs', 'lib/headlessCommands.cjs', 'lib/headlessWorker.cjs',
  'lib/mediaRangeCache.cjs', 'lib/offlineUnlock.cjs', 'lib/offlineUnlockCache.cjs',
  'lib/passwordPrompt.cjs', 'lib/passwordPromptPreload.cjs',
  'lib/playerInterface.cjs', 'lib/playerInterfaceSandboxPath.cjs', 'lib/po.cjs', 'lib/projectScenes.cjs',
  'lib/releaseBinding.cjs', 'lib/scriptRefs.cjs', 'lib/sealedContainer.cjs', 'lib/shardedStore.cjs',
  'lib/source.cjs', 'lib/vnpkg.cjs', 'lib/vnscript-release.cjs', 'lib/wasmVaultRuntime.cjs',
]
const SHARED_MODULES = [
  'plugins/scanner.cjs', 'plugins/wasmScanner.cjs', 'plugins/il/scanner.cjs',
  'plugins/il/metadata.cjs', 'plugins/il/opcodes.cjs', 'plugins/il/facade.cjs', 'vnscript/host.cjs',
]
const PLAYER_ROOT = 'apps/player-desktop'

async function stageStaticRuntime(asar, asarPath, resourcesDir, work) {
  const files = new Set(asar.listPackage(asarPath).map((name) => name.replace(/\\/g, '/').replace(/^\//, '')))
  const sharedDir = path.join(resourcesDir, 'editor-desktop/lib')
  const coreDir = path.join(resourcesDir, 'core')
  if (PLAYER_MODULES.some((name) => !files.has(name)) ||
    SHARED_MODULES.some((name) => !fileExists(path.join(sharedDir, name))) ||
    !fileExists(path.join(coreDir, 'index.mjs'))) {
    throw new PackageError('播放器模板缺少静态发行模块，请重新构建播放器模板', 'EPLAYER_TEMPLATE_BINDING')
  }

  const pkg = JSON.parse(asar.extractFile(asarPath, 'package.json').toString('utf8'))
  pkg.main = PLAYER_ROOT + '/main.cjs'
  await fsp.writeFile(path.join(work, 'package.json'), JSON.stringify(pkg))
  async function writeModule(name, source) {
    const target = path.join(work, name)
    await fsp.mkdir(path.dirname(target), { recursive: true })
    await fsp.writeFile(target, stripJsComments(source))
  }
  for (const name of PLAYER_MODULES) {
    const source = asar.extractFile(asarPath, name).toString('utf8')
    await writeModule(PLAYER_ROOT + '/' + name, source)
  }
  for (const name of SHARED_MODULES) {
    await writeModule('apps/editor-desktop/lib/' + name, await fsp.readFile(path.join(sharedDir, name), 'utf8'))
  }
  const coreModules = (await fsp.readdir(coreDir, { recursive: true })).filter((name) => name.endsWith('.mjs'))
  for (const name of coreModules) {
    await writeModule('Visunovia.Core/src/' + name, await fsp.readFile(path.join(coreDir, name), 'utf8'))
  }
  return PLAYER_MODULES.length + SHARED_MODULES.length + coreModules.length
}

async function collectUiEntries(rootDir) {
  if (!fileExists(path.join(rootDir, 'index.html'))) throw new PackageError('播放器模板缺少界面入口', 'EPLAYER_TEMPLATE_BINDING')
  const entries = Object.create(null)
  for (const item of await fsp.readdir(rootDir, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue
    const file = path.join(item.parentPath, item.name)
    entries[path.relative(rootDir, file).replace(/\\/g, '/')] = await fsp.readFile(file)
  }
  return entries
}

async function shieldExportedAsar({
  asarPath,
  resourcesDir,
  packageId,
  metaPath,
  metaSha256,
  publisherPublicKeyRaw,
  uiPack,
  playbackKeys,
  offlineUnlock,
}) {
  const asar = require('@electron/asar')
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'visunovia-shield-asar-'))
  try {
    const staticModules = await stageStaticRuntime(asar, asarPath, resourcesDir, work)
    // 每份发行版只生成数据和 WASM 绑定，不生成 JavaScript 源码。
    const metaHead = (await fsp.readFile(metaPath)).readUInt32LE(0)
    const proofMask = crypto.randomBytes(4).readUInt32LE(0)
    const proofTokenU32 = crypto.randomBytes(4).readUInt32LE(0)
    const proofTarget = (metaHead ^ proofMask ^ proofTokenU32) >>> 0
    const fields = {
      publisherPublicKeyRaw,
      metaSha256: Buffer.from(metaSha256, 'hex'),
      packageId: Buffer.from(packageId, 'utf8'),
      uiSha256: Buffer.from(uiPack.sha256, 'hex'),
    }
    // 认证版的构建路径拿不到任何明文播放密钥，严禁同时写入两种绑定。
    if (Boolean(offlineUnlock) === Boolean(playbackKeys)) throw new PackageError('发行绑定模式冲突', 'EBINDING')
    const slots = offlineUnlock ? PUBLIC_SLOTS : RELEASE_SLOTS
    if (playbackKeys) Object.assign(fields, playbackKeys)
    const vault = buildPerGameWasmVault({ secrets: slots.map((name) => fields[name]), proofTokenU32 })
    const wasmName = '_' + crypto.randomBytes(4).toString('hex') + '.wasm'
    const wasmRelPath = PLAYER_ROOT + '/lib/' + wasmName
    await fsp.writeFile(path.join(work, wasmRelPath), vault.wasmBytes)
    await fsp.writeFile(path.join(work, PLAYER_ROOT, 'lib/release.json'), JSON.stringify({
      wasmName, exportNames: vault.exportNames, proofMask, proofTarget, offlineUnlock,
    }))

    for (const dir of ['core', 'editor-desktop', 'www_player_build']) {
      await fsp.rm(path.join(resourcesDir, dir), { recursive: true, force: true })
    }
    await fsp.rm(path.join(resourcesDir, 'default_app.asar'), { force: true })
    asar.uncache(asarPath)
    await asar.createPackage(work, asarPath)
    asar.uncache(asarPath)
    const { headerString } = asar.getRawHeader(asarPath)
    return {
      asarHeaderSha256: crypto.createHash('sha256').update(headerString).digest('hex'),
      wasmRelPath,
      wasmBytes: vault.wasmBytes.length,
      staticModules,
      containers: { ui: { entries: uiPack.entryCount, bytes: uiPack.bytes } },
    }
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

async function updateWindowsAsarIntegrityResource(executablePath, headerSha256) {
  const resedit = require('resedit')
  const buffer = await fsp.readFile(executablePath)
  const executable = resedit.NtExecutable.from(buffer)
  const resource = resedit.NtExecutableResource.from(executable)
  const versionInfo = resedit.Resource.VersionInfo.fromEntries(resource.entries)
  if (versionInfo.length !== 1) return false
  const languages = versionInfo[0].getAllLanguagesForStringValues()
  if (languages.length !== 1) return false
  resource.entries = resource.entries.filter((entry) => !(entry.type === 'INTEGRITY' && entry.id === 'ELECTRONASAR'))
  const integrityList = [{ file: 'resources\\app.asar', alg: 'SHA256', value: headerSha256 }]
  resource.entries.push({
    type: 'INTEGRITY',
    id: 'ELECTRONASAR',
    bin: Buffer.from(JSON.stringify(integrityList), 'utf8'),
    lang: languages[0].lang,
    codepage: languages[0].codepage,
  })
  resource.outputResource(executable)
  await fsp.writeFile(executablePath, Buffer.from(executable.generate()))
  return true
}

async function hardenExportedExecutable(executablePath, { enableAsarIntegrity = false } = {}) {
  const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses')
  try {
    await flipFuses(executablePath, {
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: Boolean(enableAsarIntegrity),
    })
    return true
  } catch (error) {
    throw new PackageError(`无法对播放器应用发行安全设置：${error.message}`, 'EPLAYER_FUSES')
  }
}

async function exportGame({ projectDir, outputDir, playerTemplateDir, passphrase = null, legacyV1 = false }) {
  if (!legacyV1 && passphrase != null) validatePassphrase(passphrase)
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

  let projectKeys, metaKey32, uiKey32
  try {
    const macBundle = process.platform === 'darwin'
    const destination = macBundle ? path.join(target, path.basename(template.directory)) : target
    await fsp.cp(template.directory, destination, { recursive: true, verbatimSymlinks: true })
    const resources = path.join(destination, path.relative(template.directory, template.resources))
    if (!(await fsp.lstat(resources)).isDirectory()) throw new PackageError('无效的播放器资源目录', 'EPLAYERTEMPLATE')
    await includePlayerLicenses(resources)
    const embedded = path.join(resources, GAME_DIRECTORY)
    await fsp.mkdir(embedded)

    const asarPath = path.join(resources, 'app.asar')
    const useHardenedV2 = !legacyV1
    if (useHardenedV2 && !isRealAsarArchive(asarPath)) {
      throw new PackageError('播放器模板缺少有效的 app.asar，请重新构建播放器模板', 'EPLAYER_TEMPLATE_ASAR')
    }
    projectKeys = useHardenedV2 ? createReleaseKeys(project) : null

    const stagingPkgPath = useHardenedV2
      ? path.join(embedded, `.staging-${crypto.randomBytes(6).toString('hex')}`)
      : path.join(embedded, GAME_PACKAGE)

    const packed = await packProject({
      projectDir: project,
      outputPath: stagingPkgPath,
      // 独立版在外层统一认证，同时保护分片、内层包和 UI。兼容单包沿用原口令逻辑。
      passphrase: useHardenedV2 ? null : passphrase,
      ...(useHardenedV2 ? {
        formatVersion: 2,
        recipientPublicKeyRaw: projectKeys.encryption.publicKeyRaw,
        signingPrivateKeyDer: projectKeys.signing.privateKeyDer,
        chunkedMedia: true,
        pruneUnusedAssets: true,
      } : {}),
    })
    if (!packed.manifest.entryScene) throw new PackageError('工程没有可发行的入口场景', 'ENOENTRYSCENE')
    if (hasLegacyTheme(packed.manifest.theme) && !await hasLegacyThemeSandbox(path.join(resources, 'www_player_build'))) {
      throw new PackageError('桌面播放器模板缺少旧版主题沙箱，请重新构建播放器模板', 'EPLAYER_TEMPLATE_THEME_SANDBOX_MISSING')
    }
    const scriptHostDir = path.join(resources, 'vnscript-host')
    const scriptHost = path.join(scriptHostDir, process.platform === 'win32' ? 'VNScriptHost.exe' : 'VNScriptHost')
    if (packed.requiresScriptHost && !fileExists(scriptHost)) {
      throw new PackageError('模板不含 VNScript 宿主，请运行 npm run player:build:script-host 后重新构建播放器模板', 'EVNSCRIPT_PLAYER_HOST_MISSING')
    }
    // 清理未使用的 VNScript 宿主（省去约 73MB 体积）及所有残留 PDB 符号文件
    if (useHardenedV2 && !packed.requiresScriptHost) {
      await fsp.rm(scriptHostDir, { recursive: true, force: true }).catch(() => {})
    } else if (fs.existsSync(scriptHostDir)) {
      for (const entry of await fsp.readdir(scriptHostDir).catch(() => [])) {
        if (entry.toLowerCase().endsWith('.pdb')) {
          await fsp.unlink(path.join(scriptHostDir, entry)).catch(() => {})
        }
      }
    }

    const { title, version } = packed.manifest
    await fsp.writeFile(path.join(embedded, GAME_METADATA), JSON.stringify({ packageId: packed.packageId, title, version }))

    let packageSha256 = null
    let shardedInfo = null
    let shieldInfo = null
    let asarHeaderSha256 = null
    let finalPackagePath = packed.outputPath
    if (useHardenedV2) {
      // 内层为带签名的 v2 包，外层为独立认证的 v4 分片。正式目录不保留整包。
      metaKey32 = crypto.randomBytes(32)
      shardedInfo = await shardPackageFile({
        sourcePackagePath: stagingPkgPath,
        targetDirectory: embedded,
        packageId: packed.packageId,
        metaKey32,
        signingPrivateKeyDer: projectKeys.signing.privateKeyDer,
      })
      await fsp.unlink(stagingPkgPath)
      packageSha256 = shardedInfo.metaSha256
      finalPackagePath = shardedInfo.metaPath
      uiKey32 = crypto.randomBytes(32)
      const uiPack = await packSealedContainerFile({
        outputPath: path.join(embedded, 'ui.pak'),
        entries: await collectUiEntries(path.join(resources, 'www_player_build')),
        containerKey32: uiKey32,
        signingPrivateKeyDer: projectKeys.signing.privateKeyDer,
      })
      // 签名到此结束，后续构建播放器只接收发行者公钥。
      projectKeys.signing.privateKeyDer.fill(0)
      const playbackKeys = { privateKeyDer: projectKeys.encryption.privateKeyDer, metaKey32, uiKey32 }
      let offlineUnlock
      if (passphrase != null) {
        offlineUnlock = await sealOfflineKeys(passphrase, packageSha256, playbackKeys)
        for (const key of Object.values(playbackKeys)) key.fill(0)
      }
      shieldInfo = await shieldExportedAsar({
        asarPath,
        resourcesDir: resources,
        packageId: packed.packageId,
        metaPath: shardedInfo.metaPath,
        metaSha256: shardedInfo.metaSha256,
        publisherPublicKeyRaw: projectKeys.signing.publicKeyRaw,
        uiPack,
        playbackKeys: offlineUnlock ? null : playbackKeys,
        offlineUnlock,
      })
      asarHeaderSha256 = shieldInfo?.asarHeaderSha256 || null
    }

    const gameName = safeGameName(title)
    const relativeExecutable = path.relative(template.directory, template.executable)
    const relativePackage = path.relative(destination, finalPackagePath)
    if (macBundle) {
      const namedBundle = path.join(target, `${gameName}.app`)
      if (namedBundle !== destination) await fsp.rename(destination, namedBundle)
      await brandMac(namedBundle, project, packed.manifest)
      const macExec = path.join(namedBundle, relativeExecutable)
      const fusesApplied = useHardenedV2 ? await hardenExportedExecutable(macExec, { enableAsarIntegrity: false }) : false
      await run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', namedBundle])
      return {
        outputDir: target,
        packagePath: path.join(namedBundle, relativePackage),
        executablePath: macExec,
        platform: process.platform,
        arch: process.arch,
        title,
        hardened: useHardenedV2,
        formatVersion: packed.formatVersion,
        signed: packed.signed,
        chunkedMedia: packed.chunkedMedia,
        sharded: Boolean(shardedInfo),
        shardVersion: shardedInfo?.shardVersion || null,
        shardCount: shardedInfo?.shardCount || 0,
        prunedAssets: packed.prunedAssets,
        packageSha256,
        shield: shieldInfo,
        fusesApplied,
      }
    }

    const originalExecutable = path.join(target, relativeExecutable)
    if (process.platform === 'win32') await brandWindows(originalExecutable, project, packed.manifest)
    let asarIntegrityUpdated = false
    let fusesApplied = false
    if (useHardenedV2 && asarHeaderSha256) {
      if (process.platform === 'win32') {
        asarIntegrityUpdated = await updateWindowsAsarIntegrityResource(originalExecutable, asarHeaderSha256)
        if (!asarIntegrityUpdated) throw new PackageError('无法更新 Windows 播放器的 ASAR 完整性信息', 'EPLAYER_ASAR_INTEGRITY')
      }
      fusesApplied = await hardenExportedExecutable(originalExecutable, { enableAsarIntegrity: asarIntegrityUpdated })
    }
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
    return {
      outputDir: target,
      packagePath: finalPackagePath,
      executablePath,
      platform: process.platform,
      arch: process.arch,
      title,
      hardened: useHardenedV2,
      formatVersion: packed.formatVersion,
      signed: packed.signed,
      chunkedMedia: packed.chunkedMedia,
      sharded: Boolean(shardedInfo),
      shardVersion: shardedInfo?.shardVersion || null,
      shardCount: shardedInfo?.shardCount || 0,
      prunedAssets: packed.prunedAssets,
      packageSha256,
      shield: shieldInfo,
      asarIntegrityUpdated,
      fusesApplied,
    }
  } catch (error) {
    await fsp.rm(target, { recursive: true, force: true }).catch(() => {})
    throw error
  } finally {
    uiKey32?.fill(0)
    metaKey32?.fill(0)
    projectKeys?.encryption.privateKeyDer.fill(0)
    projectKeys?.signing.privateKeyDer.fill(0)
  }
}

module.exports = { exportGame, resolvePlayerTemplate }
