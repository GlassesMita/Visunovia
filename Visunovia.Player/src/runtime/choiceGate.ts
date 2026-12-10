// L4 · 运行时层：选项与限时倒计时（N-3）。
// 倒计时归零时按作者指定的默认项推进；默认项不可用时退到第一个可用项，绝不卡死。
import { game, type ChoiceOption } from '../state/gameState'

export interface ChoiceMeta {
  timeoutSeconds?: number
  defaultIndex?: number
}

const COUNTDOWN_TICK_MS = 200

export class ChoiceGate {
  private resolver: ((index: number) => void) | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private deadline = 0
  private remainingMs = 0
  private defaultIndex = 0

  get active(): boolean {
    return this.resolver !== null
  }

  request(options: ChoiceOption[], meta: ChoiceMeta = {}): Promise<number> {
    game.choices = options
    return new Promise<number>((resolve) => {
      this.resolver = resolve
      this.remainingMs = Math.max(0, (meta.timeoutSeconds ?? 0) * 1000)
      this.defaultIndex = meta.defaultIndex ?? 0
      game.choiceCountdown = Math.ceil(this.remainingMs / 1000)
      if (!game.overlay) this.resume()
    })
  }

  choose(index: number): void {
    const resolver = this.resolver
    if (!resolver || !game.choices.some((option) => option.available && option.index === index)) return
    this.stopCountdown()
    game.choices = []
    this.resolver = null
    resolver(index)
  }

  /** 离开场景/回标题：丢弃未决选项与倒计时（调用方已中止运行器） */
  cancel(): void {
    const resolver = this.resolver
    this.stopCountdown()
    game.choices = []
    this.resolver = null
    resolver?.(0)
  }

  pause(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
    this.remainingMs = Math.max(1, this.deadline - Date.now())
    game.choiceCountdown = Math.ceil(this.remainingMs / 1000)
  }

  resume(): void {
    if (this.timer || !this.active || !(this.remainingMs > 0)) return
    this.deadline = Date.now() + this.remainingMs
    this.timer = setInterval(() => this.tick(), COUNTDOWN_TICK_MS)
  }

  private tick(): void {
    const left = Math.max(0, Math.ceil((this.deadline - Date.now()) / 1000))
    game.choiceCountdown = left
    if (left > 0) return
    const target = game.choices.find((option) => option.index === this.defaultIndex && option.available)
      ?? game.choices.find((option) => option.available)
    if (target) this.choose(target.index)
    else this.cancel()
  }

  private stopCountdown(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    game.choiceCountdown = 0
    this.deadline = 0
    this.remainingMs = 0
  }
}
