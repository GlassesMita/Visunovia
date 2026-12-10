// JS 插件沙箱运行时。
//
// 结构：主进程为每个 JS 插件维护一个 worker_threads 工作线程；插件代码在
// 工作线程内的 node:vm 上下文中运行，上下文里没有 process/require/Buffer/
// 网络/定时器等任何环境对象——插件能拿到什么，完全由清单权限 → 能力网关
// （hostcall）决定。主线程对每次 invoke 施加截止时间，超时直接 terminate
// 工作线程（对付死循环的唯一可靠手段），插件随即被标记为禁用。
//
// 安全模型（SEC-1 修复）：
//   1. 上下文不注入任何宿主 realm 对象。vm 上下文本来就带有自己的
//      Object/Math/JSON/Promise 等内建；跨边界注入宿主对象等于把宿主
//      Function 构造器交给插件（.constructor 逃逸链）。因此宿主与插件
//      之间只传原始值与 JSON 字符串，各自在 realm 内 parse/stringify。
//   2. codeGeneration: { scripts: false, wasm: false } —— 上下文内
//      eval / new Function 直接抛错（否掉 Function 构造器逃逸），
//      WebAssembly 编译被禁用（否掉 JS 插件内嵌 WASM 绕过结构审查）。
//   3. console/api 通过上下文内 bootstrap 定义：唯一的宿主函数 __emit
//      被 bootstrap 闭包捕获后立刻从全局删除，插件代码不可达。
//   4. bootstrap 冻结核心内建原型，防止插件给 Promise.prototype.then 等
//      挂钩截获宿主回调；宿主侧绝不 await 上下文 realm 的 thenable
//      （完成信号经 __emit 传回宿主自己的 Promise）。
//   5. hostcall 每次调用有配额；实例 terminate（超时/停用）后进入 dead
//      状态，之后的 hostcall 一律 drain——不再执行宿主处理函数。
//
// 上下文仍是进程内隔离，不是 OS 级安全边界（见 README 的权限模型）。
'use strict'

const { Worker } = require('node:worker_threads')

const DEFAULT_TIMEOUT_MS = 5_000
const MAX_LOG_BUFFER = 200
// 每次 invoke 允许的 hostcall 上限（PLG-3：防止插件刷爆宿主磁盘/服务）
const MAX_HOSTCALLS_PER_INVOKE = 2_000
// 跨边界 JSON 载荷上限
const MAX_JSON_BYTES = 8 * 1024 * 1024

