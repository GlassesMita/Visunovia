// L4 · 运行时层：回退栈（N-2）。
//
// 每次显示一句台词前压一个「进入该节点时」的运行时快照。
// 回退 = 丢弃当前这句 + 取出上一句的快照并重跑，因此变量、立绘、背景都会
// 回到那一刻（这正是 Ren'Py 回退与「重读历史文本」的区别）。
//
// 只留最近 100 句：足够覆盖一段对话，又不会把运行时快照堆成内存泄漏。
import { game } from '../state/gameState'
import type { PlayerSnapshot } from '../core/api'

export interface RollbackPoint {
  snapshot: PlayerSnapshot
}

const MAX_ROLLBACK_POINTS = 100

export class RollbackLog {
  private points: RollbackPoint[] = []

  get depth(): number {
    return this.points.length
  }

  get canRollback(): boolean {
    return this.points.length >= 2
  }

  push(point: RollbackPoint): void {
    this.points.push(point)
    if (this.points.length > MAX_ROLLBACK_POINTS) this.points.shift()
    game.rollbackDepth = this.points.length
  }

  /** 丢掉当前这句，取出上一句的回退点（重跑时 showDialogue 会重新压入，栈保持一致） */
  popBack(): RollbackPoint | null {
    this.points.pop()
    const target = this.points.pop() ?? null
    game.rollbackDepth = this.points.length
    return target
  }

  clear(): void {
    this.points = []
    game.rollbackDepth = 0
  }
}
