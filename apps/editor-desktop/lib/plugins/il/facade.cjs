// IL 插件可调用的 BCL 白名单门面。
//
// 解释器没有任何环境权限：文件、网络、进程、注册表、反射在本文件里根本
// 不存在条目，因此引用它们（即使只在元数据里）会在扫描阶段被拒绝——
// 这是「受限解释器 + 白名单门面」安全模型的核心：不给恶意代码留任何
// 通往真实运行时的桥。
'use strict'

const { readCompressedUint } = require('./metadata.cjs')

// 元素类型签名（ECMA-335 II.23.1.16）
const ELEMENT_TYPES = {
  VOID: 0x01, BOOLEAN: 0x02, CHAR: 0x03, I1: 0x04, U1: 0x05, I2: 0x06, U2: 0x07,
  I4: 0x08, U4: 0x09, I8: 0x0a, U8: 0x0b, R4: 0x0c, R8: 0x0d, STRING: 0x0e,
  PTR: 0x0f, BYREF: 0x10, VALUETYPE: 0x11, CLASS: 0x12, VAR: 0x13, ARRAY: 0x14,
  GENERICINST: 0x15, TYPEDBYREF: 0x16, I: 0x18, U: 0x19, FNPTR: 0x1b,
  OBJECT: 0x1c, SZARRAY: 0x1d, MVAR: 0x1e, CMOD_REQD: 0x1f, CMOD_OPT: 0x20,
  INTERNAL: 0x21, SENTINEL: 0x41, PINNED: 0x45,
}

class SignatureError extends Error {}

class BlobReader {
  constructor(buffer) {
    this.buffer = buffer
    this.offset = 0
  }

  peek() {
    return this.buffer[this.offset]
  }

  byte() {
    if (this.offset >= this.buffer.length) throw new SignatureError('签名读取越界')
    return this.buffer[this.offset++]
  }

  compressed() {
    const { value, size } = readCompressedUint(this.buffer, this.offset)
    this.offset += size
    return value
  }

  get remaining() {
    return this.buffer.length - this.offset
  }
}

// 跳过签名中的一个完整类型（含复杂类型），返回元素类型字节。
function skipType(reader) {
  const type = reader.byte()
  switch (type) {
    case ELEMENT_TYPES.CMOD_REQD:
    case ELEMENT_TYPES.CMOD_OPT:
      reader.compressed() // TypeDefOrRefEncoded
      return skipType(reader)
    case ELEMENT_TYPES.BYREF:
    case ELEMENT_TYPES.PINNED:
    case ELEMENT_TYPES.SZARRAY:
      return skipType(reader)
    case ELEMENT_TYPES.PTR:
      return skipType(reader)
    case ELEMENT_TYPES.VALUETYPE:
    case ELEMENT_TYPES.CLASS:
      reader.compressed() // TypeDefOrRefEncoded
      return type
    case ELEMENT_TYPES.VAR:
    case ELEMENT_TYPES.MVAR:
      reader.compressed() // 序号
      return type
    case ELEMENT_TYPES.GENERICINST: {
      reader.byte() // CLASS | VALUETYPE
      reader.compressed() // TypeDefOrRefEncoded
      const argCount = reader.compressed()
      for (let i = 0; i < argCount; i++) skipType(reader)
      return type
    }
    case ELEMENT_TYPES.ARRAY: {
      skipType(reader)
      const rank = reader.compressed()
      for (let i = 0; i < rank; i++) reader.compressed() // sizes
      for (let i = 0; i < rank; i++) reader.compressed() // loBounds
      return type
    }
    case ELEMENT_TYPES.FNPTR:
      throw new SignatureError('签名包含函数指针')
    default:
      return type
  }
}

// 解析方法签名 → { hasThis, isStatic, paramCount, paramKinds, returnKind }
function parseMethodSignature(blob) {
  const reader = new BlobReader(blob)
  const callingConvention = reader.byte()
  const hasThis = (callingConvention & 0x20) !== 0
  const isGeneric = (callingConvention & 0x10) !== 0
  if ((callingConvention & 0x07) === 0x05) throw new SignatureError('vararg 调用不受支持')
  if (isGeneric) reader.compressed() // 泛型参数个数
  const paramCount = reader.compressed()
  const returnKind = signatureKindName(skipType(reader))
  const paramKinds = []
  for (let i = 0; i < paramCount; i++) {
    if (reader.peek() === ELEMENT_TYPES.SENTINEL) reader.byte()
    const kind = skipType(reader)
    paramKinds.push(signatureKindName(kind))
  }
  return { hasThis, isGeneric, paramCount, paramKinds, returnKind }
}

