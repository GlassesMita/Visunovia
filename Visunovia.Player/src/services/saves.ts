// L3 · 服务层：存读档。槽位校验、版本迁移都在宿主（contentServer.cjs）完成，
// 前端只负责转发与错误透传——存档格式只有一处真相。
import { playerApi, type PlayerSnapshot, type SaveRecord, type SaveSummary } from '../core/api'

/** S-1：自动存档占用独立槽位，手动存档（1..6）永远不会覆盖它 */
export const AUTOSAVE_SLOT = 'auto'

export interface SaveWriteRequest {
  slot: string
  name: string
  sceneId: string
  chapter: string
  auto: boolean
  snapshot: PlayerSnapshot
}

export class SaveService {
  list(): Promise<SaveSummary[]> {
    return playerApi.saves().catch(() => [])
  }

  read(slot: string): Promise<SaveRecord> {
    return playerApi.readSave(slot)
  }

  write(request: SaveWriteRequest): Promise<unknown> {
    return playerApi.writeSave(request as unknown as Record<string, unknown>)
  }

  remove(slot: string): Promise<void> {
    return playerApi.deleteSave(slot).then(() => undefined).catch(() => undefined)
  }
}