const WORKER_SOURCE = String.raw`
'use strict'
const vm = require('node:vm')
const { parentPort } = require('node:worker_threads')

const MAX_LOG_BUFFER = 50
const MAX_JSON_BYTES = 8 * 1024 * 1024

// 上下文内 bootstrap：在 vm 上下文自己的 realm 里定义 console/api/命令注册表。
// 捕获唯一的宿主函数 __emit 后立刻从全局删除；完成信号经 __emit 传回宿主，
// 宿主永远不 await 上下文 realm 的 thenable。
// 每一行都用单引号字符串书写（外层是 String.raw 模板，不能出现反引号）。
const BOOTSTRAP_SOURCE = [
  "'use strict';",
  '(function () {',
  '  const emit = globalThis.__emit',
  '  delete globalThis.__emit',
  '  try { delete globalThis.WebAssembly } catch (error) {}',
  '  const state = { seq: 0, commands: new Map(), menus: [], logs: [], waiters: new Map(), runtime: "editor" }',
  '  function freeze(value) { try { Object.freeze(value) } catch (error) {} }',
  '  freeze(Object.prototype); freeze(Function.prototype); freeze(Array.prototype)',
  '  freeze(Promise.prototype); freeze(Map.prototype); freeze(Set.prototype)',
  '  freeze(WeakMap.prototype); freeze(WeakSet.prototype); freeze(String.prototype)',
  '  freeze(Number.prototype); freeze(Symbol.prototype); freeze(BigInt.prototype)',
  '  freeze(RegExp.prototype); freeze(Date.prototype); freeze(Error.prototype)',
  '  freeze(TypeError.prototype); freeze(RangeError.prototype); freeze(SyntaxError.prototype)',
  '  freeze(URIError.prototype); freeze(JSON); freeze(Math); freeze(Reflect)',
  '  function errorText(error) {',
  '    if (error instanceof Error) return error.name + ": " + error.message',
  '    return String(error)',
  '  }',
  '  function stringify(value, limit) {',
  '    try {',
  '      const json = JSON.stringify(value)',
  '      const text = json === undefined ? "null" : json',
  '      if (text.length > limit) return JSON.stringify({ __tooLarge: true })',
  '      return text',
  '    } catch (error) {',
  '      return JSON.stringify({ __unserializable: errorText(error) })',
  '    }',
  '  }',
  '  function format(args) {',
  '    const parts = []',
  '    for (let i = 0; i < args.length; i++) {',
  '      const value = args[i]',
  '      if (typeof value === "string") parts.push(value)',
  '      else if (value instanceof Error) parts.push(value.name + ": " + value.message)',
  '      else parts.push(stringify(value, 64 * 1024))',
  '    }',
  '    return parts.join(" ")',
  '  }',
  '  function recordLog(level, line) {',
  '    state.logs.push({ level: level, line: String(line), timestamp: new Date().toISOString() })',
  "    if (state.logs.length > " + MAX_LOG_BUFFER + ') state.logs.shift()',
  '  }',
  '  globalThis.console = Object.freeze({',
  '    log: function () { const line = format(arguments); recordLog("info", line); emit("log", "info", line) },',
  '    warn: function () { const line = format(arguments); recordLog("warning", line); emit("log", "warning", line) },',
  '    error: function () { const line = format(arguments); recordLog("error", line); emit("log", "error", line) },',
  '  })',
  '  function hostcall(name) {',
  '    return function () {',
  '      const args = Array.prototype.slice.call(arguments)',
  '      const callId = ++state.seq',
  '      return new Promise(function (resolve, reject) {',
  '        state.waiters.set(callId, { resolve: resolve, reject: reject })',
  '        emit("call", String(callId), String(name), stringify(args, ' + MAX_JSON_BYTES + '))',
  '      })',
  '    }',
  '  }',
  '  globalThis.__deliver = function (callId, ok, payloadJson, errorTextValue) {',
  '    const waiter = state.waiters.get(Number(callId))',
  '    if (!waiter) return',
  '    state.waiters.delete(Number(callId))',
  '    if (ok) {',
  '      try { waiter.resolve(JSON.parse(String(payloadJson))) }',
  '      catch (error) { waiter.reject(new Error("宿主调用结果无法解析")) }',
  '    } else {',
  '      waiter.reject(new Error(String(errorTextValue || "宿主调用失败")))',
  '    }',
  '  }',
  '  function buildApi() {',
  '    return Object.freeze({',
  '      get permissions() { return Object.freeze(state.permissions.slice(0)) },',
  '      get runtime() { return state.runtime },',
  '      registerCommand: function (name, fn) {',
  '        if (typeof name !== "string" || !name) throw new Error("命令名必须是非空字符串")',
  '        if (typeof fn !== "function") throw new Error("命令实现必须是函数")',
  '        if (state.commands.has(name)) throw new Error("命令重复注册: " + name)',
  '        state.commands.set(name, fn)',
  '        return true',
  '      },',
  '      registerMenuItem: function (item) {',
  '        if (!item || typeof item !== "object") throw new Error("菜单项必须是对象")',
  '        const command = String(item.command || "")',
  '        if (!command) throw new Error("菜单项必须指定 command")',
  '        const menu = String(item.menu || "extensions")',
  '        const label = String(item.label || command)',
  '        const order = Number.isFinite(Number(item.order)) ? Number(item.order) : 100',
  '        state.menus.push({ command: command, menu: menu, label: label, order: order })',
  '        return true',
  '      },',
  '      log: function () { const line = format(arguments); recordLog("info", line); emit("log", "info", line) },',
  '      host: Object.freeze({',
  '        projectInfo: hostcall("project.info"),',
  '        sceneList: hostcall("scene.list"),',
  '        sceneGet: hostcall("scene.get"),',
  '        storageGet: hostcall("storage.get"),',
  '        storageSet: hostcall("storage.set"),',
  '      }),',
  '    })',
  '  }',
  '  state.permissions = []',
  '  globalThis.api = buildApi()',
  '  globalThis.__activate = function (exportName, permissionsJson, runtimeName) {',
  '    try {',
  '      const parsed = JSON.parse(String(permissionsJson || "[]"))',
  '      if (Array.isArray(parsed)) state.permissions = parsed.map(String)',
  '    } catch (error) {}',
  '    state.runtime = String(runtimeName || "editor")',
  '    let exported',
  '    if (typeof exportName === "string" && exportName) exported = globalThis[exportName]',
  '    if (typeof exported !== "function") {',
  '      emit("result", "activate", true, stringify({ commands: Array.from(state.commands.keys()), menuItems: state.menus.slice(0), runtime: state.runtime }, ' + MAX_JSON_BYTES + '), "")',
  '      return',
  '    }',
  '    Promise.resolve().then(function () { return exported(globalThis.api) }).then(',
  '      function () { emit("result", "activate", true, stringify({ commands: Array.from(state.commands.keys()), menuItems: state.menus.slice(0), runtime: state.runtime }, ' + MAX_JSON_BYTES + '), "") },',
  '      function (error) { emit("result", "activate", false, "null", errorText(error)) },',
  '    )',
  '  }',
  '  globalThis.__invoke = function (command, argsJson) {',
  '    const fn = state.commands.get(String(command || ""))',
  '    if (typeof fn !== "function") {',
  '      emit("result", "invoke", false, "null", "未知命令: " + command)',
  '      return',
  '    }',
  '    let args = []',
  '    try {',
  '      const parsed = JSON.parse(String(argsJson || "[]"))',
  '      if (Array.isArray(parsed)) args = parsed',
  '    } catch (error) {',
  '      emit("result", "invoke", false, "null", "参数无法解析")',
  '      return',
  '    }',
  '    Promise.resolve().then(function () { return fn.apply(null, args) }).then(',
  '      function (result) { emit("result", "invoke", true, stringify({ result: result === undefined ? null : result }, ' + MAX_JSON_BYTES + '), "") },',
  '      function (error) { emit("result", "invoke", false, "null", errorText(error)) },',
  '    )',
  '  }',
  '})()',
].join('\n')

let context = null
// 上下文 realm 的入口函数，宿主持有；调用时只传原始值
let bridge = null
let activated = false
// 当前在途的 activate/invoke 请求（bootstrap 经 __emit('result') 异步回执）
let pendingRequest = null

// 唯一跨越上下文边界的宿主函数：被 bootstrap 捕获后从全局删除，插件不可达
function emitToHost(kind, a, b, c, d) {
  if (kind === 'result') {
    // activate/invoke 完成信号在 worker 内闭环，转成普通响应消息
    // bootstrap 约定：emit("result", 请求类别, ok, resultJson, errorText)
    const request = pendingRequest
    pendingRequest = null
    if (!request) return
    if (b) {
      if (a === 'activate') activated = true
      postSafe({ id: request.id, ok: true, resultJson: String(c || 'null') })
    } else {
      postSafe({ id: request.id, ok: false, error: String(d || '插件执行失败') })
    }
    return
  }
  parentPort.postMessage({ type: 'emit', kind, a, b, c })
}

function postSafe(payload) {
  try { parentPort.postMessage(payload) } catch { /* 线程正在关闭时的消息丢弃 */ }
}

parentPort.on('message', (message) => {
  try {
    if (message.type === 'hostResult') {
      if (bridge) {
        bridge.deliver(String(message.callId), Boolean(message.ok), String(message.payloadJson || 'null'), String(message.errorText || ''))
      }
      return
    }
    if (message.type === 'activate') {
      context = vm.createContext(Object.create(null), {
        name: 'visunovia-plugin:' + message.pluginId,
        // SEC-1：上下文内禁 eval/new Function（strings）与 WASM 编译（wasm）
        codeGeneration: { strings: false, wasm: false },
      })
      context.__emit = emitToHost
      vm.runInContext(BOOTSTRAP_SOURCE, context, { filename: 'visunovia:bootstrap', timeout: 3000 })
      bridge = vm.runInContext(
        '({ deliver: globalThis.__deliver, activate: globalThis.__activate, invoke: globalThis.__invoke })',
        context,
        { timeout: 1000 },
      )
      // 插件源码顶层执行；同步死循环由 timeout 打断
      vm.runInContext(message.source, context, { filename: message.fileName, timeout: 3000 })
      pendingRequest = { id: message.id, kind: 'activate' }
      bridge.activate(String(message.entryExport || ''), String(message.permissionsJson || '[]'), String(message.runtime || 'editor'))
      return
    }
    if (message.type === 'invoke') {
      if (!activated) throw new Error('插件尚未激活')
      pendingRequest = { id: message.id, kind: 'invoke' }
      bridge.invoke(String(message.command || ''), String(message.argsJson || '[]'))
      return
    }
    if (message.type === 'dispose') {
      postSafe({ id: message.id, ok: true, resultJson: 'null' })
      parentPort.close()
      return
    }
    throw new Error('未知消息类型')
  } catch (error) {
    pendingRequest = null
    postSafe({ id: message && message.id, ok: false, error: error instanceof Error ? error.name + ': ' + error.message : String(error) })
  }

  function postSafe(payload) {
    try { parentPort.postMessage(payload) } catch { /* 线程正在关闭时的消息丢弃 */ }
  }
})
`

