'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { VnScriptHost, resolveHostLaunch } = require('../../editor-desktop/lib/vnscript/host.cjs')

const BUNDLE_DIR = 'Runtime/VNScript'
const BUNDLE_INDEX = `${BUNDLE_DIR}/bundle.json`
const SUPPORTED_RIDS = new Set(['win-x64', 'win-arm64', 'osx-arm64', 'osx-x64', 'linux-x64', 'linux-arm64'])
const DLL_NAME = /^[\p{L}\p{N}_.-]+\.dll$/iu

function currentRid() {
  const platform = { win32: 'win', darwin: 'osx', linux: 'linux' }[process.platform]
  return `${platform}-${process.arch}`
}

function isScriptProjectFile(relativePath) {
  return /^(VNScripts|Runtime\/VNScript)(\/|$)/i.test(relativePath)
}

async function compileReleaseScripts(projectDir, { rid = currentRid(), forceRestricted = false } = {}) {
  const scriptRoot = path.join(projectDir, 'VNScripts')
  const present = await fsp.lstat(scriptRoot).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!present) return []
  if (!present.isDirectory()) throw new Error('VNScripts 必须是工程中的普通目录')
  const { compileVnScripts, listVnScripts, readValuesFile } = require('../../editor-desktop/lib/vnscript/service.cjs')
  const { scripts } = await listVnScripts(projectDir)
  if (!scripts.length) return []
  if (!SUPPORTED_RIDS.has(rid)) throw new Error(`VNScript 不支持发布目标 ${rid}`)

  const compilerName = process.platform === 'win32' ? 'VNScriptHost.exe' : 'VNScriptHost'
  const packagedCompiler = path.join(process.resourcesPath || '', 'vnscript-compiler', compilerName)
  const launch = fs.existsSync(packagedCompiler) && process.resourcesPath
    ? { command: packagedCompiler }
    : resolveHostLaunch({ appPath: path.resolve(__dirname, '../../..') })
  if (!launch) throw new Error('工程含 VNScript，请先构建 VNScript 编译宿主后再打包。')
  const compiler = new VnScriptHost(launch)
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'visunovia-vns-release-'))
  try {
    const { result, digest } = await compileVnScripts(compiler, { projectPath: projectDir, rid, outputDir: temp }, 60_000, forceRestricted)
    if (!result?.compiled) {
      const diagnostics = (result?.diagnostics || []).filter((item) => item.severity === 'error')
      const firstErrors = diagnostics.slice(0, 5).map((item) => `${item.file}:${item.line} ${item.id} ${item.message}`)
      throw new Error(`VNScript 编译失败\n${firstErrors.join('\n')}`)
    }
    const dlls = (await fsp.readdir(temp, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && DLL_NAME.test(entry.name)).map((entry) => entry.name).sort()
    if (dlls.length === 0) throw new Error('VNScript 编译没有生成可发布的程序集')
    const assemblies = await Promise.all(dlls.map(async (name) => ({
      relativePath: `${BUNDLE_DIR}/${name}`, data: await fsp.readFile(path.join(temp, name)),
    })))
    if (digest) {
      const { singleAssemblyDigest } = require('../../editor-desktop/lib/vnscript/bundle.cjs')
      const hash = require('node:crypto').createHash('sha256').update(assemblies[0].data).digest()
      if (dlls.length !== 1 || singleAssemblyDigest(dlls[0], hash) !== digest) {
        throw new Error('待发布的程序集与受限编译结果不一致，请重新编译')
      }
    }
    const refs = Object.create(null)
    const values = Object.create(null)
    const ids = new Set()
    for (const script of scripts) {
      if (ids.has(script.scriptId)) throw new Error(`VNScript 标识重复：${script.scriptId}`)
      ids.add(script.scriptId)
      refs[script.path] = script.scriptId
      const stored = await readValuesFile(projectDir, script.scriptId)
      if (stored.error) throw new Error(`读取 ${script.valuesPath} 失败：${stored.error}`)
      if (stored.exists) values[script.scriptId] = stored.values
    }
    return [
      { relativePath: BUNDLE_INDEX, data: Buffer.from(JSON.stringify({ version: 1, rid, dlls, refs, values })) },
      ...assemblies,
    ]
  } finally {
    await compiler.stop().catch(() => {})
    await fsp.rm(temp, { recursive: true, force: true })
  }
}

class PlayerVnScripts {
  constructor(source, { confirm, resourcesPath, appPath, logger = console.warn } = {}) {
    this.source = source
    this.confirm = confirm
    this.resourcesPath = resourcesPath
    this.appPath = appPath
    this.logger = logger
    this.queue = Promise.resolve()
  }

