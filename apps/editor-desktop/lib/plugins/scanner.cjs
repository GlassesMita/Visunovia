// 插件静态安全扫描统一入口。
//
// 三种运行时共用同一个报告模型 { verdict, score, reasons[], capabilities[] }：
//   - js:   源码 token 审查（禁用面 + 混淆启发），运行时另有 vm 沙箱兜底
//   - wasm: 二进制结构审查（导入白名单 / 内存上限 / start 段 / 入口导出）
//   - il:   PE/CLI 全量静态审查（见 il/scanner.cjs，混淆即拒绝）
//
// verdict = 'reject' 的插件在安装时被拒绝写入插件目录（fail-closed）。
'use strict'

const { analyzeAssembly } = require('./il/scanner.cjs')
const { scanWasmBytes, MAX_WASM_BYTES } = require('./wasmRuntime.cjs')

const MAX_JS_BYTES = 2 * 1024 * 1024

// JS 插件源码中的硬禁用 token —— vm 沙箱本来就拿不到这些能力，
// 但出现即说明作者意图越界（或代码被混淆注入），安装期直接拒绝。
const JS_FORBIDDEN_TOKENS = [
  ['child_process', '子进程能力'],
  ['require(', 'CommonJS 加载'],
  ['import(', '动态导入'],
  ['process.', 'Node 进程对象'],
  ['process[', 'Node 进程对象'],
  ['__dirname', '文件系统路径'],
  ['__filename', '文件系统路径'],
  ['globalThis', '全局对象逃逸'],
  ['Function(', '动态函数构造'],
  ['eval(', '动态求值'],
  ['WebAssembly', '内嵌 WASM'],
  ['Buffer', 'Node 缓冲区'],
  ['node:', 'Node 内置模块'],
  ['fetch(', '网络访问'],
  ['XMLHttpRequest', '网络访问'],
  ['WebSocket', '网络访问'],
  ['setTimeout(', '定时器（插件内禁止自主调度）'],
  ['setInterval(', '定时器（插件内禁止自主调度）'],
]

