/** Only elapsed play time counts. Menus, saving and restoring must not restart a delay. */
export class StoryDelay {
  private timer?: ReturnType<typeof setTimeout>
  private deadline = 0
  private remaining = 0
  private finish?: () => void

  get remainingMs(): number | undefined {
    if (!this.finish) return undefined
    return this.timer === undefined ? this.remaining : Math.max(1, Math.ceil(this.deadline - performance.now()))
  }

  wait(ms: number, signal: AbortSignal, paused: boolean): Promise<void> {
    if (signal.aborted || !(ms > 0)) return Promise.resolve()
    // Match Story.SetTimeout when converting decimal seconds such as 8.037 to milliseconds.
    this.remaining = Math.max(1, Math.ceil(ms - Number.EPSILON * ms))
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(this.timer)
        signal.removeEventListener('abort', finish)
        this.timer = this.finish = undefined
        resolve()
      }
      this.finish = finish
      signal.addEventListener('abort', finish, { once: true })
      if (!paused) this.resume()
    })
  }

  pause(): void {
    if (this.timer === undefined) return
    this.remaining = this.remainingMs!
    clearTimeout(this.timer)
    this.timer = undefined
  }

  resume(): void {
    if (!this.finish || this.timer !== undefined) return
    this.deadline = performance.now() + this.remaining
    this.timer = setTimeout(this.finish, this.remaining)
  }
}
