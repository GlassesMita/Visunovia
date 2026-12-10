// 受限 IL 解释器 —— Visunovia 插件系统的 IL 执行引擎。
//
// 设计立场：IL 程序集永远不接触真实 CLR。本解释器只执行 scanner.cjs
// 放行的指令子集，调用只落在本程序集内部或 facade.cjs 的 BCL 白名单上。
// 解释器本身没有任何环境权限（无 fs/net/process/反射），配合指令预算与
// 调用深度上限，恶意或失控代码最多消耗自己的配额。
'use strict'

const { parseMethodSignature, findFacadeEntry, HOST_OBJECT_KIND_RANDOM, unsupportedSignatureKind, SignatureError, BlobReader, skipType, signatureKindName } = require('./facade.cjs')

const DEFAULT_INSTRUCTION_BUDGET = 2_000_000
const MAX_CALL_DEPTH = 32
const DEADLINE_CHECK_INTERVAL = 4096
// PLG-1：白名单 facade 单次返回值的上限与分配计费
const MAX_FACADE_VALUE_CHARS = 4 * 1024 * 1024
const MAX_STACK_DEPTH = 1024

class IlExecutionError extends Error {
  constructor(message, code = 'EILRUN') {
    super(message)
    this.name = 'IlExecutionError'
    this.code = code
  }
}

class IlBudgetExceeded extends IlExecutionError {
  constructor(message) {
    super(message, 'EILBUDGET')
    this.name = 'IlBudgetExceeded'
  }
}

class PluginThrown extends Error {
  constructor(value) {
    super(`插件抛出异常: ${typeof value === 'object' && value !== null ? 'object' : String(value)}`)
    this.value = value
  }
}

function defaultZero(kind) {
  switch (kind) {
    case 'int32': return 0
    case 'int64': return 0n
    case 'float64': return 0
    case 'bool': return false
    case 'char': return '\0'
    case 'string': case 'object': case 'valuetype': return null
    default: throw new IlExecutionError(`不支持的局部变量类型: ${kind}`, 'EILLOCALS')
  }
}

class IlInterpreter {
  constructor(assembly, { budget = DEFAULT_INSTRUCTION_BUDGET, log = () => {} } = {}) {
    this.assembly = assembly
    this.budget = budget
    this.log = log
    this.staticFields = new Map() // field token -> value
    this.deadline = 0
    this.instructionsLeft = budget
  }

  // 按方法全名（'Namespace.Type::Method' 或 'Method' 唯一匹配）调用静态方法
  invoke(methodKey, args, { deadline = 0 } = {}) {
    this.deadline = deadline
    this.instructionsLeft = this.budget
    const methodRow = this._resolveEntryMethod(methodKey)
    const { paramCount } = this._methodSignature(methodRow)
    const callArgs = (args || []).slice(0, paramCount)
    while (callArgs.length < paramCount) callArgs.push(this._zeroForParam(methodRow, callArgs.length))
    const result = this._callMethodDef(methodRow, callArgs, 0)
    return { value: result, logged: undefined }
  }

  _resolveEntryMethod(methodKey) {
    const rows = this.assembly.methodDefRows
    const normalize = (value) => String(value || '').trim()
    const wanted = normalize(methodKey)
    if (wanted.includes('::')) {
      const [typeName, methodName] = wanted.split('::')
      const typeRow = this.assembly.typeDefRows.find((row) => (row.namespace ? `${row.namespace}.${row.name}` : row.name) === typeName.trim())
      if (!typeRow) throw new IlExecutionError(`找不到入口类型: ${typeName}`)
      for (let i = 0; i < typeRow.methodCount; i++) {
        const row = rows[typeRow.methodStart - 1 + i]
        if (row && row.name === methodName.trim()) return row
      }
      throw new IlExecutionError(`类型 ${typeName} 上找不到方法 ${methodName}`)
    }
    if (this.assembly.pe.entryPointToken) {
      const table = (this.assembly.pe.entryPointToken >> 24) & 0xff
      const index = this.assembly.pe.entryPointToken & 0x00ffffff
      if (table === 0x06 && index >= 1 && index <= rows.length) return rows[index - 1]
    }
    const mainMethods = []
    for (let t = 0; t < this.assembly.typeDefRows.length; t++) {
      const typeRow = this.assembly.typeDefRows[t]
      for (let i = 0; i < typeRow.methodCount; i++) {
        const row = rows[typeRow.methodStart - 1 + i]
        if (row && row.name === (wanted || 'Main')) mainMethods.push(row)
      }
    }
    if (mainMethods.length === 1) return mainMethods[0]
    throw new IlExecutionError(mainMethods.length === 0 ? '找不到入口方法（默认查找静态 Main）' : '入口方法不唯一，请在插件清单中指定')
  }

