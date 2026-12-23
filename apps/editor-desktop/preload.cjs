const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('visunoviaDesktop', {
  platform: 'electron',
  request: (request) => ipcRenderer.invoke('backend:request', request),
  getBackendBaseUrl: () => ipcRenderer.invoke('backend:getBaseUrl'),
  getVoiceServiceStatus: () => ipcRenderer.invoke('voice:getServiceStatus'),
  openVoiceServiceLauncher: () => ipcRenderer.invoke('voice:openServiceLauncher'),
  copyMcpToken: () => ipcRenderer.invoke('mcp:copyToken'),
  openDialog: (options) => ipcRenderer.invoke('dialog:open', options),
  exportGame: (target) => ipcRenderer.invoke('project:export-game', target),
  ...(process.platform === 'win32' && process.arch === 'x64'
    ? { exportNative: () => ipcRenderer.invoke('project:export-native') } : {}),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  setWindowTitle: (title) => ipcRenderer.invoke('window:setTitle', title),
  openFileBrowser: () => ipcRenderer.invoke('window:openFileBrowser'),
  openProjectFromWelcome: (projectPath) => ipcRenderer.invoke('welcome:openProject', projectPath),
  openEditorFromWelcome: () => ipcRenderer.invoke('welcome:openEditor'),
  openPreferencesFromWelcome: () => ipcRenderer.invoke('welcome:openPreferences'),
  executeStageCommand: (command) => ipcRenderer.invoke('stage:window-command', command),
  emitExtensionEvent: (event) => ipcRenderer.invoke('stage:extension-event', event),
  systemCommand: (payload) => ipcRenderer.invoke('system:command', payload),
  setVnScriptExecution: (enabled) => ipcRenderer.invoke('vnscript:setExecution', enabled),
  openPanelWindow: (payload) => ipcRenderer.invoke('panels:open-window', payload),
  dockPanelBack: (payload) => ipcRenderer.invoke('panels:dock-back', payload),
  setPanelAlwaysOnTop: (payload) => ipcRenderer.invoke('panels:set-always-on-top', payload),
  onPanelDockBack: (listener) => {
    const handler = (_event, panelId) => listener(panelId)
    ipcRenderer.on('panels:dock-back', handler)
    return () => ipcRenderer.removeListener('panels:dock-back', handler)
  },
  onPanelFloatingClosed: (listener) => {
    const handler = (_event, panelId) => listener(panelId)
    ipcRenderer.on('panels:floating-closed', handler)
    return () => ipcRenderer.removeListener('panels:floating-closed', handler)
  },
  getProjectTheme: (projectPath) => ipcRenderer.invoke('backend:request', { method: 'GET', url: '/project/theme', params: { projectPath } }),
  saveProjectTheme: (payload) => ipcRenderer.invoke('backend:request', { method: 'PUT', url: '/project/theme', data: payload }),
  notifyReady: () => ipcRenderer.send('renderer:ready'),
  appendConsoleEntry: (entry) => ipcRenderer.send('console:append', entry),
  getConsoleEntries: () => ipcRenderer.invoke('console:getEntries'),
  clearConsoleEntries: () => ipcRenderer.invoke('console:clear'),
  onConsoleEntry: (listener) => {
    const handler = (_event, entry) => listener(entry)
    ipcRenderer.on('console:entry', handler)
    return () => ipcRenderer.removeListener('console:entry', handler)
  },
  onConsoleCleared: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('console:cleared', handler)
    return () => ipcRenderer.removeListener('console:cleared', handler)
  },
  onMcpSceneUpdated: (listener) => {
    const handler = (_event, sceneId) => listener(sceneId)
    ipcRenderer.on('mcp:scene-updated', handler)
    return () => ipcRenderer.removeListener('mcp:scene-updated', handler)
  },
  broadcastThemeState: (payload) => ipcRenderer.invoke('theme:broadcast', payload),
  onThemeUpdated: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('theme:updated', handler)
    return () => ipcRenderer.removeListener('theme:updated', handler)
  },
})
