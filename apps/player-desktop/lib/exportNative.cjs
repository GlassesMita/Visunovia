'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { inspectNativeProject, fileAt } = require('./nativeProject.cjs')
const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { writeNativePackage, parseRecipient } = require('./nativePackage.cjs')
const { validateVolumes, defaultVolumeKiB } = require('./nativeVolumes.cjs')
const { signReleaseFile } = require('./nativeSigning.cjs')
const { compileReleaseScripts, BUNDLE_INDEX } = require('./vnscript-release.cjs')

const host = 'Visunovia.Native.exe'
const defaultWindowClass = 'VisunoviaWndClass'
const scriptHost = 'Script.Host/VNScriptHost.exe'
const rid = 'win-x64'
const license = 'licenses/Microsoft.NETCore.App/'
const plainNotice = '原生试玩版包含明文场景和素材，仅供测试。不会生成受保护的发行包。'

function describeTheme(theme) {
  if (!theme) return ''
  const skins = theme.skins ?? {}
  const menu = skins.dialogue && skins.vignette && skins['btn-log']
  return [Object.keys(skins).length + ' 张皮肤', theme.fontFile ? '内嵌字体' : '系统字体',
    menu ? '折叠菜单' : '标准菜单', ...(theme.scriptBridge ? ['已启用 C# 主题交互'] : [])].join(' · ')
}

async function findTemplate(directory, theme) {
  const candidates = directory ? [path.resolve(directory)] : [
    process.resourcesPath && path.join(process.resourcesPath, 'native-player-win-x64'),
    path.resolve(__dirname, '../../../build/native-player-poc/template'),
  ].filter(Boolean)
  for (const dir of candidates) {
    const marker = await fileAt(dir, 'native-template.json', true)
    if (!marker) continue
    const manifest = JSON.parse(await fs.readFile(marker, 'utf8'))
    if (manifest.version !== 7 || manifest.packageFormat !== 'VNPN4' || manifest.rid !== rid)
      throw new Error('原生播放器模板不兼容，请重新构建 Windows x64 模板。')
    if ((theme?.skins || theme?.fontFile || theme?.scriptBridge || theme?.styles) && manifest.themeSchema !== 1)
      throw new Error('原生播放器模板不支持当前主题，请重新构建 Windows x64 模板。')
    return fs.realpath(dir)
  }
  if (directory) throw new Error('找不到 native-template.json，请选择生成的原生播放器模板目录。')
  return null
}

function inside(root, target) {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

async function write(root, relative, data) {
  const file = path.join(root, relative)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, data, { flag: 'wx' })
}

async function copy(source, root, relative) {
  const file = path.join(root, relative)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.copyFile(source, file, fs.constants.COPYFILE_EXCL)
}

async function finishExport(stage, output) {
  // Windows can hold a newly copied EXE or DLL open briefly. Only retry a
  // transient sharing error and never move an existing destination aside.
  for (let attempt = 0; ; attempt++) {
    try { return await fs.rename(stage, output) }
    catch (error) {
      if (process.platform !== 'win32' || attempt >= 5 ||
        !['EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error
      await delay(75 * 2 ** attempt)
      const exists = await fs.lstat(output).catch(e => {
        if (e.code !== 'ENOENT') throw e
        return null
      })
      if (exists) throw error
    }
  }
}

async function hasSdl3(template) {
  return Boolean(await fileAt(template, 'sdl3/SDL3.dll', true) && await fileAt(template, 'sdl3/LICENSE.txt', true))
}

async function deployRuntime(template, out, sdl3) {
  const files = [host, 'LICENSE', 'LICENSE-PLAYER', license + 'LICENSE.TXT', license + 'THIRD-PARTY-NOTICES.TXT']
  const optional = ['licenses/NativeAOT/THIRD-PARTY-NOTICES.TXT']
  if (sdl3) {
    await copy(await fileAt(template, 'sdl3/SDL3.dll'), out, 'SDL3.dll')
    await copy(await fileAt(template, 'sdl3/LICENSE.txt'), out, 'licenses/SDL3/LICENSE.txt')
  }
  for (const file of files) await copy(await fileAt(template, file), out, file)
  for (const file of optional) {
    const source = await fileAt(template, file, true)
    if (source) await copy(source, out, file)
  }
}

async function hashFile(file) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file)) digest.update(chunk)
  return digest.digest('hex').toUpperCase()
}

