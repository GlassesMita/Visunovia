// L4 · 运行时层：GameSession —— 播放器的编排中枢。
//
// 它是「组件能调用的唯一门面」：把状态层（game）、服务层（音频/存档/持久化/主题/程序集）
// 和共享核心（@core = Visunovia.Core）粘在一起，负责剧情流程、场景跳转与读档恢复。
// 分工边界：
//   - @core      只解释场景图，不认识 DOM（编辑器与播放器共用）；
//   - services/  只做能力，不认识剧情；
//   - 本文件只做流程，不直接碰 DOM 之外的浏览器 API（窗口操作走 core/host）。
import * as engine from '@core'
import { playerApi, type PlayerSnapshot, type ScriptCommand } from '../core/api'
import { assetUrl, setAssetLanguage } from '../core/assets'
import { playerHost } from '../core/host'
import { game, savePrefs, type ChoiceOption, type OverlayName, type PlayerPrefs } from '../state/gameState'
import { UI_LANGUAGES, playerText } from '../state/localization'
import { toPlainText } from '../utils/richText.mjs'
import { AssemblyHost } from '../services/assemblies'
import { AudioService } from '../services/audio'
import { AUTOSAVE_SLOT, SaveService } from '../services/saves'
import { PersistentService } from '../services/persistence'
import { NoticeService } from '../services/notice'
import { ThemeService } from '../services/theme'
import { ChoiceGate } from './choiceGate'
import { StoryDelay } from './storyDelay'
import { restorePosition } from './restorePosition'
import { DialogueBox, type DialogueEntry } from './dialogueBox'
import { EventFx } from './eventFx'
import { RollbackLog } from './rollbackLog'
import { projectCharacterEffects, refreshCharacterSprites, resetCharacterEffects } from './characters'
import type { ExpressionPreset } from '../core/api'
import { normalizePlayerInterface } from '../../../Visunovia.Shared/playerInterface'

/** ENG-3：场景跳转允许的最大嵌套层数。成环（A→B→A）由 jumpChain 直接拒绝，
 *  这个上限只用于兜住「很长但不成环」的跳转链，避免把合法的章节串联卡死。 */
const MAX_JUMP_CHAIN = 64

const READ_PREFIX = '__visunovia_read.'

function readKey(sceneId: string, nodeId: string): string {
  const location = JSON.stringify([sceneId, nodeId])
  let hash = 0xcbf29ce484222325n
  for (let index = 0; index < location.length; index += 1) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(location.charCodeAt(index))) * 0x100000001b3n)
  }
  return READ_PREFIX + hash.toString(16)
}

export class GameSession {
  runtime: engine.GameRuntime | null = null
  runner: engine.SceneRunner | null = null
  assemblies: AssemblyHost | null = null

  private readonly notices = new NoticeService()
  private readonly audio = new AudioService(() => game.prefs)
  private readonly saves = new SaveService()
  private readonly persistence = new PersistentService()
  private readonly theme = new ThemeService()
  private readonly choices = new ChoiceGate()
  private readonly delay = new StoryDelay()
  private readonly rollbackLog = new RollbackLog()
  private readonly dialogue: DialogueBox
  private readonly events: EventFx

  private readonly sceneGraphs = new Map<string, engine.NormalizedGraph>()
  private charactersManifest: Array<Record<string, any>> = []
  private expressionPresets: ExpressionPreset[] = []
  private scriptDialogueQueue: Array<{ text: string; speaker: string }> = []
  private pendingCommands?: ScriptCommand[]
  private currentSceneId = ''
  private execution = new AbortController()
  private loadRequest = 0
  private localeRequest = 0
  private cancelInput: (() => void) | null = null
  private currentDialogue: DialogueEntry | null = null
  private currentReadKey = ''
  private readonly readLines = new Set<string>()
  private voicePlayback = 0

  constructor() {
    this.dialogue = new DialogueBox({
      advance: () => this.advance(),
      isVoicing: () => this.audio.isVoicing || Boolean(window.speechSynthesis?.speaking),
    })
    this.events = new EventFx({
      getRuntime: () => this.runtime,
      getAssemblies: () => this.assemblies,
      getCharacters: () => this.charactersManifest,
      audio: this.audio,
      wait: (ms, signal) => this.wait(ms, signal),
      scheduleAutoAdvance: () => this.dialogue.scheduleAutoAdvance(),
    })
  }

  // -----------------------------------------------------------------------
  // 启动
  // -----------------------------------------------------------------------

