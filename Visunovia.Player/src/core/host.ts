// L1 · 平台适配层：Electron 宿主桥（apps/player-desktop/preload.cjs 暴露的 window.visunoviaPlayer）。
// 渲染进程不允许直接碰 Node；窗口/退出这类能力一律经过这里，浏览器调试时退化为空实现。

export interface WindowOpResult {
  ok: boolean
  error?: string
}

export interface WindowOpPayload {
  op: 'create' | 'close' | 'show' | 'hide' | 'move' | 'resize' | 'fullscreen' | 'alwaysOnTop'
  value?: unknown
  x?: unknown
  y?: unknown
  width?: unknown
  height?: unknown
}

export interface PlayerWindowBridge {
  platform: 'electron'
  windowOp: (payload: Record<string, unknown>) => Promise<WindowOpResult>
  invokeVnScript?: (scriptRef: string | null, eventData: Record<string, unknown>) => Promise<unknown>
  toggleFullscreen: () => Promise<void>
  quit: () => Promise<void>
}

function bridge(): PlayerWindowBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.visunoviaPlayer
}

export const playerHost = {
  /** 是否运行在 Electron 宿主内（浏览器直开 vite dev 时为 false） */
  get available(): boolean {
    return Boolean(bridge())
  },

  windowOp(payload: WindowOpPayload): Promise<WindowOpResult> {
    return bridge()?.windowOp(payload as unknown as Record<string, unknown>) ?? Promise.resolve({ ok: false, error: '不在 Electron 宿主内' })
  },
  async invokeVnScript(scriptRef: string, eventData: Record<string, unknown> = {}): Promise<unknown> {
    const host = bridge()
    if (!host?.invokeVnScript) throw new Error('此播放器没有 VNScript 宿主')
    return host.invokeVnScript(scriptRef, eventData)
  },
  async resetVnScripts(): Promise<void> {
    await bridge()?.invokeVnScript?.(null, {})
  },

  toggleFullscreen(): void {
    void bridge()?.toggleFullscreen()
  },

  quit(): void {
    void bridge()?.quit()
  },
}
