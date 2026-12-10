// IL 插件实例封装：装配（再次扫描）→ 受限解释器调用。
// 解释器进程内运行但指令有预算、调用有深度上限、无任何宿主权限，
// 因此不需要 worker 线程（预算本身就是可终止性保证）。
'use strict'

const { parseAssembly } = require('./il/metadata.cjs')
const { analyzeAssembly } = require('./il/scanner.cjs')
const { IlInterpreter, IlExecutionError, IlBudgetExceeded } = require('./il/interpreter.cjs')

class IlPluginInstance {
  constructor({ pluginId, bytes, permissions, log }) {
    this.pluginId = pluginId
    this.bytes = bytes
    this.permissions = permissions
    this.log = log || (() => {})
    this.interpreter = null
    this.summary = null
  }

  activate() {
    const report = analyzeAssembly(this.bytes)
    if (report.verdict !== 'allow') {
      const firstCritical = report.reasons.find((item) => item.severity === 'critical')
      throw new IlExecutionError(`程序集未通过装载前扫描: ${firstCritical ? `${firstCritical.code} ${firstCritical.detail}` : '未知原因'}`, 'EILSCAN')
    }
    const assembly = parseAssembly(this.bytes)
    this.summary = assembly.summary()
    this.interpreter = new IlInterpreter(assembly, { log: (line) => this.log(line) })
    return { summary: this.summary }
  }

  async invoke(methodKey, args, { timeoutMs = 5_000 } = {}) {
    if (!this.interpreter) throw new IlExecutionError('IL 插件尚未激活')
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0
    const { value } = this.interpreter.invoke(String(methodKey || ''), args || [], { deadline })
    return { result: value === undefined ? null : value }
  }

  async terminate() {
    this.interpreter = null
  }
}

module.exports = { IlPluginInstance, IlExecutionError, IlBudgetExceeded }
