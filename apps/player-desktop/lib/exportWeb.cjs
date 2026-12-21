'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { ProjectSource } = require('./source.cjs')
const { includePlayerLicenses } = require('./playerLicenses.cjs')
const { PLAYER_INTERFACE_SANDBOX_PATH, hasLegacyTheme, hasLegacyThemeSandbox, isLegacyThemeSource } = require('./playerInterfaceSandboxPath.cjs')

const repoRoot = path.resolve(__dirname, '../../..')

async function firstRenderer(explicit, { needsInterface, needsLegacySandbox } = {}) {
  const candidates = explicit ? [explicit] : [
    process.env.VISUNOVIA_WEB_RENDERER,
    path.join(repoRoot, 'www_player_build'),
    process.resourcesPath && path.join(process.resourcesPath, 'player-template', 'resources', 'www_player_build'),
    process.resourcesPath && path.join(process.resourcesPath, 'www_player_build'),
  ].filter(Boolean)
  let foundRenderer = false
  for (const candidate of candidates) {
    if (!(await fs.lstat(path.join(candidate, 'index.html')).then((entry) => entry.isFile()).catch(() => false))) continue
    foundRenderer = true
    if (needsLegacySandbox && !await hasLegacyThemeSandbox(candidate)) continue
    const sandboxPage = path.join(candidate, PLAYER_INTERFACE_SANDBOX_PATH.slice(1))
    if (!needsInterface || await fs.lstat(sandboxPage).then((entry) => entry.isFile()).catch(() => false)) {
      return fs.realpath(candidate)
    }
  }
  if (foundRenderer) {
    const error = new Error('Player 网页模板不支持自定义界面，请重新构建播放器前端。')
    error.code = 'EWEB_TEMPLATE_INTERFACE_MISSING'
    throw error
  }
  const error = new Error('找不到 Player 网页模板。请先构建播放器前端，或选择包含 index.html 的构建目录。')
  error.code = 'EWEB_TEMPLATE_MISSING'
  throw error
}

function assertWithin(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

async function copyWebContent(projectRoot, destination) {
  for (const name of ['Assets', 'UI', 'Locales']) {
    const sourceDir = path.join(projectRoot, name)
    const stat = await fs.lstat(sourceDir).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!stat?.isDirectory()) continue
    await fs.cp(sourceDir, path.join(destination, name), {
      recursive: true,
      filter: async (input) => {
        const segments = path.relative(sourceDir, input).split(path.sep)
        if (segments.some((part) => part.startsWith('.') || /^(?:Editor|CustomScripts|Scripts)$/i.test(part))) return false
        if (isLegacyThemeSource(path.relative(projectRoot, input).split(path.sep).join('/'))) return false
        const entry = await fs.lstat(input)
        return entry.isDirectory() || (entry.isFile() && !/\.(?:vnscript|vns|csx|actelia|dll|resona)$/i.test(input))
      },
    })
  }
}

async function assetPaths(directory, prefix = '') {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return (await Promise.all(entries.map((entry) => {
    const relative = prefix + entry.name
    return entry.isDirectory() ? assetPaths(path.join(directory, entry.name), `${relative}/`) : [relative]
  }))).flat()
}

async function exportWeb({ projectDir, outputDir, rendererDir } = {}) {
  if (!projectDir || !outputDir) throw new Error('需要指定项目文件夹和网页输出文件夹')
  const root = await fs.realpath(projectDir)
  if (!(await fs.stat(path.join(root, 'Project.tlor'))).isFile()) throw new Error('目标目录不是 Visunovia 项目')
  const source = new ProjectSource(root)
  const playerInterface = await source.readPlayerInterface()
  const renderer = await firstRenderer(rendererDir, {
    needsInterface: playerInterface !== null,
    needsLegacySandbox: hasLegacyTheme(source.manifest.theme),
  })
  const requestedOutput = path.resolve(outputDir)
  const parent = await fs.realpath(path.dirname(requestedOutput))
  const output = path.join(parent, path.basename(requestedOutput))
  if (assertWithin(root, output) || assertWithin(renderer, output)) {
    throw new Error('请在工程与播放器模板以外选择网页输出目录')
  }

  const { manifest } = source
  if (!manifest.entryScene) throw new Error('游戏缺少入口场景')
  const scenes = Object.create(null)
  for (const id of manifest.scenes) {
    const scene = await source.readScene(id)
    if (scene.nodes.some((node) => node.data?.vnScript || /\.(?:vnscript|csx)$/i.test(node.data?.scriptRef || ''))) {
      throw new Error(`场景 ${id} 使用 C#，请导出桌面版，或在网页版本使用 JS 自定义事件。`)
    }
    scenes[id] = scene
  }
  const assemblyCode = Object.create(null)
  for (const assembly of manifest.assemblies || []) {
    if (assembly.runtime && assembly.runtime !== 'js') throw new Error(`网页版本无法运行程序集 ${assembly.id} (${assembly.runtime})`)
    const relative = String(assembly.entry || '').replace(/\\/g, '/')
    const absolute = await fs.realpath(path.resolve(root, relative))
    if (!assertWithin(root, absolute)) throw new Error(`无效的程序集路径：${assembly.entry}`)
    assemblyCode[assembly.id] = await fs.readFile(absolute, 'utf8')
  }
  const languages = await source.listLocalizationLanguages()
  const localization = Object.fromEntries(await Promise.all(languages.map(async (language) => [language, await source.readLocalization(language)])))
  const characters = await source.readCharacters()
  const release = { manifest, characters, scenes, localization, assemblyCode, playerInterface }

  // Validate everything before reserving any new destination directory.
  await fs.mkdir(output)
  try {
    for (const name of await fs.readdir(renderer)) {
      await fs.cp(path.join(renderer, name), path.join(output, name), {
        recursive: true,
        force: false,
        errorOnExist: true,
        filter: async (input) => {
          const entry = await fs.lstat(input)
          return entry.isDirectory() || entry.isFile()
        },
      })
    }
    await includePlayerLicenses(output)
    const htmlPath = path.join(output, 'index.html')
    const html = await fs.readFile(htmlPath, 'utf8')
    if (!/<\/head>/i.test(html)) throw new Error('网页模板没有 HTML head')
    const safeTitle = String(manifest.title).replace(/[&<>]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character])
    await fs.writeFile(htmlPath, html
      .replace(/<title>[^<]*<\/title>/i, () => `<title>${safeTitle}</title>`)
      .replace(/\b(src|href)="\/(assets\/[^"\s]+)"/g, '$1="./$2"')
      .replace(/<\/head>/i, '  <meta name="visunovia-web" content="1">\n</head>'))
    const dataDir = path.join(output, 'web-project')
    const content = path.join(dataDir, 'content')
    await fs.mkdir(content, { recursive: true })
    await copyWebContent(root, content)
    const assetLanguages = await source.listAssetLanguages()
    const localizedAssets = Object.fromEntries(await Promise.all(assetLanguages.map(async (language) => [
      language, await assetPaths(path.join(content, 'Locales', language)).then((paths) => paths.filter((name) => /^(Assets|UI)\//.test(name))),
    ])))
    await fs.writeFile(path.join(dataDir, 'data.json'), JSON.stringify({ ...release, localizedAssets }))
    return { outputDir: output, executablePath: htmlPath, title: manifest.title }
  } catch (error) {
    await fs.rm(output, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

module.exports = { exportWeb }
