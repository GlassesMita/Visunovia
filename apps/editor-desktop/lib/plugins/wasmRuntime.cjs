// 编辑器在独立 Worker 内运行 WASM 插件，保留原有扫描接口。
'use strict'

const { Worker } = require('node:worker_threads')
const {
  scanWasmBytes,
  MAX_WASM_BYTES,
  MAX_MEMORY_PAGES,
  ALLOWED_IMPORTS,
  IMPORT_MODULE,
} = require('./wasmScanner.cjs')

// ---------- worker 侧运行 ----------

const WASM_WORKER_SOURCE = String.raw`
'use strict'
const parentPort = require('node:worker_threads').parentPort
let instance = null
let moduleExports = null

function readPluginString(ptr, length) {
  if (!moduleExports || !moduleExports.memory) return ''
  const bytes = new Uint8Array(moduleExports.memory.buffer, ptr >>> 0, length >>> 0)
  return new TextDecoder().decode(bytes)
}

parentPort.on('message', async (event) => {
  const message = event
  try {
    if (message.type === 'activate') {
      const compiled = await WebAssembly.compile(new Uint8Array(message.bytes))
      const importObject = {
        visunovia: {
          log: (ptr, length) => {
            const line = readPluginString(ptr, length)
            parentPort.postMessage({ type: 'pluginLog', line })
          },
          now: () => Date.now(),
        },
      }
      instance = await WebAssembly.instantiate(compiled, importObject)
      moduleExports = instance.exports
      parentPort.postMessage({ id: message.id, ok: true, result: { exports: Object.keys(moduleExports) } })
      return
    }
    if (message.type === 'invoke') {
      if (!moduleExports) throw new Error('模块尚未装载')
      const fn = moduleExports[message.command]
      if (typeof fn !== 'function') throw new Error('未知导出函数: ' + message.command)
      const argValues = (message.args || []).map((value) => Math.trunc(Number(value)) | 0)
      const raw = fn(...argValues)
      parentPort.postMessage({ id: message.id, ok: true, result: typeof raw === 'number' ? raw : String(raw) })
      return
    }
    parentPort.postMessage({ id: message.id, ok: false, error: '未知消息类型' })
  } catch (error) {
    parentPort.postMessage({ id: message.id, ok: false, error: error && error.message ? error.message : String(error) })
  }
})
`

class WasmPluginSandbox {
  constructor({ pluginId, bytes, permissions }) {
    this.pluginId = pluginId
    this.bytes = bytes
    this.permissions = permissions
    this.worker = null
    this.messageSeq = 0
    this.pending = new Map()
    this.logs = []
    this.disposed = false
  }

  _ensureWorker() {
    if (this.worker) return this.worker
    this.worker = new Worker(WASM_WORKER_SOURCE, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 128 } })
    this.worker.on('message', (message) => {
      if (message && message.type === 'pluginLog') {
        this.logs.push({ level: 'info', line: message.line, timestamp: new Date().toISOString(), pluginId: this.pluginId })
        if (this.logs.length > MAX_LOG_BUFFER) this.logs.shift()
        return
      }
      const pending = this.pending.get(message && message.id)
      if (!pending) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.ok) pending.resolve(message)
      else pending.reject(new Error(message.error || 'WASM 调用失败'))
    })
    this.worker.on('error', (error) => this._failAll(error.message || 'worker error'))
    this.worker.on('exit', () => {
      this.worker = null
      this._failAll('WASM 工作线程已退出')
    })
    return this.worker
  }

  _failAll(errorMessage) {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error(errorMessage))
      this.pending.delete(id)
    }
  }

  _dispatch(message, timeoutMs) {
    const worker = this._ensureWorker()
    const id = ++this.messageSeq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.terminate()
        reject(new Error(`WASM 插件执行超过 ${timeoutMs}ms 截止时间，沙箱线程已被终止`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      worker.postMessage({ ...message, id })
    })
  }

  async activate() {
    const response = await this._dispatch({ type: 'activate', bytes: this.bytes }, 10_000)
    return response.result
  }

  async invoke(command, args, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const response = await this._dispatch({ type: 'invoke', command, args }, timeoutMs)
    return { result: response.result, logs: [] }
  }

  async terminate() {
    const worker = this.worker
    this.worker = null
    this._failAll('插件已被终止')
    if (worker) await worker.terminate()
  }
}

const DEFAULT_TIMEOUT_MS = 5_000
const MAX_LOG_BUFFER = 200

module.exports = {
  WasmPluginSandbox,
  scanWasmBytes,
  MAX_WASM_BYTES,
  MAX_MEMORY_PAGES,
  ALLOWED_IMPORTS,
  IMPORT_MODULE,
  DEFAULT_TIMEOUT_MS,
}
