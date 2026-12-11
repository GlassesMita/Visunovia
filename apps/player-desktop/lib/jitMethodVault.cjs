// 运行时动态解密方法体与即时卸载引擎（JIT Method-Body Packer & Runtime Unloader）：
//   构建期：
//     - 对目标模块中的核心方法（加解密、分片寻址、签名校验、资源读取、本地鉴权等）进行词法级括号平衡解析；
//     - 将每个方法体单独剥离出来，以独立随机 ID（m_<8hex>）加密打入 methods.pak 加密容器；
//     - 原位置替换为极简 1 行 JIT 跳板，模块源码中不再存在任何核心实现体。
//   运行期：
//     - 每次调用受保护方法时，按需通过 WASM 字节码 VN-ARX256 仅解密该单个方法体；
//     - 立即擦除明文 Buffer 并通过词法工厂动态实例化执行；
//     - 同步返回或异步 Promise 结束后立刻释放函数引用并统计卸载计数，空闲时常驻明文方法体数恒为 0。
'use strict'

const crypto = require('node:crypto')

// 词法安全的括号配对扫描器（正确跳过字符串、模板字符串、正则字面量）
function findMatchingDelimiter(src, openIdx, openChar, closeChar) {
  const len = src.length
  let depth = 0
  let i = openIdx
  let state = 'code'
  let templateDepth = 0
  const braceStack = []
  let lastNonWs = ''
  let lastWord = ''

  const canPrecedeRegex = () => {
    if (!lastNonWs) return true
    if ('([{:;,=!?&|+-*~%^<>'.includes(lastNonWs)) return true
    if (['return', 'case', 'throw', 'typeof', 'void', 'delete', 'in', 'instanceof', 'of', 'new', 'yield', 'await', 'else', 'do'].includes(lastWord)) {
      return true
    }
    return false
  }

  while (i < len) {
    const ch = src[i]
    const next = i + 1 < len ? src[i + 1] : ''

    if (state === 'single' || state === 'double') {
      if (ch === '\\' && i + 1 < len) { i += 2; continue }
      if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"')) {
        state = 'code'
        lastNonWs = ch
        lastWord = ''
      }
      i += 1
      continue
    }
    if (state === 'regex') {
      if (ch === '\\' && i + 1 < len) { i += 2; continue }
      if (ch === '[') {
        i += 1
        while (i < len) {
          if (src[i] === '\\' && i + 1 < len) { i += 2; continue }
          if (src[i] === ']') { i += 1; break }
          i += 1
        }
        continue
      }
      if (ch === '/') {
        state = 'code'
        lastNonWs = '/'
        lastWord = ''
      }
      i += 1
      continue
    }
    if (state === 'template') {
      if (ch === '\\' && i + 1 < len) { i += 2; continue }
      if (ch === '$' && next === '{') {
        templateDepth += 1
        braceStack.push('template')
        state = 'code'
        lastNonWs = '{'
        lastWord = ''
        i += 2
        continue
      }
      if (ch === '`') {
        state = 'code'
        lastNonWs = '`'
        lastWord = ''
      }
      i += 1
      continue
    }

    // state === 'code'
    if (ch === "'") { state = 'single'; i += 1; continue }
    if (ch === '"') { state = 'double'; i += 1; continue }
    if (ch === '`') { state = 'template'; i += 1; continue }
    if (ch === '/' && canPrecedeRegex()) { state = 'regex'; i += 1; continue }

    if (ch === '{' && templateDepth > 0 && openChar !== '{') {
      braceStack.push('code')
    } else if (ch === '}' && braceStack.length > 0) {
      const top = braceStack[braceStack.length - 1]
      if (top === 'template') {
        braceStack.pop()
        templateDepth -= 1
        state = 'template'
        i += 1
        continue
      } else if (openChar !== '{') {
        braceStack.pop()
      }
    }

    if (ch === openChar) {
      if (openChar === '{' && templateDepth > 0) braceStack.push('code')
      depth += 1
    } else if (ch === closeChar) {
      if (closeChar === '}' && braceStack.length > 0 && braceStack[braceStack.length - 1] === 'code') {
        braceStack.pop()
      }
      depth -= 1
      if (depth === 0) return i
    }

    if (!/\s/.test(ch)) {
      if (/[A-Za-z0-9_$]/.test(ch)) {
        lastWord = /[A-Za-z0-9_$]/.test(lastNonWs) ? lastWord + ch : ch
      } else {
        lastWord = ''
      }
      lastNonWs = ch
    }
    i += 1
  }
  return -1
}

