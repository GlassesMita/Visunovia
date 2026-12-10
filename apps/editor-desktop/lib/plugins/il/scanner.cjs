// .NET 程序集静态安全扫描器。
//
// 威胁模型（参考 Ren'Py 藏毒事件）：视觉小说工具生态里分发的"资源包/程
// 序集"是理想的恶意载体——加密容器、编译后代码、混淆符号都能让恶意逻辑
// 躲过玩家与杀软。本扫描器在插件进入运行时**之前**做全量静态审查：
//
//   1. 本机代码/壳：非 ILONLY、本机入口、非标准 PE 节名、.text 高熵 → 拒绝
//   2. 混淆与反篡改：已知混淆器特征、私有区字符/不可打印符号名、批量改名、
//      <Module>::.cctor 反篡改体、加密形态嵌入资源 → 拒绝
//   3. 危险 API：P/Invoke、反射/Emit、Process/网络/文件/注册表/加密、
//      非白名单程序集引用 → 拒绝
//   4. 解释器兼容性：泛型、异常处理表、静态 RVA 数据、不支持的指令 → 拒绝
//
// 任一 critical 即整体拒绝（verdict = 'reject'），并给出可解释的原因清单。
'use strict'

const { parseAssembly, AssemblyParseError, shannonEntropy } = require('./metadata.cjs')
const { decodeOpcode } = require('./opcodes.cjs')
const { findFacadeEntry, parseMethodSignature, SignatureError } = require('./facade.cjs')

const MAX_ASSEMBLY_BYTES = 32 * 1024 * 1024
const MAX_METHOD_BODY_BYTES = 256 * 1024
const TEXT_SECTION_ENTROPY_LIMIT = 7.0
const BODY_ENTROPY_LIMIT = 7.2

// 允许被引用的基础程序集（类型转发后的现代/经典运行时门面）
const TRUSTED_ASSEMBLY_REFS = new Set([
  'mscorlib', 'netstandard', 'System.Private.CoreLib',
  'System.Runtime', 'System.Runtime.Extensions', 'System.Runtime.Numerics',
])

// 拒绝引用的命名空间（危险能力面）
const REJECTED_NAMESPACES = new Set([
  'System.Reflection', 'System.Reflection.Emit', 'System.Runtime.InteropServices',
  'System.Runtime.Loader', 'System.Runtime.ExceptionServices', 'System.Runtime.Remoting',
  'Microsoft.CSharp', 'System.Dynamic', 'System.Management', 'Microsoft.Win32',
  'System.ServiceProcess', 'System.EnterpriseServices', 'System.Security',
  'System.Net', 'System.Net.Sockets', 'System.Net.Http', 'System.Net.NetworkInformation',
  'System.Net.Security', 'System.Net.WebSockets', 'System.Web', 'System.Web.Services',
  'System.IO.Pipes', 'System.IO.MemoryMappedFiles', 'System.IO.Ports', 'System.IO.IsolatedStorage',
  'System.Diagnostics', 'System.Threading', 'System.Threading.Tasks', 'System.Threading.Channels',
  'System.DirectoryServices', 'System.Messaging', 'System.Printing', 'System.Speech',
])

// 单独拒绝的具体类型（命名空间之外的补充，如 System.IO 文件系类型）
const REJECTED_TYPES = new Set([
  'System.IO.File', 'System.IO.Directory', 'System.IO.FileInfo', 'System.IO.DirectoryInfo',
  'System.IO.FileStream', 'System.IO.StreamReader', 'System.IO.StreamWriter',
  'System.IO.FileSystemWatcher', 'System.IO.FileVersionInfo', 'System.IO.DriveInfo',
  'System.AppDomain', 'System.Type', 'System.Activator', 'System.GC',
  'System.WeakReference', 'System.MarshalByRefObject', 'System.Threading.Overlapped',
  'System.Runtime.CompilerServices.Unsafe', 'System.Runtime.CompilerServices.RuntimeHelpers',
  'System.Runtime.CompilerServices.YieldAwaitable', 'System.Runtime.CompilerServices.ConfiguredTaskAwaitable',
  'System.Diagnostics.Stopwatch', 'System.Diagnostics.ProcessModule', 'System.Diagnostics.PerformanceCounter',
])

