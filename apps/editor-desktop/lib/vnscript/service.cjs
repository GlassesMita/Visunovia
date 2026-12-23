// VNScript 业务层：项目目录 ↔ values 文件 ↔ 宿主进程
//
// 路由层只调用这里；这里负责三件事：
//   1. 从磁盘列出源码和编译产物
//   2. 经用户确认后，在宿主加载已授权版本，再应用检查器值
//   3. 把宿主接受的检查器写入落回文件
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { VnScriptHost, VnScriptError, resolveHostLaunch } = require('./host.cjs')
const { assertProjectPath, digestBundle, singleAssemblyDigest, stageBundle, removeSnapshot } = require('./bundle.cjs')

const SCRIPT_EXTENSION = '.vnscript'
const VALUES_VERSION = 1

function vnscriptRoot(projectPath) {
  return path.join(String(projectPath || ''), 'VNScripts')
}

function currentRid() {
  const platform = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'osx' : 'linux'
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  return `${platform}-${arch}`
}

function compilerPolicy() {
  const policy = process.env.VISUNOVIA_VNSCRIPT_POLICY || 'standard'
  if (policy !== 'standard' && policy !== 'restricted') {
    throw new VnScriptError('VNSCRIPT_INVALID_POLICY', 'VISUNOVIA_VNSCRIPT_POLICY 仅支持 standard 或 restricted', 400)
  }
  return policy
}

// Policy is selected by the developer process. Never forward project settings
// or a renderer-supplied policy. Keep the standard RPC compatible with older hosts.
async function compileVnScripts(compiler, { projectPath, rid, outputDir }, timeoutMs, forceRestricted = false) {
  const policy = forceRestricted ? 'restricted' : compilerPolicy()
  const params = { projectPath, rid }
  if (outputDir !== undefined) params.outputDir = outputDir
  if (policy === 'restricted') {
    const hello = await compiler.call('hello', {})
    if (!Array.isArray(hello?.policies) || !hello.policies.includes(policy)) {
      throw new VnScriptError('VNSCRIPT_POLICY_UNSUPPORTED', '当前编译宿主不支持 restricted，请更新 VNScript 编译宿主', 501)
    }
    params.policy = policy
  }
  const result = await compiler.call('compile', params, { timeoutMs })
  if (policy === 'standard') return { result, policy }
  if (result?.policy !== policy || typeof result.compiled !== 'boolean') {
    throw new VnScriptError('VNSCRIPT_POLICY_MISMATCH', '编译宿主未确认使用 restricted 策略', 502)
  }
  if (!result.compiled) return { result, policy }
  if (typeof result.assembly !== 'string' || !/\.dll$/iu.test(result.assembly) ||
      typeof result.assemblySha256 !== 'string' || !/^[\da-f]{64}$/iu.test(result.assemblySha256)) {
    throw new VnScriptError('VNSCRIPT_POLICY_MISMATCH', '受限编译结果缺少程序集名称或摘要', 502)
  }
  const digest = singleAssemblyDigest(path.basename(result.assembly), Buffer.from(result.assemblySha256, 'hex'))
  return { result, policy, digest }
}

/** 只允许 VNScripts/ 内的相对路径，拒绝绝对路径与 `..`。 */
function resolveScriptPath(projectPath, relativePath) {
  const root = vnscriptRoot(projectPath)
  const text = String(relativePath || '').trim()
  if (!text) throw new VnScriptError('VNSCRIPT_INVALID_PATH', '缺少脚本路径', 400)
  // 跨平台工程可能携带 Windows 盘符路径；POSIX 上 path.isAbsolute('C:/x') 为 false，
  // 会被误当成工程内相对路径。这里显式拒绝盘符路径。
  if (path.isAbsolute(text) || /^[A-Za-z]:[\\/]/.test(text)) {
    throw new VnScriptError('VNSCRIPT_INVALID_PATH', '不允许绝对路径', 400)
  }

  const absolute = path.resolve(root, text)
  const relative = path.relative(root, absolute)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new VnScriptError('VNSCRIPT_INVALID_PATH', '脚本路径越出 VNScripts/', 400)
  }
  return { absolute, relative: relative.split(path.sep).join('/'), root }
}