  _methodSignature(methodRow) {
    const blob = this.assembly.getBlob(methodRow.signature)
    try {
      return parseMethodSignature(blob)
    } catch (error) {
      throw new IlExecutionError(`方法签名解析失败 (${methodRow.name}): ${error.message}`)
    }
  }

  _zeroForParam(methodRow, index) {
    const signature = this._methodSignature(methodRow)
    return defaultZero(signature.paramKinds[index] || 'object')
  }

  _checkDeadline(instructionIndex) {
    if ((instructionIndex & (DEADLINE_CHECK_INTERVAL - 1)) === 0 && this.deadline > 0 && Date.now() > this.deadline) {
      throw new IlBudgetExceeded('插件执行超时（超过调度截止时间）')
    }
    if (this.instructionsLeft <= 0) throw new IlBudgetExceeded('插件超出指令预算（疑似无限循环）')
  }

  // PLG-1：指令预算必须约束内存——白名单调用的分配按字节计费
  // （每 1KB 折算 1 条指令），防止「205 条指令换 1MB 字符串」的绕过
  _chargeAllocation(bytes) {
    if (bytes <= 0) return
    this.instructionsLeft -= Math.max(1, Math.ceil(bytes / 1024))
    if (this.instructionsLeft <= 0) throw new IlBudgetExceeded('插件超出预算（含内存分配计费）')
  }

  // 白名单调用返回值：单值尺寸上限 + 分配计费
  _facadeResult(value) {
    if (typeof value === 'string') {
      if (value.length > MAX_FACADE_VALUE_CHARS) {
        throw new IlBudgetExceeded(`白名单调用产生的字符串超过 ${MAX_FACADE_VALUE_CHARS} 字符上限`)
      }
      this._chargeAllocation(value.length * 2)
    } else if (Array.isArray(value)) {
      if (value.length > MAX_FACADE_VALUE_CHARS) {
        throw new IlBudgetExceeded(`白名单调用产生的数组超过 ${MAX_FACADE_VALUE_CHARS} 元素上限`)
      }
      this._chargeAllocation(value.length * 8)
    }
    return value === undefined ? NO_RESULT : value
  }

  // ---------- 帧执行 ----------

  _callMethodDef(methodRow, args, depth) {
    if (depth > MAX_CALL_DEPTH) throw new IlBudgetExceeded('超出调用深度上限')
    if (methodRow.rva === 0) throw new IlExecutionError(`方法 ${methodRow.name} 没有可执行的 IL 体`)
    const body = this.assembly.readMethodBody(methodRow.rva)
    if (!body) throw new IlExecutionError(`方法 ${methodRow.name} 的方法体无法定位`)
    const signature = this._methodSignature(methodRow)
    if (signature.hasThis) throw new IlExecutionError(`本版本不支持实例方法 ${methodRow.name}（仅静态入口）`)
    const locals = this._parseLocals(body.localToken)
    const frame = { args: args.slice(0, signature.paramCount), stack: [], code: body.code, ip: 0, locals }
    this._runFrame(frame, depth)
    return frame.stack.length > 0 ? frame.stack[frame.stack.length - 1] : undefined
  }