// 已知混淆器/加壳器特征串（对 #Strings 堆做不区分大小写匹配）
const OBFUSCATOR_SIGNATURES = [
  'confuser', 'dotfuscator', 'smartassembly', 'ninerays', 'eazfuscator', 'obfuscar',
  'babelfor', 'babel obfuscator', 'deepsea', 'goliath', 'skater', 'agile.net',
  'spices.net', 'reactor', 'crypto obfuscator', 'orchard obfuscator', 'omnicrack',
  'unpacked', 'themida', 'vmprotect', 'aspack', 'upx!',
]

function reason(code, severity, detail) {
  return { code, severity, detail: detail || '' }
}

// 符号名是否携带混淆特征：控制字符、私有区（PUA）、零宽/组合符号、
// 或非可打印字符。中日韩等正常文字不算。
function hasObfuscatedNameTraits(name) {
  if (!name) return true
  for (const ch of name) {
    const code = ch.codePointAt(0)
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return true
    if (code >= 0xe000 && code <= 0xf8ff) return true // Private Use Area（ConfuserEx 默认命名空间）
    if (code === 0x200b || code === 0x200c || code === 0x200e || code === 0x200f || code === 0xfeff) return true
    if (code >= 0x0300 && code <= 0x036f) return true
  }
  return false
}

// 批量改名启发式：a/B9 之类的短标识符占比
function looksRenamed(name) {
  return /^[a-zA-Z]{1,2}[0-9]{0,3}$/.test(name)
}

function isAccessorLike(name) {
  return name.startsWith('get_') || name.startsWith('set_') || name.startsWith('add_') || name.startsWith('remove_') || name === '.ctor' || name === '.cctor'
}