function valuesPathFor(projectPath, scriptId) {
  const name = String(scriptId || '').replace(/[^a-zA-Z0-9._-]/g, '')
  if (!name) throw new VnScriptError('VNSCRIPT_INVALID_ID', '脚本 id 非法', 400)
  return path.join(vnscriptRoot(projectPath), `${name}.values.json`)
}

async function listVnScripts(projectPath) {
  projectPath = await fsp.realpath(projectPath)
  const root = vnscriptRoot(projectPath)
  await assertProjectPath(projectPath, root)
  let entries = []
  try {
    entries = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return { root: 'VNScripts', scripts: [] }
  }

  const scripts = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (path.extname(entry.name).toLowerCase() !== SCRIPT_EXTENSION) continue
    const absolute = path.join(root, entry.name)
    const stat = await fsp.stat(absolute)
    const id = path.basename(entry.name, path.extname(entry.name))
    let scriptId = id
    try {
      scriptId = parseScriptId(await fsp.readFile(absolute, 'utf8')) || id
    } catch {
      // 源码读不了就先用文件名顶着，别让列表整体失败
    }
    scripts.push({
      id,
      file: entry.name,
      path: `VNScripts/${entry.name}`,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
      // 宿主认的是 [Script("...")] 里的 id，文件名只用来定位源码
      scriptId,
      valuesPath: `VNScripts/${scriptId}.values.json`,
    })
  }
  scripts.sort((left, right) => left.id.localeCompare(right.id))
  return { root: 'VNScripts', scripts }
}

/** 读 values 文件；坏了不自闭，报出来继续用代码默认值。 */
async function readValuesFile(projectPath, scriptId) {
  const root = await fsp.realpath(projectPath)
  const file = valuesPathFor(root, scriptId)
  await assertProjectPath(root, file)
  try {
    const content = await fsp.readFile(file, 'utf8')
    const parsed = JSON.parse(content)
    const values = parsed?.values && typeof parsed.values === 'object' ? parsed.values : {}
    return { file, exists: true, values, version: Number(parsed?.version) || 0 }
  } catch (error) {
    if (error?.code === 'ENOENT') return { file, exists: false, values: {}, version: 0 }
    return { file, exists: true, values: {}, version: 0, error: error.message }
  }
}

async function writeValuesFile(projectPath, scriptId, values) {
  const root = await fsp.realpath(projectPath)
  const file = valuesPathFor(root, scriptId)
  await assertProjectPath(root, file)
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const payload = {
    version: VALUES_VERSION,
    script: scriptId,
    values: { ...values },
  }
  await replaceFile(file, `${JSON.stringify(payload, null, 2)}\n`)
  return { file, values: payload.values }
}

async function replaceFile(file, content) {
  const temp = `${file}.${randomUUID()}.tmp`
  const output = await fsp.open(temp, 'wx')
  try {
    try {
      await output.writeFile(content, 'utf8')
    } finally {
      await output.close()
    }
    await fsp.rename(temp, file)
  } finally {
    await fsp.rm(temp, { force: true }).catch(() => {})
  }
}

/** 从源码里读 `[Script("id")]`；读不到就退化成文件名。 */
const SCRIPT_ATTRIBUTE_RE = /\[\s*Script\s*\(\s*"([^"]+)"\s*\)\s*\]/

function parseScriptId(source) {
  const match = SCRIPT_ATTRIBUTE_RE.exec(String(source || ''))
  return match ? match[1].trim() : null
}

