// L4 · 运行时层：引擎运行时 → 视图状态的投影（立绘槽位）。
// 引擎只认 characterId/position 这类纯数据，视图需要 displayName/sprite/补间，
// 两者的转换集中在 runtime/characters.ts，避免散落在各个事件分支里。
import type { GameRuntime } from '@core'
import { resolveCharacterSprite } from '@core'
import { game, type CharacterView } from '../state/gameState'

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
