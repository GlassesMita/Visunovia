'use strict'

// Inspect plain authoring projects only. Never include a project directory wholesale.
const fs = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { readNativeTheme } = require('./nativeTheme.cjs')
const { MAIN_SCENE_DIRECTORY, collectSceneFiles, isCanonicalLorScene, readProjectEntryScene, resolveProjectEntryScene } = require('./projectScenes.cjs')

const types = ['Start', 'End', 'Event', 'CustomEvent', 'Dialogue', 'CharacterControl', 'Branch',
  'Logic', 'Choice', 'Jump', 'Label', 'Resource', 'Input', 'Random']
const events = ['changeBackground', 'playBgm', 'stopBgm', 'playSfx', 'playVoice', 'setLocation',
  'cameraShake', 'fadeScreen', 'showCharacter', 'hideCharacter']
const logic = ['call', 'return', 'delay', 'conditional', 'setVariable', 'setPersistent']
const media = /\.(?:png|mp3|wav)$/i
const literal = /^(?:visunovia\.log\((?:'[^']*'|"[^"]*")\)|visunovia\.setVar\((?:'[^',]+'|"[^",]+"),\s*(?:'[^']*'|"[^"]*"|true|false|null|-?\d+(?:\.\d+)?)\));?$/

function check(ok, message) {
  if (!ok) throw new Error(message)
}

