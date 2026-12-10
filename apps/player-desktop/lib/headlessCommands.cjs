'use strict'

// The headless driver interprets data commands. It never evaluates JavaScript.
const MAX_SOURCE_LENGTH = 256 * 1024
const MAX_COMMANDS = 1024
const COMMAND_ARITY = new Map([
  ['setVar', [2, 2]],
  ['log', [1, 1]],
  ['say', [1, 2]],
  ['playSfx', [1, 1]],
  ['playBgm', [1, 1]],
])

function parseHeadlessCommands(source) {
  const trivia = /(?:\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/)*/y
  const apiCall = /visunovia\s*\.\s*([a-zA-Z][a-zA-Z0-9]*)\s*\(/y
  const quoted = /"(?:[^"\\\r\n]|\\(?:["'\\/bfnrt]|u[\da-fA-F]{4}))*"|'(?:[^'\\\r\n]|\\(?:["'\\/bfnrt]|u[\da-fA-F]{4}))*'/y
  const scalar = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![\w$])/y
  const escapes = { '"': '"', "'": "'", '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
  let cursor = 0

  function match(pattern) {
    pattern.lastIndex = cursor
    const token = pattern.exec(source)
    if (token) cursor = pattern.lastIndex
    return token
  }

  function invalid() {
    return new Error(`无界面过图仅支持数据指令（字符 ${cursor + 1}）`)
  }

  function take(symbol) {
    if (source[cursor] !== symbol) return false
    cursor += 1
    return true
  }

  function readQuoted() {
    const token = match(quoted)
    if (!token) return undefined
    return token[0].slice(1, -1).replace(/\\(u[\da-fA-F]{4}|.)/g, (_match, escape) => (
      escape.startsWith('u') ? String.fromCharCode(Number.parseInt(escape.slice(1), 16)) : escapes[escape]
    ))
  }

  function readValue() {
    match(trivia)
    const string = readQuoted()
    if (string !== undefined) return () => string
    const primitive = match(scalar)
    if (primitive) {
      const value = JSON.parse(primitive[0])
      if (typeof value === 'number' && !Number.isFinite(value)) throw invalid()
      return () => value
    }

    const call = match(apiCall)
    if (!call || (call[1] !== 'getVar' && call[1] !== 'assetUrl')) throw invalid()
    match(trivia)
    const name = readQuoted()
    match(trivia)
    if (name === undefined || !take(')')) throw invalid()
    if (call[1] === 'assetUrl') return () => `asset://${name}`
    return (variables) => {
      if (!Object.hasOwn(variables, name)) return undefined
      const value = variables[name]
      if (value === null || ['string', 'boolean', 'number'].includes(typeof value)) return value
      throw new Error('无界面过图只能读取标量变量')
    }
  }

  if (source.length > MAX_SOURCE_LENGTH) throw new Error('无界面过图脚本长度超出限制')
  const commands = []
  match(trivia)
  while (cursor < source.length) {
    if (commands.length >= MAX_COMMANDS) throw new Error('无界面过图脚本指令数超出限制')
    const call = match(apiCall)
    const arity = COMMAND_ARITY.get(call?.[1])
    if (!arity) throw invalid()
    const args = [readValue()]
    match(trivia)
    if (arity[1] === 2 && take(',')) {
      args.push(readValue())
      match(trivia)
    }
    if (args.length < arity[0] || !take(')')) throw invalid()
    commands.push({ name: call[1], args })

    const gap = match(trivia)[0]
    if (take(';')) match(trivia)
    else if (cursor < source.length && !/[\r\n\u2028\u2029]/.test(gap)) throw invalid()
  }
  return commands
}

function runHeadlessCommands(source, runtime, trace) {
  const commands = parseHeadlessCommands(source)
  for (const { name, args } of commands) {
    const [first, second] = args.map((argument) => argument(runtime.variables))
    switch (name) {
      case 'setVar':
        Object.defineProperty(runtime.variables, String(first), {
          value: second, enumerable: true, configurable: true, writable: true,
        })
        break
      case 'log':
        trace.dialogues.push({ speaker: 'script', text: String(first) })
        break
      case 'say':
        trace.dialogues.push({ speaker: String(second || ''), text: String(first) })
        break
      case 'playSfx':
      case 'playBgm':
        trace.events.push(`${name}:${first}`)
        break
    }
  }
}

module.exports = { runHeadlessCommands }
