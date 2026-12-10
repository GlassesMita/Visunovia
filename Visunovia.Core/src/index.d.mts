// Visunovia Core 的 TypeScript 声明。
// 实现是纯 ESM（.mjs）；编辑器/播放器的 TS 通过这里获得类型。

export type NodeTypeName =
  | 'StartNode'
  | 'EndNode'
  | 'EventNode'
  | 'CustomEventNode'
  | 'DialogueNode'
  | 'CharacterControlNode'
  | 'BranchNode'
  | 'ChoiceNode'
  | 'LogicNode'
  | 'ResourceNode'
  | 'LabelNode'
  | 'JumpNode'
  | 'InputNode'
  | 'RandomNode'
  | (string & {})

export declare const NODE_TYPE: {
  readonly START: 'StartNode'
  readonly END: 'EndNode'
  readonly EVENT: 'EventNode'
  readonly CUSTOM_EVENT: 'CustomEventNode'
  readonly DIALOGUE: 'DialogueNode'
  readonly CHARACTER_CONTROL: 'CharacterControlNode'
  readonly BRANCH: 'BranchNode'
  readonly CHOICE: 'ChoiceNode'
  readonly LOGIC: 'LogicNode'
  readonly RESOURCE: 'ResourceNode'
  readonly LABEL: 'LabelNode'
  readonly JUMP: 'JumpNode'
  readonly INPUT: 'InputNode'
  readonly RANDOM: 'RandomNode'
}

export declare const NODE_TYPES: readonly NodeTypeName[]

export declare const EXEC_PORT: {
  readonly IN: 'execIn'
  readonly OUT: 'execOut'
  readonly TRUE: 'execTrue'
  readonly FALSE: 'execFalse'
}

export declare const LEGACY_CONTROL_PORT: 'controlOut'

export declare const CHOICE_OPTION_LIMITS: { readonly min: number; readonly max: number; readonly fallback: number }
export declare const RANDOM_BRANCH_LIMITS: { readonly min: number; readonly max: number; readonly fallback: number }
export declare const DIALOGUE_VOICE_LIMITS: { readonly min: number; readonly max: number; readonly fallback: number }
export declare const HISTORY_LIMIT: number
export declare const HISTORY_SNAPSHOT_LIMIT: number
export declare const EXECUTION_STEP_LIMIT: number
export declare const MULTI_EXIT_TYPES: ReadonlySet<string>
export declare const TERMINAL_NODE_TYPES: ReadonlySet<string>
export declare const DATA_NODE_TYPES: ReadonlySet<string>
export declare const EXEC_PORT_NAMES: readonly string[]

export declare function branchPort(index: number): string
export declare function canonicalizeNodeType(value: unknown): string
export declare function parseNodeCount(value: unknown, fallback: number, max: number): number
export declare function clampInteger(value: unknown, min: number, max: number, fallback?: number): number

export interface GraphNode {
  id: string
  type: NodeTypeName
  position: { x: number; y: number }
  data: Record<string, any>
  inputs?: Record<string, any>
  outputs?: Record<string, any>
  [key: string]: any
}

export interface GraphConnection {
  id: string
  from: { nodeId: string; port: string }
  to: { nodeId: string; port: string }
}

export interface NormalizedGraph {
  id: string
  sceneConfig: Record<string, any>
  viewport: { x: number; y: number; zoom: number }
  nodes: GraphNode[]
  nodeMap: Map<string, GraphNode>
  connections: GraphConnection[]
  /** 与 connections 指向同一份去重结果（兼容旧调用方）。 */
  edges: GraphConnection[]
  outgoing: Map<string, GraphConnection[]>
  labels: Map<string, string>
  startNodeId: string | null
}

export declare function expectedOutputPorts(node: { type?: string; data?: Record<string, any> }): string[]
export declare function readLabelName(node: { data?: Record<string, any> }): string

