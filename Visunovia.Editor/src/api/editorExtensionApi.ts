// 项目级 Editor/ 扩展前端 API。
//
// 这些扩展只存在于编辑器运行时。Player 端没有对应模块，也不会加载 Editor/。
import { apiClient } from './index'

export interface EditorExtensionCommand {
  id: string
  title: string
  menu: 'extensions' | 'file' | 'edit' | 'view' | 'help' | 'tools'
  order: number
}

export interface EditorExtensionMenuItem {
  command: string
  label: string
  menu: string
  order: number
}

export interface EditorExtensionIssue {
  code: string
  severity: 'info' | 'warning' | 'critical'
  detail: string
}

export interface EditorExtensionListItem {
  id: string
  name: string
  version: string
  description: string
  kind: 'script' | 'package'
  entry: string
  sourcePath: string
  manifestPath: string | null
  permissions: string[]
  commands: EditorExtensionCommand[]
  registeredCommands: string[]
  menuItems: EditorExtensionMenuItem[]
  issues: string[]
  invalid?: boolean
  enabled: boolean
  active: boolean
  error: string | null
}

export interface EditorExtensionList {
  projectPath: string | null
  root: string | null
  exists: boolean
  extensions: EditorExtensionListItem[]
}

export interface EditorExtensionInvokeResult {
  result: unknown
  logs: Array<{ level: string; line: string; timestamp: string; pluginId?: string }>
}

interface ApiResponse<T> {
  success: boolean
  data: T
  error?: string
}

export async function listEditorExtensions(): Promise<EditorExtensionList> {
  const response = await apiClient.get<ApiResponse<EditorExtensionList>>('/editor-extensions')
  return response.data.data
}

export async function reloadEditorExtensions(): Promise<EditorExtensionList> {
  const response = await apiClient.post<ApiResponse<EditorExtensionList>>('/editor-extensions/reload')
  return response.data.data
}

export async function enableEditorExtension(id: string): Promise<EditorExtensionList> {
  const response = await apiClient.post<ApiResponse<EditorExtensionList>>('/editor-extensions/enable', { id })
  return response.data.data
}

export async function disableEditorExtension(id: string): Promise<EditorExtensionList> {
  const response = await apiClient.post<ApiResponse<EditorExtensionList>>('/editor-extensions/disable', { id })
  return response.data.data
}

export async function invokeEditorExtension(
  id: string,
  command: string,
  args: unknown[] = [],
): Promise<EditorExtensionInvokeResult> {
  const response = await apiClient.post<ApiResponse<EditorExtensionInvokeResult>>(
    '/editor-extensions/invoke',
    { id, command, args },
    { timeout: 30_000 },
  )
  return response.data.data
}