  async boot(): Promise<void> {
    if (game.booted) return
    try {
      // 测试/自动化通道：URL 带 fast=1 时关闭打字机逐字动画
      if (new URLSearchParams(window.location.search).get('fast') === '1') {
        game.prefs.textSpeed = 0
      }
      const manifest = await playerApi.manifest()
      game.manifest = manifest
      this.runtime = new engine.GameRuntime({ manifest })
      // N-4：先读跨档持久值，脚本/条件在 boot 阶段就能看到解锁状态
      const persistent = await playerApi.persistent().catch(() => ({}))
      for (const [key, value] of Object.entries(persistent)) {
        if (key.startsWith(READ_PREFIX) && value === true) this.readLines.add(key)
        else this.runtime.setPersistent(key, value)
      }

      this.assemblies = new AssemblyHost({
        getVariable: (name) => this.runtime?.variables[name],
        setVariable: (name, value) => this.setVariable(name, value),
        getPersistent: (name) => this.runtime?.persistent[name],
        setPersistent: (name, value) => this.setPersistent(name, value),
        playSfx: (relativePath, volume) => { this.audio.playSfx(relativePath, volume) },
        playBgm: (relativePath, options) => { this.audio.playBgm(relativePath, options) },
        queueDialogue: (text, speaker) => this.scriptDialogueQueue.push({ text, speaker: speaker || '' }),
      })

      const [authorInterface, characters, languages] = await Promise.all([
        playerApi.playerInterface().catch((error: unknown) => {
          console.warn('[Visunovia Player] 无法读取播放器界面:', error)
          return {}
        }),
        playerApi.characters().catch(() => ({ characters: [], expressionPresets: [] })),
        playerApi.localization(this.preferredLanguage()).catch(() => ({
          translations: {} as Record<string, string>,
          languages: [] as string[],
          language: this.preferredLanguage(),
          assetLanguages: [] as string[],
        })),
      ])
      this.charactersManifest = characters.characters || []
      this.expressionPresets = characters.expressionPresets || []
      game.languages = [...new Set([...UI_LANGUAGES, ...languages.languages])].sort()
      const language = this.preferredLanguage(languages.languages)
      const localization = languages.language === language
        ? languages
        : await playerApi.localization(language).catch(() => ({ language, translations: {}, assetLanguages: [] }))
      this.applyLanguage(localization.language, localization.translations, localization.assetLanguages)

      let legacyScript = ''
      if (authorInterface === null) {
        const theme = await playerApi.theme().catch(() => ({ css: '', js: '', html: '' }))
        if (theme.css) this.theme.injectCss(theme.css, (relativePath) => assetUrl(`UI/${relativePath.replace(/^UI\//i, '')}`))
        if (typeof theme.html === 'string') game.customThemeHtml = theme.html
        if (typeof theme.js === 'string') legacyScript = theme.js
      } else {
        game.playerInterface = normalizePlayerInterface(authorInterface)
      }

      await this.assemblies.loadAll()
      await this.assemblies.onBoot()

      game.booted = true
      game.screen = 'title'
      if (legacyScript.trim()) {
        const startup = this.execution
        this.theme.runLegacyScript(legacyScript, {
          screen: 'boot',
          overlay: '',
          booted: false,
          language: game.language,
          title: manifest.title,
          version: manifest.version,
          auto: game.autoMode,
          skip: game.skipMode,
          uiHidden: game.uiHidden,
        }, (action) => {
          if (this.execution !== startup || game.screen !== 'title' || game.overlay) return
          if (action === 'startGame') void this.startGame()
          else this.returnToTitle()
        })
      }
    } catch (error) {
      game.bootError = error instanceof Error ? error.message : String(error)
    }
  }

  disposeLegacyTheme(): void {
    this.theme.disposeScript()
  }

  private preferredLanguage(packLanguages: string[] = [...UI_LANGUAGES]): string {
    if (game.prefs.language) return game.prefs.language
    const detected = navigator.languages || [navigator.language]
    for (const candidate of detected) {
      const code = String(candidate).toLowerCase()
      const match = packLanguages.find((language) => language.toLowerCase() === code)
        ?? packLanguages.find((language) => language.toLowerCase().split('-')[0] === code.split('-')[0])
      if (match) return match
    }
    return packLanguages.includes('zh-CN') ? 'zh-CN' : packLanguages[0] || 'zh-CN'
  }

  async setLanguage(language: string): Promise<void> {
    const request = ++this.localeRequest
    try {
      if (!game.languages.includes(language)) return
      const catalog = await playerApi.localization(language)
      if (request !== this.localeRequest) return
      this.applyLanguage(catalog.language, catalog.translations, catalog.assetLanguages)
      this.setPrefs({ language })
    } catch {
      if (request === this.localeRequest) this.notices.show(playerText('languageFailed'))
    }
  }