function analyzeAssembly(buffer, options = {}) {
  const reasons = []
  const capabilities = new Set()
  const add = (...args) => reasons.push(reason(...args))
  const reject = (code, detail) => { add(code, 'critical', detail) }

  if (buffer.length > (options.maxFileBytes || MAX_ASSEMBLY_BYTES)) {
    reject('ASSEMBLY_TOO_LARGE', `程序集 ${buffer.length} 字节，超过上限 ${options.maxFileBytes || MAX_ASSEMBLY_BYTES} 字节`)
    return finish(buffer, null, reasons, capabilities)
  }

  let assembly
  try {
    assembly = parseAssembly(buffer)
  } catch (error) {
    reject(error instanceof AssemblyParseError ? error.code : 'EASSEMBLY', `无法解析 .NET 程序集: ${error.message}`)
    return finish(buffer, null, reasons, capabilities)
  }

  // ---------- 1. PE / 本机代码 ----------
  if (!assembly.pe.ilOnly) reject('IL_NATIVE_CODE', '程序集缺少 ILONLY 标志（混合本机代码）')
  if (assembly.pe.nativeEntryPoint) reject('IL_NATIVE_ENTRYPOINT', '使用本机入口点（NATIVE_ENTRYPOINT）')
  for (const section of assembly.pe.sections) {
    if (section.nonStandardName) {
      capabilities.add('native')
      reject('PE_SUSPICIOUS_SECTION', `非标准 PE 节 "${section.name}"（加壳/保护器特征）`)
    }
    if (section.name === '.text' && section.entropy > TEXT_SECTION_ENTROPY_LIMIT) {
      capabilities.add('native')
      reject('PE_PACKED_SECTION', `.text 节熵值 ${section.entropy.toFixed(2)} 超过 ${TEXT_SECTION_ENTROPY_LIMIT}（疑似加壳）`)
    }
  }

  // ---------- 2. 混淆与反篡改 ----------
  const stringHeapText = assembly.stringHeap.toString('latin1').toLowerCase()
  for (const signature of OBFUSCATOR_SIGNATURES) {
    if (stringHeapText.includes(signature)) {
      reject('IL_OBFUSCATOR_IDENTIFIED', `元数据中发现混淆器特征 "${signature}"`)
      break
    }
  }

  const typeDefNames = assembly.typeDefRows.map((row) => ({ namespace: row.namespace, name: row.name }))
  const methodNames = assembly.methodDefRows.map((row) => row.name)
  const fieldNames = assembly.fieldRows.map((row) => row.name)

  let obfuscatedNameCount = 0
  for (const entry of [...typeDefNames, ...methodNames.map((name) => ({ namespace: '', name })), ...fieldNames.map((name) => ({ namespace: '', name }))]) {
    if (hasObfuscatedNameTraits(entry.name)) obfuscatedNameCount++
  }
  const totalSymbols = typeDefNames.length + methodNames.length + fieldNames.length
  if (totalSymbols > 0 && obfuscatedNameCount / totalSymbols > 0.1) {
    reject('IL_OBFUSCATED_NAMES', `${obfuscatedNameCount}/${totalSymbols} 个符号名包含私有区/不可打印字符（符号名混淆）`)
  }

  const ordinaryMethods = methodNames.filter((name) => !isAccessorLike(name))
  if (ordinaryMethods.length >= 20) {
    const renamedRatio = ordinaryMethods.filter(looksRenamed).length / ordinaryMethods.length
    if (renamedRatio > 0.5) {
      reject('IL_RENAMED_SYMBOLS', `普通方法名中 ${(renamedRatio * 100).toFixed(0)}% 为无意义短标识符（批量改名混淆）`)
    }
  }

  const moduleType = typeDefNames.find((entry) => entry.name === '<Module>')
  if (moduleType) {
    const typeDefIndex = typeDefNames.indexOf(moduleType)
    const typeDefRow = assembly.typeDefRows[typeDefIndex]
    for (let i = 0; i < typeDefRow.methodCount; i++) {
      const methodRow = assembly.methodDefRows[typeDefRow.methodStart - 1 + i]
      if (!methodRow || methodRow.name !== '.cctor') continue
      try {
        const body = assembly.readMethodBody(methodRow.rva)
        if (body && (body.code.length > 512 || shannonEntropy(body.code) > 6.5)) {
          reject('IL_ANTI_TAMPER_CCTOR', `<Module>::.cctor 方法体 ${body.code.length} 字节（运行时保护器/反篡改特征）`)
        }
      } catch { /* 方法体解析失败在兼容性阶段单独报告 */ }
    }
  }

  for (const resource of assembly.manifestResourceRows) {
    if (hasObfuscatedNameTraits(resource.name)) {
      reject('IL_ENCRYPTED_RESOURCE', `嵌入资源名不可打印/为私有区字符（加密载荷特征）: ${JSON.stringify(resource.name.slice(0, 16))}`)
    } else if (/^costura\./i.test(resource.name)) {
      reject('IL_EMBEDDED_ASSEMBLY', `发现 Costura 打包的嵌入程序集资源: ${resource.name}`)
    } else if (/\.(dll|exe)$/i.test(resource.name)) {
      add('IL_EMBEDDED_BINARY', 'warning', `嵌入资源疑似二进制程序集: ${resource.name}`)
    }
  }

  // ---------- 3. 危险 API ----------
  for (const implMap of assembly.implMapRows) {
    capabilities.add('native')
    reject('IL_PINVOKE', `P/Invoke 导入 ${implMap.importScope}!${implMap.importName}（本机调用）`)
  }

  for (const typeRef of assembly.typeRefRows) {
    const key = typeRef.namespace ? `${typeRef.namespace}.${typeRef.name}` : typeRef.name
    if (REJECTED_NAMESPACES.has(typeRef.namespace)) {
      capabilities.add(capabilityForNamespace(typeRef.namespace))
      reject('IL_DANGEROUS_API', `引用危险 API: ${key}`)
    } else if (REJECTED_TYPES.has(key)) {
      capabilities.add(capabilityForNamespace(typeRef.namespace))
      reject('IL_DANGEROUS_API', `引用危险 API: ${key}`)
    }
  }

  for (const assemblyRef of assembly.assemblyRefRows) {
    if (!TRUSTED_ASSEMBLY_REFS.has(assemblyRef.name)) {
      reject('IL_UNTRUSTED_ASSEMBLY_REF', `引用了白名单之外的程序集: ${assemblyRef.name}`)
    }
  }

  // ---------- 4. 解释器兼容性（同时是常见混淆器基础设施） ----------
  if (assembly.tableRows(0x2a).length > 0) reject('IL_GENERICS', '包含泛型参数定义（解释器不支持，也是混淆器常见基础设施）')
  if (assembly.tableRows(0x2b).length > 0) reject('IL_GENERIC_CALLS', '包含泛型方法调用（MethodSpec）')
  if (assembly.fieldRvaRows.length > 0) reject('IL_FIELD_RVA', '包含静态字段 RVA 初始化数据（FieldRVA）')

  for (let i = 0; i < assembly.methodDefRows.length; i++) {
    const methodRow = assembly.methodDefRows[i]
    const codeType = assembly.methodCodeType(methodRow)
    if (codeType !== 'il') {
      const isAbstract = (methodRow.flags & 0x0400) !== 0
      if (methodRow.rva === 0 && isAbstract) continue // 抽象方法无体
      reject('IL_NATIVE_METHOD', `方法 (${methodRow.name}) 不是 IL 实现（${codeType}，本机/运行时实现）`)
      continue
    }
    if (methodRow.rva === 0) continue // abstract
    let body
    try {
      body = assembly.readMethodBody(methodRow.rva)
    } catch (error) {
      reject('IL_BAD_METHOD_BODY', `方法 #${i + 1} (${methodRow.name}) 主体无法解析: ${error.message}`)
      continue
    }
    if (!body) continue
    if (body.hasMoreSects) {
      reject('IL_EXCEPTION_HANDLING', `方法 (${methodRow.name}) 包含异常处理表（try/catch/finally）`)
    }
    if (body.code.length > MAX_METHOD_BODY_BYTES) {
      reject('IL_METHOD_TOO_LARGE', `方法 (${methodRow.name}) 主体 ${body.code.length} 字节超限`)
    }
    if (shannonEntropy(body.code) > BODY_ENTROPY_LIMIT) {
      reject('IL_ENCRYPTED_METHOD_BODY', `方法 (${methodRow.name}) 主体熵值 ${shannonEntropy(body.code).toFixed(2)}（指令流加密特征）`)
    }
    scanBodyOpcodes(assembly, body.code, methodRow.name, reject, capabilities)
  }

  return finish(buffer, assembly, reasons, capabilities)
}