function signatureKindName(elementType) {
  switch (elementType) {
    case ELEMENT_TYPES.VOID: return 'void'
    case ELEMENT_TYPES.BOOLEAN: return 'bool'
    case ELEMENT_TYPES.CHAR: return 'char'
    case ELEMENT_TYPES.I1: case ELEMENT_TYPES.U1: return 'int32'
    case ELEMENT_TYPES.I2: case ELEMENT_TYPES.U2: return 'int32'
    case ELEMENT_TYPES.I4: case ELEMENT_TYPES.U4: return 'int32'
    case ELEMENT_TYPES.I: return 'int64'
    case ELEMENT_TYPES.I8: case ELEMENT_TYPES.U8: return 'int64'
    case ELEMENT_TYPES.R4: return 'float64'
    case ELEMENT_TYPES.R8: return 'float64'
    case ELEMENT_TYPES.STRING: return 'string'
    case ELEMENT_TYPES.OBJECT: return 'object'
    case ELEMENT_TYPES.GENERICINST: return 'object'
    case ELEMENT_TYPES.SZARRAY: return 'array'
    case ELEMENT_TYPES.VALUETYPE: return 'valuetype'
    case ELEMENT_TYPES.CLASS: return 'object'
    case ELEMENT_TYPES.BYREF: return 'byref'
    default: return `unknown:0x${elementType.toString(16)}`
  }
}

function unsupportedSignatureKind(kind) {
  return kind === 'byref' || kind === 'array' || kind === 'unknown:0x16' || kind.startsWith('unknown:')
}

// ---------- 宿主门面 ----------
//
// static:  静态方法 (args[], ctx) => value
// fields:  静态只读字段
// ctor:    构造器 (args[]) => 宿主对象
// instance: 宿主对象上的实例方法 (receiver, args[], ctx) => value
// receiverKinds: 实例方法可接受的 JS 值类型说明（解释器分发用）

function toInt32(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) throw new Error('无法转换为 int32')
  return num | 0
}

function formatForLog(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'bigint') return value.toString()
  if (value === null || value === undefined) return ''
  return String(value)
}

const HOST_OBJECT_KIND_RANDOM = 'Random'