  private applyLanguage(language: string, translations: Record<string, string>, assetLanguages?: string[]): void {
    if (!this.runtime) return
    game.language = language
    game.uiCatalog = translations
    document.documentElement.lang = language
    setAssetLanguage(language, assetLanguages)
    this.audio.refreshLocalizedAssets()
    this.events.refreshMovieSource()
    this.runtime.translation = translations
    if (this.currentDialogue) {
      game.dialogue.speaker = this.localizedSpeaker(this.currentDialogue)
      this.dialogue.replaceText(this.localizedLine(this.currentDialogue))
    }
    game.choices = game.choices.map((choice) => ({ ...choice, text: this.localizedLine(choice) }))
    this.refreshHistoryView()
  }

  private localizedLine(entry: { text: string; sourceText?: string; textKey?: string }): string {
    return this.runtime?.t(entry.textKey, entry.sourceText ?? entry.text) ?? entry.text
  }

  characterName(characterId: string, fallback: string): string {
    return this.runtime?.t(characterId ? `character.${characterId}.name` : '', fallback) ?? fallback
  }

  /**
   * 角色名条颜色。
   * 读取 Manifest.resona 里该角色的 color。
   * 没有配置时返回空串，交给主题的默认值。
   */
  characterColor(speaker: string): string {
    const entry = this.findCharacterEntry(speaker)
    const color = String(entry?.color || '').trim()
    return /^#[0-9a-f]{6}$/i.test(color) ? color : ''
  }

  /**
   * 角色所属/职务（供双层铭牌主题显示在主名牌上方）。
   * 读取 Manifest.resona 的 affiliation / role / title。
   */
  characterRole(speaker: string): string {
    const entry = this.findCharacterEntry(speaker) as Record<string, unknown> | undefined
    const role = String(entry?.affiliation || entry?.role || entry?.title || '').trim()
    return role
  }

  /**
   * 角色头像资源路径（供历史记录等界面显示角色头像，读取 Manifest.resona 的 avatar，回退到首个立绘）。
   */
  characterAvatar(speaker: string): string {
    const entry = this.findCharacterEntry(speaker) as Record<string, unknown> | undefined
    const avatar = String(entry?.avatar || '').trim()
    return avatar
  }

  private findCharacterEntry(speaker: string) {
    const name = String(speaker || '').trim()
    if (!name) return undefined
    return this.charactersManifest.find(
      (character) => String(character?.id || '') === name
        || String(character?.displayId || '') === name
        || String(character?.name || '') === name,
    )
  }

  private localizedSpeaker(entry: { speaker: string; speakerId?: string; speakerKey?: string }): string {
    const name = this.characterName(entry.speakerId || '', entry.speaker)
    return this.runtime?.t(entry.speakerKey, name) ?? name
  }

  // -----------------------------------------------------------------------
  // 命令（组件调用）
  // -----------------------------------------------------------------------

  async startGame(): Promise<void> {
    const entry = game.manifest?.entryScene || game.manifest?.scenes?.[0]
    if (!entry) {
      game.bootError = '清单中没有可用场景'
      return
    }
    // BUG-NG-1：开始新游戏必须是一次真正的「新周目」。
    // 旧实现只切 screen 就进场景，于是从标题二次开局的玩家会继承上一周目的
    // 变量、立绘、背景与历史，甚至还能用回退跳回上一周目的节点快照。
    const signal = this.stopExecution()
    await playerHost.resetVnScripts()
    if (signal.aborted) return
    this.rollbackLog.clear()
    this.runtime?.reset()
    game.characters = []
    game.background = ''
    game.historyView = []
    game.dialogue.speaker = ''
    game.dialogue.text = ''
    game.dialogue.typedCount = 0
    game.dialogue.visible = false
    game.fade.active = false
    game.shaking = false
    game.inputPrompt = ''
    game.overlay = ''
    game.screen = 'stage'
    await this.runScene(entry, { signal })
  }

  returnToTitle(): void {
    this.stopExecution()
    this.runtime?.characterSlots.clear()
    game.characters = []
    game.background = ''
    // BUG-ROLLBACK-1：回到标题后旧回退点必须失效，否则新开一局还能回退到上一局
    this.rollbackLog.clear()
    // N-4：回标题前把待写的持久值刷盘，别把最后一条「解锁」丢在内存里
    void this.flushPersistent()
    // ENG-9：fadeScreen(out) 留下的全屏遮罩不能带回标题画面
    game.fade.active = false
    game.shaking = false
    game.screen = 'title'
    game.overlay = ''
    game.choices = []
    game.dialogue.visible = false
  }

