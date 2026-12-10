// L4 · 运行时层：事件效果落地（ENG-9 / V-1 / V-2）。
// 引擎产出的是「事件载荷」，这里是唯一把它翻译成画面/声音/窗口动作的地方。
// 每个分支都保持可等待：淡入淡出、镜头震动、视频都会阻塞到完成再继续剧情。
import type { GameRuntime } from '@core'
import type { CharacterTransform, CharacterMotionSnapshot, MovieSnapshot } from '../core/api'
import { assetUrl } from '../core/assets'
import { playerHost, type WindowOpPayload } from '../core/host'
import { game } from '../state/gameState'
import type { AssemblyHost } from '../services/assemblies'
import type { AudioService } from '../services/audio'
import { findSlotByCharacterId, mirrorCharacters, upsertCharacterSlot } from './characters'

export interface EventFxContext {
  getRuntime: () => GameRuntime | null
  getAssemblies: () => AssemblyHost | null
  getCharacters: () => Array<Record<string, any>>
  audio: AudioService
  wait: (ms: number, signal: AbortSignal) => Promise<void>
  scheduleAutoAdvance: () => void
}

const WINDOW_OP: Record<string, WindowOpPayload['op']> = {
  createWindow: 'create',
  closeWindow: 'close',
  showWindow: 'show',
  hideWindow: 'hide',
  moveWindow: 'move',
  resizeWindow: 'resize',
  setWindowAlwaysOnTop: 'alwaysOnTop',
}

interface MotionStep extends Partial<CharacterTransform> {
  durationMs: number
  easing?: string
}

interface MotionTrack {
  characterId: string
  steps: MotionStep[]
}

const DEFAULT_TRANSFORM: CharacterTransform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }
const MOTION_VALUES = ['x', 'y', 'scale', 'rotation', 'opacity'] as const

function transformWith(base: CharacterTransform, updates: Partial<CharacterTransform>): CharacterTransform {
  const result = { ...base }
  for (const key of MOTION_VALUES) {
    const value = updates[key]
    if (typeof value === 'number' && Number.isFinite(value)) result[key] = value
  }
  return result
}

export class EventFx {
  private movieResolver: (() => void) | null = null
  private nextMovieKey = 0

  constructor(private readonly ctx: EventFxContext) {}

  async apply(payload: Record<string, any>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    void this.ctx.getAssemblies()?.onEvent(payload)
    const subType = String(payload.subType || '')
    const audio = this.ctx.audio

    switch (subType) {
      case 'playBgm':
        audio.playBgm(String(payload.bgmPath || ''), { volume: audio.resolveVolume(payload.volume), loop: payload.loop !== false })
        break
      case 'stopBgm':
        audio.stopBgm(Number(payload.fadeOutDuration) || 0)
        break
      case 'playMod':
        audio.playMod(String(payload.modPath || ''), audio.resolveVolume(payload.volume), payload.loop !== false)
        break
      case 'stopMod':
        audio.stopMod()
        break
      case 'pauseMod':
        audio.pauseMod()
        break
      case 'resumeMod':
        audio.resumeMod()
        break
      case 'seekMod':
        audio.seekMod(Number(payload.position) || 0)
        break
      case 'setModVolume':
        audio.setModVolume(audio.resolveVolume(payload.volume))
        break
      case 'playSfx':
        audio.playSfx(String(payload.sfxPath || ''), audio.resolveVolume(payload.volume))
        break
      case 'playVoice':
        void audio.playVoice(String(payload.voicePath || ''), game.prefs.voiceVolume, true)
        break
      // V-1：视频播放（阻塞到播完/点击跳过；loop=true 时不阻塞）
      case 'playMovie':
        await this.playMovie(String(payload.moviePath || ''), payload.loop === true, payload.skippable !== false)
        break
      case 'stopMovie':
        this.stopMovie()
        break
      case 'changeBackground':
        await this.changeBackground(String(payload.imagePath || ''), String(payload.transition || 'fade'), Number(payload.duration ?? 1), signal)
        break
      case 'showCharacter':
        this.showCharacter(payload)
        break
      case 'hideCharacter':
        this.hideCharacter(String(payload.characterId || ''))
        break
      case 'animateCharacter':
        if (Array.isArray(payload.tracks)) {
          await Promise.all(payload.tracks.map((track: MotionTrack) => this.animateCharacter(track, signal)))
        }
        break
      case 'cameraShake': {
        game.shaking = true
        await this.ctx.wait((Number(payload.duration) || 0.5) * 1000, signal)
        if (!signal.aborted) game.shaking = false
        break
      }
      case 'setLocation': {
        game.location = String(payload.mapName ?? payload.location ?? '').trim()
        break
      }
      case 'fadeScreen': {
        game.fade.color = String(payload.color || '#000000')
        game.fade.mode = String(payload.fadeType || 'out') === 'in' ? 'in' : 'out'
        game.fade.active = true
        await this.ctx.wait((Number(payload.duration) || 1) * 1000, signal)
        if (!signal.aborted && game.fade.mode === 'in') game.fade.active = false
        break
      }
      case 'createWindow':
      case 'closeWindow':
      case 'showWindow':
      case 'hideWindow':
      case 'moveWindow':
      case 'resizeWindow':
      case 'setWindowAlwaysOnTop': {
        await playerHost.windowOp({
          op: WINDOW_OP[subType],
          value: payload.alwaysOnTop ?? true,
          x: payload.x,
          y: payload.y,
          width: payload.width,
          height: payload.height,
        }).catch(() => ({ ok: false }))
        break
      }
      default:
        console.warn('[Visunovia Player] 未处理的事件子类型:', subType)
    }
    if (!signal.aborted) this.ctx.scheduleAutoAdvance()
  }