  _parseLocals(localToken) {
    if (!localToken) return []
    const table = (localToken >> 24) & 0xff
    const index = localToken & 0x00ffffff
    if (table !== 0x11) throw new IlExecutionError('非法的局部变量签名 token')
    const standAloneRow = this.assembly.tableRows(0x11)[index - 1]
    if (!standAloneRow) throw new IlExecutionError('局部变量签名缺失')
    const blob = this.assembly.getBlob(standAloneRow.values[0])
    let signature
    try {
      signature = parseLocalsSignature(blob)
    } catch (error) {
      throw new IlExecutionError(`局部变量签名解析失败: ${error.message}`)
    }
    for (const kind of signature.kinds) {
      if (unsupportedSignatureKind(kind)) throw new IlExecutionError(`不支持的局部变量类型: ${kind}`)
    }
    return signature.kinds.map(defaultZero)
  }

  _runFrame(frame, depth) {
    const { code } = frame
    let instructionIndex = 0
    while (frame.ip < code.length) {
      instructionIndex++
      this.instructionsLeft--
      this._checkDeadline(instructionIndex)
      if (frame.stack.length > MAX_STACK_DEPTH) throw new IlExecutionError('求值栈深度超过上限')
      const first = code[frame.ip]
      let opcode
      let operandOffset = frame.ip + 1
      if (first === 0xfe) {
        const second = code[frame.ip + 1]
        opcode = FE_NAMES[second]
        if (!opcode) throw new IlExecutionError(`解释器遇到未放行指令: 0xfe 0x${second?.toString(16)}`)
        operandOffset = frame.ip + 2
      } else {
        opcode = OP_NAMES[first]
        if (!opcode) throw new IlExecutionError(`解释器遇到未放行指令: 0x${first.toString(16)}`)
      }
      frame.ip = this._execute(frame, opcode, operandOffset, depth)
    }
  }

