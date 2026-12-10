import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  disableEditorExtension,
  enableEditorExtension,
  invokeEditorExtension,
  listEditorExtensions,
  reloadEditorExtensions,
  type EditorExtensionCommand,
  type EditorExtensionListItem,
} from '@/api/editorExtensionApi'

export interface EditorCommandEntry {
  extensionId: string
  extensionName: string
  command: EditorExtensionCommand
}

export const useEditorExtensionStore = defineStore('editorExtensions', () => {
  const extensions = ref<EditorExtensionListItem[]>([])
  const root = ref<string | null>(null)
  const exists = ref(false)
  const loading = ref(false)
  const error = ref('')
  const lastMessage = ref('')
  let loaded = false

  const enabledCommands = computed<EditorCommandEntry[]>(() => {
    const entries: EditorCommandEntry[] = []
    for (const extension of extensions.value) {
      if (!extension.enabled) continue
      // 只暴露真正注册成功的命令；清单里声明了但脚本没注册的命令点了只会报错。
      const declared = new Map(extension.commands.map((command) => [command.id, command]))
      const menuItems = new Map(extension.menuItems.map((item) => [item.command, item]))
      for (const commandId of extension.registeredCommands) {
        const item = menuItems.get(commandId)
        const manifestCommand = declared.get(commandId)
        entries.push({
          extensionId: extension.id,
          extensionName: extension.name,
          command: {
            id: commandId,
            title: item?.label || manifestCommand?.title || commandId,
            menu: String(item?.menu || manifestCommand?.menu || 'extensions') as EditorExtensionCommand['menu'],
            order: item?.order ?? manifestCommand?.order ?? 100,
          },
        })
      }
    }
    return entries.sort((left, right) => {
      const order = left.command.order - right.command.order
      return order !== 0 ? order : left.command.title.localeCompare(right.command.title)
    })
  })

  function commandsForMenu(menu: string): EditorCommandEntry[] {
    return enabledCommands.value.filter((entry) => entry.command.menu === menu)
  }

  async function load(force = false) {
    if (loaded && !force) return
    loading.value = true
    error.value = ''
    try {
      const payload = await listEditorExtensions()
      extensions.value = payload.extensions ?? []
      root.value = payload.root
      exists.value = payload.exists
      loaded = true
    } catch (err) {
      error.value = err instanceof Error ? err.message : '读取 Editor/ 扩展失败'
    } finally {
      loading.value = false
    }
  }

  async function reload() {
    loading.value = true
    error.value = ''
    try {
      const payload = await reloadEditorExtensions()
      extensions.value = payload.extensions ?? []
      root.value = payload.root
      exists.value = payload.exists
      loaded = true
      lastMessage.value = `已重新扫描 Editor/：${extensions.value.length} 个扩展`
    } catch (err) {
      error.value = err instanceof Error ? err.message : '重新扫描扩展失败'
    } finally {
      loading.value = false
    }
  }

  async function enable(id: string) {
    loading.value = true
    error.value = ''
    try {
      const payload = await enableEditorExtension(id)
      extensions.value = payload.extensions ?? []
      lastMessage.value = '扩展已启用'
    } catch (err) {
      error.value = err instanceof Error ? err.message : '启用扩展失败'
      throw err
    } finally {
      loading.value = false
    }
  }

  async function disable(id: string) {
    loading.value = true
    error.value = ''
    try {
      const payload = await disableEditorExtension(id)
      extensions.value = payload.extensions ?? []
      lastMessage.value = '扩展已停用'
    } catch (err) {
      error.value = err instanceof Error ? err.message : '停用扩展失败'
      throw err
    } finally {
      loading.value = false
    }
  }

  async function invoke(extensionId: string, commandId: string, args: unknown[] = []) {
    const response = await invokeEditorExtension(extensionId, commandId, args)
    const logs = response.logs ?? []
    if (logs.length > 0) {
      lastMessage.value = logs.map((entry) => entry.line).join(' · ').slice(0, 300)
    }
    return response.result
  }

  function reset() {
    extensions.value = []
    root.value = null
    exists.value = false
    loaded = false
    error.value = ''
    lastMessage.value = ''
  }

  return {
    extensions,
    root,
    exists,
    loading,
    error,
    lastMessage,
    enabledCommands,
    commandsForMenu,
    load,
    reload,
    enable,
    disable,
    invoke,
    reset,
  }
})
