import { shallowReactive } from 'vue'

export type ScriptWorkspaceCommand = 'save' | 'undo' | 'redo' | 'selectAll' | 'format'

interface ScriptWorkspaceCommands {
  canRun(command: ScriptWorkspaceCommand): boolean
  run(command: ScriptWorkspaceCommand): void | Promise<void>
}

const commands = shallowReactive(new Map<string, ScriptWorkspaceCommands>())

export function registerScriptWorkspaceCommands(workspace: 'script' | 'vnscript', actions: ScriptWorkspaceCommands) {
  commands.set(workspace, actions)
  return () => {
    if (commands.get(workspace) === actions) commands.delete(workspace)
  }
}

export function getScriptWorkspaceCommands(workspace: string) {
  return commands.get(workspace)
}