// SEC-1 根因 B 修复：字面量子串黑名单可被拼接/编码绕过。
// 这里在「剥离注释与字符串字面量后的骨架」上做结构化检查，
// 覆盖构造器逃逸链（.constructor）、动态成员调用（[expr](...)）、
// 原型链访问与内建全局引用等真实逃逸原语。
const JS_SKELETON_RULES = [
  [/\bconstructor\b/, 'JS_CONSTRUCTOR_ACCESS', 'critical', 'constructor 访问（宿主构造器逃逸原语）'],
  [/\b__proto__\b/, 'JS_PROTO_ACCESS', 'critical', '__proto__ 访问（原型链逃逸）'],
  [/\bgetBuiltinModule\b/, 'JS_BUILTIN_MODULE', 'critical', 'getBuiltinModule（Node 内建模块提取）'],
  [/\beval\b/, 'JS_EVAL_USE', 'critical', 'eval 使用（动态求值）'],
  [/\bFunction\b/, 'JS_FUNCTION_CTOR', 'critical', 'Function 引用（动态函数构造）'],
  [/\bglobalThis\b/, 'JS_GLOBALTHIS', 'critical', 'globalThis 引用（全局对象逃逸）'],
  [/\bimport\s*\(/, 'JS_DYNAMIC_IMPORT', 'critical', '动态 import（模块逃逸）'],
  [/\brequire\b/, 'JS_REQUIRE_USE', 'critical', 'require 引用（模块逃逸）'],
  [/\bprocess\b/, 'JS_PROCESS_REF', 'critical', 'process 引用（Node 进程对象）'],
  [/\bBuffer\b/, 'JS_BUFFER_REF', 'critical', 'Buffer 引用（Node 缓冲区）'],
  [/\bWebAssembly\b/, 'JS_WASM_REF', 'critical', 'WebAssembly 引用（内嵌 WASM）'],
  [/\[\s*(['"`])\s*\1?\s*\]\s*\(/, 'JS_DYNAMIC_CALL', 'critical', '动态成员调用 [..](..)'],
  [/\bReflect\b/, 'JS_REFLECT_USE', 'warning', 'Reflect 使用（元编程，请人工确认）'],
  [/\bprototype\b/, 'JS_PROTOTYPE_USE', 'warning', 'prototype 访问（请人工确认）'],
]

// 剥离注释与字符串/模板字面量的内容，得到「骨架」用于结构化规则。
// 字符串内容替换为空引号但保留边界，使 'child'+'_process' 这类拼接
// 退化成 ''+''，而骨架上残留 require( 等结构 token 仍可命中。
function stripJsLiteralsAndComments(source) {
  let out = ''
  let index = 0
  const length = source.length
  const templateStack = []
  while (index < length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      while (index < length && source[index] !== '\n') index++
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') out += '\n'
        index++
      }
      index += 2
      continue
    }
    if (char === '"' || char === "'") {
      const quote = char
      out += quote + quote
      index++
      while (index < length && source[index] !== quote) {
        if (source[index] === '\\') index++
        index++
      }
      index++
      continue
    }
    if (char === '`') {
      templateStack.push(true)
      out += '`'
      index++
      while (index < length && source[index] !== '`') {
        if (source[index] === '\\') index++
        else if (source[index] === '$' && source[index + 1] === '{') {
          // 模板插值进入表达式上下文：递归扫描到匹配的 '}' 为止
          out += '${'
          index += 2
          let depth = 1
          while (index < length && depth > 0) {
            const inner = source[index]
            if (inner === '{') depth++
            else if (inner === '}') { depth--; if (depth === 0) break }
            out += inner
            index++
          }
          out += '}'
          index++
          continue
        }
        index++
      }
      out += '`'
      index++
      continue
    }
    out += char
    index++
  }
  return out
}

function scanJsSkeleton(skeleton, reasons) {
  for (const [pattern, code, severity, label] of JS_SKELETON_RULES) {
    if (pattern.test(skeleton)) {
      reasons.push({ code, severity, detail: `源码骨架命中逃逸原语：${label}` })
    }
  }
}

function scanJavaScript(source, fileName = 'plugin.js') {
  const reasons = []
  const reject = (code, detail) => reasons.push({ code, severity: 'critical', detail })
  const warn = (code, detail) => reasons.push({ code, severity: 'warning', detail })

  if (source.length > MAX_JS_BYTES) {
    reject('ENTRY_TOO_LARGE', `入口脚本 ${source.length} 字节，超过上限 ${MAX_JS_BYTES}`)
  }

  // SEC-1：token 与结构规则都在「剥离注释与字符串字面量」的骨架上进行——
  // 字符串内容里提到这些词不再误报，而真实的调用结构无法被拼接/注释隐藏
  const skeleton = stripJsLiteralsAndComments(source)
  const lowerSkeleton = skeleton.toLowerCase()
  for (const [token, label] of JS_FORBIDDEN_TOKENS) {
    if (lowerSkeleton.includes(token)) {
      reject('JS_FORBIDDEN_TOKEN', `源码包含禁用 token "${token}"（${label}）`)
    }
  }

  // 结构化逃逸原语检查（构造器链/动态调用/原型访问）
  scanJsSkeleton(skeleton, reasons)

  // 混淆启发：大量 \x 转义 + 超长行 + 控制字符
  const hexEscapes = (source.match(/\\x[0-9a-fA-F]{2}/g) || []).length
  const unicodeEscapes = (source.match(/\\u[0-9a-fA-F]{4}/g) || []).length
  if (hexEscapes + unicodeEscapes > 200) {
    reject('JS_OBFUSCATED', `源码包含 ${hexEscapes + unicodeEscapes} 个字符转义（典型混淆器输出）`)
  } else if (hexEscapes + unicodeEscapes > 40) {
    warn('JS_ESCAPE_HEAVY', `源码包含 ${hexEscapes + unicodeEscapes} 个字符转义，请人工确认`)
  }
  for (const line of source.split('\n')) {
    if (line.length > 20000) {
      reject('JS_OBFUSCATED', `存在 ${line.length} 字符的超长行（压缩/混淆特征）`)
      break
    }
  }
  if (/[\u0000-\u0008\u000e-\u001f]/.test(source)) {
    reject('JS_OBFUSCATED', '源码包含原始控制字符')
  }
  if (!/activate|registerCommand/.test(source)) {
    warn('JS_NO_CONTRACT', '源码未出现 activate/registerCommand，可能不符合插件约定')
  }

  return {
    runtime: 'js',
    verdict: reasons.some((item) => item.severity === 'critical') ? 'reject' : 'allow',
    score: Math.min(100, reasons.filter((item) => item.severity === 'critical').length * 40 + reasons.filter((item) => item.severity === 'warning').length * 5),
    reasons,
    capabilities: [],
    summary: { fileName, fileBytes: Buffer.byteLength(source, 'utf8') },
  }
}

function scanWasm(bytes) {
  const result = scanWasmBytes(bytes)
  return {
    runtime: 'wasm',
    verdict: result.reasons.some((item) => item.severity === 'critical') ? 'reject' : 'allow',
    score: Math.min(100, result.reasons.filter((item) => item.severity === 'critical').length * 40 + result.reasons.filter((item) => item.severity === 'warning').length * 5),
    reasons: result.reasons,
    capabilities: [],
    summary: {
      fileBytes: bytes.length,
      imports: result.imports,
      exports: result.exports,
      memory: result.memory,
    },
  }
}

function scanAssembly(bytes) {
  return analyzeAssembly(bytes)
}

function scanEntry(runtime, entryBytes, fileName) {
  switch (runtime) {
    case 'js': return scanJavaScript(entryBytes.toString('utf8'), fileName)
    case 'wasm': return scanWasm(entryBytes)
    case 'il': return scanAssembly(entryBytes)
    default:
      return {
        runtime,
        verdict: 'reject',
        score: 100,
        reasons: [{ code: 'MANIFEST_RUNTIME_INVALID', severity: 'critical', detail: `未知运行时 ${runtime}` }],
        capabilities: [],
        summary: {},
      }
  }
}

module.exports = { scanEntry, scanJavaScript, scanWasm, scanAssembly, JS_FORBIDDEN_TOKENS, JS_SKELETON_RULES, stripJsLiteralsAndComments, MAX_JS_BYTES, MAX_WASM_BYTES }