  /** 播放器 UI 调：视频结束或玩家点击跳过 */
  finishMovie(key = game.movie.key): void {
    if (key !== game.movie.key) return
    const resolver = this.movieResolver
    this.movieResolver = null
    resolver?.()
    game.movie = { src: '', path: '', position: 0, loop: false, skippable: true, key: 0 }
  }

  stopMovie(): void {
    this.finishMovie()
  }

  captureMovie(): MovieSnapshot | undefined {
    const { path, position, loop, skippable } = game.movie
    if (path && loop) return { path, position, skippable }
  }

  restoreMovie(snapshot?: MovieSnapshot): void {
    this.stopMovie()
    if (typeof snapshot?.path === 'string' && snapshot.path) {
      this.showMovie(snapshot.path, true, snapshot.skippable !== false, snapshot.position)
    }
  }

  refreshMovieSource(): void {
    if (game.movie.path) game.movie.src = assetUrl(game.movie.path)
  }

  captureCharacterMotions(): Record<string, CharacterMotionSnapshot> {
    return Object.fromEntries(Object.entries(game.characterMotions).map(([slot, motion]) => [
      slot, { characterId: motion.characterId, transform: { ...motion.transform } },
    ]))
  }

  restoreCharacterMotions(motions?: Record<string, CharacterMotionSnapshot>): void {
    game.characterMotions = {}
    for (const { slot, characterId } of game.characters) {
      const motion = motions?.[slot]
      if (motion?.characterId !== characterId || !motion.transform) continue
      game.characterMotions[slot] = {
        characterId,
        transform: transformWith(DEFAULT_TRANSFORM, motion.transform),
        durationMs: 0,
        easing: 'linear',
      }
    }
  }

  private async animateCharacter(track: MotionTrack, signal: AbortSignal): Promise<void> {
    const runtime = this.ctx.getRuntime()
    if (!runtime || signal.aborted) return
    const slot = findSlotByCharacterId(runtime, track.characterId)
    if (!slot) return
    const prior = game.characterMotions[slot]
    let transform = prior?.characterId === track.characterId ? prior.transform : DEFAULT_TRANSFORM
    for (const step of track.steps) {
      const durationMs = step.durationMs
      transform = transformWith(transform, step)
      game.characterMotions[slot] = { characterId: track.characterId, transform, durationMs, easing: step.easing || 'linear' }
      await this.ctx.wait(durationMs, signal)
      if (signal.aborted) return
    }
    game.characterMotions[slot] = { characterId: track.characterId, transform, durationMs: 0, easing: 'linear' }
  }

  private showCharacter(payload: Record<string, any>): void {
    const runtime = this.ctx.getRuntime()
    if (!runtime) return
    upsertCharacterSlot(runtime, payload, this.ctx.getCharacters())
  }

  private hideCharacter(characterId: string): void {
    const runtime = this.ctx.getRuntime()
    if (!runtime) return
    const slot = findSlotByCharacterId(runtime, characterId)
    if (!slot) return
    runtime.characterSlots.delete(slot)
    delete game.characterMotions[slot]
    mirrorCharacters(runtime)
  }

  private async changeBackground(imagePath: string, transition: string, duration: number, signal: AbortSignal): Promise<void> {
    if (this.ctx.getRuntime()) this.ctx.getRuntime()!.currentBackground = imagePath
    if (transition === 'fade' && duration > 0) {
      game.fade.color = '#000000'
      game.fade.mode = 'out'
      game.fade.active = true
      await this.ctx.wait(250, signal)
      if (signal.aborted) return
      game.background = imagePath
      await this.ctx.wait(250, signal)
      if (signal.aborted) return
      game.fade.mode = 'in'
      await this.ctx.wait(Math.max(0, (duration - 0.5) * 1000), signal)
      if (!signal.aborted) game.fade.active = false
      return
    }
    game.background = imagePath
  }

  private async playMovie(moviePath: string, loop: boolean, skippable: boolean): Promise<void> {
    if (!moviePath) return
    this.stopMovie()
    this.showMovie(moviePath, loop, skippable)
    // 循环播放（动态背景/待机动画）不阻塞剧情
    if (loop) return
    // 跳过模式下不等待视频
    if (game.skipMode && skippable) {
      this.stopMovie()
      return
    }
    await new Promise<void>((resolve) => {
      this.movieResolver = resolve
    })
  }

  private showMovie(path: string, loop: boolean, skippable: boolean, position = 0): void {
    game.movie = { src: assetUrl(path), path, position, loop, skippable, key: ++this.nextMovieKey }
  }
}