  async open() {
    if (this.host) return
    if (this.allowed === undefined) this.allowed = await this.confirm?.() === true
    if (!this.allowed) throw new Error('未授权运行此作品的 VNScript')

    const executable = process.platform === 'win32' ? 'VNScriptHost.exe' : 'VNScriptHost'
    const hostPath = this.resourcesPath && path.join(this.resourcesPath, 'vnscript-host', executable)
    const launch = hostPath && fs.existsSync(hostPath) ? { command: hostPath } : resolveHostLaunch({ appPath: this.appPath })
    if (!launch) throw new Error('播放器未安装适用的 VNScript 宿主')

    const localScripts = this.source.kind === 'project'
      ? new Map((await compileReleaseScripts(this.source.projectRoot)).map((entry) => [entry.relativePath, entry.data])) : null
    const read = async (name) => localScripts ? localScripts.get(name) : this.source.readAsset(name)
    const raw = await read(BUNDLE_INDEX)
    if (!raw) throw new Error('此作品不含已编译的 VNScript')
    const index = JSON.parse(raw.toString('utf8'))
    if (index?.version !== 1 || index.rid !== currentRid() || !Array.isArray(index.dlls) || !index.dlls.length
      || index.dlls.some((name) => typeof name !== 'string' || !DLL_NAME.test(name))
      || new Set(index.dlls.map((name) => name.toLowerCase())).size !== index.dlls.length
      || !index.refs || typeof index.refs !== 'object') {
      throw new Error('VNScript 程序集清单无效或发行平台与播放器不同')
    }

    const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'visunovia-vns-player-'))
    const host = new VnScriptHost({ ...launch, cwd: temp, logger: (_level, message) => this.logger(message) })
    try {
      for (const dll of index.dlls) {
        const binary = await read(`${BUNDLE_DIR}/${dll}`)
        if (!binary) throw new Error(`VNScript 程序集缺失：${dll}`)
        await fsp.writeFile(path.join(temp, dll), binary, { flag: 'wx' })
      }
      const response = await host.call('load', { bundle: temp })
      const scripts = new Map((response.scripts || []).map((entry) => [entry.id, new Set(entry.hooks || [])]))
      for (const [script, values] of Object.entries(index.values || {})) {
        if (!scripts.has(script)) throw new Error(`找不到检查器设置对应的脚本：${script}`)
        const result = await host.call('setValues', { script, values })
        if (result.errors?.length) throw new Error(`脚本 ${script} 的检查器设置无效：${JSON.stringify(result.errors)}`)
      }
      this.host = host
      this.temp = temp
      this.scripts = scripts
      this.refs = new Map(Object.entries(index.refs))
      this.started = new Set()
    } catch (error) {
      await host.stop().catch(() => {})
      await fsp.rm(temp, { recursive: true, force: true })
      throw error
    }
  }

  invoke(scriptRef, eventData) {
    const run = this.queue.then(async () => {
      const ref = String(scriptRef ?? '').replace(/\\/g, '/')
      if (!/^VNScripts\/[^/]+\.vnscript$/iu.test(ref)) throw new Error('无效的 VNScript 引用')
      await this.open()
      const script = this.refs.get(ref)
      const hooks = this.scripts.get(script)
      if (!hooks) throw new Error(`找不到 VNScript：${ref}`)
      const phases = this.started.has(script) ? ['OnEvent'] : ['Awake', 'Start', 'OnEvent']
      const context = { ...(eventData || {}), variables: { ...eventData?.variables }, persistent: { ...eventData?.persistent } }
      const commands = []
      for (const method of phases) {
        if (!hooks.has(method)) continue
        const response = await this.host.call('invoke', { script, method, eventData: context })
        for (const command of response.commands || []) {
          const [key, value] = command.args || []
          if (command.kind === 'setVariable') Object.defineProperty(context.variables, key, { value, enumerable: true, configurable: true })
          if (command.kind === 'setPersistent') Object.defineProperty(context.persistent, key, { value, enumerable: true, configurable: true })
          commands.push(command)
        }
      }
      this.started.add(script)
      return { commands }
    })
    this.queue = run.catch(() => {})
    return run
  }

  async close() {
    await this.queue
    await this.dispose()
  }

  reset() {
    const run = this.queue.then(() => this.dispose())
    this.queue = run.catch(() => {})
    return run
  }

  async dispose() {
    if (!this.host) return
    for (const script of this.started) {
      if (this.scripts.get(script)?.has('OnDestroy')) {
        await this.host.call('invoke', { script, method: 'OnDestroy' }, { timeoutMs: 1000 }).catch(() => {})
      }
    }
    await this.host.stop().catch(() => {})
    this.host = null
    await fsp.rm(this.temp, { recursive: true, force: true }).catch((error) => this.logger(error.message))
  }
}

module.exports = { BUNDLE_INDEX, compileReleaseScripts, currentRid, isScriptProjectFile, PlayerVnScripts }
