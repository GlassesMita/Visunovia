// L4 · 运行时层：引擎运行时 → 视图状态的投影（立绘槽位）。
// 引擎只认 characterId/position 这类纯数据，视图需要 displayName/sprite/补间，
// 两者的转换集中在 runtime/characters.ts，避免散落在各个事件分支里。
import type { GameRuntime } from '@core'
import { resolveCharacterSprite } from '@core'
import { game, type CharacterView, type ExpressionOverlay } from '../state/gameState'
import type { ExpressionPreset } from '../core/api'

let nextEffectId = 0

export function resetCharacterEffects() {
  game.characterEffects = {}
  game.expressionOverlays = {}
}

function expressionAsset(value: unknown) {
  const path = String(value || '').trim().replaceAll('\\', '/').replace(/^\/+/, '')
  if (!path || path.startsWith('Assets/')) return path
  return 'Assets/Emoji/' + path.replace(/^Emoji\//, '')
}

function expressionOverlay(slot: string, control: Record<string, unknown>, presets: ExpressionPreset[]) {
  const selection = String(control.expressionPreset || '').trim()
  const preset = selection ? presets.find(item => item?.id === selection || item?.name === selection) : undefined
  const layers: ExpressionOverlay['layers'] = []
  for (const layer of Array.isArray(preset?.layers) ? preset.layers : []) {
    if (!layer?.image) continue
    layers.push({ image: expressionAsset(layer.image), style: {
      left: `${Number(layer.x ?? 50)}%`, top: `${Number(layer.y ?? 50)}%`,
      width: `${Number(layer.width ?? 70)}%`, height: `${Number(layer.height ?? 70)}%`,
      transform: `translate(-50%, -50%) rotate(${Number(layer.rotation || 0)}deg)`,
      opacity: Number(layer.opacity ?? 100) / 100, zIndex: Number(layer.zIndex || 0),
    } })
  }
  if (!layers.length) {
    const balloon = expressionAsset(control.expressionBalloon)
    const icon = expressionAsset(control.expressionIcon)
    if (balloon) layers.push({ image: balloon, style: { inset: '0', width: '100%', height: '100%' } })
    if (icon) layers.push({ image: icon, style: { inset: '24%', width: '52%', height: '52%' } })
  }
  if (!layers.length) return
  game.expressionOverlays[slot] = {
    id: ++nextEffectId, slot, layers,
    seconds: Math.max(0.1, Number(control.expressionDuration || preset?.duration || control.duration) || 2),
    corner: control.expressionCorner === 'top-left' ? 'top-left' : 'top-right',
    scale: Math.max(0.2, Math.min(3, Number(control.expressionScale) || 1)),
    ratio: Math.max(0.1, Number(preset?.canvasWidth || 512) / Math.max(1, Number(preset?.canvasHeight || 512))),
  }
}

/** Only the view keeps an exiting sprite. Saves and later story nodes see the final slots immediately. */
export function projectCharacterEffects(previous: CharacterView[], controls: unknown, presets: ExpressionPreset[]) {
  if (!Array.isArray(controls)) return
  for (const control of controls) {
    const slot = String(control?.slot ?? '').trim()
    const mode = String(control?.mode || control?.action || 'none').trim().toLowerCase()
    if (!slot || mode === 'none') continue
    if (mode === 'expression') {
      expressionOverlay(slot, control, presets)
      continue
    }
    delete game.characterEffects[slot]
    const exiting = ['exitleft', 'exitright', 'shakefallexit'].includes(mode)
    if (exiting || mode === 'hide' || mode === 'show') delete game.expressionOverlays[slot]
    if (!exiting && mode !== 'rotate180' && mode !== 'movereturn') continue
    const actor = (exiting ? previous : game.characters).find(item => item.slot === slot)
    if (!actor || (exiting && game.characters.some(item => item.slot === slot))) continue
    game.characterEffects[slot] = {
      id: ++nextEffectId, mode, actor, exiting,
      seconds: Math.max(0.01, Number(control.duration) || (exiting ? 0.6 : 0.3)),
    }
  }
}

export function finishCharacterEffect(slot: string, id: number) {
  if (game.characterEffects[slot]?.id === id) delete game.characterEffects[slot]
  if (game.expressionOverlays[slot]?.id === id) delete game.expressionOverlays[slot]
}

export function mirrorCharacters(runtime: GameRuntime): void {
  const view: CharacterView[] = []
  for (const [slot, value] of runtime.characterSlots) {
    view.push({
      slot,
      characterId: value.characterId,
      displayName: value.displayName || value.characterId,
      sprite: value.sprite,
      expression: value.expression,
      position: value.position || 'center',
      transition: value.transition || 'none',
      duration: Number(value.duration) || 300,
    })
  }
  for (const [slot, motion] of Object.entries(game.characterMotions)) {
    if (runtime.characterSlots.get(slot)?.characterId !== motion.characterId) delete game.characterMotions[slot]
  }
  for (const [slot, effect] of Object.entries(game.characterEffects)) {
    const current = runtime.characterSlots.get(slot)
    if (effect.exiting ? current : current?.characterId !== effect.actor.characterId) delete game.characterEffects[slot]
  }
  for (const actor of game.characters) {
    if (runtime.characterSlots.get(actor.slot)?.characterId !== actor.characterId) delete game.expressionOverlays[actor.slot]
  }
  view.sort((left, right) => Number(left.slot) - Number(right.slot))
  game.characters = view
}

export function findSlotByCharacterId(runtime: GameRuntime, characterId: string): string | null {
  for (const [slot, value] of runtime.characterSlots) {
    if (value.characterId === characterId) return slot
  }
  return null
}

/**
 * 按槽位上的表情重新解析立绘，并把结果投影到界面。
 * 台词行（`角色(微笑): …`）和 CharacterControlNode 的 expression 模式都只改
 * 槽位上的 expression，真正的换图在这里统一发生。
 */
export function refreshCharacterSprites(
  runtime: GameRuntime,
  manifestCharacters: Array<Record<string, any>>,
): void {
  for (const [, value] of runtime.characterSlots) {
    if (!value.characterId) continue
    const manifestCharacter = manifestCharacters.find((entry) => entry.id === value.characterId)
    if (!manifestCharacter) continue
    const sprite = resolveCharacterSprite(manifestCharacter, value.expression)
    if (sprite) value.sprite = sprite
  }
  mirrorCharacters(runtime)
}

/** showCharacter 事件：同角色复用槽位，否则占用第一个空槽（1..5） */
export function upsertCharacterSlot(
  runtime: GameRuntime,
  payload: Record<string, any>,
  manifestCharacters: Array<Record<string, any>>,
): void {
  const characterId = String(payload.characterId || '')
  let slot = findSlotByCharacterId(runtime, characterId)
  if (!slot) {
    for (const candidate of ['1', '2', '3', '4', '5']) {
      if (!runtime.characterSlots.has(candidate)) {
        slot = candidate
        break
      }
    }
    slot = slot || '5'
  }
  const manifestCharacter = manifestCharacters.find((entry) => entry.id === characterId)
  // 表情差分：立绘按表情解析；没有对应表情就退回第一张（老项目行为不变）
  const expression = String(payload.expression || '')
  const sprite = resolveCharacterSprite(manifestCharacter, expression)
  // V-2：立绘补间。旧实现只有瞬切，商业 VN 靠位移/淡入/缩放表达情绪。
  const transition = String(payload.transition || 'none').toLowerCase()
  runtime.characterSlots.set(slot, {
    characterId,
    displayName: manifestCharacter?.displayId || characterId,
    sprite,
    expression,
    position: String(payload.position || 'center'),
    mode: 'show',
    transition: ['fade', 'slide', 'zoom'].includes(transition) ? transition : 'none',
    duration: Math.max(0, Number(payload.duration) || 300),
  })
  mirrorCharacters(runtime)
}
