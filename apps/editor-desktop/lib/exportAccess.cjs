'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { BrowserWindow, dialog } = require('electron')

// 只在主进程读取本次导出的公钥。文件路径和原始读取错误都不经 IPC 返回。
async function chooseRecipientPem(owner) {
  const { canceled, filePaths } = await dialog.showOpenDialog(owner, {
    title: '选择接收方用新版播放器生成的 RSA 公钥',
    properties: ['openFile'],
    filters: [{ name: '接收方公钥', extensions: ['pem'] }],
  })
  if (canceled || !filePaths[0]) return null
  const invalid = new Error('请选择播放器生成的 .pem 公钥文件，文件大小不能超过 2048 字节。')
  if (path.extname(filePaths[0]).toLowerCase() !== '.pem') throw invalid
  try {
    const file = await fs.open(filePaths[0], 'r')
    try {
      const stat = await file.stat()
      if (!stat.isFile() || !stat.size || stat.size > 2048) throw invalid
      const buffer = Buffer.alloc(stat.size + 1)
      const { bytesRead } = await file.read(buffer)
      if (bytesRead !== stat.size) throw invalid
      return buffer.toString('utf8', 0, bytesRead)
    } finally { await file.close() }
  } catch { throw invalid }
}

// 只向本次导出传递认证字符串，编辑器页面和工程设置都不接收它。
function chooseExportAccess(owner, { native = false, sdl3Available = false } = {}) {
  const modal = new BrowserWindow({
    parent: owner,
    modal: true,
    show: false,
    useContentSize: true,
    width: native ? 540 : 478,
    height: native ? 496 : 364,
    resizable: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'exportAccessPreload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  })
  modal.setMenu(null)
  const contents = modal.webContents
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))

  return new Promise((resolve, reject) => {
    let selection = null
    // 仅接收这个模态窗口主框架的提交。直接关闭窗口时取消整个导出。
    contents.ipc.on('editor:submit-export-access', (event, passphrase, windowClass, sdl3, protection, split) => {
      if (event.senderFrame !== contents.mainFrame || selection) return
      if (passphrase !== null && (typeof passphrase !== 'string' || !passphrase.length || passphrase.length > 1024)) return
      if (native) {
        if (!['auto', 'recipient', 'password', 'loose'].includes(protection) || (protection === 'password') !== (passphrase !== null)) return
        if (passphrase !== null && !passphrase.trim()) return
        if (typeof split !== 'boolean' || (split && protection === 'loose')) return
        if (typeof sdl3 !== 'boolean' || (sdl3 && !sdl3Available)) return
        const { checkWindowClass } = require('../../player-desktop/lib/exportNative.cjs')
        try { checkWindowClass(windowClass) }
        catch (error) {
          event.reply('editor:invalid-window-class', error.message)
          return
        }
        selection = {
          passphrase, loose: protection === 'loose', recipientBound: protection === 'recipient', split,
          windowClass, sdl3,
        }
      } else selection = { passphrase }
      modal.close()
    })
    modal.once('closed', () => resolve(selection))
    modal.once('ready-to-show', () => modal.show())
    const fail = () => {
      reject(new Error(native ? '无法加载原生导出设置，请重新导出。' : '无法加载桌面发行设置，请重新导出。'))
      if (!modal.isDestroyed()) modal.destroy()
    }
    contents.once('preload-error', fail)
    const query = native ? { mode: 'native', sdl3: sdl3Available ? '1' : '0' } : {}
    modal.loadFile(path.join(__dirname, 'exportAccess.html'), { query }).catch(fail)
  })
}

module.exports = { chooseExportAccess, chooseRecipientPem }