  _execute(frame, opcode, operandOffset, depth) {
    const code = frame.code
    const stack = frame.stack
    const readU32 = (offset) => code.readUInt32LE(offset)
    const readI32 = (offset) => code.readInt32LE(offset)
    const pop = () => {
      if (stack.length === 0) throw new IlExecutionError('栈下溢（指令流不一致）')
      return stack.pop()
    }
    const push = (value) => stack.push(value)
    const branchBase = (offset, size) => offset + size + (size === 1 ? code.readInt8(offset) : code.readInt32LE(offset))

    switch (opcode) {
      // ---- 常量 ----
      case 'nop': return operandOffset
      case 'ldc.i4.m1': push(-1); return operandOffset
      case 'ldc.i4.0': push(0); return operandOffset
      case 'ldc.i4.1': push(1); return operandOffset
      case 'ldc.i4.2': push(2); return operandOffset
      case 'ldc.i4.3': push(3); return operandOffset
      case 'ldc.i4.4': push(4); return operandOffset
      case 'ldc.i4.5': push(5); return operandOffset
      case 'ldc.i4.6': push(6); return operandOffset
      case 'ldc.i4.7': push(7); return operandOffset
      case 'ldc.i4.8': push(8); return operandOffset
      case 'ldc.i4.s': push(code.readInt8(operandOffset)); return operandOffset + 1
      case 'ldc.i4': push(readI32(operandOffset)); return operandOffset + 4
      case 'ldc.i8': push(code.readBigInt64LE(operandOffset)); return operandOffset + 8
      case 'ldc.r4': push(code.readFloatLE(operandOffset)); return operandOffset + 4
      case 'ldc.r8': push(code.readDoubleLE(operandOffset)); return operandOffset + 8
      case 'ldnull': push(null); return operandOffset
      case 'dup': push(stack[stack.length - 1]); return operandOffset
      case 'pop': pop(); return operandOffset

      // ---- 参数 / 局部变量 ----
      case 'ldarg.0': case 'ldarg.1': case 'ldarg.2': case 'ldarg.3':
        push(frame.args[opcode.slice(-1) | 0]); return operandOffset
      case 'ldarg.s': push(frame.args[code[operandOffset]]); return operandOffset + 1
      case 'ldarg': push(frame.args[code.readUInt16LE(operandOffset)]); return operandOffset + 2
      case 'starg.s': frame.args[code[operandOffset]] = pop(); return operandOffset + 1
      case 'starg': frame.args[code.readUInt16LE(operandOffset)] = pop(); return operandOffset + 2
      case 'ldloc.0': case 'ldloc.1': case 'ldloc.2': case 'ldloc.3':
        push(frame.locals[opcode.slice(-1) | 0]); return operandOffset
      case 'ldloc.s': push(frame.locals[code[operandOffset]]); return operandOffset + 1
      case 'ldloc': push(frame.locals[code.readUInt16LE(operandOffset)]); return operandOffset + 2
      case 'stloc.s': frame.locals[code[operandOffset]] = pop(); return operandOffset + 1
      case 'stloc': frame.locals[code.readUInt16LE(operandOffset)] = pop(); return operandOffset + 2

      // ---- 算术 ----
      case 'add': case 'sub': case 'mul': case 'div': case 'rem': {
        const b = pop(); const a = pop()
        push(arith(opcode, a, b))
        return operandOffset
      }
      case 'div.un': case 'rem.un': {
        const b = pop(); const a = pop()
        push(arithUnsigned(opcode, a, b))
        return operandOffset
      }
      case 'and': case 'or': case 'xor': {
        const b = pop(); const a = pop()
        if (typeof a === 'bigint' || typeof b === 'bigint') {
          const bb = typeof b === 'bigint' ? b : BigInt(b | 0)
          const aa = typeof a === 'bigint' ? a : BigInt(a | 0)
          push(opcode === 'and' ? aa & bb : opcode === 'or' ? aa | bb : aa ^ bb)
        } else {
          push(opcode === 'and' ? (a | 0) & (b | 0) : opcode === 'or' ? (a | 0) | (b | 0) : (a | 0) ^ (b | 0))
        }
        return operandOffset
      }
      case 'shl': case 'shr': case 'shr.un': {
        const b = pop(); const a = pop()
        if (typeof a === 'bigint') {
          const shift = Number(b) & 63n
          push(opcode === 'shl' ? a << shift : opcode === 'shr' ? a >> shift : a >> shift)
        } else {
          const shift = (b | 0) & 31
          if (opcode === 'shl') push((a | 0) << shift)
          else if (opcode === 'shr') push((a | 0) >> shift)
          else push((a | 0) >>> shift)
        }
        return operandOffset
      }
      case 'neg': {
        const a = pop()
        push(typeof a === 'bigint' ? -a : -(a | 0))
        return operandOffset
      }
      case 'not': {
        const a = pop()
        push(typeof a === 'bigint' ? ~a : ~(a | 0))
        return operandOffset
      }
      case 'add.ovf': case 'add.ovf.un': case 'sub.ovf': case 'sub.ovf.un':
      case 'mul.ovf': case 'mul.ovf.un': {
        const b = pop(); const a = pop()
        const result = arith(opcode.replace('.ovf', '').replace('.un', ''), a, b)
        if (typeof result === 'number' && Number.isInteger(result) && (result > 2147483647 || result < -2147483648)) {
          throw new PluginThrown('OverflowException')
        }
        push(result)
        return operandOffset
      }

      // ---- 比较/分支 ----
      case 'ceq': case 'cgt': case 'clt': case 'cgt.un': case 'clt.un': {
        const b = pop(); const a = pop()
        push(compare(opcode, a, b) ? 1 : 0)
        return operandOffset
      }
      case 'br': return branchBase(operandOffset, 4)
      case 'brfalse': case 'brtrue': {
        const value = pop()
        const taken = opcode === 'brtrue' ? truthy(value) : !truthy(value)
        return taken ? branchBase(operandOffset, 4) : operandOffset + 4
      }
      case 'beq': case 'bge': case 'bgt': case 'ble': case 'blt':
      case 'bne.un': case 'bge.un': case 'bgt.un': case 'ble.un': case 'blt.un': {
        const b = pop(); const a = pop()
        const taken = branchCompare(opcode, a, b)
        return taken ? branchBase(operandOffset, 4) : operandOffset + 4
      }
      case 'brfalse.s': case 'brtrue.s': {
        const value = pop()
        const taken = opcode === 'brtrue.s' ? truthy(value) : !truthy(value)
        return taken ? branchBase(operandOffset, 1) : operandOffset + 1
      }
      case 'beq.s': case 'bge.s': case 'bgt.s': case 'ble.s': case 'blt.s':
      case 'bne.un.s': case 'bge.un.s': case 'bgt.un.s': case 'ble.un.s': case 'blt.un.s': {
        const b = pop(); const a = pop()
        const taken = branchCompare(opcode, a, b)
        return taken ? branchBase(operandOffset, 1) : operandOffset + 1
      }
      case 'br.s': return branchBase(operandOffset, 1)

      // ---- 转换 ----
      case 'conv.i1': { const v = pop(); push(((v | 0) << 24) >> 24); return operandOffset }
      case 'conv.i2': { const v = pop(); push(((v | 0) << 16) >> 16); return operandOffset }
      case 'conv.i4': { const v = pop(); push(v | 0); return operandOffset }
      case 'conv.i8': { const v = pop(); push(typeof v === 'bigint' ? v : BigInt(Math.trunc(Number(v)))); return operandOffset }
      case 'conv.i': { const v = pop(); push(typeof v === 'bigint' ? v : BigInt(v | 0)); return operandOffset }
      case 'conv.u': { const v = pop(); push(typeof v === 'bigint' ? v : BigInt(v >>> 0)); return operandOffset }
      case 'conv.u1': { const v = pop(); push((v | 0) & 0xff); return operandOffset }
      case 'conv.u2': { const v = pop(); push((v | 0) & 0xffff); return operandOffset }
      case 'conv.u4': { const v = pop(); push(v >>> 0); return operandOffset }
      case 'conv.u8': { const v = pop(); push(typeof v === 'bigint' ? v : BigInt(v >>> 0)); return operandOffset }
      case 'conv.r4': case 'conv.r8': { const v = pop(); push(Number(v)); return operandOffset }

      // ---- 字符串 / 字段 / 对象 ----
      case 'ldstr': {
        const token = readU32(operandOffset)
        if (((token >> 24) & 0xff) !== 0x70) throw new IlExecutionError('ldstr token 非法')
        push(this.assembly.getUserString(token & 0x00ffffff))
        return operandOffset + 4
      }
      case 'ldsfld': {
        const token = readU32(operandOffset)
        if (!this.staticFields.has(token)) this.staticFields.set(token, null)
        push(this.staticFields.get(token))
        return operandOffset + 4
      }
      case 'stsfld': {
        const token = readU32(operandOffset)
        this.staticFields.set(token, pop())
        return operandOffset + 4
      }
      case 'ldfld': case 'ldflda': {
        const receiver = pop()
        if (receiver && receiver.__host === HOST_OBJECT_KIND_RANDOM && receiver.__fields) {
          push(receiver.__fields[readU32(operandOffset)] ?? null)
        } else {
          throw new IlExecutionError('本版本不支持在普通对象上读取字段')
        }
        return operandOffset + 4
      }
      case 'stfld': {
        const value = pop(); const receiver = pop()
        if (receiver && receiver.__host === HOST_OBJECT_KIND_RANDOM && receiver.__fields) {
          receiver.__fields[readU32(operandOffset)] = value
          return operandOffset + 4
        }
        throw new IlExecutionError('本版本不支持在普通对象上写入字段')
      }
      case 'box': case 'unbox.any': return operandOffset + 4 // 动态值即已装箱，原样透传
      case 'throw': throw new PluginThrown(pop())

      // ---- 调用 ----
      case 'call': case 'callvirt': case 'newobj': {
        const token = readU32(operandOffset)
        const result = this._callToken(token, opcode, stack, depth)
        if (result !== NO_RESULT) push(result)
        return operandOffset + 4
      }
      case 'ret': return code.length // 退出当前帧
      default:
        throw new IlExecutionError(`解释器不支持指令 ${opcode}`)
    }
  }