class JsPluginSandbox {
  constructor({ pluginId, source, fileName, permissions, runtime = 'editor' }) {
    this.pluginId = pluginId
    this.source = source
    this.fileName = fileName
    this.permissions = permissions
    this.runtime = runtime
    this.worker = null
    this.logs = []
    this.messageSeq = 0
    this.pending = new Map()
    this.hostcallHandler = null
    this.disposed = false
    this.dead = false
    this.hostcallCount = 0
  }

  onHostcall(handler) {
    this.hostcallHandler = handler
  }

  // 注册表用该标记识别「已被 terminate 的实例」（PLG-14：不再做字符串匹配）
  get terminated() {
    return this.dead
  }

  _ensureWorker() {
    if (this.worker) return this.worker
    this.worker = new Worker(WORKER_SOURCE, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 } })
    this.worker.on('message', (message) => this._onMessage(message))
    this.worker.on('error', (error) => {
      this.dead = true
      this.worker = null
      this._failAll(error.message || 'worker error')
    })
    this.worker.on('exit', () => {
      this.worker = null
      this._failAll('插件工作线程已退出')
    })
    return this.worker
  }

  _onMessage(message) {
    if (message && message.type === 'emit') {
      if (message.kind === 'call') {
        void this._handleHostcall(message)
      } else if (message.kind === 'log') {
        this._absorbLog(String(message.b || 'info'), String(message.c || ''))
      }
      return
    }
    if (message && message.type === undefined && message.id !== undefined) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
        if (message.ok) {
        let result = null
        try {
          const parsed = JSON.parse(message.resultJson || 'null')
          // bootstrap 的响应包装：{ result: <插件返回值> }
          result = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'result' in parsed ? parsed.result : parsed
        } catch { result = null }
        pending.resolve({ result, logs: [] })
      } else {
        pending.reject(new Error(message.error || '插件执行失败'))
      }
    }
  }

  async _handleHostcall(message) {
    const callId = String(message.a || '')
    const name = String(message.b || '')
    const argsJson = String(message.c || '[]')
    const reply = (ok, payloadJson, errorText) => {
      this._postToWorker({ type: 'hostResult', callId, ok, payloadJson, errorText })
    }
    // PLG-3：实例被终止后只 drain，不再执行任何宿主处理函数
    if (this.dead) return
    if (typeof this.hostcallHandler !== 'function') return reply(false, 'null', '宿主服务不可用')
    // PLG-3：每次 invoke 有配额，超限直接拒绝
    this.hostcallCount += 1
    if (this.hostcallCount > MAX_HOSTCALLS_PER_INVOKE) {
      return reply(false, 'null', `宿主调用配额已用尽（>${MAX_HOSTCALLS_PER_INVOKE}/次调用）`)
    }
    if (argsJson.length > MAX_JSON_BYTES) return reply(false, 'null', '宿主调用参数超过大小上限')
    let args
    try { args = JSON.parse(argsJson) } catch { return reply(false, 'null', '宿主调用参数无法解析') }
    if (!Array.isArray(args)) return reply(false, 'null', '宿主调用参数必须是数组')
    try {
      const result = await this.hostcallHandler(name, args)
      let payloadJson = 'null'
      try { payloadJson = JSON.stringify(result === undefined ? null : result) } catch { return reply(false, 'null', '宿主调用结果无法序列化') }
      if (payloadJson.length > MAX_JSON_BYTES) return reply(false, 'null', '宿主调用结果超过大小上限')
      reply(true, payloadJson, '')
    } catch (error) {
      reply(false, 'null', error instanceof Error ? error.message : String(error))
    }
  }

  _postToWorker(payload) {
    // PLG-11：worker 可能已停止，postMessage 抛错必须吞掉，避免 unhandledRejection
    try { this.worker?.postMessage(payload) } catch { /* 线程已退出 */ }
  }

  _failAll(errorMessage) {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error(errorMessage))
      this.pending.delete(id)
    }
  }

  _absorbLog(level, line) {
    this.logs.push({ level, line, timestamp: new Date().toISOString(), pluginId: this.pluginId })
    if (this.logs.length > MAX_LOG_BUFFER) this.logs.shift()
  }

  _dispatch(message, timeoutMs) {
    const worker = this._ensureWorker()
    const id = ++this.messageSeq
    this.hostcallCount = 0
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        // 截止时间到：终止线程。这是唯一能打断失控 JS 的手段。
        this.terminate()
        reject(new Error(`插件执行超过 ${timeoutMs}ms 截止时间，沙箱线程已被终止`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this._postToWorker({ ...message, id })
    })
  }

  async activate({ timeoutMs = DEFAULT_TIMEOUT_MS, entryExport = '' } = {}) {
    const response = await this._dispatch({
      type: 'activate',
      pluginId: this.pluginId,
      source: this.source,
      fileName: this.fileName,
      entryExport: String(entryExport || ''),
      permissionsJson: JSON.stringify(this.permissions || []),
      runtime: this.runtime,
    }, Math.max(timeoutMs, 10_000))
    return response.result
  }

  async invoke(command, args, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const response = await this._dispatch({ type: 'invoke', command, argsJson: JSON.stringify(args || []) }, timeoutMs)
    const drained = this.logs.splice(0, this.logs.length)
    return { result: response.result, logs: drained }
  }

  async terminate() {
    this.dead = true
    const worker = this.worker
    this.worker = null
    this._failAll('插件已被终止')
    if (worker) await worker.terminate()
  }
}

module.exports = { JsPluginSandbox, DEFAULT_TIMEOUT_MS, MAX_LOG_BUFFER, MAX_HOSTCALLS_PER_INVOKE }