  toggleAuto(): void {
    game.autoMode = !game.autoMode
    game.skipMode = false
    if (!game.autoMode) this.dialogue.stopAutoTimer()
    else this.dialogue.scheduleAutoAdvance()
  }

  toggleSkip(): void {
    this.setSkip(!game.skipMode)
  }

  setSkip(active: boolean): void {
    game.skipMode = active
    if (!active) return
    game.autoMode = false
    this.dialogue.stopAutoTimer()
    if (this.dialogue.isWaiting && this.canSkipCurrent()) this.dialogue.skip()
    else if (this.dialogue.isWaiting || game.choices.length || this.cancelInput) game.skipMode = false
  }

  private canSkipCurrent(): boolean {
    return game.prefs.skipUnread || this.readLines.has(this.currentReadKey)
  }

  toggleUiHidden(): void {
    game.uiHidden = !game.uiHidden
  }

  openOverlay(name: OverlayName): void {
    if (name === 'history') {
      this.refreshHistoryView()
    }
    this.dialogue.stopAutoTimer()
    this.choices.pause()
    this.delay.pause()
    game.overlay = name
  }

  closeOverlay(): void {
    if (!game.overlay) return
    if (game.overlay === 'history') this.stopVoicePlayback()
    game.overlay = ''
    this.choices.resume()
    this.delay.resume()
    if (game.skipMode && this.dialogue.isWaiting && this.canSkipCurrent()) this.dialogue.skip()
    else this.dialogue.scheduleAutoAdvance()
  }

  isGalleryUnlocked(unlockKey?: string): boolean {
    return !unlockKey || Boolean(this.runtime?.persistent[unlockKey])
  }

  setPrefs(patch: Partial<PlayerPrefs>): void {
    Object.assign(game.prefs, patch)
    savePrefs(game.prefs)
    this.audio.setBgmVolume(game.prefs.bgmVolume)
    if (patch.selfVoicing === false) window.speechSynthesis?.cancel()
  }

  advance(): void {
    if (game.screen !== 'stage' || game.overlay || game.choices.length || game.busy) return
    if (this.cancelInput) this.cancelInput()
    else if (this.dialogue.advance() === 'resolved') this.stopVoicePlayback()
  }

  choose(index: number): void {
    if (!game.overlay) this.choices.choose(index)
  }

  async quitApp(): Promise<void> {
    await this.flushPersistent()
    playerHost.quit()
  }

  toggleFullscreen(): void {
    playerHost.toggleFullscreen()
  }

  dismissNotice(): void {
    this.notices.dismiss()
  }

  // -----------------------------------------------------------------------
  // 存档（S-1 / S-2）
  // -----------------------------------------------------------------------

  listSaves() {
    return this.saves.list()
  }

  saveToSlot(slot: string) {
    return this.writeSaveToSlot(slot, { auto: false })
  }

  /** 自动存档（进入场景时调用；失败只提示，不打断游戏） */
  async autosave(): Promise<void> {
    if (game.screen !== 'stage') return
    await this.writeSaveToSlot(AUTOSAVE_SLOT, { auto: true })
  }

  async loadFromSlot(slot: string): Promise<boolean> {
    const request = ++this.loadRequest
    const record = await this.saves.read(slot).catch((error: unknown) => {
      if (request === this.loadRequest) {
        this.notices.show(playerText('loadFailed', { reason: error instanceof Error ? error.message : String(error) }))
      }
      return null
    })
    const snapshot = record?.snapshot
    if (request !== this.loadRequest || !snapshot?.sceneId) return false
    const graph = await this.loadGraph(snapshot.sceneId).catch(() => null)
    if (request !== this.loadRequest) return false
    const restored = graph && restorePosition(graph, snapshot, game.manifest?.saveAliases)
    if (!restored) {
      this.notices.show(playerText('savePositionMissing', { scene: snapshot.sceneId }))
      return false
    }
    this.rollbackLog.clear()
    this.resumeFromSnapshot(restored)
    return true
  }

  async deleteSlot(slot: string): Promise<void> {
    await this.saves.remove(slot)
  }