async function scriptRef(projectPath, id) {
  const cleaned = String(id || '').trim()
  if (!cleaned || cleaned.includes('/') || cleaned.includes('\\') || cleaned.includes('..')) {
    throw new VnScriptError('VNSCRIPT_INVALID_ID', '脚本 id 非法', 400)
  }

  // 从目录列表里找：文件名、[Script("id")]、以及大小写不同的写法都认
  const { scripts } = await listVnScripts(projectPath)
  const match = scripts.find((script) => script.id === cleaned)
    || scripts.find((script) => script.scriptId === cleaned)
    || scripts.find((script) => script.id.toLowerCase() === cleaned.toLowerCase())
  if (!match) {
    throw new VnScriptError('VNSCRIPT_UNKNOWN_SCRIPT', `找不到脚本 ${cleaned}`, 404)
  }

  const root = await fsp.realpath(projectPath)
  const file = path.join(vnscriptRoot(root), match.file)
  await assertProjectPath(root, file)
  const content = await fsp.readFile(file, 'utf8')
  return { id: match.id, stem: match.id, file, scriptId: match.scriptId || parseScriptId(content) || match.id, content }
}

/** 脚本源码文件：id 里的非法字符直接剔除，杜绝 `..` 与路径分隔符。 */
function scriptFileFor(projectPath, scriptId) {
  const raw = String(scriptId || '').trim()
  if (!raw || raw.includes('/') || raw.includes('\\') || raw.includes('..')) {
    throw new VnScriptError('VNSCRIPT_INVALID_ID', '脚本 id 非法', 400)
  }
  const name = raw.replace(/[^a-zA-Z0-9._-]/g, '')
  if (!name) throw new VnScriptError('VNSCRIPT_INVALID_ID', '脚本 id 非法', 400)
  return path.join(vnscriptRoot(projectPath), `${name}${SCRIPT_EXTENSION}`)
}

/** 新建脚本的模板：能直接编过，字段覆盖常见特性，省得作者从空文件开始。 */
function defaultScriptTemplate(scriptId) {
  const className = String(scriptId)
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/^(\d)/, '_$1')
  const typeName = className.charAt(0).toUpperCase() + className.slice(1)
  return [
    'using System;',
    'using Visunovia;',
    '',
    `[Script("${scriptId}")]`,
    `public class ${typeName}`,
    '{',
    '    [Header("基础")]',
    '    [Tooltip("说明这个字段的用途")]',
    '    [Range(0, 1)]',
    '    public double Value = 0.5;',
    '',
    '    public void Awake()',
    '    {',
    `        Debug.Log("${scriptId} awake");`,
    '    }',
    '}',
    '',
  ].join('\n')
}

/** bundle 目录：优先 VNScripts/bundle，其次 build/<rid>/v<时间戳>（取最新），最后 build/<rid>。 */
function resolveBundleDir(projectPath) {
  const root = vnscriptRoot(projectPath)
  const plainDir = (dir) => {
    try { return fs.lstatSync(dir).isDirectory() } catch { return false }
  }
  if (!plainDir(root)) return null
  const hasDll = (dir) => {
    if (!plainDir(dir)) return false
    try {
      return fs.readdirSync(dir).some((name) => name.toLowerCase().endsWith('.dll'))
    } catch {
      return false
    }
  }

  const pinned = path.join(root, 'bundle')
  if (hasDll(pinned)) return pinned

  const buildDir = path.join(root, 'build', currentRid())
  if (!plainDir(path.dirname(buildDir)) || !plainDir(buildDir)) return null
  try {
    const versions = fs.readdirSync(buildDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^v\d+$/.test(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) => Number(right.slice(1)) - Number(left.slice(1)))
    for (const version of versions) {
      const dir = path.join(buildDir, version)
      if (hasDll(dir)) return dir
    }
  } catch { /* 没有 build 目录 */ }

  if (hasDll(buildDir)) return buildDir
  return null
}

function createDefaultHostFactory({ appPath } = {}) {
  let launch = null
  return () => {
    if (!launch) launch = resolveHostLaunch({ appPath })
    if (!launch) {
      throw new VnScriptError('SCRIPT_HOST_UNAVAILABLE', '未找到 VNScript 宿主（先构建 apps/script-host）', 503)
    }
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !['VISUNOVIA_MCP_TOKEN', 'VISUNOVIA_HTTP_API_TOKEN'].includes(name.toUpperCase())))
    return new VnScriptHost({ command: launch.command, args: launch.args, env })
  }
}