  _callToken(token, opcode, stack, depth) {
    const table = (token >> 24) & 0xff
    const rowIndex = token & 0x00ffffff
    if (table === 0x06) {
      const methodRow = this.assembly.methodDefRows[rowIndex - 1]
      if (!methodRow) throw new IlExecutionError('内部调用 token 非法')
      const signature = this._methodSignature(methodRow)
      const args = stack.splice(stack.length - signature.paramCount, signature.paramCount)
      const result = this._callMethodDef(methodRow, args, depth + 1)
      return result === undefined ? NO_RESULT : result
    }
    if (table === 0x0a) {
      const memberRef = this.assembly.memberRefRows[rowIndex - 1]
      if (!memberRef) throw new IlExecutionError('外部调用 token 非法')
      const parent = this.assembly.resolveMemberRefParent(memberRef.parent)
      if (!parent || parent.kind !== 'ref') throw new IlExecutionError(`调用目标不在白名单内（parent=${parent && parent.kind}）`)
      const entry = findFacadeEntry(parent.namespace, parent.name)
      if (!entry) throw new IlExecutionError(`调用目标不在 BCL 白名单内: ${(parent.namespace ? parent.namespace + '.' : '') + parent.name}`)
      const methodName = memberRef.name
      let signature
      try {
        signature = parseMethodSignature(this.assembly.getBlob(memberRef.signature))
      } catch (error) {
        throw new IlExecutionError(`成员签名解析失败 (${methodName}): ${error.message}`)
      }
      return this._callFacade(entry, methodName, opcode, signature, stack)
    }
    throw new IlExecutionError(`调用 token 指向不受支持的表 0x${table.toString(16)}`)
  }