  // S-1：自动存档写独立槽位 `auto`，永远不覆盖玩家的手动存档。
  // S-2：存档带 schemaVersion 由后端负责，前端只负责把失败原因讲清楚。
  private async writeSaveToSlot(slot: string, options: { auto: boolean }): Promise<boolean> {
    if (!this.runner || !this.runtime) return false
    // ENG-4：currentNodeId 是「正在等待」的节点，直接存它会让读档时重放
    // 同一句台词/同一个事件。单出口节点前进一步，多出口节点保持原样（选择未决）。
    const resumeNodeId = this.dialogue.isWaiting && !this.pendingCommands
      ? this.runner.resumePointAfterCurrent() ?? this.runner.currentNodeId
      : this.runner.currentNodeId
    try {
      await this.saves.write({
        slot,
        name: options.auto
          ? `${playerText('autosave')} · ${this.currentSceneId} @ ${this.runner.currentNodeId || 'start'}`
          : `${this.currentSceneId} @ ${this.runner.currentNodeId || 'start'}`,
        sceneId: this.currentSceneId,
        chapter: game.manifest?.title || '',
        auto: options.auto,
        snapshot: this.captureSnapshot(this.currentSceneId, resumeNodeId),
      })
      return true
    } catch (error) {
      this.notices.show(playerText('saveFailed', { reason: error instanceof Error ? error.message : String(error) }))
      return false
    }
  }

  // -----------------------------------------------------------------------
  // 回退（N-2）
  // -----------------------------------------------------------------------

  get canRollback(): boolean {
    return game.rollbackDepth >= 2 && game.screen === 'stage' && !game.busy
  }

  async rollback(): Promise<void> {
    if (!this.canRollback || game.overlay) return
    const target = this.rollbackLog.popBack()
    if (target) this.resumeFromSnapshot(target.snapshot)
  }

  private captureSnapshot(sceneId: string, nodeId: string | null): PlayerSnapshot {
    return {
      sceneId,
      nodeId,
      delayRemainingMs: this.delay.remainingMs,
      pendingCommands: this.pendingCommands,
      runtime: this.runtime?.snapshot(),
      media: {
        ...this.audio.capture(),
        movie: this.events.captureMovie(),
        characterMotions: this.events.captureCharacterMotions(),
      },
    }
  }

  private pushRollbackPoint(sceneId: string, dialogue?: DialogueEntry): void {
    const nodeId = this.runner?.currentNodeId
    if (!nodeId || !this.runtime) return
    const snapshot = this.captureSnapshot(sceneId, nodeId)
    // 核心把当前句放进历史后才交给界面，重跑该节点会写回这一条。
    const history = snapshot.runtime?.history
    if (dialogue?.nodeId && history?.at(-1)?.nodeId === dialogue.nodeId) history.pop()
    this.rollbackLog.push({ snapshot })
  }

  private resumeFromSnapshot(snapshot: PlayerSnapshot): void {
    const runtime = this.runtime
    if (!runtime) return
    const signal = this.stopExecution()
    game.busy = true
    runtime.restore(snapshot.runtime || {})
    refreshCharacterSprites(runtime, this.charactersManifest)
    game.background = runtime.currentBackground || ''
    const previousLine = runtime.history[runtime.history.length - 1]
    game.dialogue.speaker = previousLine ? this.localizedSpeaker(previousLine) : ''
    this.dialogue.replaceText(previousLine ? this.localizedLine(previousLine) : '')
    this.audio.restore(snapshot.media)
    this.events.restoreMovie(snapshot.media?.movie)
    this.events.restoreCharacterMotions(snapshot.media?.characterMotions)
    game.screen = 'stage'
    game.overlay = ''
    void this.runScene(snapshot.sceneId, { resume: snapshot, autosave: false, signal })
  }

  private stopExecution(): AbortSignal {
    resetCharacterEffects()
    ++this.loadRequest
    this.runner?.abort()
    this.runner = null
    this.execution.abort()
    this.cancelInput?.()
    this.dialogue.reset()
    this.choices.cancel()
    this.events.stopMovie()
    this.events.restoreCharacterMotions()
    this.stopVoicePlayback()
    this.audio.stopAll()
    this.scriptDialogueQueue = []
    this.pendingCommands = undefined
    this.currentDialogue = null
    this.currentReadKey = ''
    game.dialogue.visible = false
    game.autoMode = false
    game.skipMode = false
    game.busy = false
    this.execution = new AbortController()
    return this.execution.signal
  }

  // -----------------------------------------------------------------------
  // 场景执行（ENG-3 / ENG-9）
  // -----------------------------------------------------------------------

  private async loadGraph(sceneId: string): Promise<engine.NormalizedGraph> {
    const cached = this.sceneGraphs.get(sceneId)
    if (cached) return cached
    const document = await playerApi.scene(sceneId)
    const graph = engine.normalizeSceneGraph(document, sceneId)
    this.sceneGraphs.set(sceneId, graph)
    return graph
  }

