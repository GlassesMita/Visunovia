'use strict'

// 统一 WASM 线性内存布局（Clang AOT 与纯 JS 兜底编译器共用同一 ABI，引导器无缝透明）
const MEM = {
  SBOX: 0x0100,        // 256B 动态 S-Box
  KEY_BUF: 0x0200,     // 32B  临时密钥输入
  NONCE_BUF: 0x0240,   // 16B  临时 nonce 输入
  OUT_SECRET: 0x0300,  // 1280B 密钥输出缓冲 (0x0300 .. 0x07ff)
  OUT_SECRET_CAP: 0x0500,
  SHARE_A: 0x0800,     // 分散密钥份额 A (2048B)
  SHARE_B: 0x1000,     // 分散密钥份额 B (2048B)
  SHARE_C: 0x1800,     // 分散密钥份额 C (2048B)
  META_TABLE: 0x2000,  // 槽位偏移/长度描述表
  DATA_BUF: 0x4000,    // 64 KiB 加解密工作区（0x4000 .. 0x14000）
  DATA_CAP: 0x10000,
}

function instantiateWasmVault(wasmBytes, exportNames) {
  const mod = new WebAssembly.Module(wasmBytes)
  const inst = new WebAssembly.Instance(mod)
  const exp = inst.exports
  const memView = new Uint8Array(exp[exportNames.memory].buffer)

  function transformBuffer(input, key32, nonce16, streamOffset = 0) {
    const out = Buffer.allocUnsafe(input.length)
    memView.set(key32, MEM.KEY_BUF)
    memView.set(nonce16, MEM.NONCE_BUF)
    let pos = 0
    while (pos < input.length) {
      const chunkLen = Math.min(MEM.DATA_CAP, input.length - pos)
      memView.set(input.subarray(pos, pos + chunkLen), MEM.DATA_BUF)
      exp[exportNames.transform](chunkLen, (streamOffset + pos) >>> 0)
      out.set(memView.subarray(MEM.DATA_BUF, MEM.DATA_BUF + chunkLen), pos)
      pos += chunkLen
    }
    memView.fill(0, MEM.KEY_BUF, MEM.KEY_BUF + 32)
    memView.fill(0, MEM.NONCE_BUF, MEM.NONCE_BUF + 16)
    memView.fill(0, MEM.DATA_BUF, MEM.DATA_BUF + Math.min(MEM.DATA_CAP, input.length))
    return out
  }

  function unlockSecret(slotIdx, proofTokenU32) {
    const len = exp[exportNames.unlock](slotIdx, proofTokenU32 | 0)
    if (len <= 0) return Buffer.alloc(0)
    const copy = Buffer.from(memView.subarray(MEM.OUT_SECRET, MEM.OUT_SECRET + len))
    memView.fill(0, MEM.OUT_SECRET, MEM.OUT_SECRET + len)
    return copy
  }

  return { transformBuffer, unlockSecret, exports: exp }
}

module.exports = { MEM, instantiateWasmVault }