// 每个模块受保护的核心方法清单（支持独立函数与类原型方法）
const PROTECTED_METHOD_SPECS = Object.freeze({
  'lib/vnpkg.cjs': [
    { name: 'deriveFileKey', kind: 'function' },
    { name: 'deriveKek', kind: 'function' },
    { name: 'decryptBlob', kind: 'function' },
    { name: 'unwrapEnvelope', kind: 'function' },
    { name: '_decryptMediaChunk', kind: 'method' },
    { name: '_decryptEntry', kind: 'method' },
    { name: 'openMediaRange', kind: 'method' },
    { name: 'loadPackage', kind: 'function' },
  ],
  'lib/shardedStore.cjs': [
    { name: 'deriveShardKey', kind: 'function' },
    { name: 'read', kind: 'method' },
    { name: 'openShardedHandle', kind: 'function' },
  ],
  'lib/source.cjs': [
    { name: 'readScene', kind: 'method' },
    { name: 'readAsset', kind: 'method' },
    { name: 'readAssetRange', kind: 'method' },
    { name: 'readCharacters', kind: 'method' },
    { name: 'openSource', kind: 'function' },
  ],
  'lib/contentServer.cjs': [
    { name: 'isValidSessionToken', kind: 'function' },
    { name: 'validateLocalRequest', kind: 'function' },
    { name: 'serveStatic', kind: 'function' },
    { name: 'serveAsset', kind: 'function' },
  ],
})

const JIT_INVOKE_PARAMETER = '__vnInvokeMethod'

function extractProtectedMethods(strippedSource, specs, methodStore) {
  let current = strippedSource
  const extractedIds = []

  for (const spec of specs) {
    const escaped = spec.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = spec.kind === 'function'
      ? new RegExp(`(^|\\n)[ \\t]*(async\\s+)?function\\s+${escaped}\\s*\\(`, 'g')
      : new RegExp(`(^|\\n)[ \\t]*(async\\s+)?${escaped}\\s*\\(`, 'g')

    let match
    while ((match = re.exec(current)) !== null) {
      const isAsync = Boolean(match[2])
      const openParen = match.index + match[0].length - 1
      const closeParen = findMatchingDelimiter(current, openParen, '(', ')')
      if (closeParen < 0) continue

      let ws = closeParen + 1
      while (ws < current.length && /\s/.test(current[ws])) ws += 1
      if (current[ws] !== '{') continue

      const openBrace = ws
      const closeBrace = findMatchingDelimiter(current, openBrace, '{', '}')
      if (closeBrace < 0) continue

      const paramsStr = current.slice(openParen + 1, closeParen)
      const bodyStr = current.slice(openBrace + 1, closeBrace)
      if (!bodyStr.trim()) continue

      const methodId = `m_${crypto.randomBytes(4).toString('hex')}`
      methodStore[methodId] = bodyStr
      extractedIds.push({ id: methodId, name: spec.name })

      const fnPrefix = isAsync ? 'async function' : 'function'
      const header = spec.kind === 'function'
        ? `${match[1]}${isAsync ? 'async ' : ''}function ${spec.name}(...__vnA)`
        : `${match[1]}${isAsync ? 'async ' : ''}${spec.name}(...__vnA)`
      const trampoline = `${header}{return ${JIT_INVOKE_PARAMETER}(${JSON.stringify(methodId)},this,__vnA,(__b)=>eval(${JSON.stringify(`(${fnPrefix}(${paramsStr}){`)}+__b+"})"));}`

      current = current.slice(0, match.index) + trampoline + current.slice(closeBrace + 1)
      break
    }
  }

  return { source: current, extracted: extractedIds }
}

// 运行期动态解密 + 执行 + 即时卸载调度器
function createJitMethodRuntime(methodContainer) {
  const stats = {
    activeMethods: 0,
    peakActiveMethods: 0,
    totalInvocations: 0,
    totalUnloads: 0,
  }

  function invoke(methodId, self, args, factory) {
    const plainBuf = methodContainer.readEntry(methodId)
    if (!plainBuf) {
      const err = new Error(`JIT 方法体缺失或已被破坏: ${methodId}`)
      err.code = 'EJITMISSING'
      throw err
    }
    stats.totalInvocations += 1
    stats.activeMethods += 1
    if (stats.activeMethods > stats.peakActiveMethods) {
      stats.peakActiveMethods = stats.activeMethods
    }
    let fn = null
    let bodyStr = null
    let unloaded = false
    const unload = () => {
      if (unloaded) return
      unloaded = true
      fn = null
      bodyStr = null
      try { plainBuf.fill(0) } catch { /* ignore */ }
      stats.activeMethods -= 1
      stats.totalUnloads += 1
    }
    try {
      bodyStr = plainBuf.toString('utf8')
      // 明文字节缓冲在编译瞬间立刻归零
      plainBuf.fill(0)
      fn = factory(bodyStr)
      bodyStr = null
      const result = fn.apply(self, args)
      if (result && typeof result.then === 'function') {
        return result.then(
          (val) => { unload(); return val },
          (err) => { unload(); throw err },
        )
      }
      unload()
      return result
    } catch (err) {
      unload()
      throw err
    }
  }

  return Object.freeze({
    i: invoke,
    stats: () => ({ ...stats }),
  })
}

module.exports = {
  JIT_INVOKE_PARAMETER,
  PROTECTED_METHOD_SPECS,
  findMatchingDelimiter,
  extractProtectedMethods,
  createJitMethodRuntime,
}
