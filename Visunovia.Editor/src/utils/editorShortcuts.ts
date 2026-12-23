import { resolveAppRoute } from './appRoutes'

/** Ctrl in command definitions denotes the platform's primary modifier. */
function isMac() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
}

export function shortcutLabel(keys: string, mac = isMac()): string {
  if (!mac) return keys
  if (keys === 'Ctrl+Y') return 'Cmd+Shift+Z'
  return keys.replace('Ctrl+', 'Cmd+').replace('Alt+', 'Option+')
}

export function isComposingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph') === true
}

export function matchesShortcut(event: KeyboardEvent, keys: string, mac = isMac()): boolean {
  if (event.repeat || isComposingKey(event)) return false
  const parts = keys.split('+')
  const key = parts.pop()!
  const primary = parts.includes('Ctrl')
  // Option can turn the key into a symbol on macOS (e.g. Shift+Option+F).
  const pressed = mac && event.altKey && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key
  return pressed.toLowerCase() === key.toLowerCase()
    && event.ctrlKey === (primary && !mac)
    && event.metaKey === (primary && mac)
    && event.shiftKey === parts.includes('Shift')
    && event.altKey === parts.includes('Alt')
}

export function openPreferencesWindow() {
  return window.open(resolveAppRoute('/Preferences'), 'Preferences', 'width=800,height=600,scrollbars=yes,resizable=no')
}
