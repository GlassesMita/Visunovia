// 用 LLVM Clang wasm32 -O3 -nostdlib --strip-all 生成每作专属的密码引擎和密钥库。
// 两种构建路径都生成 WebAssembly 字节码，纯 JS 生成器提供无 Clang 时的回退。
//   反混淆与抗分析手段（全部内置于每作动态生成的 C 源码中，经 LLVM -O3 AOT 编译）：
//     1. 混合布尔算术（MBA: Mixed Boolean-Arithmetic）+ volatile 屏障阻止编译器折叠；
//     2. 随机状态号控制流平坦化（CFF: switch/while 状态机）；
//     3. VN-ARX256 流变换（密钥相关 256B 动态 S-Box + 4 轮 ARX）；
//     4. 作品专属密钥材料经随机仿射变换 + 三份分散静态数组 + 运行态 proof 凭证重组。
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

// ---------- 检测本机 LLVM Clang (支持 --target=wasm32 -nostdlib) ----------

let _cachedClangPath = undefined
function findClangWasmCompiler() {
  if (_cachedClangPath !== undefined) return _cachedClangPath
  const candidates = [
    process.env.VISUNOVIA_CLANG,
    'C:\\Program Files\\android-ndk-r27d\\toolchains\\llvm\\prebuilt\\windows-x86_64\\bin\\clang.exe',
    'C:\\Program Files\\LLVM\\bin\\clang.exe',
    'clang',
  ].filter(Boolean)
  for (const bin of candidates) {
    if (bin !== 'clang' && !fs.existsSync(bin)) continue
    const probe = spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 4000 })
    if (probe.status === 0 && /clang/i.test(probe.stdout || '')) {
      _cachedClangPath = bin
      return bin
    }
  }
  _cachedClangPath = null
  return null
}

// ---------- 纯 JS 参考实现（仅构建期使用，不会打进独立发行包） ----------

function vnArx256Reference(data, key32, nonce16, streamOffset = 0) {
  if (!Buffer.isBuffer(key32) || key32.length !== 32) throw new Error('VN-ARX256 key must be 32 bytes')
  if (!Buffer.isBuffer(nonce16) || nonce16.length !== 16) throw new Error('VN-ARX256 nonce must be 16 bytes')
  const sbox = new Uint8Array(256)
  for (let i = 0; i < 256; i += 1) sbox[i] = i
  let j = 0
  let acc = 0x9e3779b9 >>> 0
  for (let i = 0; i < 256; i += 1) {
    const kb = key32[i & 31]
    const nb = nonce16[i & 15]
    acc = (Math.imul((acc ^ kb) >>> 0, 0x85ebca6b) + nb + i) >>> 0
    acc = ((acc << 7) | (acc >>> 25)) >>> 0
    j = (j + sbox[i] + (acc & 0xff)) & 0xff
    const tmp = sbox[i]
    sbox[i] = sbox[j]
    sbox[j] = tmp
  }
  const k0 = key32.readUInt32LE(0)
  const k1 = key32.readUInt32LE(4)
  const k2 = key32.readUInt32LE(8)
  const k3 = key32.readUInt32LE(12)
  const k4 = key32.readUInt32LE(16)
  const k5 = key32.readUInt32LE(20)
  const k6 = key32.readUInt32LE(24)
  const k7 = key32.readUInt32LE(28)
  const n0 = nonce16.readUInt32LE(0)
  const n1 = nonce16.readUInt32LE(4)
  const n2 = nonce16.readUInt32LE(8)
  const n3 = nonce16.readUInt32LE(12)

  const out = Buffer.allocUnsafe(data.length)
  let word = 0
  for (let pos = 0; pos < data.length; pos += 1) {
    const absPos = (streamOffset + pos) >>> 0
    const blockIdx = absPos >>> 2
    const lane = absPos & 3
    if (lane === 0 || pos === 0) {
      let a = (k0 ^ n0 ^ blockIdx) >>> 0
      let b = (k1 ^ n1 ^ 0x9e3779b9) >>> 0
      let c = (k2 ^ n2 ^ k4) >>> 0
      let d = (k3 ^ n3 ^ k5 ^ Math.imul(blockIdx, 0x27d4eb2d)) >>> 0
      for (let r = 0; r < 4; r += 1) {
        a = (a + b) >>> 0
        d = ((d ^ a) << 13 | ((d ^ a) >>> 19)) >>> 0
        c = (c + d) >>> 0
        b = ((b ^ c) << 9 | ((b ^ c) >>> 23)) >>> 0
        a = (a + k6 + r) >>> 0
        c = (c ^ k7 ^ sbox[(a ^ d) & 0xff]) >>> 0
      }
      word = (a ^ b ^ c ^ d) >>> 0
    }
    const ksByte = sbox[((word >>> (lane * 8)) ^ (absPos & 0xff)) & 0xff]
    out[pos] = data[pos] ^ ksByte
  }
  return out
}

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
const SHARE_MASK_BIAS = 34

