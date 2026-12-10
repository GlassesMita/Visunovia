/// <reference types="vite/client" />

interface PlayerThemeResources {
  css: string
  js: string
}

interface Window {
  visunoviaPlayer?: {
    platform: 'electron'
    windowOp: (payload: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>
    invokeVnScript?: (scriptRef: string | null, eventData: Record<string, unknown>) => Promise<unknown>
    toggleFullscreen: () => Promise<void>
    quit: () => Promise<void>
  }
}
