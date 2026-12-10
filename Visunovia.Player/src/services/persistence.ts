// L3 · 服务层：跨存档持久值（N-4）。
// 语义：内存立即生效（脚本/条件马上能看到），磁盘 200ms 去抖合并写，
// 退出/回标题时强制 flush，避免丢掉最后一条「解锁」。
import { playerApi } from '../core/api'

const FLUSH_DELAY_MS = 200

export class PersistentService {
  private timer: ReturnType<typeof setTimeout> | null = null
  private pending: Record<string, unknown> = {}

  /** 排队一个持久值；同名键后写覆盖先写 */
  queue(name: string, value: unknown): void {
    if (!name) return
    this.pending[name] = value
    if (this.timer) return
    this.timer = setTimeout(() => { void this.flush() }, FLUSH_DELAY_MS)
  }

  get hasPending(): boolean {
    return Object.keys(this.pending).length > 0
  }

  /** 立即刷盘（退出/切场景/回标题前调用） */
  async flush(): Promise<Record<string, unknown>> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const updates = this.pending
    this.pending = {}
    if (Object.keys(updates).length === 0) return {}
    try {
      return await playerApi.writePersistent(updates)
    } catch (error) {
      console.warn('[Visunovia Player] 持久化写入失败:', error)
      // BUG-PERSIST-1：写盘失败时不能把更新丢掉——否则「解锁」只在内存里，
      // 一旦提前 return / 关窗口就永久丢失。合并回 pending 并排一次重试。
      for (const [key, value] of Object.entries(updates)) {
        if (!(key in this.pending)) this.pending[key] = value
      }
      if (!this.timer) {
        this.timer = setTimeout(() => { void this.flush() }, FLUSH_DELAY_MS * 5)
      }
      return {}
    }
  }
}