function bytesToCArray(buf) {
  const parts = []
  for (let i = 0; i < buf.length; i += 1) parts.push(`0x${buf[i].toString(16).padStart(2, '0')}u`)
  return parts.join(',')
}

function modInv256(odd) {
  let x = odd & 0xff
  for (let i = 0; i < 7; i += 1) x = (x * (2 - ((odd * x) & 0xff))) & 0xff
  return x & 0xff
}

// ---------- LLVM Clang AOT C -> WebAssembly 编译器（含 MBA + CFF） ----------

function compileClangAotWasm({
  clangBin,
  shareA,
  shareB,
  shareC,
  slotMetas,
  proofTokenU32,
  names,
}) {
  // 每作随机生成 CFF 状态编号、MBA 仿射乘子与加性掩码，确保每次导出的 AOT 二进制完全不同
  const randU32 = () => crypto.randomBytes(4).readUInt32LE(0) >>> 0
  const S_INIT = randU32()
  const S_KSA = randU32()
  const S_LOAD = randU32()
  const S_STREAM = randU32()
  const S_DONE = randU32()

  // 对份额 A/B/C 再套一层每作随机仿射字节变换 (y = (a*x + b) mod 256)，运行时经 MBA 逆变换还原
  const affMul = ((crypto.randomBytes(1)[0] << 1) | 1) & 0xff
  const affInv = modInv256(affMul)
  const affAdd = crypto.randomBytes(1)[0] & 0xff
  const encA = Buffer.from(shareA.map((b) => ((b * affMul + affAdd) & 0xff)))
  const encB = Buffer.from(shareB.map((b) => ((b ^ affAdd) & 0xff)))
  const encC = Buffer.from(shareC)

  // 将 proofTokenU32 拆成两个随机混淆分量，不以明文立即数出现在二进制里
  const proofSplitA = randU32()
  const proofSplitB = (proofTokenU32 ^ proofSplitA) >>> 0

  const metaOffArr = slotMetas.map((s) => `${s.offset}u`).join(',')
  const metaLenArr = slotMetas.map((s) => `${s.length}u`).join(',')

  const cSource = `
typedef unsigned char u8;
typedef unsigned int u32;

// 强制 volatile 不透明屏障，阻止 LLVM -O3 把 MBA 与不透明谓词折叠回明文常量
static volatile u32 g_opaque_seed = 0x${((randU32() | 1) >>> 0).toString(16)}u;

static inline u32 mba_add(u32 x, u32 y) {
  u32 z = g_opaque_seed;
  u32 inv = (z * (z + 1u)) & 1u; // 恒为 0 的不透明谓词
  return ((x ^ y) + (((x & y) << 1) ^ inv));
}

static inline u32 mba_xor(u32 x, u32 y) {
  u32 z = g_opaque_seed;
  u32 inv = ((z ^ z) | ((z * (z + 1u)) & 1u));
  return ((x | y) - (x & y)) ^ inv;
}

static inline u32 rotl32(u32 v, u32 n) {
  return (v << n) | (v >> (32u - n));
}

static inline u32 load_u32_le(const u8* p) {
  return ((u32)p[0]) | ((u32)p[1] << 8) | ((u32)p[2] << 16) | ((u32)p[3] << 24);
}

static const u8 g_sa[${encA.length}] = {${bytesToCArray(encA)}};
static const u8 g_sb[${encB.length}] = {${bytesToCArray(encB)}};
static const u8 g_sc[${encC.length}] = {${bytesToCArray(encC)}};
static const u32 g_mo[${slotMetas.length}] = {${metaOffArr}};
static const u32 g_ml[${slotMetas.length}] = {${metaLenArr}};

// 控制流平坦化 + MBA 的 VN-ARX256 原生 AOT 实现
__attribute__((export_name("${names.transform}")))
u32 fn_transform(u32 len, u32 stream_offset) {
  u8* sbox = (u8*)${MEM.SBOX}u;
  const u8* key = (const u8*)${MEM.KEY_BUF}u;
  const u8* nonce = (const u8*)${MEM.NONCE_BUF}u;
  u8* data = (u8*)${MEM.DATA_BUF}u;

  u32 k0 = 0, k1 = 0, k2 = 0, k3 = 0, k4 = 0, k5 = 0, k6 = 0, k7 = 0;
  u32 n0 = 0, n1 = 0, n2 = 0, n3 = 0;
  u32 state = ${S_INIT}u;
  while (state != ${S_DONE}u) {
    switch (state) {
      case ${S_INIT}u: {
        for (u32 i = 0; i < 256u; i++) sbox[i] = (u8)i;
        state = ${S_KSA}u;
        break;
      }
      case ${S_KSA}u: {
        u32 j = 0;
        u32 acc = 0x9e3779b9u;
        for (u32 i = 0; i < 256u; i++) {
          u32 kb = key[i & 31u];
          u32 nb = nonce[i & 15u];
          acc = mba_add(mba_add(mba_xor(acc, kb) * 0x85ebca6bu, nb), i);
          acc = rotl32(acc, 7u);
          j = mba_add(mba_add(j, (u32)sbox[i]), acc & 0xffu) & 0xffu;
          u8 tmp = sbox[i];
          sbox[i] = sbox[j];
          sbox[j] = tmp;
        }
        state = ${S_LOAD}u;
        break;
      }
      case ${S_LOAD}u: {
        k0 = load_u32_le(key + 0);  k1 = load_u32_le(key + 4);
        k2 = load_u32_le(key + 8);  k3 = load_u32_le(key + 12);
        k4 = load_u32_le(key + 16); k5 = load_u32_le(key + 20);
        k6 = load_u32_le(key + 24); k7 = load_u32_le(key + 28);
        n0 = load_u32_le(nonce + 0); n1 = load_u32_le(nonce + 4);
        n2 = load_u32_le(nonce + 8); n3 = load_u32_le(nonce + 12);
        state = ${S_STREAM}u;
        break;
      }
      case ${S_STREAM}u: {
        u32 word = 0;
        for (u32 pos = 0; pos < len; pos++) {
          u32 abs_pos = stream_offset + pos;
          u32 blk = abs_pos >> 2;
          u32 lane = abs_pos & 3u;
          if (lane == 0u || pos == 0u) {
            u32 a = mba_xor(mba_xor(k0, n0), blk);
            u32 b = mba_xor(mba_xor(k1, n1), 0x9e3779b9u);
            u32 c = mba_xor(mba_xor(k2, n2), k4);
            u32 d = mba_xor(mba_xor(mba_xor(k3, n3), k5), blk * 0x27d4eb2du);
            for (u32 r = 0; r < 4u; r++) {
              a = mba_add(a, b);
              d = rotl32(mba_xor(d, a), 13u);
              c = mba_add(c, d);
              b = rotl32(mba_xor(b, c), 9u);
              a = mba_add(mba_add(a, k6), r);
              c = mba_xor(mba_xor(c, k7), (u32)sbox[mba_xor(a, d) & 0xffu]);
            }
            word = mba_xor(mba_xor(a, b), mba_xor(c, d));
          }
          u8 ks = sbox[mba_xor(word >> (lane << 3), abs_pos) & 0xffu];
          data[pos] = (u8)mba_xor((u32)data[pos], (u32)ks);
        }
        state = ${S_DONE}u;
        break;
      }
      default:
        state = ${S_DONE}u;
        break;
    }
  }
  return len;
}

// 凭证无效或槽位越界时清空共享输出缓冲并返回 0。
__attribute__((export_name("${names.unlock}")))
u32 fn_unlock(u32 slot_idx, u32 proof) {
  u8* out = (u8*)${MEM.OUT_SECRET}u;
  u32 expect = mba_xor(0x${proofSplitA.toString(16)}u, 0x${proofSplitB.toString(16)}u);
  if (slot_idx >= ${slotMetas.length}u || proof != expect) {
    volatile u8* output = out;
    for (u32 i = 0; i < ${MEM.OUT_SECRET_CAP}u; i++) output[i] = 0;
    return 0u;
  }
  u32 off = g_mo[slot_idx];
  u32 len = g_ml[slot_idx];
  for (u32 i = 0; i < len; i++) {
    u32 idx = off + i;
    u32 raw_a = (((u32)g_sa[idx] - ${affAdd}u) * ${affInv}u) & 0xffu;
    u32 raw_b = mba_xor((u32)g_sb[idx], ${affAdd}u) & 0xffu;
    u32 raw_c = (u32)g_sc[idx];
    u32 mask = mba_xor(proof >> ((idx & 3u) << 3), mba_add(${SHARE_MASK_BIAS}u, idx * 17u)) & 0xffu;
    out[i] = (u8)(mba_xor(mba_xor(raw_a, raw_b), mba_xor(raw_c, mask)) & 0xffu);
  }
  return len;
}
`

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-aot-wasm-'))
  try {
    const cPath = path.join(work, 'vault.c')
    const outPath = path.join(work, 'vault.wasm')
    fs.writeFileSync(cPath, cSource, 'utf8')
    // 线性内存布局：0x0000..0x14000 为固定 ABI 工作区，data/stack 置于 0x15000 之上（总计 3 页 = 192 KiB）
    const args = [
      '--target=wasm32',
      '-O3',
      '-nostdlib',
      '-fno-ident',
      '-fvisibility=hidden',
      '-Wl,--no-entry',
      '-Wl,--strip-all',
      '-Wl,--gc-sections',
      '-Wl,--global-base=90112',       // 0x16000，完全避开 0x0000..0x14000 工作区
      '-Wl,-z,stack-size=16384',
      '-Wl,--initial-memory=196608',   // 3 页 = 192 KiB
      `-Wl,--export-memory=${names.memory}`,
      '-o', outPath,
      cPath,
    ]
    const res = spawnSync(clangBin, args, { encoding: 'utf8', windowsHide: true, timeout: 20000 })
    if (res.status !== 0 || !fs.existsSync(outPath)) {
      return null
    }
    const bytes = fs.readFileSync(outPath)
    if (!WebAssembly.validate(bytes)) return null
    // 检查导出内存名：旧版 lld 可能忽略 --export-memory=<name> 而导出 "memory"，做一次自适配
    const mod = new WebAssembly.Module(bytes)
    const expMem = WebAssembly.Module.exports(mod).find((e) => e.kind === 'memory')
    if (expMem) names.memory = expMem.name
    return bytes
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

// ---------- 纯 JS 零外部依赖兜底 WASM 编码器（无 Clang 环境自动降级） ----------

function uleb(value) {
  const out = []
  let v = value >>> 0
  do {
    let b = v & 0x7f
    v >>>= 7
    if (v !== 0) b |= 0x80
    out.push(b)
  } while (v !== 0)
  return out
}

function sleb(value) {
  const out = []
  let v = value | 0
  let more = true
  while (more) {
    let b = v & 0x7f
    v >>= 7
    if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) more = false
    else b |= 0x80
    out.push(b)
  }
  return out
}

const section = (id, payload) => [id, ...uleb(payload.length), ...payload]
const vec = (items) => { const out = [...uleb(items.length)]; for (const it of items) out.push(...it); return out }
const strBytes = (s) => { const b = Buffer.from(s, 'utf8'); return [...uleb(b.length), ...b] }

const OP = {
  block: 0x02, loop: 0x03, if: 0x04, end: 0x0b, br: 0x0c, br_if: 0x0d, br_table: 0x0e, return: 0x0f,
  local_get: 0x20, local_set: 0x21, local_tee: 0x22, i32_load: 0x28, i32_load8_u: 0x2d, i32_store8: 0x3a,
  i32_const: 0x41, i32_eqz: 0x45, i32_ne: 0x47, i32_lt_u: 0x49, i32_ge_u: 0x4f,
  i32_add: 0x6a, i32_mul: 0x6c, i32_and: 0x71, i32_or: 0x72, i32_xor: 0x73, i32_shl: 0x74, i32_shr_u: 0x76, i32_rotl: 0x77,
}
const TYPE_I32 = 0x7f
const VOID = 0x40
const i32c = (v) => [OP.i32_const, ...sleb(v)]
const lget = (i) => [OP.local_get, ...uleb(i)]
const lset = (i) => [OP.local_set, ...uleb(i)]
const ltee = (i) => [OP.local_tee, ...uleb(i)]
const load8 = (offset = 0) => [OP.i32_load8_u, 0, ...uleb(offset)]
const store8 = (offset = 0) => [OP.i32_store8, 0, ...uleb(offset)]

function compilePureJsFallbackWasm({ shareA, shareB, shareC, slotMetas, proofTokenU32, names }) {
  const metaTable = Buffer.alloc(slotMetas.length * 8)
  slotMetas.forEach((slot, idx) => {
    metaTable.writeUInt32LE(slot.offset, idx * 8)
    metaTable.writeUInt32LE(slot.length, idx * 8 + 4)
  })
  const typeSection = section(1, vec([
    [0x60, 2, TYPE_I32, TYPE_I32, 1, TYPE_I32],
  ]))
  const funcSection = section(3, vec([uleb(0), uleb(0)]))
  const memSection = section(5, vec([[0x00, ...uleb(2)]]))
  const exportSection = section(7, vec([
    [...strBytes(names.memory), 0x02, ...uleb(0)],
    [...strBytes(names.transform), 0x00, ...uleb(0)],
    [...strBytes(names.unlock), 0x00, ...uleb(1)],
  ]))
  const transformBody = (() => {
    const rk = (o) => [...i32c(MEM.KEY_BUF + o), OP.i32_load, 2, 0]
    const rn = (o) => [...i32c(MEM.NONCE_BUF + o), OP.i32_load, 2, 0]
    const code = [
      ...uleb(1), ...uleb(27), TYPE_I32, ...i32c(0), ...lset(2),
      OP.block, VOID, OP.loop, VOID,
        OP.block, VOID, OP.block, VOID, OP.block, VOID, OP.block, VOID, OP.block, VOID,
          ...lget(2), OP.br_table, ...uleb(4), ...uleb(0), ...uleb(1), ...uleb(2), ...uleb(3), ...uleb(4),
        OP.end,
        ...i32c(0), ...lset(3),
        OP.loop, VOID, ...i32c(MEM.SBOX), ...lget(3), OP.i32_add, ...lget(3), ...store8(0),
          ...lget(3), ...i32c(1), OP.i32_add, ...ltee(3), ...i32c(256), OP.i32_lt_u, OP.br_if, ...uleb(0), OP.end,
        ...i32c(1), ...lset(2), OP.br, ...uleb(4),
      OP.end,
        ...i32c(0), ...lset(3), ...i32c(0), ...lset(4), ...i32c(0x9e3779b9 | 0), ...lset(5),
        OP.loop, VOID,
          ...lget(5), ...i32c(MEM.KEY_BUF), ...lget(3), ...i32c(31), OP.i32_and, OP.i32_add, ...load8(0), OP.i32_xor,
          ...i32c(0x85ebca6b | 0), OP.i32_mul,
          ...i32c(MEM.NONCE_BUF), ...lget(3), ...i32c(15), OP.i32_and, OP.i32_add, ...load8(0), OP.i32_add,
          ...lget(3), OP.i32_add, ...i32c(7), OP.i32_rotl, ...ltee(5), ...i32c(0xff), OP.i32_and,
          ...lget(4), OP.i32_add, ...i32c(MEM.SBOX), ...lget(3), OP.i32_add, ...load8(0), OP.i32_add, ...i32c(0xff), OP.i32_and, ...lset(4),
          ...i32c(MEM.SBOX), ...lget(3), OP.i32_add, ...load8(0), ...lset(6),
          ...i32c(MEM.SBOX), ...lget(3), OP.i32_add, ...i32c(MEM.SBOX), ...lget(4), OP.i32_add, ...load8(0), ...store8(0),
          ...i32c(MEM.SBOX), ...lget(4), OP.i32_add, ...lget(6), ...store8(0),
          ...lget(3), ...i32c(1), OP.i32_add, ...ltee(3), ...i32c(256), OP.i32_lt_u, OP.br_if, ...uleb(0), OP.end,
        ...i32c(2), ...lset(2), OP.br, ...uleb(3),
      OP.end,
        ...rk(0), ...lset(17), ...rk(4), ...lset(18), ...rk(8), ...lset(19), ...rk(12), ...lset(20),
        ...rk(16), ...lset(21), ...rk(20), ...lset(22), ...rk(24), ...lset(23), ...rk(28), ...lset(24),
        ...rn(0), ...lset(25), ...rn(4), ...lset(26), ...rn(8), ...lset(27), ...rn(12), ...lset(28),
        ...i32c(3), ...lset(2), OP.br, ...uleb(2),
      OP.end,
        ...i32c(0), ...lset(7),
        OP.block, VOID, OP.loop, VOID,
          ...lget(7), ...lget(0), OP.i32_ge_u, OP.br_if, ...uleb(1),
          ...lget(1), ...lget(7), OP.i32_add, ...ltee(8), ...i32c(2), OP.i32_shr_u, ...lset(9),
          ...lget(8), ...i32c(3), OP.i32_and, ...lset(10),
          ...lget(10), OP.i32_eqz, ...lget(7), OP.i32_eqz, OP.i32_or,
          OP.if, VOID,
            ...lget(17), ...lget(25), OP.i32_xor, ...lget(9), OP.i32_xor, ...lset(11),
            ...lget(18), ...lget(26), OP.i32_xor, ...i32c(0x9e3779b9 | 0), OP.i32_xor, ...lset(12),
            ...lget(19), ...lget(27), OP.i32_xor, ...lget(21), OP.i32_xor, ...lset(13),
            ...lget(20), ...lget(28), OP.i32_xor, ...lget(22), OP.i32_xor, ...lget(9), ...i32c(0x27d4eb2d | 0), OP.i32_mul, OP.i32_xor, ...lset(14),
            ...i32c(0), ...lset(15),
            OP.loop, VOID,
              ...lget(11), ...lget(12), OP.i32_add, ...lset(11),
              ...lget(14), ...lget(11), OP.i32_xor, ...i32c(13), OP.i32_rotl, ...lset(14),
              ...lget(13), ...lget(14), OP.i32_add, ...lset(13),
              ...lget(12), ...lget(13), OP.i32_xor, ...i32c(9), OP.i32_rotl, ...lset(12),
              ...lget(11), ...lget(23), OP.i32_add, ...lget(15), OP.i32_add, ...lset(11),
              ...lget(13), ...lget(24), OP.i32_xor,
              ...i32c(MEM.SBOX), ...lget(11), ...lget(14), OP.i32_xor, ...i32c(0xff), OP.i32_and, OP.i32_add, ...load8(0),
              OP.i32_xor, ...lset(13),
              ...lget(15), ...i32c(1), OP.i32_add, ...ltee(15), ...i32c(4), OP.i32_lt_u, OP.br_if, ...uleb(0), OP.end,
            ...lget(11), ...lget(12), OP.i32_xor, ...lget(13), OP.i32_xor, ...lget(14), OP.i32_xor, ...lset(16),
          OP.end,
          ...i32c(MEM.DATA_BUF), ...lget(7), OP.i32_add,
          ...i32c(MEM.DATA_BUF), ...lget(7), OP.i32_add, ...load8(0),
          ...i32c(MEM.SBOX), ...lget(16), ...lget(10), ...i32c(3), OP.i32_shl, OP.i32_shr_u, ...lget(8), OP.i32_xor, ...i32c(0xff), OP.i32_and, OP.i32_add, ...load8(0),
          OP.i32_xor, ...store8(0),
          ...lget(7), ...i32c(1), OP.i32_add, ...lset(7), OP.br, ...uleb(0),
        OP.end, OP.end,
        ...i32c(4), ...lset(2), OP.br, ...uleb(1),
      OP.end, OP.br, ...uleb(1), OP.end, OP.end, ...lget(0), OP.end,
    ]
    return [...uleb(code.length), ...code]
  })()
  const unlockBody = (() => {
    const code = [
      ...uleb(1), ...uleb(4), TYPE_I32,
      ...lget(0), ...i32c(slotMetas.length), OP.i32_ge_u,
      ...lget(1), ...i32c(proofTokenU32 | 0), OP.i32_ne, OP.i32_or,
      OP.if, VOID,
        ...i32c(0), ...lset(4),
        OP.loop, VOID,
          ...i32c(MEM.OUT_SECRET), ...lget(4), OP.i32_add, ...i32c(0), ...store8(0),
          ...lget(4), ...i32c(1), OP.i32_add, ...ltee(4), ...i32c(MEM.OUT_SECRET_CAP), OP.i32_lt_u, OP.br_if, ...uleb(0),
        OP.end,
        ...i32c(0), OP.return,
      OP.end,
      ...i32c(MEM.META_TABLE), ...lget(0), ...i32c(3), OP.i32_shl, OP.i32_add, OP.i32_load, 2, 0, ...lset(2),
      ...i32c(MEM.META_TABLE), ...lget(0), ...i32c(3), OP.i32_shl, OP.i32_add, ...i32c(4), OP.i32_add, OP.i32_load, 2, 0, ...lset(3),
      ...i32c(0), ...lset(4),
      OP.block, VOID, OP.loop, VOID,
        ...lget(4), ...lget(3), OP.i32_ge_u, OP.br_if, ...uleb(1),
        ...lget(1), ...lget(2), ...lget(4), OP.i32_add, ...i32c(3), OP.i32_and, ...i32c(3), OP.i32_shl, OP.i32_shr_u,
        ...i32c(SHARE_MASK_BIAS), ...lget(2), ...lget(4), OP.i32_add, ...i32c(17), OP.i32_mul, OP.i32_add, OP.i32_xor, ...i32c(0xff), OP.i32_and, ...lset(5),
        ...i32c(MEM.OUT_SECRET), ...lget(4), OP.i32_add,
        ...i32c(MEM.SHARE_A), ...lget(2), ...lget(4), OP.i32_add, OP.i32_add, ...load8(0),
        ...i32c(MEM.SHARE_B), ...lget(2), ...lget(4), OP.i32_add, OP.i32_add, ...load8(0), OP.i32_xor,
        ...i32c(MEM.SHARE_C), ...lget(2), ...lget(4), OP.i32_add, OP.i32_add, ...load8(0), OP.i32_xor,
        ...lget(5), OP.i32_xor, ...store8(0),
        ...lget(4), ...i32c(1), OP.i32_add, ...lset(4), OP.br, ...uleb(0),
      OP.end, OP.end, ...lget(3), OP.end,
    ]
    return [...uleb(code.length), ...code]
  })()
  const codeSection = section(10, vec([transformBody, unlockBody]))
  const dataSeg = (offset, buf) => [0x00, ...i32c(offset), OP.end, ...uleb(buf.length), ...buf]
  const dataSection = section(11, vec([
    dataSeg(MEM.SHARE_A, shareA),
    dataSeg(MEM.SHARE_B, shareB),
    dataSeg(MEM.SHARE_C, shareC),
    dataSeg(MEM.META_TABLE, metaTable),
  ]))
  return Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...typeSection, ...funcSection, ...memSection, ...exportSection, ...codeSection, ...dataSection])
}

