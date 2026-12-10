// L3 · 服务层：音频播放（BGM / Mod / 音效 / 语音）。
// 只认「包内相对路径 + 音量」，不关心剧情流程；元素生命周期完全由这里持有，
// 因此语音打断是可靠的（旧实现靠 querySelectorAll 找语音元素，永远找不回来）。
import { assetUrl } from '../core/assets'
import type { MediaTrackSnapshot, PlayerSnapshot } from '../core/api'
import type { PlayerPrefs } from '../state/gameState'

export interface BgmOptions {
  volume?: number
  loop?: boolean
}

export class AudioService {
  private bgm: HTMLAudioElement | null = null
  private mod: HTMLAudioElement | null = null
  private voiceElements: HTMLAudioElement[] = []
  private readonly fading = new Map<HTMLAudioElement, ReturnType<typeof setInterval>>()
  private readonly sounds = new Set<HTMLAudioElement>()

  constructor(private readonly getPrefs: () => PlayerPrefs) {}

  /** 音量归一到 [0,1]；NaN 视为 0 */
  clampVolume(value: number): number {
    return Math.min(1, Math.max(0, Number(value) || 0))
  }

  /** 编辑器里音量默认 1.0（0-1 区间），也兼容 0-100 写法 */
  resolveVolume(value: unknown): number {
    const numeric = Number(value)
    if (!Number.isFinite(numeric)) return 1
    return numeric > 1 ? numeric / 100 : numeric
  }

  setBgmVolume(value: number): void {
    if (this.bgm) this.setTrackVolume(this.bgm, Number(this.bgm.dataset.trackVolume), value)
    if (this.mod) this.setTrackVolume(this.mod, Number(this.mod.dataset.trackVolume), value)
  }

  get isVoicing(): boolean {
    return this.voiceElements.some((voice) => !voice.paused && !voice.ended)
  }

  playBgm(relativePath: string, options: BgmOptions = {}): void {
    this.stopBgm()
    if (!relativePath) return
    const element = this.create('bgm', relativePath)
    this.bgm = element
    element.loop = options.loop !== false
    this.setTrackVolume(element, options.volume ?? 1, this.getPrefs().bgmVolume)
    element.play().catch(() => console.warn('[Visunovia Player] BGM 播放失败:', relativePath))
  }

  stopBgm(fadeSeconds = 0): void {
    const element = this.bgm
    if (!element) return
    this.bgm = null
    if (fadeSeconds > 0) {
      const step = element.volume / Math.max(1, fadeSeconds * 20)
      const timer = setInterval(() => {
        element.volume = Math.max(0, element.volume - step)
        if (element.volume <= 0) {
          clearInterval(timer)
          this.fading.delete(element)
          element.pause()
        }
      }, 50)
      this.fading.set(element, timer)
      return
    }
    element.pause()
  }

  playSfx(relativePath: string, volume?: number): void {
    if (!relativePath) return
    const element = this.create('sfx', relativePath)
    element.volume = this.clampVolume((volume ?? 1) * this.getPrefs().sfxVolume)
    this.sounds.add(element)
    const release = () => this.sounds.delete(element)
    element.addEventListener('ended', release, { once: true })
    element.play().catch(() => {
      release()
      console.warn('[Visunovia Player] 音效播放失败:', relativePath)
    })
  }

  async playVoice(relativePath: string, volume = 1, interrupt = false): Promise<void> {
    if (!relativePath) return
    const element = this.create('voice', relativePath)
    element.volume = this.clampVolume(volume)
    if (interrupt) this.stopVoices()
    this.voiceElements.push(element)
    await new Promise<void>((resolve) => {
      const finish = () => {
        element.removeEventListener('ended', finish)
        element.removeEventListener('pause', finish)
        this.voiceElements = this.voiceElements.filter((item) => item !== element)
        resolve()
      }
      element.addEventListener('ended', finish)
      element.addEventListener('pause', finish)
      element.play().catch(() => {
        finish()
        console.warn('[Visunovia Player] 语音播放失败:', relativePath)
      })
    })
  }

