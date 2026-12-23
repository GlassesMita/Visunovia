type DesktopBridge = NonNullable<Window['visunoviaDesktop']>

/** A host can supply individual desktop capabilities and leave the rest to the browser. */
export function desktopBridgeFor(method: keyof DesktopBridge): DesktopBridge | undefined {
  const bridge = window.visunoviaDesktop
  return typeof bridge?.[method] === 'function' ? bridge : undefined
}