export declare const CONDITION_KEYWORDS: ReadonlySet<string>
export declare function truthy(value: unknown): boolean
export declare function numeric(value: unknown): number
export declare function compareValues(left: unknown, operator: string, right: unknown): boolean
export declare function evaluateCondition(source: string, variables?: Record<string, unknown>): unknown
export declare function extractIdentifiers(expression: string): string[]

export interface CharacterSlot {
  characterId: string
  displayName: string
  sprite: string
  expression: string
  position: string
  mode: string
  /** V-2：立绘补间（none/fade/slide/zoom） */
  transition?: string
  /** V-2：补间时长（毫秒） */
  duration?: number
  [key: string]: any
}

export interface HistoryEntry {
  scene: string
  nodeId?: string
  speaker: string
  speakerId?: string
  speakerKey?: string
  text: string
  textKey?: string
  sourceText?: string
  voices?: string[]
  at: number
}

export declare class GameRuntime {
  manifest: Record<string, any>
  variables: Record<string, unknown>
  /** N-4：跨存档、跨周目的持久键值（不进 snapshot，读档不回滚） */
  persistent: Record<string, unknown>
  translation: Record<string, string>
  history: HistoryEntry[]
  characterSlots: Map<string, CharacterSlot>
  sceneStack: string[]
  callStack: { sceneId: string; nodeId: string }[]
  randomState: number
  currentBackground: string
  constructor(options?: {
    manifest?: Record<string, any>
    variables?: Record<string, unknown>
    persistent?: Record<string, unknown>
    translation?: Record<string, string>
    seed?: number
  })
  random(): number
  t(key: string | undefined, fallback?: string): string
  setVariable(name: string, value: unknown): void
  setPersistent(name: string, value: unknown): void
  /** 条件表达式作用域：本周目变量优先，其次 persistent */
  scope(): Record<string, unknown>
  pushHistory(entry: Omit<HistoryEntry, 'at'>): void
  snapshot(): Record<string, any>
  restore(snapshot?: Record<string, any>): void
  /** BUG-NG-1：开始新周目——清空本周目状态（persistent 保留） */
  reset(): void
}

export interface SceneRunResult {
  kind: 'continue' | 'jump' | 'terminal' | 'error' | 'aborted' | string
  port?: string
  nodeId?: string
  action?: string
  sceneId?: string
  error?: Error | string
}

export interface SceneRunnerOptions {
  graph: NormalizedGraph
  runtime: GameRuntime
  driver?: Record<string, any>
}

export declare class SceneRunner {
  graph: NormalizedGraph
  runtime: GameRuntime
  currentNodeId: string | null
  aborted: boolean
  constructor(options: SceneRunnerOptions)
  outgoingPort(nodeId: string, port: string): GraphConnection | null
  run(options?: { startNodeId?: string | null; startPort?: string }): Promise<SceneRunResult>
  /**
   * 存档用：当前等待节点「之后」的安全续跑入口（ENG-4）。
   * 单出口节点返回下一条边的目标；多出口节点（选择/分支未决）返回 null。
   */
  resumePointAfterCurrent(): string | null
  abort(): void
  executeNode(node: GraphNode): Promise<SceneRunResult>
  dispatchNode(node: GraphNode): Promise<SceneRunResult>
}

export declare function applyVariableOperation(current: unknown, operation: unknown, rawValue: unknown): unknown
export declare function normalizeSceneGraph(raw: unknown, sceneId: string): NormalizedGraph
export declare function validateSceneGraph(graph: NormalizedGraph): string[]
export declare function applyCharacterControls(
  runtime: GameRuntime,
  controls: unknown,
): Map<string, CharacterSlot>
export declare function createSceneRunner(options: SceneRunnerOptions): SceneRunner

/** 角色清单条目（Assets/Characters/Manifest.resona 中的一项） */
export interface CharacterManifestEntry {
  id?: string
  displayId?: string
  sprites?: string[]
  /** 表情名 → 立绘路径（显式映射，优先于文件名约定） */
  expressions?: Record<string, string>
  [key: string]: any
}