function scanBodyOpcodes(assembly, code, methodName, reject, capabilities) {
  let offset = 0
  while (offset < code.length) {
    const decoded = decodeOpcode(code, offset)
    if (!decoded) {
      const first = code[offset]
      const second = first === 0xfe ? code[offset + 1] : undefined
      const tokenText = second === undefined ? `0x${first.toString(16)}` : `0xfe 0x${second.toString(16)}`
      reject('IL_UNSUPPORTED_OPCODE', `方法 (${methodName}) 使用白名单之外的指令 ${tokenText}`)
      return
    }
    const instructionStart = offset
    offset += decoded.size + decoded.operand
    if (decoded.operand === 4 && OPERAND_TOKEN_OPS.has(decoded.name)) {
      const token = code.readUInt32LE(instructionStart + decoded.size)
      if (!isOperandTokenAllowed(assembly, decoded.name, token)) {
        reject('IL_UNSUPPORTED_TOKEN', `方法 (${methodName}) 的 ${decoded.name} 引用白名单之外的元数据对象（token 0x${token.toString(16)}）`)
        return
      }
    }
    if (decoded.name === 'call' || decoded.name === 'callvirt' || decoded.name === 'newobj') {
      const token = code.readUInt32LE(instructionStart + decoded.size)
      if (!isCallAllowed(assembly, token, decoded.name)) {
        reject('IL_UNSUPPORTED_CALL', `方法 (${methodName}) 调用白名单之外的目标（token 0x${token.toString(16)}）`)
        return
      }
    }
  }
}

