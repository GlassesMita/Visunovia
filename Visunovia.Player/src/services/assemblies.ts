// L3 · 服务层：自定义 Assembly（程序集）宿主。
// 程序集是打包内 Assemblies/<id>/ 下的 JS 模块（含 assembly.json 清单），
// 以 new Function 沙箱加载，拿到受控的 visunovia API；注册的钩子在引擎事件点回调。
// 场景里的 CustomEventNode 脚本同样经此宿主执行（Electron 技术栈下脚本语言为 JavaScript，
// .csx 为编辑器 C# 语法高亮的历史格式，运行时会给出明确警告）。
import { playerApi, type AssemblyInfo } from '../core/api'
import { assetUrl } from '../core/assets'

export interface AssemblyHooks {
  onBoot?: (api: VisunoviaAssemblyApi) => void | Promise<void>
  onSceneStart?: (payload: { sceneId: string }) => void | Promise<void>
  onSceneEnd?: (payload: { sceneId: string; action: string }) => void | Promise<void>
  onDialogue?: (payload: { scene: string; speaker: string; text: string }) => void | Promise<void>
  onEvent?: (payload: Record<string, any>) => void | Promise<void>
  onVariableSet?: (payload: { name: string; value: unknown }) => void | Promise<void>
}

export interface VisunoviaAssemblyApi {
  registerHooks: (hooks: AssemblyHooks) => void
  log: (message: unknown) => void
  getVar: (name: string) => unknown
  setVar: (name: string, value: unknown) => void
  /** N-4：跨存档、跨周目的持久值（画廊解锁、成就用） */
  getPersistent: (name: string) => unknown
  setPersistent: (name: string, value: unknown) => void
  assetUrl: (relativePath: string) => string
  playSfx: (relativePath: string, volume?: number) => void
  playBgm: (relativePath: string, options?: { volume?: number; loop?: boolean }) => void
  say: (text: string, speaker?: string) => void
}

export interface ScriptRunResult {
  handled: boolean
  error?: string
}

/** 宿主能力：由 runtime 层注入，程序集只能看到这份白名单 */
export interface AssemblyHostContext {
  getVariable: (name: string) => unknown
  setVariable: (name: string, value: unknown) => void
  /** N-4：跨存档、跨周目的持久值 */
  getPersistent: (name: string) => unknown
  setPersistent: (name: string, value: unknown) => void
  playSfx: (path: string, volume?: number) => void
  playBgm: (path: string, options?: { volume?: number; loop?: boolean }) => void
  queueDialogue: (text: string, speaker?: string) => void
}

export class AssemblyHost {
  private hooks: AssemblyHooks[] = []
  private loaded: AssemblyInfo[] = []
  private context: AssemblyHostContext

  constructor(context: AssemblyHostContext) {
    this.context = context
  }

  get count(): number {
    return this.loaded.length
  }

  async loadAll(): Promise<AssemblyInfo[]> {
    this.loaded = await playerApi.assemblies().catch(() => [])
    for (const assembly of this.loaded) {
      try {
        const { code } = await playerApi.assemblyCode(assembly.id)
        const api = this.createApi(`[assembly:${assembly.id}]`)
        const factory = new Function('visunovia', `"use strict";\n${code}`)
        factory(api)
        this.hooks.push(api.__hooks)
      } catch (error) {
        console.warn(`[Visunovia Player] 程序集 ${assembly.id} 加载失败:`, error)
      }
    }
    return this.loaded
  }

  onBoot(): Promise<void> { return this.invoke('onBoot', undefined) }
  onSceneStart(sceneId: string): Promise<void> { return this.invoke('onSceneStart', { sceneId }) }
  onSceneEnd(sceneId: string, action: string): Promise<void> { return this.invoke('onSceneEnd', { sceneId, action }) }
  onDialogue(payload: { scene: string; speaker: string; text: string }): Promise<void> { return this.invoke('onDialogue', payload) }
  onEvent(payload: Record<string, any>): Promise<void> { return this.invoke('onEvent', payload) }
  onVariableSet(name: string, value: unknown): Promise<void> { return this.invoke('onVariableSet', { name, value }) }

  // CustomEventNode 脚本执行：返回是否被处理
  async runSceneScript(payload: { nodeId: string; scriptRef: string; code: string; signal?: AbortSignal }): Promise<ScriptRunResult> {
    const code = payload.code || ''
    if (!code.trim()) return { handled: true }
    if (/\.csx$/i.test(payload.scriptRef || '')) {
      return { handled: false, error: `脚本 ${payload.scriptRef} 是 C# 语法（.csx）。当前 Player 为 Electron 技术栈，自定义事件脚本请使用 JavaScript（.actelia/.js）。` }
    }
    try {
      const api = this.createApi(`[script:${payload.nodeId}]`, payload.signal)
      const factory = new Function('visunovia', `"use strict";\n${code}`)
      const result = factory(api)
      if (result instanceof Promise) await result
      return { handled: true }
    } catch (error) {
      return { handled: false, error: `自定义脚本执行失败: ${error instanceof Error ? error.message : error}` }
    }
  }

  private createApi(logPrefix: string, signal?: AbortSignal): VisunoviaAssemblyApi & { __hooks: AssemblyHooks } {
    const collected: AssemblyHooks = {}
    const api: VisunoviaAssemblyApi & { __hooks: AssemblyHooks } = {
      __hooks: collected,
      registerHooks: (hooks) => Object.assign(collected, hooks || {}),
      log: (message) => console.log(logPrefix, message),
      getVar: (name) => signal?.aborted ? undefined : this.context.getVariable(name),
      setVar: (name, value) => {
        if (!signal?.aborted) this.context.setVariable(name, value)
      },
      getPersistent: (name) => signal?.aborted ? undefined : this.context.getPersistent(name),
      setPersistent: (name, value) => {
        if (!signal?.aborted) this.context.setPersistent(name, value)
      },
      assetUrl,
      playSfx: (relativePath, volume) => {
        if (!signal?.aborted) this.context.playSfx(relativePath, volume)
      },
      playBgm: (relativePath, options) => {
        if (!signal?.aborted) this.context.playBgm(relativePath, options)
      },
      say: (text, speaker) => {
        if (!signal?.aborted) this.context.queueDialogue(text, speaker)
      },
    }
    return api
  }

  private async invoke(name: keyof AssemblyHooks, payload: unknown): Promise<void> {
    for (const hooks of this.hooks) {
      const handler = hooks[name]
      if (!handler) continue
      try {
        await (handler as (value: unknown) => unknown)(payload)
      } catch (error) {
        console.warn(`[Visunovia Player] 程序集钩子 ${String(name)} 执行失败:`, error)
      }
    }
  }
}