/**
 * 表情名 → 立绘路径：显式映射 → 文件名约定（微笑.png / 主角_微笑.png）→ 第一张。
 */
export declare function resolveCharacterSprite(
  character: CharacterManifestEntry | null | undefined,
  expression?: string,
): string

// ---------------------------------------------------------------------------
// 主题包（theme.mjs / themePacks.mjs）
// ---------------------------------------------------------------------------

/** 主题 token 的 scope：编辑器 UI 与 VN 舞台完全隔离。 */
export type ThemeScope = 'editor' | 'stage'
/** 主题皮肤：决定几何形态（圆角/密度/字号），与配色正交。 */
export type ThemeSkin = 'default' | 'unity' | 'compact' | 'studio'

export type PlayerTitleAction = 'start' | 'load' | 'settings' | 'gallery' | 'about' | 'quit'

export interface PlayerUiLayout {
  title: {
    heading: string
    subtitle: string
    align: 'left' | 'center' | 'right'
    position: 'top' | 'center' | 'bottom'
  }
  ending: {
    heading: string
    returnLabel: string
    quitLabel: string
    showQuit: boolean
  }
  palette: { background: string; text: string; accent: string }
  buttons: Record<PlayerTitleAction, { visible: boolean; label: string }>
}

export declare const PLAYER_TITLE_ACTIONS: readonly PlayerTitleAction[]
export declare function normalizePlayerUiLayout(raw: unknown): PlayerUiLayout | null

export interface ThemePackDefinition {
  id: string
  name: string
  version?: number
  author?: string
  description?: string
  mode?: 'dark' | 'light'
  skin?: ThemeSkin
  extends?: string
  editor?: { skin?: ThemeSkin; tokens?: Record<string, string> }
  stage?: { tokens?: Record<string, string> }
}

export interface ThemePackValidation {
  ok: boolean
  errors: string[]
}

export interface ResolvedThemePack {
  id: string
  name: string
  mode: 'dark' | 'light'
  skin: ThemeSkin
  editor: Record<string, string>
  stage: Record<string, string>
  chain: string[]
}

export interface ContrastResult {
  label: string
  ratio: number
  minimum: number
  ok: boolean
}

export declare const EDITOR_TOKENS: Readonly<Record<string, string>>
export declare const STAGE_TOKENS: Readonly<Record<string, string>>
export declare const SKINS: readonly ThemeSkin[]
export declare const BUILTIN_PACKS: readonly ThemePackDefinition[]
export declare const BUILTIN_PACK_MAP: Readonly<Record<string, ThemePackDefinition>>
export declare const DEFAULT_EDITOR_PACK_ID: string
export declare const DEFAULT_STAGE_PACK_ID: string

export declare function validateThemePack(raw: unknown, path?: string): ThemePackValidation
export declare function normalizeThemePack(raw: unknown): ThemePackDefinition
export declare function resolveThemePack(
  packs: Map<string, ThemePackDefinition> | Record<string, ThemePackDefinition>,
  id: string,
): ResolvedThemePack
export declare function tokensToCssDeclarations(tokens: Record<string, string>, scope?: ThemeScope): string
export declare function themeToCssText(options: {
  tokens: Record<string, string>
  scope?: ThemeScope
  selector: string
}): string
export declare function resolvedPackToCss(
  resolved: ResolvedThemePack,
  selectors?: { editorSelector?: string; stageSelector?: string },
): { editorCss: string; stageCss: string }
export declare function relativeLuminance(color: string): number | null
export declare function contrastRatio(foreground: string, background: string): number | null
export declare function auditPackContrast(resolved: ResolvedThemePack): ContrastResult[]
export declare function listEditorPacks(packs?: readonly ThemePackDefinition[]): ThemePackDefinition[]
export declare function listStagePacks(packs?: readonly ThemePackDefinition[]): ThemePackDefinition[]