  private async runScene(
    sceneId: string,
    { resume = undefined as PlayerSnapshot | undefined, autosave = true, signal = this.execution.signal, jumpChain = [] as string[] } = {},
  ): Promise<void> {
    if (!this.runtime || !this.assemblies || signal.aborted) return
    const startNodeId = resume?.nodeId ?? null
    game.busy = true
    // ENG-9：fadeScreen(out) 是「全屏不透明遮罩，等一条 fadeScreen(in) 才撤」。
    // 场景一旦跳转/重开，那条 in 永远不会来，玩家就永久黑屏。
    // 进入任何场景前先清掉上一场景遗留的遮罩与震动。
    game.fade.active = false
    game.shaking = false
    this.audio.stopVoices()
    try {
      const graph = await this.loadGraph(sceneId)
      if (signal.aborted) return
      this.currentSceneId = sceneId
      const runner = engine.createSceneRunner({ graph, runtime: this.runtime, driver: this.makeDriver(sceneId, signal, resume) })
      this.runner = runner
      // S-1：进入场景即自动存档（Ren'Py 的自动存档也挂在场景切换点）。
      // 不 await：存档是后台动作，写盘慢不该拖住第一句台词。
      if (autosave) void this.autosave()
      if (autosave || !startNodeId) await this.assemblies.onSceneStart(sceneId)
      if (signal.aborted) return
      const result = await runner.run({ startNodeId })
      if (signal.aborted) return
      if (result.kind === 'terminal') {
        const action = result.action || 'endScene'
        await this.assemblies.onSceneEnd(sceneId, action)
        if (signal.aborted) return
        if (action === 'jumpScene' && result.sceneId) {
          const next = result.sceneId
          // ENG-3：A→jump→B→jump→A 会无限嵌套——每一层都是新 runner、全新的
          // 10 万步预算，永远跑不完且无法取消。用「当前嵌套链」检测成环。
          const chain = [...jumpChain, sceneId]
          if (chain.includes(next) || chain.length >= MAX_JUMP_CHAIN) {
            game.bootError = `场景跳转成环或嵌套过深：${[...chain, next].join(' → ')}`
            console.error('[Visunovia Player]', game.bootError)
            this.notices.show(game.bootError)
            return
          }
          this.runtime.characterSlots.clear()
          game.characters = []
          resetCharacterEffects()
          this.events.restoreCharacterMotions()
          await this.runScene(next, { signal, jumpChain: chain })
          return
        }
        if (action === 'returnToMenu') {
          this.returnToTitle()
          return
        }
        if (action === 'endScene') {
          const order = game.manifest?.scenes || []
          const nextScene = order[order.indexOf(sceneId) + 1]
          if (nextScene) {
            this.runtime.characterSlots.clear()
            game.characters = []
            resetCharacterEffects()
            this.events.restoreCharacterMotions()
            await this.runScene(nextScene, { signal, jumpChain })
            return
          }
          game.screen = 'end'
          return
        }
        game.screen = 'end'
        return
      }
      if (result.kind === 'error') {
        console.error('[Visunovia Player] 场景执行出错:', result.error)
        game.bootError = result.error instanceof Error ? result.error.message : String(result.error ?? '')
        this.notices.show(game.bootError)
      }
    } catch (error) {
      if (!signal.aborted) {
        console.error('[Visunovia Player] 场景加载失败:', error)
        game.bootError = error instanceof Error ? error.message : String(error)
        this.notices.show(game.bootError)
      }
    } finally {
      if (!signal.aborted) game.busy = false
    }
  }

