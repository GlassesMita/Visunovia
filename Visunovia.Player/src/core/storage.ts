// L1 · 平台适配层：localStorage 的容错读写。
// 隐私模式/配额打满时 localStorage 会抛异常，播放器不能因为「存不了偏好」就崩。
export function readStoredJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function writeStoredJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 忽略：偏好只是锦上添花
  }
}
