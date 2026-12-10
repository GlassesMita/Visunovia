// L4 · 运行时层：对话框 / 打字机 / 自动播放节奏。
// 只负责「这一句怎么显示、什么时候算说完」，剧情推进的守卫（overlay、选项、场景）
// 由 GameSession 把关，避免对话框知道太多。
import { countVisibleChars } from '../utils/richText.mjs'
import { game } from '../state/gameState'

export interface DialogueEntry {
  speaker: string
  speakerId?: string
  speakerKey?: string
  text: string
  voices: string[]
  nodeId?: string
  textKey?: string
  sourceText?: string
}

export interface DialogueBoxHooks {
  /** 自动播放到点后回调会话推进（会话会重新做场景/遮罩守卫） */
  advance: () => void
  isVoicing: () => boolean
}

export type AdvanceOutcome = 'typing' | 'resolved' | 'idle'

export class DialogueBox {
  private timer: ReturnType<typeof setInterval> | null = null
  private autoTimer: ReturnType<typeof setTimeout> | null = null
  private totalVisible = 0
  private resolver: (() => void) | null = null
  private onRead: (() => void) | null = null

  constructor(private readonly hooks: DialogueBoxHooks) {}

  get isTyping(): boolean {
    return game.dialogue.typing
  }

  get isWaiting(): boolean {
    return this.resolver !== null
  }

  /** 显示一句台词；返回的 Promise 在玩家推进时 resolve */
  show(entry: DialogueEntry, { skip, onRead }: { skip: boolean; onRead: () => void }): Promise<void> {
    game.dialogue.speaker = entry.speaker
    game.dialogue.text = entry.text
    game.dialogue.visible = true
    return new Promise<void>((resolve) => {
      this.resolver = resolve
      this.onRead = onRead
      this.startTypewriter(entry.text)
      if (skip) this.skip()
      else if (!game.dialogue.typing) this.scheduleAutoAdvance()
    })
  }

  skip(): void {
    this.finishTypewriter()
    this.stopAutoTimer()
    this.autoTimer = setTimeout(() => {
      if (game.skipMode) this.hooks.advance()
    }, 16)
  }

  replaceText(text: string): void {
    game.dialogue.text = text
    this.totalVisible = countVisibleChars(text)
    this.finishTypewriter()
  }

  /** 推进一次：打字机未完则补完，否则释放等待中的 Promise */
  advance(): AdvanceOutcome {
    if (game.dialogue.typing) {
      this.finishTypewriter()
      return 'typing'
    }
    const resolve = this.resolver
    this.resolver = null
    if (!resolve) return 'idle'
    this.stopAutoTimer()
    this.onRead?.()
    this.onRead = null
    resolve()
    return 'resolved'
  }

  /** 立刻补完当前句（跳过/点击时使用） */
  finishTypewriter(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    game.dialogue.typing = false
    game.dialogue.typedCount = this.totalVisible
    // ENG-7：自动模式必须在「打字机结束」时排下一次自动推进。
    // 旧实现只在 advanceResolver 里排，而 advance() 命中 typing 分支时
    // 会先补完打字机再 return，计时器就此丢失 → 自动播放停在这一句。
    if (game.autoMode && !game.skipMode && game.screen === 'stage' && !game.overlay && !game.choices.length) {
      this.scheduleAutoAdvance()
    }
  }

  /** 清掉打字机与自动播放计时器（回标题/读档时避免旧计时器继续推进新剧情） */
  reset(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.stopAutoTimer()
    game.dialogue.typing = false
    const resolve = this.resolver
    this.resolver = null
    this.onRead = null
    resolve?.()
  }

  scheduleAutoAdvance(): void {
    this.stopAutoTimer()
    if (!game.autoMode || !this.isWaiting || game.overlay || game.dialogue.typing) return
    const advanceWhenReady = () => {
      if (this.hooks.isVoicing()) this.autoTimer = setTimeout(advanceWhenReady, 100)
      else this.hooks.advance()
    }
    this.autoTimer = setTimeout(advanceWhenReady, Math.max(200, game.prefs.autoSpeed))
  }

  stopAutoTimer(): void {
    if (this.autoTimer) {
      clearTimeout(this.autoTimer)
      this.autoTimer = null
    }
  }

  private startTypewriter(text: string): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    // N-1：按**可见字符**计数，而不是字符串长度——否则 `**粗**` 会先显示两个星号，
    // 且注音/标记字符会让打字机多走好几拍。
    const total = countVisibleChars(text)
    this.totalVisible = total
    if (game.prefs.textSpeed <= 0) {
      game.dialogue.typedCount = total
      game.dialogue.typing = false
      return
    }
    let shown = 0
    game.dialogue.typing = true
    game.dialogue.typedCount = 0
    this.timer = setInterval(() => {
      shown += 1
      game.dialogue.typedCount = shown
      if (shown >= total) this.finishTypewriter()
    }, game.prefs.textSpeed)
  }
}
