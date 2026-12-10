// Visunovia Player 内嵌密钥材料。
// 说明：.vnpkg 采用混合加密（X25519 ECIES 信封 + AES-256-GCM 内容），只有持有本模块
// 私钥的 Player 才能解开 CEK。私钥以三段 XOR 秘密分享形式硬编码，运行时重组，
// 避免密钥以明文常量出现在二进制中。这是对抗通用解包工具的混淆手段：
// 拥有 Player 二进制并愿意逆向的攻击者最终仍可提取密钥，这是所有本地播放器方案的共同边界。
'use strict'

const REASSEMBLY_ORDER = [2, 0, 1]

function combineShares(shares) {
  const ordered = REASSEMBLY_ORDER.map((index) => Buffer.from(shares[index], 'base64'))
  const length = ordered[0].length
  const combined = Buffer.alloc(length)
  for (let index = 0; index < length; index += 1) {
    combined[index] = ordered[0][index] ^ ordered[1][index] ^ ordered[2][index]
  }
  return combined
}

// 拆分顺序与重组顺序刻意不同，_shareA/_shareB 不是密钥的直接成分
const _shareB = '7HYdkbu8ysOa/wSpCVsuOG2Sbc9NnHG33oymd54k+SUXmOEJy8p48OrcBWFxJMVj'
const _shareC = 'Dq5zQylptM0NC/NixuW6U4+hvjs2rDRnedMstJyobPVDcl0+z8FZVAyABk5AOp6n'
const _shareA = '0vZs05LlewiU35Kly5yQS+omFUFWrwQ3ZEfhCkAvatOGAJZOPIiNo9jHwOkRuaKf'

// X25519 私钥（PKCS#8 DER，48 字节）
const PRIVATE_KEY_DER = () => combineShares([_shareA, _shareB, _shareC])

// 打包端只需要公钥（原始 32 字节），公钥不含秘密
const PUBLIC_KEY_RAW = Buffer.from('5Urt5V0d/JjViha+rVF2zfPInRr8o6lDGAhiUWG4nRQ=', 'base64')

module.exports = { PRIVATE_KEY_DER, PUBLIC_KEY_RAW }
