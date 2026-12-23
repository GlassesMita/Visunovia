/// <reference types="vite/client" />

import type * as PIXI from 'pixi.js'
import type { EditorConsoleEntry, NativeDialogOptions, StageWindowCommand } from '@/api/backendProvider'

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}

declare global {
  interface Window {
    PIXI: typeof PIXI
    visunoviaDesktop?: {
      platform?: 'electron'
      request<T = unknown>(request: { method: string; url: string; data?: unknown; params?: unknown; headers?: Record<string, string>; timeout?: number }): Promise<{ status: number; data: T }>
      getBackendBaseUrl(): Promise<string>
      copyMcpToken?(): Promise<boolean>
      openDialog(options: NativeDialogOptions): Promise<string | null>
      getVoiceServiceStatus?(): Promise<{ ready: boolean; canLaunch: boolean }>
      openVoiceServiceLauncher?(): Promise<'opened' | 'ready'>
      exportGame?(target?: 'desktop' | 'web' | 'mobile' | 'preview'): Promise<{ outputDir?: string; preview?: boolean } | null>
      exportNative?(): Promise<{ outputDir: string } | null>
      openExternal(url: string): Promise<void>
      setWindowTitle(title: string): Promise<void>
      openFileBrowser(): Promise<void>
      openProjectFromWelcome(projectPath: string): Promise<void>
      openEditorFromWelcome(): Promise<void>
      openPreferencesFromWelcome(): Promise<void>
      executeStageCommand(command: StageWindowCommand): Promise<void>
      emitExtensionEvent(event: { name: string; args?: unknown[]; nodeId?: string }): Promise<void>
      systemCommand?(payload: { name: 'Toast' | 'PowerShell'; args: Record<string, unknown> }): Promise<{ ok: boolean; output?: string; failed?: boolean }>
      setVnScriptExecution?(enabled: boolean): Promise<{ enabled: boolean; error?: string }>
      openPanelWindow?(payload: { panelId: string; title?: string; screenX?: number; screenY?: number; width?: number; height?: number }): Promise<{ ok: boolean; alreadyOpen?: boolean }>
      dockPanelBack?(payload: { panelId: string }): Promise<{ ok: boolean }>
      setPanelAlwaysOnTop?(payload: { panelId: string; alwaysOnTop: boolean }): Promise<{ ok: boolean; alwaysOnTop?: boolean; reason?: string }>
      onPanelDockBack?(listener: (panelId: string) => void): () => void
      onPanelFloatingClosed?(listener: (panelId: string) => void): () => void
      getProjectTheme(projectPath: string): Promise<unknown>
      saveProjectTheme(payload: unknown): Promise<unknown>
      notifyReady(): void
      appendConsoleEntry(entry: EditorConsoleEntry): void
      getConsoleEntries(): Promise<EditorConsoleEntry[]>
      clearConsoleEntries(): Promise<void>
      onConsoleEntry(listener: (entry: EditorConsoleEntry) => void): () => void
      onConsoleCleared(listener: () => void): () => void
      onMcpSceneUpdated(listener: (sceneId: string) => void): () => void
      broadcastThemeState?(payload: { editorThemePack?: string; stageThemePack?: string; customThemePacks?: unknown[]; theme?: string }): Promise<{ ok: boolean }>
      onThemeUpdated?(listener: (payload: { editorThemePack?: string; stageThemePack?: string; customThemePacks?: unknown[]; theme?: string }) => void): () => void
    }
  }
}

declare module '@vue/runtime-core' {
  interface ComponentCustomProperties {
    $pixi: typeof PIXI
  }
}

export {}