  _callFacade(entry, methodName, opcode, signature, stack) {
    const ctx = { log: this.log }
    if (opcode === 'newobj') {
      if (typeof entry.ctor !== 'function') throw new IlExecutionError(`类型没有可用的构造器白名单项: ${methodName}`)
      const args = stack.splice(stack.length - signature.paramCount, signature.paramCount)
      const instance = entry.ctor(args, ctx)
      if (instance && instance.__host === HOST_OBJECT_KIND_RANDOM && !instance.__fields) instance.__fields = {}
      return instance
    }
    if (opcode === 'callvirt') {
      if (typeof entry.instance?.[methodName] !== 'function') {
        throw new IlExecutionError(`白名单类型上不存在实例方法: ${methodName}`)
      }
      const argCount = signature.paramCount + 1 // receiver
      const values = stack.splice(stack.length - argCount, argCount)
      const receiver = values[0]
      const args = values.slice(1)
      if (receiver && receiver.__host) {
        if (entry.instanceKind !== receiver.__host) throw new IlExecutionError(`宿主对象类型不匹配: ${receiver.__host}`)
      } else if (entry.instanceOn === 'string' && typeof receiver !== 'string') {
        throw new IlExecutionError(`实例方法 ${methodName} 需要 string 接收者`)
      }
      return this._facadeResult(entry.instance[methodName](receiver, args, ctx))
    }
    // 静态调用
    const target = entry.static?.[methodName] ?? (entry.fields && Object.prototype.hasOwnProperty.call(entry.fields, methodName) ? entry.fields[methodName] : undefined)
    if (typeof target === 'function') {
      const args = stack.splice(stack.length - signature.paramCount, signature.paramCount)
      return this._facadeResult(target(args, ctx))
    }
    if (entry.fields && Object.prototype.hasOwnProperty.call(entry.fields, methodName)) return entry.fields[methodName]
    throw new IlExecutionError(`白名单类型上不存在静态成员: ${methodName}`)
  }
}

const FE_NAMES = {
  0x01: 'ceq', 0x02: 'cgt', 0x03: 'cgt.un', 0x04: 'clt', 0x05: 'clt.un',
  0x09: 'ldarg', 0x0a: 'starg', 0x0c: 'ldloc', 0x0d: 'stloc',
}

const OP_NAMES = buildOpcodeNames()

function buildOpcodeNames() {
  const { OPCODES } = require('./opcodes.cjs')
  const names = new Array(256).fill(null)
  for (const [byte, name] of OPCODES) names[byte] = name
  return names
}

const NO_RESULT = Symbol('no-result')

function readSigned(code, offset) {
  return code.readInt32LE(offset)
}

function truthy(value) {
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return value.length > 0
  if (typeof value === 'bigint') return value !== 0n
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value)
  return true
}

function looseEquals(a, b) {
  return a === b
}
void looseEquals

