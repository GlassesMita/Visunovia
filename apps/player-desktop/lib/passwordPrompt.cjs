'use strict'

const path = require('node:path')
const { BrowserWindow, ipcMain } = require('electron')

const CHANNEL = 'player:submit-package-password'

function passwordPrompt(wrongPassword, offlineUnlock = false) {
  const title = offlineUnlock ? '离线解锁游戏' : '输入游戏包口令'
  const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <title>${title}</title><style>
    :root { color-scheme: light dark; font: 15px system-ui; }
    body { margin: 24px; } label, input { display: block; }
    input { box-sizing: border-box; width: 100%; margin: 10px 0 18px; padding: 8px; }
    button { padding: 6px 16px; } .actions { display: flex; gap: 8px; justify-content: end; }
    </style></head><body><form>
    <label for="password">${wrongPassword ? '无法打开游戏包，请检查口令后重试。' : offlineUnlock ? '请输入发行方提供的认证字符串。' : '这个游戏包需要口令。'}</label>
    <input id="password" type="password" autocomplete="off" maxlength="1024" required autofocus>
    ${offlineUnlock ? '<p>验证全程离线。系统安全存储可用时，本机当前用户下次打开此版本无需再输入。</p>' : ''}
    <div class="actions"><button type="button" id="cancel">取消</button><button type="submit">打开游戏</button></div>
    </form></body></html>`
  const window = new BrowserWindow({
    title,
    width: 420,
    height: offlineUnlock ? 310 : 240,
    show: false,
    resizable: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'passwordPromptPreload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })

  return new Promise((resolve, reject) => {
    let submitted = null
    const onSubmit = (event, password) => {
      if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return
      if (password !== null && (typeof password !== 'string' || password.length === 0 || password.length > 1024)) return
      submitted = password
      window.close()
    }
    ipcMain.on(CHANNEL, onSubmit)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.once('closed', () => {
      ipcMain.removeListener(CHANNEL, onSubmit)
      resolve(submitted)
    })
    window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`).catch((error) => {
      reject(error)
      if (!window.isDestroyed()) window.close()
    })
  })
}

module.exports = { passwordPrompt }
