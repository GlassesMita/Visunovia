const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('visunoviaPlayer', {
  platform: 'electron',
  windowOp: (payload) => ipcRenderer.invoke('player:window-op', payload),
  invokeVnScript: (scriptRef, eventData) => ipcRenderer.invoke('player:invoke-vnscript', scriptRef, eventData),
  toggleFullscreen: () => ipcRenderer.invoke('player:toggle-fullscreen'),
  quit: () => ipcRenderer.invoke('player:quit'),
})
