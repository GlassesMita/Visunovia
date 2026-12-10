// L3 · 服务层：一次性提示条（读档失败、存档位置失效等）。
// 旧实现散落在 GameClient 里，这里独立出来，任何服务都能提示而不必依赖会话对象。
import { game } from '../state/gameState'

const NOTICE_DURATION_MS = 4000

export class NoticeService {
  private timer: ReturnType<typeof setTimeout> | null = null

  /** 显示一次性提示，4 秒后自动消失；空消息等于清屏 */
  show(message: string): void {
    game.notice = String(message || '')
    if (this.timer) clearTimeout(this.timer)
    if (!game.notice) return
    this.timer = setTimeout(() => {
      game.notice = ''
      this.timer = null
    }, NOTICE_DURATION_MS)
    console.warn('[Visunovia Player]', game.notice)
  }

  dismiss(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    game.notice = ''
  }
}