async function fileAt(root, relative, optional = false) {
  let file = root
  const parts = relative.split('/')
  for (const [index, part] of parts.entries()) {
    check(part && !/[\\:*?"<>|]|[. ]$/.test(part), '非法工程路径 ' + relative)
    file = path.join(file, part)
    const stat = await fs.lstat(file).catch(error => {
      if (optional && error.code === 'ENOENT') return null
      throw error
    })
    if (!stat) return null
    check(index < parts.length - 1 ? stat.isDirectory() : stat.isFile(), '不支持链接或特殊文件 ' + relative)
  }
  return file
}

const read = async file => (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')
const json = async file => {
  try { return JSON.parse(await read(file)) }
  catch (error) { throw new Error(path.basename(file) + ' 读取失败，' + error.message) }
}

async function assetsIn(root, directory = 'Assets', assets = new Map()) {
  const dir = path.join(root, directory)
  const stat = await fs.lstat(dir).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return assets
  check(stat.isDirectory(), '素材目录不能是链接 ' + directory)
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const key = directory + '/' + entry.name
    if (entry.name.startsWith('.') || /^Assets\/(?:Editor|CustomScripts|Scripts|Saves|Settings)$/i.test(key)) continue
    check(!entry.isSymbolicLink(), '不支持素材链接 ' + key)
    if (entry.isDirectory()) await assetsIn(root, key, assets)
    else if (entry.isFile() && media.test(entry.name)) assets.set(key, path.join(dir, entry.name))
  }
  return assets
}

async function readGraph(root, { id, lorFilePath }) {
  const lor = await fileAt(root, MAIN_SCENE_DIRECTORY + '/' + path.basename(lorFilePath))
  const other = await fileAt(root, 'Settings/Editor/' + id + '.scenegraph.json', true)
  let doc
  try { doc = await json(lor) }
  catch (error) { if (!other) throw error }
  if (other && !isCanonicalLorScene(doc)) doc = await json(other)
  check(Array.isArray(doc?.nodes), id + ' 缺少节点列表')
  const nodes = doc.nodes.map((item, index) => {
    const raw = item.type ?? item.nodeType
    const key = String(raw).toLowerCase().replace(/[ _-]/g, '').replace(/node$/, '')
    const type = ['wait', 'waitinput'].includes(key) ? 'Input' : types.find(t => t.toLowerCase() === key)
    const node = String(item.id ?? item.uuid ?? (id + '-node-' + (index + 1)))
    check(type, id + '/' + node + ' 暂不支持节点 ' + raw)
    const data = { ...(item.data ?? item.properties) }
    if (item.subType) data.subType = item.subType
    return { id: node, type: type + 'Node', data }
  })
  const links = [doc.connections, doc.edges].filter(Array.isArray).flat()
  const endpoint = value => String(value?.nodeId ?? value?.id ?? value)
  const connections = links.map(link => {
    const from = link.from ?? link.source
    return { from: { nodeId: endpoint(from), port: from?.port ?? from?.name ?? 'execOut' },
      to: { nodeId: endpoint(link.to ?? link.target) } }
  })
  return { id, nodes, connections }
}

async function inspectGraph(graph, project) {
  const { root, ids, assets, scripts } = project
  const { id, nodes, connections } = graph
  check(nodes.some(n => n.type === 'StartNode'), id + ' 缺少 StartNode')
  const byId = new Map(nodes.map(n => [n.id, n]))
  check(byId.size === nodes.length && !byId.has(''), id + ' 存在空白或重复节点 ID')
  if (project.saveAliases && Object.hasOwn(project.saveAliases, id)) {
    for (const [from, to] of Object.entries(project.saveAliases[id]))
      check(byId.has(to), id + '/' + from + ' 存档映射找不到目标节点 ' + to)
  }
  const labels = new Set(nodes.filter(n => n.type === 'LabelNode').map(({ data: d }) => String(d.labelName ?? d.label ?? d.name ?? '').trim()))
  const ports = new Map(nodes.map(n => [n.id, new Set()]))
  for (const { from, to } of connections) {
    check(byId.has(from.nodeId) && byId.has(to.nodeId), id + ' 存在断开的连线 ' + from.nodeId + ' → ' + to.nodeId)
    ports.get(from.nodeId).add(String(from.port).toLowerCase())
  }
  for (const node of nodes) {
    const { type, data: d } = node
    const where = id + '/' + node.id + ' '
    const sub = d.subType
    const exits = ports.get(node.id)
    const requirePort = name => check(exits.has(name.toLowerCase()), where + '缺少连线 ' + name)
    if (type === 'EventNode') check(events.includes(sub), where + '暂不支持事件 ' + sub)
    if (type === 'LogicNode') check(logic.includes(sub), where + '暂不支持逻辑 ' + sub)
    if (type === 'JumpNode' || (type === 'LogicNode' && sub === 'call'))
      check(labels.has(String(d.targetLabel ?? '').trim()), where + '找不到标签 ' + d.targetLabel)
    if (type === 'EndNode') {
      check(['end_game', 'return_to_menu', 'jump_to_scene'].includes(d.eventType ?? 'end_game'), where + '暂不支持结束事件 ' + d.eventType)
      if (d.eventType === 'jump_to_scene') check(ids.includes(d.sceneId), where + '找不到目标场景 ' + d.sceneId)
    }
    if (type === 'ChoiceNode' || type === 'RandomNode') {
      const choice = type === 'ChoiceNode'
      const count = Number((choice ? d.optionCount : d.branchCount) || 2)
      check(Number.isInteger(count) && count >= (choice ? 1 : 2) && count <= (choice ? 8 : 6), where + '分支数量不受支持')
      for (let i = 1; i <= count; ++i) requirePort('execOut_' + i)
    } else if (type === 'BranchNode' || (type === 'LogicNode' && sub === 'conditional')) {
      requirePort('execTrue')
      requirePort('execFalse')
    } else if (!['EndNode', 'JumpNode', 'ResourceNode'].includes(type) && !(type === 'LogicNode' && sub === 'return')) {
      if (type === 'LogicNode' || exits.size !== 1) requirePort('execOut')
    }
    const checkMedia = (value, picture = false) => {
      const format = picture ? /\.png$/i : /\.(wav|mp3)$/i
      if (value) check(typeof value === 'string' && format.test(value) && assets.has(value.replaceAll('\\', '/')),
        where + '素材不存在或格式暂不支持 ' + value)
    }
    if (type === 'EventNode') {
      const field = { changeBackground: 'imagePath', playBgm: 'bgmPath', playSfx: 'sfxPath', playVoice: 'voicePath', showCharacter: 'sprite' }[sub]
      if (field) checkMedia(d[field], field === 'imagePath' || field === 'sprite')
    }
    if (type === 'DialogueNode') for (const [key, value] of Object.entries(d)) if (/^voice\d+$/.test(key)) checkMedia(value)
    if (type === 'CharacterControlNode') {
      let controls = d.characterControlsJson || d.characterControls || []
      if (typeof controls === 'string') {
        try { controls = JSON.parse(controls) } catch { throw new Error(where + '角色控制数据无效') }
      }
      check(Array.isArray(controls), where + '角色控制数据无效')
      for (const control of controls) {
        check(control && typeof control === 'object' && !Array.isArray(control), where + '角色控制数据无效')
        const mode = String(control.mode || control.action || 'none').trim().toLowerCase()
        if (mode === 'none') continue
        check(['show', 'hide', 'expression', 'update', 'move'].includes(mode), where + '暂不支持角色动作 ' + mode)
        if (mode === 'expression') {
          for (const key of ['expressionPreset', 'expressionBalloon', 'expressionIcon']) {
            check(!String(control[key] || '').trim(), where + '暂不支持表情叠图 ' + key + '（槽位 ' + control.slot + '）')
          }
        }
        check(/^[1-6]$/.test(String(control.slot)), where + '角色槽位无效')
        if (mode === 'move' && control.toPosition && control.toPosition !== 'none') {
          check(['left', 'center', 'right', 'farleft', 'farright', '1', '2', '3'].includes(String(control.toPosition).toLowerCase()),
            where + '暂不支持目标站位 ' + control.toPosition)
        }
        checkMedia(control.sprite, true)
        checkMedia(control.sfx)
      }
      d.characterControlsJson = controls
    }
    if (type !== 'CustomEventNode') continue
    const ref = String(d.vnScript || d.scriptRef || '').replaceAll('\\', '/')
    if (d.vnScript || /\.vnscript$/i.test(ref)) {
      check(/^VNScripts\/[^/]+\.vnscript$/i.test(ref), where + '无效的脚本路径 ' + ref)
      const source = await fileAt(root, ref, true)
      check(source, where + '找不到脚本 ' + ref)
      scripts.set(ref, source)
      node.data = { vnScript: ref }
    } else {
      check(!ref || /^Assets\/CustomScripts\/[^/]+\.actelia$/i.test(ref), where + '不支持的自定义脚本 ' + ref)
      const code = ref ? await read(await fileAt(root, ref)) : String(d.code ?? '')
      const lines = code.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('//'))
      check(lines.every(line => literal.test(line)), where + '仅支持字面量 setVar 和 log，不能运行任意 JavaScript')
      node.data = { code: lines.join('\n') }
    }
  }
}

async function inspectNativeProject(projectDir) {
  const input = path.resolve(projectDir)
  const stat = await fs.lstat(input)
  check(stat.isDirectory() || (stat.isFile() && /^Project\.tlor$/i.test(path.basename(input))), '请选择工程目录或 Project.tlor')
  const root = await fs.realpath(stat.isFile() ? path.dirname(input) : input)
  const xml = await read(await fileAt(root, 'Project.tlor'))
  const title = /<title>([^<]*)<\/title>/i.exec(xml)?.[1].trim() || ''
  const base = path.join(root, MAIN_SCENE_DIRECTORY)
  for (const folder of ['Scripts', MAIN_SCENE_DIRECTORY])
    check((await fs.lstat(path.join(root, folder))).isDirectory(), '无效的场景目录 ' + folder)
  const files = collectSceneFiles(base, await fs.readdir(base, { withFileTypes: true }))
  const ids = files.map(scene => scene.id)
  const entry = resolveProjectEntryScene(ids, readProjectEntryScene(xml))
  check(entry, 'Scripts/Main 中没有可导出的 .lor 场景')
  const settings = await fileAt(root, 'Settings/Editor/PackageId.txt', true)
  const key = settings && (await read(settings)).trim()
  const saveId = crypto.createHash('sha256').update(key || root).digest('hex').slice(0, 24)
  const assets = await assetsIn(root)
  const project = { root, ids, entry, title, saveId, assets, scripts: new Map(), graphs: [], warnings: [] }
  const releaseManifest = await fileAt(root, 'manifest.json', true)
  if (releaseManifest) {
    const aliases = (await json(releaseManifest))?.saveAliases
    if (aliases !== undefined) {
      const { normalizeSaveAliases } = require('./vnpkg.cjs')
      project.saveAliases = normalizeSaveAliases(aliases, ids)
    }
  }
  for (const file of files) {
    const graph = await readGraph(root, file)
    await inspectGraph(graph, project)
    project.graphs.push(graph)
  }
  const manifest = await fileAt(root, 'Assets/Characters/Manifest.resona', true)
  if (manifest) {
    const doc = await json(manifest)
    check(Array.isArray(doc?.characters), '角色清单格式无效')
    project.characters = doc.characters.map(({ id, displayId, sprites, expressions, affiliation, color, avatar }) => {
      const imagePath = value => String(value).replaceAll('\\', '/').replace(/^\//, 'Assets/Characters/')
      const sprite = value => {
        // Legacy manifests use paths relative to Assets/Characters with a leading slash.
        const key = imagePath(value)
        check(/\.png$/i.test(key) && assets.has(key), '角色 ' + id + ' 的立绘不存在或格式不支持 ' + value)
        return key
      }
      check(!sprites || Array.isArray(sprites), '角色 ' + id + ' 的立绘清单无效')
      return { id, displayId, sprites: (sprites || []).map(sprite),
        avatar: typeof avatar === 'string' && /\.png$/i.test(avatar) && assets.has(imagePath(avatar))
          ? imagePath(avatar) : undefined,
        affiliation: typeof affiliation === 'string' ? affiliation.slice(0, 80) : undefined,
        color: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : undefined,
        expressions: Object.fromEntries(Object.entries(expressions || {}).map(([name, value]) => [name, sprite(value)])) }
    })
  }
  const locale = await fileAt(root, 'Locales/zh-CN.po', true)
  if (locale) assets.set('Locales/zh-CN.po', locale)
  const dirs = await fs.readdir(root)
  const presentation = await readNativeTheme(root, fileAt, project.warnings)
  project.theme = presentation.theme
  project.themeEntries = presentation.entries
  if (project.theme?.skins?.['btn-log']) {
    const version = /<version>\s*([\d.]+(?:[-+][a-z\d.-]+)?)\s*<\/version>/i.exec(xml)?.[1]
    if (version && version.length <= 32) project.theme.version = version
  }
  if (project.theme?.fontFile)
    project.warnings.push('将嵌入项目字体，请确认字体的分发许可并附上所需声明。')
  if (dirs.includes('Assemblies')) project.warnings.push('不会加载 Assemblies 中的扩展。')
  if (project.scripts.size) project.warnings.push('仅编译节点引用的 VNScript，脚本具有当前用户权限，请只分发可信内容。')
  return project
}

module.exports = { inspectNativeProject, fileAt }