// ECMA-335 分支条件与 ceq/cgt/clt 的精确关系（Partition III 表）
function branchCompare(branchName, a, b) {
  switch (branchName) {
    case 'beq': case 'beq.s': return compare('ceq', a, b)
    case 'bne.un': case 'bne.un.s': return !compare('ceq', a, b)
    case 'bgt': case 'bgt.s': return compare('cgt', a, b)
    case 'bge': case 'bge.s': return !compare('clt', a, b)
    case 'blt': case 'blt.s': return compare('clt', a, b)
    case 'ble': case 'ble.s': return !compare('cgt', a, b)
    case 'bgt.un': case 'bgt.un.s': return compare('cgt.un', a, b)
    case 'bge.un': case 'bge.un.s': return !compare('clt.un', a, b)
    case 'blt.un': case 'blt.un.s': return compare('clt.un', a, b)
    case 'ble.un': case 'ble.un.s': return !compare('cgt.un', a, b)
    default: throw new IlExecutionError(`未知分支条件 ${branchName}`)
  }
}

function compare(op, a, b) {
  if (op === 'ceq') return a === b
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    const bb = typeof b === 'bigint' ? b : BigInt(Math.trunc(Number(b)))
    const aa = typeof a === 'bigint' ? a : BigInt(Math.trunc(Number(a)))
    if (op === 'cgt') return aa > bb
    if (op === 'clt') return aa < bb
    if (op === 'cgt.un') return aa > bb
    if (op === 'clt.un') return aa < bb
    return false
  }
  const x = Number(a)
  const y = Number(b)
  const unordered = Number.isNaN(x) || Number.isNaN(y)
  switch (op) {
    case 'cgt': return !unordered && x > y
    case 'clt': return !unordered && x < y
    case 'cgt.un': return unordered ? true : (x >>> 0) > (y >>> 0)
    case 'clt.un': return unordered ? true : (x >>> 0) < (y >>> 0)
    default: return false
  }
}

function arith(op, a, b) {
  const useBigInt = typeof a === 'bigint' || typeof b === 'bigint'
  if (useBigInt) {
    const aa = typeof a === 'bigint' ? a : BigInt(Math.trunc(Number(a)))
    const bb = typeof b === 'bigint' ? b : BigInt(Math.trunc(Number(b)))
    switch (op) {
      case 'add': return aa + bb
      case 'sub': return aa - bb
      case 'mul': return aa * bb
      case 'div': return bb === 0n ? throwDivide() : aa / bb
      case 'rem': return bb === 0n ? throwDivide() : aa % bb
      default: return throwInvalid(op)
    }
  }
  switch (op) {
    case 'add': return ((a | 0) + (b | 0)) | 0
    case 'sub': return ((a | 0) - (b | 0)) | 0
    case 'mul': return Math.imul(a | 0, b | 0)
    case 'div': {
      const x = a | 0
      const y = b | 0
      if (y === 0) throw throwDivide()
      if (x === -2147483648 && y === -1) return -2147483648
      return Math.trunc(x / y) | 0
    }
    case 'rem': {
      const x = a | 0
      const y = b | 0
      if (y === 0) throw throwDivide()
      if (x === -2147483648 && y === -1) return 0
      return (x % y) | 0
    }
    default: return throwInvalid(op)
  }
}

function arithUnsigned(op, a, b) {
  const x = (a | 0) >>> 0
  const y = (b | 0) >>> 0
  if (y === 0) return op === 'div.un' ? throwDivide() : throwDivide()
  return op === 'div.un' ? Math.trunc(x / y) | 0 : (x % y) | 0
}

function throwDivide() {
  throw new PluginThrown('DivideByZeroException')
}

function throwInvalid(op) {
  throw new IlExecutionError(`算术指令无效: ${op}`)
}

// 局部变量签名（calling convention 0x07 + count + types）
function parseLocalsSignature(blob) {
  const reader = new BlobReader(blob)
  const convention = reader.byte()
  if (convention !== 0x07) throw new SignatureError('局部变量签名约定字节非法')
  const count = reader.compressed()
  const kinds = []
  for (let i = 0; i < count; i++) {
    kinds.push(signatureKindName(skipType(reader)))
  }
  return { count, kinds }
}

module.exports = {
  IlInterpreter,
  IlExecutionError,
  IlBudgetExceeded,
  DEFAULT_INSTRUCTION_BUDGET,
  MAX_CALL_DEPTH,
}