// 需要校验 token 表归属的操作码（调用类单独处理）
const OPERAND_TOKEN_OPS = new Set(['ldfld', 'stfld', 'ldsfld', 'stsfld', 'ldstr', 'box', 'unbox.any'])

function isOperandTokenAllowed(assembly, opcodeName, token) {
  const table = (token >> 24) & 0xff
  const rowIndex = token & 0x00ffffff
  if (opcodeName === 'ldstr') return table === 0x70 // #US 堆
  if (opcodeName === 'ldfld' || opcodeName === 'stfld' || opcodeName === 'ldsfld' || opcodeName === 'stsfld') {
    // 门面宿主对象没有可访问字段，字段必须来自本程序集（Field 表）
    if (table !== 0x04) return false
    return rowIndex >= 1 && rowIndex <= assembly.fieldRows.length
  }
  if (opcodeName === 'box' || opcodeName === 'unbox.any') {
    // 只允许装箱/拆箱到本程序集类型或外部引用类型（门面在调用点校验）
    return table === 0x01 || table === 0x02
  }
  return true
}

// 调用目标必须落在：本程序集方法（MethodDef）或 BCL 门面（MemberRef→门面）
function isCallAllowed(assembly, token, opcodeName) {
  const table = (token >> 24) & 0xff
  const rowIndex = token & 0x00ffffff
  if (table === 0x06) {
    if (opcodeName === 'newobj') return false // 内部类没有对象模型，实例化在安装时拒绝
    return rowIndex >= 1 && rowIndex <= assembly.methodDefRows.length
  }
  if (table === 0x0a) {
    const memberRef = assembly.memberRefRows[rowIndex - 1]
    if (!memberRef) return false
    const parent = assembly.resolveMemberRefParent(memberRef.parent)
    if (!parent || parent.kind !== 'ref') return false
    const entry = findFacadeEntry(parent.namespace, parent.name)
    if (!entry) return false
    if (opcodeName === 'newobj' && !entry.ctor) return false
    if (opcodeName === 'callvirt' && !entry.instance) return false
    return true
  }
  if (table === 0x2b) return false // MethodSpec（泛型调用）已在表级拒绝，这里兜底
  return false
}

function capabilityForNamespace(namespace) {
  if (namespace.startsWith('System.Net') || namespace.startsWith('System.Web')) return 'network'
  if (namespace.startsWith('System.IO') || namespace.startsWith('Microsoft.Win32')) return 'filesystem'
  if (namespace === 'System.Diagnostics') return 'process'
  if (namespace === 'System.Security' || namespace === 'System.Management') return 'host-introspection'
  if (namespace.startsWith('System.Reflection')) return 'reflection'
  if (namespace.startsWith('System.Runtime.InteropServices')) return 'native'
  if (namespace.startsWith('System.Threading')) return 'threads'
  return 'restricted-api'
}

function finish(buffer, assembly, reasons, capabilities) {
  const critical = reasons.filter((item) => item.severity === 'critical')
  const warnings = reasons.filter((item) => item.severity === 'warning')
  const score = Math.min(100, critical.length * 40 + warnings.length * 5)
  return {
    runtime: 'il',
    verdict: critical.length > 0 ? 'reject' : 'allow',
    score,
    reasons,
    capabilities: [...capabilities].sort(),
    summary: assembly
      ? {
          ...assembly.summary(),
          fileBytes: buffer.length,
          codeType: 'il-subset',
        }
      : { fileBytes: buffer.length },
  }
}

module.exports = { analyzeAssembly, MAX_ASSEMBLY_BYTES, OBFUSCATOR_SIGNATURES }
