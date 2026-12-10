export type CustomEventCommandTarget = 'event' | 'extension' | 'system'

export type CustomEventCommand = {
  target: CustomEventCommandTarget
  name: string
  args: Array<string | number | boolean>
}

const SUPPORTED_NAMES = new Set([
  'CreateWindow',
  'CloseWindow',
  'ShowWindow',
  'HideWindow',
  'MoveWindow',
  'ResizeWindow',
  'SetWindowAlwaysOnTop',
  'ChangeBackground',
  'PlayBgm',
  'StopBgm',
  'PlaySfx',
  'PlayVoice',
  'ShowCharacter',
  'HideCharacter',
  'FadeScreen',
  'CameraShake',
])

/** System.* 调用：Toast 显示系统通知；PowerShell 执行 PowerShell 脚本（仅 Electron 桌面端） */
const SUPPORTED_SYSTEM_NAMES = new Set(['Toast', 'PowerShell'])

export function parseCustomEventScript(source: unknown): CustomEventCommand[] {
  const text = String(source || '').trim()
  if (!text) return []

  const commands: CustomEventCommand[] = []
  // 参数部分允许括号出现在引号内（如 System.PowerShell("Write-Host (hi)")）
  const invocationPattern = /\b(Event|Extension|System)\.([A-Za-z][A-Za-z0-9_]*)\s*\(((?:[^()]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')*)\)\s*;/g
  let match: RegExpExecArray | null
  while ((match = invocationPattern.exec(text))) {
    const rawTarget = match[1].toLowerCase()
    const target: CustomEventCommandTarget = rawTarget === 'event' ? 'event' : rawTarget === 'system' ? 'system' : 'extension'
    const name = match[2]
    if (target === 'event' && !SUPPORTED_NAMES.has(name)) {
      throw new Error(`Unsupported Event call: ${name}`)
    }
    if (target === 'system' && !SUPPORTED_SYSTEM_NAMES.has(name)) {
      throw new Error(`Unsupported System call: ${name} (available: Toast, PowerShell)`)
    }
    commands.push({ target, name, args: parseArguments(match[3]) })
  }
  if (commands.length === 0) {
    throw new Error('Custom event script must contain an Event.*, Extension.* or System.* call')
  }
  return commands
}

function parseArguments(input: string): Array<string | number | boolean> {
  if (!input.trim()) return []
  const values: Array<string | number | boolean> = []
  const parts = input.match(/(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^,])+/g) || []
  for (const rawPart of parts) {
    const value = rawPart.trim()
    if (/^".*"$|^'.*'$/.test(value)) {
      values.push(value.slice(1, -1).replace(/\\([\\"'])/g, '$1'))
    } else if (value === 'true' || value === 'false') {
      values.push(value === 'true')
    } else {
      const numberValue = Number(value)
      if (!Number.isFinite(numberValue)) throw new Error(`Invalid custom event argument: ${value}`)
      values.push(numberValue)
    }
  }
  return values
}
