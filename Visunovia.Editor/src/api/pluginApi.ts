// 插件系统前端 API：与编辑器后端 /plugins/* 路由通信。
import { apiClient } from './index'

export type PluginRuntime = 'js' | 'wasm' | 'il'

export interface PluginScanReason {
  code: string
  severity: 'info' | 'warning' | 'critical'
  detail: string
}

export interface PluginScanReport {
  runtime: PluginRuntime
  verdict: 'allow' | 'reject'
  score: number
  reasons: PluginScanReason[]
  capabilities: string[]
  summary: Record<string, unknown>
}

export interface PluginListItem {
  id: string
  name: string
  version: string
  apiVersion: number
  runtime: PluginRuntime
  entry: string
  permissions: string[]
  description: string
  enabled: boolean
  installedAt: string
  installBytes: number
  lastError: string | null
  commands: string[]
  scanReport: PluginScanReport
  ilSummary: Record<string, unknown> | null
  active: boolean
  /** 已获用户确认的权限（PLG-6：授权点在启用，不在安装） */
  grantedPermissions?: string[]
  /** 尚未确认、启用前需要用户同意的权限；为空表示可直接启用 */
  pendingPermissions?: string[]
}

export interface PluginInvokeResult {
  ok: boolean
  result: unknown
  logs: Array<{ level: string; line: string; timestamp: string }>
  elapsedMs: number
}

export interface PluginAuditEntry {
  timestamp: string
  level: string
  pluginId: string | null
  message: string
}

interface ApiResponse<T> {
  success: boolean
  data: T
  error?: string
}

export async function listPlugins(): Promise<PluginListItem[]> {
  const response = await apiClient.get<ApiResponse<PluginListItem[]>>('/plugins')
  return response.data.data ?? []
}

export async function scanPlugin(sourcePath: string): Promise<{ id: string; manifest: Record<string, unknown>; report: PluginScanReport }> {
  const response = await apiClient.post<ApiResponse<{ id: string; manifest: Record<string, unknown>; report: PluginScanReport }>>('/plugins/scan', { sourcePath })
  return response.data.data
}

/** 安装结果：附带与上一版本相比的权限差异（PLG-6 升级提权可见） */
export interface PluginInstallResult extends PluginListItem {
  permissionDiff?: { added: string[]; removed: string[] }
}

export async function installPlugin(sourcePath: string): Promise<PluginInstallResult> {
  const response = await apiClient.post<ApiResponse<PluginInstallResult>>('/plugins/install', { sourcePath })
  return response.data.data
}

export async function uninstallPlugin(id: string): Promise<void> {
  await apiClient.post('/plugins/uninstall', { id })
}

/**
 * 启用插件。
 *
 * PLG-6：插件的能力授予发生在「启用」而不是「安装」。若清单里有尚未获得用户
 * 确认的权限（首次启用、或升级后新增），后端会以 EPERMISSIONREVIEW 拒绝，
 * 调用方必须把 `acceptPermissions: true` 显式传回表示用户已同意。
 */
export async function enablePlugin(id: string, options: { acceptPermissions?: boolean } = {}): Promise<PluginListItem> {
  const response = await apiClient.post<ApiResponse<PluginListItem>>('/plugins/enable', {
    id,
    acceptPermissions: options.acceptPermissions === true,
  })
  return response.data.data
}

export async function disablePlugin(id: string): Promise<PluginListItem> {
  const response = await apiClient.post<ApiResponse<PluginListItem>>('/plugins/disable', { id })
  return response.data.data
}

export async function invokePlugin(id: string, command: string, args: unknown[]): Promise<PluginInvokeResult> {
  const response = await apiClient.post<ApiResponse<PluginInvokeResult>>('/plugins/invoke', { id, command, args }, { timeout: 30_000 })
  return response.data.data
}

export async function getPluginAudit(): Promise<PluginAuditEntry[]> {
  const response = await apiClient.get<ApiResponse<PluginAuditEntry[]>>('/plugins/audit')
  return response.data.data ?? []
}