const FACADE = {
  'System.Math': {
    static: {
      Abs: (args) => (typeof args[0] === 'bigint' ? (args[0] < 0n ? -args[0] : args[0]) : Math.abs(args[0])),
      Min: (args) => (typeof args[0] === 'bigint' ? (args[0] < args[1] ? args[0] : args[1]) : Math.min(args[0], args[1])),
      Max: (args) => (typeof args[0] === 'bigint' ? (args[0] > args[1] ? args[0] : args[1]) : Math.max(args[0], args[1])),
      Sqrt: (args) => Math.sqrt(args[0]),
      Pow: (args) => Math.pow(args[0], args[1]),
      Floor: (args) => Math.floor(args[0]),
      Ceiling: (args) => Math.ceil(args[0]),
      Round: (args) => Math.round(args[0]),
      Sign: (args) => Math.sign(args[0]),
      Log: (args) => (args.length > 1 ? Math.log(args[0]) / Math.log(args[1]) : Math.log(args[0])),
      Log10: (args) => Math.log10(args[0]),
      Exp: (args) => Math.exp(args[0]),
      Sin: (args) => Math.sin(args[0]),
      Cos: (args) => Math.cos(args[0]),
      Tan: (args) => Math.tan(args[0]),
    },
    fields: {
      PI: Math.PI,
      E: Math.E,
    },
  },
  'System.Console': {
    static: {
      WriteLine: (args, ctx) => { ctx.log(formatForLog(args[0])); return args.length > 1 ? 0 : undefined },
      Write: (args, ctx) => { ctx.log(formatForLog(args[0])); return undefined },
    },
  },
  'System.String': {
    static: {
      Concat: (args) => args.map(formatForLog).join(''),
      IsNullOrEmpty: (args) => args[0] == null || args[0] === '',
      IsNullOrWhiteSpace: (args) => args[0] == null || String(args[0]).trim() === '',
    },
    instanceOn: 'string',
    instance: {
      get_Length: (receiver) => receiver.length,
      get_Chars: (receiver, args) => receiver.charAt(toInt32(args[0])),
      Substring: (receiver, args) => receiver.substring(toInt32(args[0]), args.length > 1 ? toInt32(args[1]) : undefined),
      Replace: (receiver, args) => String(receiver).split(formatForLog(args[0])).join(formatForLog(args[1])),
      ToUpper: (receiver) => receiver.toUpperCase(),
      ToUpperInvariant: (receiver) => receiver.toUpperCase(),
      ToLower: (receiver) => receiver.toLowerCase(),
      ToLowerInvariant: (receiver) => receiver.toLowerCase(),
      IndexOf: (receiver, args) => receiver.indexOf(formatForLog(args[0])),
      LastIndexOf: (receiver, args) => receiver.lastIndexOf(formatForLog(args[0])),
      Contains: (receiver, args) => receiver.includes(formatForLog(args[0])),
      StartsWith: (receiver, args) => receiver.startsWith(formatForLog(args[0])),
      EndsWith: (receiver, args) => receiver.endsWith(formatForLog(args[0])),
      Trim: (receiver) => receiver.trim(),
      ToString: (receiver) => receiver,
      op_Equality: (receiver, args) => receiver === formatForLog(args[0]),
      op_Inequality: (receiver, args) => receiver !== formatForLog(args[0]),
      CompareTo: (receiver, args) => (receiver < formatForLog(args[0]) ? -1 : receiver > formatForLog(args[0]) ? 1 : 0),
    },
  },
  'System.Char': {
    static: {
      IsDigit: (args) => /^[\d]$/.test(formatForLog(args[0])),
      IsLetter: (args) => /^[a-zA-Z]$/.test(formatForLog(args[0])),
      IsWhiteSpace: (args) => /^\s$/.test(formatForLog(args[0])),
      ToUpperInvariant: (args) => formatForLog(args[0]).toUpperCase(),
      ToLowerInvariant: (args) => formatForLog(args[0]).toLowerCase(),
    },
    instanceOn: 'string',
    instance: {
      ToString: (receiver) => receiver,
    },
  },
  'System.Int32': {
    static: {
      Parse: (args) => toInt32(String(args[0]).trim()),
      ToString: (args) => String(args[0]),
    },
    fields: { MinValue: -2147483648, MaxValue: 2147483647 },
    instanceOn: 'number',
    instance: {
      ToString: (receiver) => String(receiver),
    },
  },
  'System.Int64': {
    static: {
      Parse: (args) => BigInt(String(args[0]).trim()),
      ToString: (args) => args[0].toString(),
    },
    instanceOn: 'bigint',
    instance: {
      ToString: (receiver) => receiver.toString(),
    },
  },
  'System.Double': {
    static: {
      Parse: (args) => Number(String(args[0]).trim()),
      IsNaN: (args) => Number.isNaN(args[0]),
      ToString: (args) => String(args[0]),
    },
    instanceOn: 'number',
    instance: {
      ToString: (receiver) => String(receiver),
    },
  },
  'System.Single': {
    static: {
      Parse: (args) => Number(String(args[0]).trim()),
      IsNaN: (args) => Number.isNaN(args[0]),
    },
    instanceOn: 'number',
    instance: {
      ToString: (receiver) => String(receiver),
    },
  },
  'System.Boolean': {
    static: {
      Parse: (args) => String(args[0]).trim().toLowerCase() === 'true',
      ToString: (args) => (args[0] ? 'True' : 'False'),
    },
    instanceOn: 'boolean',
    instance: {
      ToString: (receiver) => (receiver ? 'True' : 'False'),
    },
  },
  'System.Object': {
    instanceOn: 'any',
    instance: {
      ToString: (receiver) => formatForLog(receiver),
      Equals: (receiver, args) => receiver === args[0],
    },
  },
  'System.Convert': {
    static: {
      ToString: (args) => formatForLog(args[0]),
      ToInt32: (args) => toInt32(args[0]),
      ToInt64: (args) => BigInt(Math.trunc(Number(args[0]))),
      ToDouble: (args) => Number(args[0]),
      ToBoolean: (args) => !!args[0],
      ToChar: (args) => String.fromCharCode(toInt32(args[0])),
    },
  },
  'System.Random': {
    ctor: (args) => ({
      __host: HOST_OBJECT_KIND_RANDOM,
      seed: args.length ? toInt32(args[0]) : Math.floor(Math.random() * 2147483647),
    }),
    instanceKind: HOST_OBJECT_KIND_RANDOM,
    instance: {
      Next: (receiver, args) => {
        const range = args.length
        if (range === 0) return Math.floor(Math.random() * 2147483647)
        if (range === 1) return Math.floor(Math.random() * toInt32(args[0]))
        const min = toInt32(args[0])
        const max = toInt32(args[1])
        return min + Math.floor(Math.random() * Math.max(0, max - min))
      },
      NextDouble: () => Math.random(),
    },
  },
}

function facadeKey(namespace, name) {
  return namespace ? `${namespace}.${name}` : name
}

function findFacadeEntry(namespace, name) {
  return FACADE[facadeKey(namespace, name)] || null
}

module.exports = {
  FACADE,
  findFacadeEntry,
  facadeKey,
  parseMethodSignature,
  signatureKindName,
  unsupportedSignatureKind,
  SignatureError,
  BlobReader,
  skipType,
  ELEMENT_TYPES,
  HOST_OBJECT_KIND_RANDOM,
  formatForLog,
}
