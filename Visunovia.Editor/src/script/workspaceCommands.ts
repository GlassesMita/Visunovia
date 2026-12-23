import { h, render, shallowReactive } from 'vue'
import ScriptTransferDialog from '@/components/ScriptTransferDialog.vue'

export type ScriptWorkspaceCommand = 'save' | 'undo' | 'redo' | 'selectAll' | 'format'

interface ScriptWorkspaceCommands {
  canRun(command: ScriptWorkspaceCommand): boolean
  run(command: ScriptWorkspaceCommand): void | Promise<void>
  dirtyVersion(): string
  saveAll(): Promise<void>
  hasSceneDraft?(sceneIds: string[]): boolean
}

const commands = shallowReactive(new Map<string, ScriptWorkspaceCommands>())
const transferring = new Set<string>()
const allowedDiscard = new Map<string, string>()

export function registerScriptWorkspaceCommands(workspace: 'script' | 'vnscript', actions: ScriptWorkspaceCommands) {
  commands.set(workspace, actions)
  const beforeUnload = (event: BeforeUnloadEvent) => {
    const dirty = actions.dirtyVersion()
    if (!dirty || dirty === allowedDiscard.get(workspace)) return
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', beforeUnload)
  return () => {
    window.removeEventListener('beforeunload', beforeUnload)
    allowedDiscard.delete(workspace)
    if (commands.get(workspace) === actions) commands.delete(workspace)
  }
}

function askBeforeMove(workspace: string) {
  return new Promise<'save' | 'discard' | 'cancel'>((resolve) => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    render(h(ScriptTransferDialog, {
      title: workspace === 'script' ? '剧本' : 'VNScript',
      choose(choice) {
        render(null, host)
        host.remove()
        resolve(choice)
      },
    }), host)
  })
}

/** A panel is unmounted only after all its dirty buffers are saved or explicitly discarded. */
export async function prepareScriptTransfer(workspace: string, closing = false) {
  const actions = commands.get(workspace)
  if (!actions) return true
  if (transferring.has(workspace)) return false
  const version = actions.dirtyVersion()
  if (!version) return true
  transferring.add(workspace)
  try {
    const choice = await askBeforeMove(workspace)
    if (choice === 'cancel') return false
    if (choice === 'discard') {
      if (actions.dirtyVersion() !== version) return false
      if (closing) allowedDiscard.set(workspace, version)
      return true
    }
    await actions.saveAll()
    if (!actions.dirtyVersion()) return true
    window.alert('未能保存所有修改，已保留原窗口和草稿。请检查脚本后重试。')
    return false
  } finally {
    transferring.delete(workspace)
  }
}

export function getScriptWorkspaceCommands(workspace: string) {
  return commands.get(workspace)
}
