// VNScript 宿主进程管理：spawn / JSON-RPC（行分隔）/ 超时 / 崩溃重启
//
// 协议见 docs/VNScript-规格.md §3.1。这一层只关心「把一句话发过去、把回话拿回来」，
// 不关心脚本语义；schema / values 的业务逻辑在 service.cjs。
const fs = require('node:fs')
const path = require('node:path')
const { spawn: defaultSpawn } = require('node:child_process')
const { StringDecoder } = require('node:string_decoder')

const DEFAULT_TIMEOUT_MS = 8000
const MAX_CONSECUTIVE_TIMEOUTS = 2

class VnScriptError extends Error {
  constructor(code, message, status = 500) {
    super(message)
    this.name = 'VnScriptError'
    this.code = code
    this.status = status
  }
}

/**
 * 找到宿主的启动方式。优先级：
 *   1. 环境变量 VISUNOVIA_SCRIPT_HOST（指向已发布的可执行文件）
 *   2. 环境变量 VISUNOVIA_SCRIPT_COMPILER_DLL（dotnet + DLL）
 *   3. 安装目录 resources/vnscript-compiler/<可执行文件>（打包态）
 *   4. 仓库 build/vnscript-compiler/<rid>/<可执行文件>（随包发布的编译器）
 *   5. 仓库内 `dotnet build` 产物（开发态）与 publish 目录
 * 找不到就返回 null，由调用方降级成「脚本宿主不可用」，而不是让编辑器崩掉。
 *
 * P1-12：第 4 条必须排在第 5 条前面。本地 bin/{Release,Debug}/net10.0 常残留旧
 * 构建（同目录 Visunovia.Scripting.dll 版本不匹配 → 发布编译报 CS0103），
 * 而 build/vnscript-compiler 与发行产物同源。
 */
function compilerRid() {
  const platform = { win32: 'win', darwin: 'osx', linux: 'linux' }[process.platform]
  if (!platform) return null
  return `${platform}-${process.arch}`
}

function hostExecutableName() {
  return process.platform === 'win32' ? 'VNScriptHost.exe' : 'VNScriptHost'
}

function resolveHostLaunch({ appPath } = {}) {
  const explicit = process.env.VISUNOVIA_SCRIPT_HOST
  if (explicit) {
    return { command: explicit, args: [] }
  }
  const compilerDll = process.env.VISUNOVIA_SCRIPT_COMPILER_DLL
  if (compilerDll) return { command: 'dotnet', args: [compilerDll] }
  const executableName = hostExecutableName()
  if (process.resourcesPath) {
    const installed = path.join(process.resourcesPath, 'vnscript-compiler', executableName)
    if (fs.existsSync(installed)) return { command: installed, args: [] }
  }

  const roots = [
    appPath,
    path.resolve(__dirname, '..', '..', '..', '..'),
    path.resolve(__dirname, '..', '..', '..'),
  ].filter(Boolean)

  // 与 scripts/publish-script-host.cjs 的输出布局一致：build/vnscript-compiler/<rid>/
  const rid = compilerRid()
  if (rid) {
    for (const root of roots) {
      const packaged = path.join(root, 'build', 'vnscript-compiler', rid, executableName)
      if (fs.existsSync(packaged)) return { command: packaged, args: [] }
    }
  }

  for (const root of roots) {
    for (const configuration of ['Release', 'Debug']) {
      const dll = path.join(root, 'apps', 'script-host', 'VNScriptHost', 'bin', configuration, 'net10.0', 'VNScriptHost.dll')
      if (fs.existsSync(dll)) return { command: 'dotnet', args: [dll] }
    }
    for (const name of ['VNScriptHost.exe', 'VNScriptHost']) {
      const exe = path.join(root, 'apps', 'script-host', 'VNScriptHost', 'publish', name)
      if (fs.existsSync(exe)) return { command: exe, args: [] }
    }
  }

  return null
}

class VnScriptHost {
  constructor({ command, args = [], cwd, timeoutMs = DEFAULT_TIMEOUT_MS, spawn = defaultSpawn, logger = null, env } = {}) {
    this.command = command
    this.args = args
    this.cwd = cwd
    this.timeoutMs = timeoutMs
    this.spawn = spawn
    this.logger = logger
    this.env = env

    this.child = null
    this.pending = new Map()
    this.nextId = 1
    this.decoder = new StringDecoder('utf8')
    this.buffer = ''
    this.consecutiveTimeouts = 0
    this.stopping = false
    this.exitHandler = null
  }