// P2：程序集摘要缓存。旧实现每次 schema/setValues 都把整个 bundle 的 DLL 重新读一遍
// 做 SHA-256；拖一个检查器滑块的每个请求都要几十 MB 读盘。用「文件名+大小+mtime」
// 作为签名，签名不变就复用摘要；DLL 被替换时 mtime/size 变化会自动失效。
function bundleSignature(bundle) {
  try {
    const names = fs.readdirSync(bundle)
      .filter((name) => name.toLowerCase().endsWith('.dll'))
      .sort()
    return names.map((name) => {
      const stats = fs.statSync(path.join(bundle, name))
      return `${name}:${stats.size}:${stats.mtimeMs}`
    }).join('|')
  } catch {
    return null
  }
}

class VnScriptService {
  constructor({ hostFactory, logger = null, appPath } = {}) {
    this.hostFactory = hostFactory || createDefaultHostFactory({ appPath })
    this.logger = logger
    this.execution = null
    this.compiler = null
    this.compiled = null
    this.revision = 0
    this.approvalPending = false
    this.compiling = false
    this.scripts = new Map()
    this.hydrated = new Set()
    this.digestCache = new Map()
    this.bundleCache = null
  }

  #findBundle(projectRoot) {
    const policy = compilerPolicy()
    if (this.compiled?.projectRoot === projectRoot && this.compiled.policy === policy && this.compiled.bundle) {
      return this.compiled.bundle
    }
    // Existing project DLLs carry no trusted evidence of a restricted compile.
    if (policy === 'restricted') return null
    const now = Date.now()
    if (this.bundleCache?.projectRoot === projectRoot && now - this.bundleCache.at < 1000) {
      return this.bundleCache.value
    }
    const value = resolveBundleDir(projectRoot)
    this.bundleCache = { projectRoot, at: now, value }
    return value
  }

  async #bundleDigest(projectRoot, bundle) {
    const signature = bundleSignature(bundle)
    if (!signature) return await digestBundle(projectRoot, bundle)
    const cached = this.digestCache.get(bundle)
    if (cached?.signature === signature) return cached.digest
    const digest = await digestBundle(projectRoot, bundle)
    this.digestCache.set(bundle, { signature, digest })
    return digest
  }

  #assertAuthorized(execution) {
    if (!execution || this.execution !== execution) {
      throw new VnScriptError('VNSCRIPT_EXECUTION_DISABLED', '请在桌面编辑器中启用当前程序集的脚本执行', 403)
    }
  }

  async #loadExecution(execution) {
    this.#assertAuthorized(execution)
    const host = this.hostFactory({ projectPath: execution.projectRoot })
    execution.host = host
    const result = await host.call('load', { bundle: execution.snapshot }, { timeoutMs: 20000 })
    this.#assertAuthorized(execution)
    execution.loaded = true
    this.scripts.clear()
    for (const script of result?.scripts || []) this.scripts.set(script.id, script)
    this.hydrated.clear()
    return { ...result, bundle: execution.bundle }
  }

  async #requireExecution(projectPath) {
    const execution = this.execution
    this.#assertAuthorized(execution)
    const projectRoot = await fsp.realpath(projectPath)
    if (execution.projectRoot !== projectRoot || !execution.loaded) {
      throw new VnScriptError('VNSCRIPT_EXECUTION_DISABLED', '请为当前工程启用脚本执行', 403)
    }

    const bundle = this.#findBundle(projectRoot)
    const digest = bundle === execution.bundle
      ? await this.#bundleDigest(projectRoot, bundle).catch(() => null)
      : null
    this.#assertAuthorized(execution)
    if (digest !== execution.digest) {
      await this.disableExecution()
      throw new VnScriptError('VNSCRIPT_BUNDLE_CHANGED', '脚本程序集已更改，请重新确认执行', 409)
    }
    return execution
  }

  async enableExecution(projectPath, confirm) {
    if (this.approvalPending || this.compiling) {
      throw new VnScriptError('VNSCRIPT_BUSY', '脚本编译或授权正在进行', 409)
    }
    this.approvalPending = true
    let candidate
    try {
      const revision = this.revision
      const projectRoot = await fsp.realpath(projectPath)
      const bundle = this.#findBundle(projectRoot)
      if (!bundle) throw new VnScriptError('VNSCRIPT_BUNDLE_MISSING', '请先编译 VNScript 脚本', 409)

      candidate = await stageBundle(projectRoot, bundle)
      if (this.compiled?.bundle === bundle && this.compiled.digest && candidate.digest !== this.compiled.digest) {
        throw new VnScriptError('VNSCRIPT_BUNDLE_CHANGED', '程序集与受限编译结果不一致，请重新编译', 409)
      }
      if (revision !== this.revision || !(await confirm(candidate))) return false
      if (revision !== this.revision || this.#findBundle(projectRoot) !== bundle
          || (await this.#bundleDigest(projectRoot, bundle)) !== candidate.digest || revision !== this.revision) {
        throw new VnScriptError('VNSCRIPT_BUNDLE_CHANGED', '工程或脚本程序集已更改，请重新确认执行', 409)
      }

      const previous = this.execution
      if (previous) throw new VnScriptError('VNSCRIPT_BUSY', '请先停用当前脚本执行', 409)
      this.execution = candidate
      await this.#loadExecution(candidate)
      return true
    } catch (error) {
      if (candidate && this.execution === candidate) await this.disableExecution()
      throw error
    } finally {
      this.approvalPending = false
      if (candidate && this.execution !== candidate) await removeSnapshot(candidate.snapshot)
    }
  }

  async disableExecution() {
    this.revision++
    const execution = this.execution
    this.execution = null
    this.scripts.clear()
    this.hydrated.clear()
    if (!execution) return
    await execution.host?.stop().catch(() => {})
    await removeSnapshot(execution.snapshot)
  }

  /** Roslyn 只编译源代码。使用独立的编译宿主，不向它发出 load。 */
  async compile(projectPath) {
    if (this.compiling) throw new VnScriptError('VNSCRIPT_BUSY', '脚本编译正在进行', 409)
    this.compiling = true
    if (this.compiled?.policy === 'restricted') this.compiled = null
    const revoked = this.disableExecution()
    const revision = this.revision
    try {
      await revoked
      const projectRoot = await fsp.realpath(projectPath)
      await assertProjectPath(projectRoot, path.join(vnscriptRoot(projectRoot), 'build', currentRid()))
      if (revision !== this.revision) throw new VnScriptError('VNSCRIPT_BUNDLE_CHANGED', '工程已切换，请重新编译', 409)
      this.compiler ??= this.hostFactory({ projectPath: projectRoot })
      const { result, policy, digest } = await compileVnScripts(this.compiler, { projectPath: projectRoot, rid: currentRid() }, 120000)
      if (result?.compiled && revision === this.revision) this.compiled = { projectRoot, bundle: result.bundle, policy, digest }
      return result
    } catch (error) {
      if (error?.code === 'UNKNOWN_METHOD') {
        throw new VnScriptError('VNSCRIPT_COMPILER_UNAVAILABLE', '当前宿主不含 Roslyn（播放器版无法编译脚本）', 501)
      }
      throw error
    } finally {
      this.compiling = false
    }
  }

  async format(projectPath, content) {
    if (typeof content !== 'string') {
      throw new VnScriptError('VNSCRIPT_FORMAT_INPUT', 'content 必须是字符串', 400)
    }
    try {
      this.compiler ??= this.hostFactory({ projectPath })
      const result = await this.compiler.call('format', { content })
      if (result?.error) throw new VnScriptError('VNSCRIPT_FORMAT_INVALID', result.error, 422)
      return { content: result.content }
    } catch (error) {
      if (error?.code === 'UNKNOWN_METHOD') {
        throw new VnScriptError('VNSCRIPT_COMPILER_UNAVAILABLE', '当前 VNScript 宿主不支持格式化，请使用最新的编辑器编译宿主', 501)
      }
      throw error
    }
  }

  async list(projectPath) {
    const projectRoot = await fsp.realpath(projectPath)
    const files = await listVnScripts(projectRoot)
    const bundle = this.#findBundle(projectRoot)
    const execution = this.execution?.projectRoot === projectRoot ? this.execution : null
    let executionEnabled = Boolean(execution?.loaded)
    if (executionEnabled) {
      executionEnabled = bundle === execution.bundle
        && await this.#bundleDigest(projectRoot, bundle).catch(() => null) === execution.digest
        && this.execution === execution
      if (!executionEnabled && this.execution === execution) await this.disableExecution()
    }

    return {
      ...files,
      bundle,
      rid: currentRid(),
      executionEnabled,
      host: executionEnabled ? execution.host.status?.() || null : null,
      scripts: files.scripts.map((script) => {
        const meta = executionEnabled && this.scripts.get(script.scriptId || script.id)
        return {
          ...script,
          loaded: Boolean(meta),
          type: meta?.type || null,
          hooks: meta?.hooks || [],
        }
      }),
    }
  }

  /** 首次碰某个脚本时，把 values 文件推进实例（幂等）。 */
  async #hydrate(execution, scriptId) {
    if (this.hydrated.has(scriptId)) return

    const stored = await readValuesFile(execution.projectRoot, scriptId)
    this.#assertAuthorized(execution)
    if (stored.error) {
      this.logger?.('warn', `[vnscript] ${scriptId}.values.json 解析失败：${stored.error}`)
    }
    const entries = Object.entries(stored.values || {})
    if (entries.length > 0) {
      try {
        const result = await execution.host.call('setValues', { script: scriptId, values: stored.values })
        const rejected = result?.errors || []
        if (rejected.length > 0) {
          this.logger?.('warn', `[vnscript] ${scriptId} 有 ${rejected.length} 个存档值被宿主拒绝`)
        }
      } catch (error) {
        this.logger?.('warn', `[vnscript] 应用 ${scriptId}.values.json 失败：${error.message}`)
      }
    }
    this.#assertAuthorized(execution)
    this.hydrated.add(scriptId)
  }

  /** 面板给的是文件 id，宿主认的是 [Script("id")]；源码没了就退回原 id。 */
  async #resolveScriptId(projectPath, id) {
    try {
      return (await scriptRef(projectPath, id)).scriptId
    } catch (error) {
      if (error instanceof VnScriptError && error.code === 'VNSCRIPT_UNKNOWN_SCRIPT' && this.scripts.has(id)) {
        return id
      }
      throw error
    }
  }

  async schema(projectPath, id) {
    const execution = await this.#requireExecution(projectPath)
    const scriptId = await this.#resolveScriptId(execution.projectRoot, id)
    this.#assertAuthorized(execution)
    if (!this.scripts.has(scriptId)) {
      throw new VnScriptError('VNSCRIPT_UNKNOWN_SCRIPT', `bundle 中没有脚本 ${scriptId}`, 404)
    }
    await this.#hydrate(execution, scriptId)
    this.#assertAuthorized(execution)
    const schema = await execution.host.call('schema', { script: scriptId })
    return { ...schema, valuesFile: `VNScripts/${scriptId}.values.json` }
  }

  async setValues(projectPath, id, values) {
    const execution = await this.#requireExecution(projectPath)
    const scriptId = await this.#resolveScriptId(execution.projectRoot, id)
    this.#assertAuthorized(execution)
    if (!this.scripts.has(scriptId)) {
      throw new VnScriptError('VNSCRIPT_UNKNOWN_SCRIPT', `bundle 中没有脚本 ${scriptId}`, 404)
    }
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      throw new VnScriptError('VNSCRIPT_INVALID_VALUES', 'values 必须是对象', 400)
    }

    await this.#hydrate(execution, scriptId)
    this.#assertAuthorized(execution)
    const result = await execution.host.call('setValues', { script: scriptId, values })

    // 只把宿主接受的字段落盘：被拒绝的值不该悄悄进存档。
    const accepted = result?.values || {}
    const stored = await readValuesFile(execution.projectRoot, scriptId)
    this.#assertAuthorized(execution)
    const merged = { ...stored.values }
    for (const name of result?.applied || []) {
      if (accepted[name] !== undefined) merged[name] = accepted[name]
    }
    const written = await writeValuesFile(execution.projectRoot, scriptId, merged)

    return {
      applied: result?.applied || [],
      clamped: result?.clamped || [],
      errors: result?.errors || [],
      values: written.values,
      file: written.file,
    }
  }

  async reload(projectPath) {
    const execution = await this.#requireExecution(projectPath)
    execution.loaded = false
    try {
      await execution.host.stop()
      return await this.#loadExecution(execution)
    } catch (error) {
      if (this.execution === execution) await this.disableExecution()
      throw error
    }
  }

  /** 读源码：面板的 Monaco 直接吃这个。文件 id 与 [Script] id 都接受。 */
  async readScript(projectPath, id) {
    const ref = await scriptRef(projectPath, id)
    return {
      id: ref.stem,
      scriptId: ref.scriptId,
      path: `VNScripts/${path.basename(ref.file)}`,
      content: ref.content,
    }
  }

  /** 保存源码（临时文件 + rename，避免写一半崩掉留下残文件）。编译由调用方接着触发。 */
  async writeScript(projectPath, id, content) {
    if (typeof content !== 'string') {
      throw new VnScriptError('VNSCRIPT_INVALID_VALUES', 'content 必须是字符串', 400)
    }
    const ref = await scriptRef(projectPath, id)
    await replaceFile(ref.file, content)
    const stat = await fsp.stat(ref.file)
    return {
      id: ref.stem,
      scriptId: parseScriptId(content) || ref.stem,
      path: `VNScripts/${path.basename(ref.file)}`,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
    }
  }

  /** 新建脚本；同名已存在报 409，前端可据此提示「换个名字」。 */
  async createScript(projectPath, name, content) {
    const id = String(name || '').trim().replace(/\.vnscript$/i, '')
    const root = await fsp.realpath(projectPath)
    const file = scriptFileFor(root, id)
    await assertProjectPath(root, file)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    // 文件系统大小写语义不一致：Windows/mac 上 Fog.vnscript 会撞名，Linux 上不会。
    // 脚本 id 按不区分大小写处理，避免同一工程在不同平台出现两份脚本。
    const existingNames = await fsp.readdir(path.dirname(file)).catch(() => [])
    if (existingNames.some((name) => name.toLowerCase() === path.basename(file).toLowerCase())) {
      throw new VnScriptError('VNSCRIPT_SCRIPT_EXISTS', `脚本 ${id} 已存在`, 409)
    }
    const body = typeof content === 'string' && content.length > 0 ? content : defaultScriptTemplate(id)
    try {
      await fsp.writeFile(file, body, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if (error.code === 'EEXIST') throw new VnScriptError('VNSCRIPT_SCRIPT_EXISTS', `脚本 ${id} 已存在`, 409)
      throw error
    }
    const stat = await fsp.stat(file)
    return {
      id,
      scriptId: parseScriptId(body) || id,
      path: `VNScripts/${path.basename(file)}`,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
    }
  }

  status() {
    return {
      executionEnabled: Boolean(this.execution?.loaded),
      host: this.execution?.host?.status?.() || null,
      bundle: this.execution?.bundle || null,
      scripts: Array.from(this.scripts.keys()),
      rid: currentRid(),
    }
  }

  async dispose() {
    const compiler = this.compiler
    this.compiler = null
    this.compiled = null
    await Promise.all([this.disableExecution(), compiler?.stop().catch(() => {})])
  }
}

module.exports = {
  VnScriptService,
  VnScriptError,
  compileVnScripts,
  listVnScripts,
  readValuesFile,
  writeValuesFile,
  resolveBundleDir,
  resolveScriptPath,
  valuesPathFor,
  scriptFileFor,
  parseScriptId,
  scriptRef,
  defaultScriptTemplate,
  currentRid,
  vnscriptRoot,
  SCRIPT_EXTENSION,
  VALUES_VERSION,
}
