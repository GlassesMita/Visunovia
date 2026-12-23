// L2 · 状态层：全局响应式游戏状态（纯数据 + 派生类型，不含副作用）。
// 视图只读这份状态；写入口一律是 runtime 层的命令方法（advance/choose/setPrefs…），
// 这样「状态从哪来」始终只有一条路径，便于测试与调试。
import { reactive } from 'vue'
import type { CharacterMotionSnapshot, Manifest } from '../core/api'
import { readStoredJson, writeStoredJson } from '../core/storage'
import type { PlayerInterfaceDocument } from '../../../Visunovia.Shared/playerInterface'

export type ScreenName = 'boot' | 'title' | 'stage' | 'end'
export type OverlayName = '' | 'gamemenu' | 'save' | 'load' | 'history' | 'prefs' | 'gallery'

export interface CharacterView {
  slot: string
  characterId: string
  displayName: string
  sprite: string
  expression: string
  position: string
  /** V-2：立绘补间（none/fade/slide/zoom），由 showCharacter 事件携带 */
  transition: string
  /** V-2：补间时长（毫秒） */
  duration: number
}

export interface CharacterMotion extends CharacterMotionSnapshot {
  durationMs: number
  easing: string
}

export interface CharacterEffect {
  id: number
  mode: string
  seconds: number
  actor: CharacterView
  exiting: boolean
}

export interface ExpressionOverlay {
  id: number
  slot: string
  seconds: number
  scale: number
  corner: string
  ratio: number
  layers: Array<{ image: string; style: Record<string, string | number> }>
}

export interface PlayerPrefs {
  textSpeed: number
  autoSpeed: number
  bgmVolume: number
  sfxVolume: number
  voiceVolume: number
  language: string
  skipUnread: boolean
  selfVoicing: boolean
}

export interface DialogueState {
  speaker: string
  text: string
  typedCount: number
  visible: boolean
  typing: boolean
}

export interface ChoiceOption {
  index: number
  text: string
  available: boolean
  textKey?: string
  sourceText?: string
}

export interface HistoryEntry {
  speaker: string
  text: string
  voices?: string[]
  textKey?: string
  sourceText?: string
}

export const PREFS_KEY = 'visunovia-player-prefs'

export const DEFAULT_PREFS: PlayerPrefs = {
  textSpeed: 18,
  autoSpeed: 1600,
  bgmVolume: 0.8,
  sfxVolume: 0.9,
  voiceVolume: 1,
  language: '',
  skipUnread: false,
  selfVoicing: false,
}

export function loadPrefs(): PlayerPrefs {
  return { ...DEFAULT_PREFS, ...readStoredJson<Partial<PlayerPrefs>>(PREFS_KEY, {}) }
}

export function savePrefs(prefs: PlayerPrefs): void {
  writeStoredJson(PREFS_KEY, prefs)
}

export const game = reactive({
  booted: false,
  bootError: '',
  /** 轻量提示条：读档失败、存档版本不兼容、存档位置失效等一次性消息 */
  notice: '',
  /** N-2：可回退的台词数（<2 表示没有可回退的历史） */
  rollbackDepth: 0,
  /** V-1：视频层（OP/ED/过场）。src 为空表示当前没有视频。 */
  movie: { src: '', path: '', position: 0, loop: false, skippable: true, key: 0 },
  manifest: null as Manifest | null,
  screen: 'boot' as ScreenName,
  overlay: '' as OverlayName,
  busy: false,
  customThemeHtml: '',
  playerInterface: null as PlayerInterfaceDocument | null,

  background: '',
  /** 舞台左上角地点牌内容；空字符串表示不显示 */
  location: '',
  characters: [] as CharacterView[],
  characterMotions: {} as Record<string, CharacterMotion>,
  characterEffects: {} as Record<string, CharacterEffect>,
  expressionOverlays: {} as Record<string, ExpressionOverlay>,
  dialogue: {
    speaker: '',
    text: '',
    typedCount: 0,
    visible: false,
    typing: false,
  } as DialogueState,
  choices: [] as ChoiceOption[],
  /** N-3：限时选项剩余秒数（0 = 不限时） */
  choiceCountdown: 0,
  inputPrompt: '',
  fade: { active: false, color: '#000000', mode: 'out' as 'in' | 'out' },
  shaking: false,

  autoMode: false,
  skipMode: false,
  uiHidden: false,
  historyView: [] as HistoryEntry[],
  language: 'zh-CN',
  languages: [] as string[],
  uiCatalog: {} as Record<string, string>,

  prefs: loadPrefs(),
})

export type GameState = typeof game