  private makeDriver(sceneId: string, signal: AbortSignal, resume?: PlayerSnapshot): Record<string, unknown> {
    let delayRemainingMs = resume?.delayRemainingMs
    let savedCommands = resume?.pendingCommands
    return {
      showDialogue: (entry: DialogueEntry & { emotion?: string }) => this.showDialogue(entry, sceneId, signal),
      // N-4：引擎写持久值走这里，保证内存与磁盘一致
      setPersistent: (name: string, value: unknown) => this.setPersistent(name, value),
      showChoices: async (options: ChoiceOption[], meta?: { timeoutSeconds?: number; defaultIndex?: number }) => {
        if (signal.aborted) return
        this.stopAtInteraction(sceneId)
        const index = await this.choices.request(options, meta)
        if (!signal.aborted) game.busy = true
        return index
      },
      waitInput: ({ prompt, timeoutSeconds }: { prompt: string; waitMode: string; timeoutSeconds: number }) =>
        this.waitInput(prompt, timeoutSeconds, sceneId, signal),
      applyEvent: (payload: Record<string, any>) => this.events.apply(payload, signal),
      applyCharacterControls: (controls: unknown) => {
        const previous = game.characters
        engine.applyCharacterControls(this.runtime!, controls)
        refreshCharacterSprites(this.runtime!, this.charactersManifest)
        projectCharacterEffects(previous, controls, this.expressionPresets)
      },
      preload: async ({ resourceType, resourcePath }: { resourceType: string; resourcePath: string }) => {
        if (resourcePath) await this.preloadAsset(resourceType, resourcePath, signal).catch(() => {})
      },
      runCustomScript: async ({ nodeId, scriptRef, code, vnScript }: { nodeId: string; scriptRef: string; code: string; vnScript?: string }) => {
        if (signal.aborted) return
        const checkpoint = savedCommands && resume ? resume : this.captureSnapshot(sceneId, nodeId)
        let checkpointRecorded = false
        const say = async (text: string, speaker: string) => {
          if (signal.aborted) return
          if (!checkpointRecorded) this.rollbackLog.push({ snapshot: checkpoint })
          checkpointRecorded = true
          this.runtime?.pushHistory({ scene: sceneId, speaker, text })
          await this.showDialogue({ speaker, text, voices: [] }, sceneId, signal)
        }
        if (savedCommands) {
          const commands = savedCommands
          savedCommands = undefined
          await this.runCommands(commands, say, signal)
          return
        }
        if (vnScript || /\.vnscript$/i.test(scriptRef)) {
          await this.invokeVnScript(vnScript || scriptRef, sceneId, nodeId, say, signal)
          return
        }
        const result = await this.assemblies!.runSceneScript({ nodeId, scriptRef, code, signal })
        if (signal.aborted) return
        const lines = this.scriptDialogueQueue.splice(0).map(({ text, speaker }) => ({ kind: 'say', args: [text, speaker] }))
        await this.runCommands(lines, say, signal)
        if (!result.handled && result.error) console.warn('[Visunovia Player]', result.error)
      },
      delay: (seconds: number) => {
        const duration = Math.min(seconds * 1000, delayRemainingMs ?? Infinity)
        delayRemainingMs = undefined
        return this.delay.wait(duration, signal, Boolean(game.overlay))
      },
      log: (level: string, message: string) => {
        if (level === 'error') console.error('[Visunovia Player]', message)
        else console.warn('[Visunovia Player]', message)
      },
    }
  }

  private async invokeVnScript(
    scriptRef: string,
    sceneId: string,
    nodeId: string,
    say: (text: string, speaker: string) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    const result = await playerHost.invokeVnScript(scriptRef, {
      sceneId,
      nodeId,
      variables: this.runtime?.variables,
      persistent: this.runtime?.persistent,
    }) as { commands?: ScriptCommand[] } | null
    await this.runCommands(result?.commands ?? [], say, signal)
  }

  private async runCommands(
    commands: ScriptCommand[], say: (text: string, speaker: string) => Promise<void>, signal: AbortSignal,
  ): Promise<void> {
    for (const [index, { kind, args }] of commands.entries()) {
      if (signal.aborted) return
      const [first, second] = args
      const key = String(first ?? '')
      switch (kind) {
        case 'say':
          // A save while reading resumes the unconsumed tail without invoking the script twice.
          this.pendingCommands = index + 1 < commands.length ? commands.slice(index + 1) : undefined
          try {
            await say(key, String(second ?? ''))
          } finally {
            if (!signal.aborted) this.pendingCommands = undefined
          }
          break
        case 'setVariable':
          this.setVariable(key, second)
          break
        case 'setPersistent':
          this.setPersistent(key, second)
          break
        case 'playSfx':
          this.audio.playSfx(key, this.audio.resolveVolume(second))
          break
        case 'playBgm':
          this.audio.playBgm(key, { volume: this.audio.resolveVolume(second), loop: args[2] !== false })
          break
      }
    }
  }

  private async showDialogue(entry: DialogueEntry & { emotion?: string }, sceneId: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    if (entry.emotion && this.runtime) refreshCharacterSprites(this.runtime, this.charactersManifest)
    if (entry.nodeId) this.pushRollbackPoint(sceneId, entry)
    this.currentDialogue = entry
    this.currentReadKey = entry.nodeId ? readKey(sceneId, entry.nodeId) : ''
    const skip = game.skipMode && this.canSkipCurrent()
    if (!skip) game.skipMode = false
    game.busy = false
    const speaker = this.localizedSpeaker(entry)
    void this.assemblies?.onDialogue({ scene: sceneId, speaker, text: entry.text })
    if (!skip) {
      if (entry.voices.length) this.replayVoice(entry.voices)
      else this.announceLine(speaker, entry.text)
    }
    const key = this.currentReadKey
    await this.dialogue.show({ ...entry, speaker }, { skip, onRead: () => this.markRead(key) })
    if (!signal.aborted) game.busy = true
  }