async function compile(project) {
  // Build a clean source tree. Do not consume assemblies or build caches from the authoring project.
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-native-source-'))
  try {
    const root = path.join(temp, 'NativeGame')
    for (const [ref, file] of project.scripts) await copy(file, root, ref)
    for (const item of await fs.readdir(path.join(project.root, 'VNScripts'), { withFileTypes: true })) {
      if (!item.isFile() || !item.name.endsWith('.values.json')) continue
      const ref = 'VNScripts/' + item.name
      await copy(await fileAt(project.root, ref), root, ref)
    }
    const bundle = await compileReleaseScripts(root, { rid, forceRestricted: true })
    const index = bundle.find(item => item.relativePath === BUNDLE_INDEX)
    if (!index) throw new Error('未生成 VNScript 清单。请检查脚本引用与文件名。')
    const info = JSON.parse(index.data.toString('utf8'))
    for (const ref of project.scripts.keys()) {
      if (!Object.hasOwn(info.refs, ref)) throw new Error('脚本引用与编译清单不一致 ' + ref)
    }
    for (const { relativePath } of bundle) {
      if (relativePath !== BUNDLE_INDEX && !/^Runtime\/VNScript\/[\p{L}\p{N}_.-]+\.dll$/iu.test(relativePath))
        throw new Error('意外的编译产物 ' + relativePath)
    }
    return bundle.map(({ relativePath, data }) => ({ relative: relativePath, data }))
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}

function checkWindowClass(value) {
  if (typeof value !== 'string' || value.length > 255 || value.startsWith('#') || value.trim() !== value ||
      /[\x00-\x1f\x7f-\x9f\p{Cs}\u2028\u2029]/u.test(value))
    throw new Error('窗口类名最长 255 个 UTF-16 单元，不支持 # 开头、首尾空格和控制字符。')
  return value || undefined
}

function checkNativeOptions({ passphrase = null, systemDotnet, fullRuntime, loose = false, split = !loose,
  dataDir, volumeKiB, recipientPem, scriptBackend = 'aot', windowClass = '' }) {
  const className = checkWindowClass(windowClass)
  if (systemDotnet || fullRuntime || scriptBackend !== 'aot') throw new Error('原生脚本后端仅支持 NativeAOT。')
  if (typeof loose !== 'boolean' || (loose && passphrase !== null)) throw new Error('明文测试模式与启动口令不能同时使用。')
  const protection = loose ? 'loose' : passphrase === null ? 'auto' : 'password'
  const encrypted = !loose
  if (typeof split !== 'boolean' || (loose && split)) throw new Error('明文模式不支持分卷。')
  if (!split && (dataDir !== undefined || volumeKiB !== undefined)) throw new Error('分卷目录或容量需要启用分卷。')
  if (split) validateVolumes(volumeKiB === undefined ? defaultVolumeKiB : volumeKiB, dataDir === undefined ? 'Game.Data' : dataDir)
  if (recipientPem !== undefined && protection !== 'auto') throw new Error('账户绑定只能用于免口令发行。')
  const recipient = recipientPem === undefined ? null : parseRecipient(recipientPem)
  if (passphrase !== null && (typeof passphrase !== 'string' || !passphrase.trim() || /[\r\n\0]/.test(passphrase) || passphrase.length > 32767))
    throw new Error('启动口令不能为空，不能包含换行或空字符，最长为 32767 个字符。')
  return { className, protection, encrypted, recipient }
}

async function exportNative(options) {
  const { className, protection, encrypted, recipient } = checkNativeOptions(options)
  const { projectDir, outputDir, templateDir, confirm, passphrase = null, signCert,
    split = encrypted, dataDir, volumeKiB, sdl3 = false } = options
  const project = await inspectNativeProject(projectDir)
  if (!encrypted && project.scripts.size) throw new Error('明文试玩版不支持脚本，含 VNScript 请导出加密包。')
  const template = await findTemplate(templateDir, project.theme)
  if (!template) throw new Error('请先运行 npm run player:build:native 或指定原生播放器模板。')
  if (sdl3 && !await hasSdl3(template)) throw new Error('模板缺少 SDL3 或其许可证。请使用 -WithSdl3 重新构建。')
  const dest = path.resolve(outputDir)
  const parent = await fs.realpath(path.dirname(dest))
  const output = path.join(parent, path.basename(dest))
  if (inside(project.root, output) || inside(template, output)) throw new Error('导出目录不能位于工程或播放器模板内。')
  const exists = await fs.lstat(output).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (exists) throw new Error('为避免覆盖，请选择尚不存在的新目录。')
  const scripted = project.scripts.size > 0
  const scriptBackend = 'aot'
  const summary = { split, dataDir: split ? dataDir ?? 'Game.Data' : undefined, recipientBound: !!recipient, scriptBackend, scenes: project.ids.length, scripts: project.scripts.size, warnings: project.warnings, encrypted, protection,
    themed: Boolean(project.theme), themeSummary: describeTheme(project.theme), windowClass: className || defaultWindowClass, sdl3 }
  if (confirm && !await confirm(summary)) return null

  await signReleaseFile(signCert)
  const stage = await fs.mkdtemp(path.join(parent, '.visunovia-native-'))
  try {
    const selection = { runtime: scripted ? 'aot' : 'none', volumes: 0 }
    // Convert the authoring XML once so the player can omit the XML runtime.
    const title = project.title.replace(/&(?:lt|gt|quot|apos|amp|#\d+|#x[\da-f]+);/gi, entity => {
      if (entity.startsWith('&#')) return String.fromCodePoint(Number(entity.slice(2, -1).replace(/^x/i, '0x')))
      return ({ '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' })[entity] || entity
    })
    // Title rendering needs the cover, not the whole first scene graph.
    const cover = project.graphs.find(g => g.id === project.entry)?.nodes
      .map(n => typeof n.data?.imagePath === 'string' ? n.data.imagePath.replaceAll('\\', '/') : '')
      .find(file => /\.png$/i.test(file) && project.assets.has(file)) || ''
    // Keep the compiled layout, colors and bridge flag in the same logical
    // group as the skins. The master only selects a fixed schema, never a path.
    const themeSchema = split && project.themeEntries.length ? 1 : undefined
    const entries = [{ relative: 'project.json', data: JSON.stringify({
      title: title || project.entry, entryScene: project.entry, cover, windowClass: className,
      themeSchema, theme: themeSchema ? undefined : project.theme, saveAliases: project.saveAliases,
    }) }]
    if (themeSchema) entries.push({ relative: 'Theme/Stage.json', data: JSON.stringify(project.theme) })
    entries.push(...project.themeEntries)
    // A project path is only a compiler input. The release graph and its
    // manifest agree on short local references; scene and save IDs stay intact.
    const refs = new Map([...project.scripts.keys()].sort().map((file, i) => [file, String(i + 1)]))
    for (const graph of project.graphs) {
      for (const node of graph.nodes) {
        if (node.type === 'CustomEventNode' && node.data.vnScript) {
          const ref = refs.get(node.data.vnScript)
          if (!ref) throw new Error('脚本引用与场景不匹配。')
          node.data = { vnScript: ref }
        }
      }
      entries.push({ relative: 'Scripts/Main/' + graph.id + '.lor', data: JSON.stringify(graph) })
    }
    if (project.characters) entries.push({ relative: 'Assets/Characters/Manifest.resona', data: JSON.stringify({ characters: project.characters }) })
    for (const [relative, source] of project.assets) entries.push({ relative, source })
    if (scripted) {
      const { buildAotHost } = require('./nativeAot.cjs')
      const scripts = await compile(project)
      try {
        const manifest = JSON.parse(scripts.find(item => item.relative === BUNDLE_INDEX).data.toString('utf8'))
        const ids = Object.fromEntries([...refs].map(([file, id]) => [id, manifest.refs[file]]))
        await buildAotHost(scripts, path.join(stage, scriptHost))
        await signReleaseFile(signCert, path.join(stage, scriptHost))
        entries.push({ relative: BUNDLE_INDEX, data: JSON.stringify({ ...manifest, refs: ids, backend: 'aot', dlls: [] }) })
      } finally { for (const item of scripts) item.data.fill(0) }
    }
    await deployRuntime(template, stage, sdl3)
    if (encrypted) {
      selection.volumes = await writeNativePackage(path.join(stage, 'game.vnpkg'), {
        hostDigest: scripted ? await hashFile(path.join(stage, scriptHost)) : undefined,
        saveId: project.saveId, scripted, entries, recipient, split, volumeKiB, dataDir, passphrase, executable: path.join(stage, host),
      })
    } else {
      await write(stage, 'native.json', JSON.stringify({ version: 1, rid, saveId: project.saveId, scripted }))
      const game = path.join(stage, 'game')
      for (const { relative, source, data } of entries) {
        if (source) await copy(source, game, relative)
        else await write(game, relative, data)
      }
    }
    await signReleaseFile(signCert, path.join(stage, host))
    await finishExport(stage, output)
    return { ...summary, ...selection, outputDir: output, executablePath: path.join(output, host) }
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true, maxRetries: 4 })
    throw error
  }
}

module.exports = { exportNative, checkNativeOptions, inspectNativeProject, describeTheme, findTemplate, hasSdl3, checkWindowClass, defaultWindowClass, plainNotice }