// ---------- 统一入口：优先 LLVM Clang AOT 编译，无编译器时无缝降级 ----------

function buildPerGameWasmVault({
  secrets,
  proofTokenU32,
  exportNames = null,
  preferClangAot = true,
}) {
  const names = exportNames ? {
    memory: exportNames.memory,
    transform: exportNames.transform,
    unlock: exportNames.unlock,
  } : {
    memory: 'memory',
    transform: 'x_' + crypto.randomBytes(3).toString('hex'),
    unlock: 'u_' + crypto.randomBytes(3).toString('hex'),
  }

  const slotMetas = []
  const flatChunks = []
  let cursor = 0
  for (const buf of secrets) {
    const b = Buffer.from(buf)
    if (b.length > MEM.OUT_SECRET_CAP) throw new Error('WASM vault secret exceeds output buffer size')
    const pad = crypto.randomBytes(4 + (crypto.randomBytes(1)[0] & 7))
    slotMetas.push({ offset: cursor, length: b.length })
    flatChunks.push(b, pad)
    cursor += b.length + pad.length
  }
  const flatSecret = Buffer.concat(flatChunks)
  if (flatSecret.length > 2048) throw new Error('WASM vault secret payload exceeds 2048 bytes')

  const shareA = crypto.randomBytes(flatSecret.length)
  const shareB = crypto.randomBytes(flatSecret.length)
  const shareC = Buffer.alloc(flatSecret.length)
  for (let i = 0; i < flatSecret.length; i += 1) {
    const maskByte = ((proofTokenU32 >>> ((i & 3) * 8)) ^ ((SHARE_MASK_BIAS + i * 17) & 0xff)) & 0xff
    shareC[i] = flatSecret[i] ^ shareA[i] ^ shareB[i] ^ maskByte
  }

  let wasmBytes = null
  let compiler = 'js-emitter'
  if (preferClangAot) {
    const clangBin = findClangWasmCompiler()
    if (clangBin) {
      wasmBytes = compileClangAotWasm({ clangBin, shareA, shareB, shareC, slotMetas, proofTokenU32, names })
      if (wasmBytes) compiler = 'clang-llvm-aot-O3-mba-cff'
    }
  }
  if (!wasmBytes) {
    wasmBytes = compilePureJsFallbackWasm({ shareA, shareB, shareC, slotMetas, proofTokenU32, names })
  }
  return { wasmBytes, exportNames: names, mem: MEM, compiler }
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

module.exports = {
  MEM,
  findClangWasmCompiler,
  vnArx256Reference,
  buildPerGameWasmVault,
  instantiateWasmVault,
}
