/**
 * 跨平台路径工具（编辑器前端专用）。
 *
 * 后端（Node）在 Windows 上同时接受 `\` 与 `/`；前端统一使用 `/` 拼接，
 * 既不依赖宿主平台，也不会把 POSIX 路径拼成 `\home\...`。
 * 后端返回的绝对路径（如 `FileBrowser.entries[].path`）保持原样，不在这里改写。
 */

/** 统一为 `/`，并折叠重复分隔符；保留 Windows UNC 前缀 `//server/share`。 */
export function normalizePathSlashes(value: string): string {
  const input = String(value ?? '').replace(/\\/g, '/')
  if (!input) return ''

  if (input.startsWith('//')) {
    return `//${input.slice(2).replace(/\/+/g, '/')}`
  }

  return input.replace(/\/+/g, '/')
}

function isRootOnly(part: string): boolean {
  return part === '' || part === '/' || /^[A-Za-z]:\/?$/.test(part)
}

/**
 * 用 `/` 拼接项目路径。
 * - `C:\project` + `Assets` + `Backgrounds` → `C:/project/Assets/Backgrounds`
 * - `/home/me/project` + `Assets` → `/home/me/project/Assets`
 * - 已经包含分隔符的片段会被归一化，不会出现 `\\` 或 `//`
 */
export function joinProjectPath(...parts: Array<string | null | undefined>): string {
  const segments: string[] = []

  for (const raw of parts) {
    if (typeof raw !== 'string' || raw.length === 0) continue

    let part = normalizePathSlashes(raw)
    if (isRootOnly(part)) {
      if (segments.length === 0) segments.push(part === '/' ? '' : part)
      continue
    }

    if (segments.length === 0) {
      part = part.replace(/\/+$/, '')
      segments.push(part)
      continue
    }

    part = part.replace(/^\/+/, '').replace(/\/+$/, '')
    if (part) segments.push(part)
  }

  if (segments.length === 0) return ''
  if (segments[0] === '') return `/${segments.slice(1).join('/')}`
  return segments.join('/')
}

/**
 * 返回 `absolutePath` 相对 `projectRoot` 的路径（始终用 `/`）。
 * 不在项目内（或大小写不匹配）时返回 `null`。
 * Windows 盘符路径按大小写不敏感比较；纯 POSIX 路径也统一小写比较，
 * 与原有角色资源路径行为保持一致。
 */
export function toProjectRelativePath(projectRoot: string, absolutePath: string): string | null {
  const root = normalizePathSlashes(projectRoot).replace(/\/+$/, '')
  const target = normalizePathSlashes(absolutePath)
  if (!root || !target) return null

  if (target === root) return ''

  const rootWithSeparator = `${root}/`
  const samePrefix = target.slice(0, rootWithSeparator.length).toLowerCase()
    === rootWithSeparator.toLowerCase()
  if (!samePrefix) return null

  return target.slice(rootWithSeparator.length)
}