  stopVoices(): void {
    for (const element of this.voiceElements) {
      try {
        element.pause()
        element.currentTime = 0
      } catch {
        // 元素已释放
      }
    }
    this.voiceElements = []
  }

  playMod(relativePath: string, volume = 1, loop = true): void {
    this.stopMod()
    if (!relativePath) return
    const element = this.create('mod', relativePath)
    this.mod = element
    element.loop = loop
    this.setTrackVolume(element, volume, this.getPrefs().bgmVolume)
    element.play().catch(() => console.warn('[Visunovia Player] Mod 播放失败:', relativePath))
  }

  stopMod(): void {
    if (!this.mod) return
    this.mod.pause()
    this.mod = null
  }

  pauseMod(): void {
    this.mod?.pause()
  }

  resumeMod(): void {
    void this.mod?.play().catch(() => {})
  }

  seekMod(position: number): void {
    if (this.mod) this.mod.currentTime = position
  }

  setModVolume(value: number): void {
    if (this.mod) this.setTrackVolume(this.mod, value, this.getPrefs().bgmVolume)
  }

  capture(): NonNullable<PlayerSnapshot['media']> {
    return { bgm: this.captureTrack(this.bgm), mod: this.captureTrack(this.mod) }
  }

  restore(media: PlayerSnapshot['media']): void {
    this.stopAll()
    this.bgm = this.restoreTrack('bgm', media?.bgm)
    this.mod = this.restoreTrack('mod', media?.mod)
  }

  refreshLocalizedAssets(): void {
    const { bgm, mod } = this.capture()
    if (bgm && this.bgm?.src !== new URL(assetUrl(bgm.path), document.baseURI).href) {
      this.stopBgm()
      this.bgm = this.restoreTrack('bgm', bgm)
    }
    if (mod && this.mod?.src !== new URL(assetUrl(mod.path), document.baseURI).href) {
      this.stopMod()
      this.mod = this.restoreTrack('mod', mod)
    }
  }

  stopAll(): void {
    this.stopBgm()
    this.stopMod()
    this.stopVoices()
    for (const sound of this.sounds) sound.pause()
    this.sounds.clear()
    for (const [element, timer] of this.fading) {
      clearInterval(timer)
      element.pause()
    }
    this.fading.clear()
  }

  private setTrackVolume(element: HTMLAudioElement, volume: number, preference: number): void {
    element.dataset.trackVolume = String(this.clampVolume(volume))
    element.volume = this.clampVolume(volume * preference)
  }

  private captureTrack(element: HTMLAudioElement | null): MediaTrackSnapshot | undefined {
    const path = element?.dataset.assetPath
    if (!element || !path || element.ended) return
    return {
      path,
      position: element.currentTime,
      volume: Number(element.dataset.trackVolume),
      loop: element.loop,
      paused: element.paused,
    }
  }

  private restoreTrack(kind: 'bgm' | 'mod', snapshot?: MediaTrackSnapshot): HTMLAudioElement | null {
    if (!snapshot || typeof snapshot.path !== 'string' || !snapshot.path) return null
    const element = this.create(kind, snapshot.path)
    this.setTrackVolume(element, snapshot.volume ?? 1, this.getPrefs().bgmVolume)
    element.loop = snapshot.loop === true
    if (Number.isFinite(snapshot.position) && snapshot.position > 0) element.currentTime = snapshot.position
    if (!snapshot.paused) void element.play().catch(() => {})
    return element
  }

  private create(kind: 'bgm' | 'mod' | 'voice' | 'sfx', relativePath: string): HTMLAudioElement {
    const element = new Audio(assetUrl(relativePath))
    element.dataset.audioKind = kind
    element.dataset.assetPath = relativePath
    return element
  }
}