  get running() {
    return Boolean(this.child)
  }

  status() {
    return {
      running: this.running,
      command: this.command,
      pending: this.pending.size,
      consecutiveTimeouts: this.consecutiveTimeouts,
    }
  }

  start() {
    if (this.child) return this.child
    if (!this.command) {
      throw new VnScriptError('SCRIPT_HOST_UNAVAILABLE', 'VNScript 宿主未安装或路径未解析', 503)
    }

    const child = this.spawn(this.command, this.args, {
      cwd: this.cwd,
      env: this.env || process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    child.stdout.on('data', (chunk) => this.#onStdout(chunk))
    child.stderr.on('data', (chunk) => {
      const text = String(chunk).trim()
      if (text) this.logger?.('warn', `[vnscript] ${text}`)
    })
    child.on('error', (error) => this.#failAll('SCRIPT_HOST_ERROR', error.message))
    child.on('exit', (code) => this.#onExit(code))

    this.child = child
    this.stopping = false
    this.buffer = ''

    this.exitHandler = () => {
      try { child.kill() } catch { /* 进程已退出 */ }
    }
    process.once('exit', this.exitHandler)

    return child
  }

  #onStdout(chunk) {
    this.buffer += this.decoder.write(chunk)
    let index
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (!line) continue

      let message
      try {
        message = JSON.parse(line)
      } catch {
        this.logger?.('warn', `[vnscript] 无法解析宿主输出：${line.slice(0, 200)}`)
        continue
      }

      const waiter = this.pending.get(message.id)
      if (!waiter) continue
      this.pending.delete(message.id)
      clearTimeout(waiter.timer)

      if (message.ok) waiter.resolve(message.result)
      else waiter.reject(new VnScriptError(
        String(message.error?.code || 'SCRIPT_HOST_ERROR'),
        String(message.error?.message || '宿主返回错误'),
        400,
      ))
    }
  }

  #onExit(code) {
    const wasStopping = this.stopping
    this.child = null
    if (this.exitHandler) {
      process.removeListener('exit', this.exitHandler)
      this.exitHandler = null
    }
    this.#failAll('SCRIPT_HOST_EXITED', `VNScript 宿主已退出（code=${code}）`)
    if (!wasStopping) {
      this.logger?.('warn', `[vnscript] 宿主意外退出（code=${code}），下次调用会重新拉起`)
    }
  }

  #failAll(code, message) {
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer)
      waiter.reject(new VnScriptError(code, message, 503))
      this.pending.delete(id)
    }
  }

  call(method, params = {}, { timeoutMs } = {}) {
    const child = this.start()
    const id = this.nextId++

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.consecutiveTimeouts += 1
        reject(new VnScriptError('SCRIPT_HOST_TIMEOUT', `VNScript 调用超时：${method}`, 504))

        // 连续超时说明宿主已经卡死（脚本死循环）：杀掉，下一次调用重新拉起。
        if (this.consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) {
          this.logger?.('error', `[vnscript] ${method} 连续超时，重启宿主`)
          this.kill()
        }
      }, timeoutMs ?? this.timeoutMs)

      this.pending.set(id, {
        resolve: (value) => {
          this.consecutiveTimeouts = 0
          resolve(value)
        },
        reject,
        timer,
      })

      try {
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new VnScriptError('SCRIPT_HOST_WRITE_FAILED', error.message, 503))
      }
    })
  }

  kill() {
    const child = this.child
    if (!child) return
    this.stopping = true
    try { child.kill() } catch { /* 已退出 */ }
    this.child = null
  }

  async stop() {
    const child = this.child
    if (!child) return
    try {
      await this.call('dispose', {}, { timeoutMs: 1000 })
    } catch { /* 宿主不配合就直接杀 */ }

    // 等进程真的退出：Windows 上加载过的 dll 在进程存活期间是锁着的，
    // 提前返回会让后续删除工程目录报 EPERM。
    const exited = new Promise((resolve) => {
      const timer = setTimeout(resolve, 1500)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })

    this.stopping = true
    try { child.stdin?.end() } catch { /* ignore */ }
    this.kill()
    await exited
  }
}

module.exports = { VnScriptHost, VnScriptError, resolveHostLaunch, DEFAULT_TIMEOUT_MS }
