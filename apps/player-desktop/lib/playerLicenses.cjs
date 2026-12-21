'use strict'

// Electron 编辑器将原文放在 app.asar 内，读取时须使用支持 ASAR 的 fs。
const fs = require('node:fs/promises')
const path = require('node:path')

const root = path.resolve(__dirname, '../../..')

async function readPlayerLicenses() {
  return [
    { fileName: 'LICENSE-PLAYER.txt', source: await fs.readFile(path.join(root, 'LICENSE-PLAYER')) },
    { fileName: 'LICENSE-VUE.txt', source: await fs.readFile(path.join(root, 'Visunovia.Player/LICENSE-VUE.txt')) },
  ]
}

// 仅写入新建的发行目录。外部模板可能缺失许可，也可能携带旧版或另附的声明。
async function includePlayerLicenses(directory) {
  for (const { fileName, source } of await readPlayerLicenses()) {
    const target = path.join(directory, fileName)
    const existing = await fs.lstat(target).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (existing) {
      if (!existing.isFile()) throw new Error(`播放器许可路径不是普通文件：${fileName}`)
      const original = await fs.readFile(target)
      if (original.equals(source)) continue
      const backup = path.join(directory, fileName.replace('.txt', '.template.txt'))
      await fs.writeFile(backup, original, { flag: 'wx' })
      await fs.unlink(target)
    }
    await fs.writeFile(target, source, { flag: 'wx' })
  }
}

module.exports = { readPlayerLicenses, includePlayerLicenses }
