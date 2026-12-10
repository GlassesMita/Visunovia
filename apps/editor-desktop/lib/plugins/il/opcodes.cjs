// 受限 IL 解释器支持的操作码白名单（ECMA-335 Partition III 子集）。
//
// scanner.cjs 逐条校验每个方法体，任何不在这个表里的操作码都会导致
// 程序集被拒绝加载（fail-closed）；interpreter.cjs 只执行表内操作码。
// 两个模块共用本表，避免「扫描器放行、解释器不认识」的漂移。
'use strict'

// 单字节操作码 → 名称
const OPCODES = new Map([
  [0x00, 'nop'],
  // 参数/局部变量加载与存储
  [0x02, 'ldarg.0'], [0x03, 'ldarg.1'], [0x04, 'ldarg.2'], [0x05, 'ldarg.3'],
  [0x06, 'ldloc.0'], [0x07, 'ldloc.1'], [0x08, 'ldloc.2'], [0x09, 'ldloc.3'],
  [0x0a, 'stloc.0'], [0x0b, 'stloc.1'], [0x0c, 'stloc.2'], [0x0d, 'stloc.3'],
  [0x0e, 'ldarg.s'], [0x10, 'starg.s'], [0x11, 'ldloc.s'], [0x13, 'stloc.s'],
  // 常量
  [0x14, 'ldnull'],
  [0x15, 'ldc.i4.m1'], [0x16, 'ldc.i4.0'], [0x17, 'ldc.i4.1'], [0x18, 'ldc.i4.2'],
  [0x19, 'ldc.i4.3'], [0x1a, 'ldc.i4.4'], [0x1b, 'ldc.i4.5'], [0x1c, 'ldc.i4.6'],
  [0x1d, 'ldc.i4.7'], [0x1e, 'ldc.i4.8'],
  [0x1f, 'ldc.i4.s'], [0x20, 'ldc.i4'], [0x21, 'ldc.i8'], [0x22, 'ldc.r4'], [0x23, 'ldc.r8'],
  // 栈操作
  [0x25, 'dup'], [0x26, 'pop'],
  // 调用
  [0x28, 'call'], [0x2a, 'ret'], [0x6f, 'callvirt'], [0x73, 'newobj'],
  // 分支
  [0x2b, 'br.s'], [0x2c, 'brfalse.s'], [0x2d, 'brtrue.s'],
  [0x2e, 'beq.s'], [0x2f, 'bge.s'], [0x30, 'bgt.s'], [0x31, 'ble.s'], [0x32, 'blt.s'],
  [0x33, 'bne.un.s'], [0x34, 'bge.un.s'], [0x35, 'bgt.un.s'], [0x36, 'ble.un.s'], [0x37, 'blt.un.s'],
  [0x38, 'br'], [0x39, 'brfalse'], [0x3a, 'brtrue'],
  [0x3b, 'beq'], [0x3c, 'bge'], [0x3d, 'bgt'], [0x3e, 'ble'], [0x3f, 'blt'],
  [0x40, 'bne.un'], [0x41, 'bge.un'], [0x42, 'bgt.un'], [0x43, 'ble.un'], [0x44, 'blt.un'],
  // 算术与位运算
  [0x58, 'add'], [0x59, 'sub'], [0x5a, 'mul'], [0x5b, 'div'], [0x5c, 'div.un'],
  [0x5d, 'rem'], [0x5e, 'rem.un'], [0x5f, 'and'], [0x60, 'or'], [0x61, 'xor'],
  [0x62, 'shl'], [0x63, 'shr'], [0x64, 'shr.un'], [0x65, 'neg'], [0x66, 'not'],
  [0xd6, 'add.ovf'], [0xd7, 'add.ovf.un'], [0xd8, 'mul.ovf'], [0xd9, 'mul.ovf.un'],
  [0xda, 'sub.ovf'], [0xdb, 'sub.ovf.un'],
  // 数值转换
  [0x67, 'conv.i1'], [0x68, 'conv.i2'], [0x69, 'conv.i4'], [0x6a, 'conv.i8'],
  [0x6b, 'conv.r4'], [0x6c, 'conv.r8'], [0x6d, 'conv.u4'], [0x6e, 'conv.u8'],
  [0xd1, 'conv.u2'], [0xd2, 'conv.u1'], [0xd3, 'conv.i'], [0xe0, 'conv.u'],
  // 字符串与对象
  [0x72, 'ldstr'], [0x7a, 'throw'],
  [0x7b, 'ldfld'], [0x7d, 'stfld'], [0x7e, 'ldsfld'], [0x80, 'stsfld'],
  [0x8c, 'box'], [0xa5, 'unbox.any'],
])

// 0xFE 前缀的二字节操作码（第二字节 → 名称）
const PREFIX_FE = new Map([
  [0x01, 'ceq'], [0x02, 'cgt'], [0x03, 'cgt.un'], [0x04, 'clt'], [0x05, 'clt.un'],
  [0x09, 'ldarg'], [0x0a, 'starg'], [0x0c, 'ldloc'], [0x0d, 'stloc'],
])

// 操作码之后紧随的操作数字节长度（-1 表示分支的带符号偏移）
const OPERAND_SIZES = new Map([
  ['ldarg.s', 1], ['ldarg', 2], ['starg.s', 1], ['starg', 2],
  ['ldloc.s', 1], ['ldloc', 2], ['stloc.s', 1], ['stloc', 2],
  ['ldc.i4.s', 1], ['ldc.i4', 4], ['ldc.i8', 8], ['ldc.r4', 4], ['ldc.r8', 8],
  ['br.s', 1], ['brfalse.s', 1], ['brtrue.s', 1], ['beq.s', 1], ['bge.s', 1],
  ['bgt.s', 1], ['ble.s', 1], ['blt.s', 1], ['bne.un.s', 1], ['bge.un.s', 1],
  ['bgt.un.s', 1], ['ble.un.s', 1], ['blt.un.s', 1],
  ['br', 4], ['brfalse', 4], ['brtrue', 4], ['beq', 4], ['bge', 4], ['bgt', 4],
  ['ble', 4], ['blt', 4], ['bne.un', 4], ['bge.un', 4], ['bgt.un', 4],
  ['ble.un', 4], ['blt.un', 4],
  ['call', 4], ['callvirt', 4], ['newobj', 4],
  ['ldstr', 4], ['ldfld', 4], ['stfld', 4], ['ldsfld', 4], ['stsfld', 4],
  ['box', 4], ['unbox.any', 4], ['throw', 4],
])

function decodeOpcode(code, offset) {
  const first = code[offset]
  if (first === 0xfe) {
    const second = code[offset + 1]
    if (second === undefined) return null
    const name = PREFIX_FE.get(second)
    return name ? { name, size: 2, operand: OPERAND_SIZES.get(name) || 0 } : null
  }
  const name = OPCODES.get(first)
  return name ? { name, size: 1, operand: OPERAND_SIZES.get(name) || 0 } : null
}

module.exports = { OPCODES, PREFIX_FE, OPERAND_SIZES, decodeOpcode }