  private stopAtInteraction(sceneId: string): void {
    this.pushRollbackPoint(sceneId)
    game.busy = false
    game.skipMode = false
  }

  private async waitInput(prompt: string, timeoutSeconds: number, sceneId: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    this.stopAtInteraction(sceneId)
    game.inputPrompt = prompt
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        this.cancelInput = null
        game.inputPrompt = ''
        resolve()
      }
      const timer = timeoutSeconds > 0 ? setTimeout(finish, timeoutSeconds * 1000) : undefined
      this.cancelInput = finish
    })
    if (!signal.aborted) game.busy = true
  }

  private markRead(key: string): void {
    if (!key || this.readLines.has(key)) return
    this.readLines.add(key)
    this.persistence.queue(key, true)
  }

  private refreshHistoryView(): void {
    game.historyView = (this.runtime?.history || []).slice().reverse().map((entry) => ({
      speaker: this.localizedSpeaker(entry),
      text: this.localizedLine(entry),
      voices: entry.voices,
    }))
  }

  replayVoice(paths: string[]): void {
    this.stopVoicePlayback()
    const playback = this.voicePlayback
    void this.playVoiceSequence(paths, playback)
  }

  private async playVoiceSequence(paths: string[], playback: number): Promise<void> {
    for (const path of paths) {
      if (playback !== this.voicePlayback) return
      await this.audio.playVoice(path, game.prefs.voiceVolume)
    }
  }

  private stopVoicePlayback(): void {
    ++this.voicePlayback
    this.audio.stopVoices()
    if (game.prefs.selfVoicing) window.speechSynthesis?.cancel()
  }

  get canSelfVoice(): boolean {
    return typeof window.speechSynthesis?.speak === 'function'
  }

  announce(text: string): void {
    if (!game.prefs.selfVoicing || !this.canSelfVoice || !text.trim()) return
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = game.language
    utterance.volume = game.prefs.voiceVolume
    window.speechSynthesis.speak(utterance)
  }

  announceLine(speaker: string, text: string): void {
    this.announce([speaker, toPlainText(text)].filter(Boolean).join('. '))
  }

  private setVariable(name: string, value: unknown): void {
    this.runtime?.setVariable(name, value)
    void this.assemblies?.onVariableSet(name, value)
  }

  // N-4：写持久值 → 引擎内存 → 落盘（服务层做 200ms 合并写）
  private setPersistent(name: string, value: unknown): void {
    if (!name) return
    this.runtime?.setPersistent(name, value)
    this.persistence.queue(name, value)
  }

  /** 立即把待写的持久值刷盘（退出/切场景前调用，避免丢最后一条解锁） */
  async flushPersistent(): Promise<void> {
    await this.persistence.flush()
  }

  // -----------------------------------------------------------------------
  // V-1：视频层
  // -----------------------------------------------------------------------

  finishMovie(key?: number): void {
    this.events.finishMovie(key)
  }

  updateMoviePosition(key: number, position: number): void {
    if (game.movie.key === key && Number.isFinite(position)) game.movie.position = position
  }

  stopMovie(): void {
    this.events.stopMovie()
  }

  private async preloadAsset(resourceType: string, relativePath: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    const source = assetUrl(relativePath)
    const type = resourceType.toLowerCase()
    if (['image', 'video', 'audio', 'bgm', 'voice'].includes(type)) {
      const element = type === 'image'
        ? new Image()
        : document.createElement(type === 'video' ? 'video' : 'audio')
      if (element instanceof HTMLMediaElement) element.preload = 'auto'
      await new Promise<void>((resolve) => {
        const ready = type === 'image' ? 'load' : 'loadeddata'
        const finish = () => {
          element.removeEventListener(ready, finish)
          element.removeEventListener('error', finish)
          signal.removeEventListener('abort', finish)
          resolve()
        }
        element.addEventListener(ready, finish)
        element.addEventListener('error', finish)
        signal.addEventListener('abort', finish, { once: true })
        element.src = source
      })
      return
    }
    await (await fetch(source, { signal })).arrayBuffer()
  }

  private wait(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const timer = setTimeout(finish, Math.max(0, ms))
      signal.addEventListener('abort', finish, { once: true })
    })
  }
}

export const gameClient = new GameSession()

/** 视图层通过门面拿到自动存档槽位，避免直接依赖 services/ */
export { AUTOSAVE_SLOT }
