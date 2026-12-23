import type { AxiosResponse } from 'axios'
import type { ApiResponse, VNSceneGraph, VNNode, VNEdge } from '@/types'
import type { VnsGraph } from '@/script/vnsCompile.mjs'
import { createBackendProvider, ElectronBackendProvider, toAxiosLikeResponse } from './backendProvider'

const backendProvider = createBackendProvider()

export function isDesktopBackend(): boolean {
  return backendProvider instanceof ElectronBackendProvider
}

export function checkBackendConnection() {
  return backendProvider.checkHealth()
}

export interface ApiRequestConfig {
  params?: unknown
  headers?: Record<string, string>
  timeout?: number
}

const apiClient = {
  async get<T = any>(url: string, config?: ApiRequestConfig): Promise<AxiosResponse<T>> {
    const response = await backendProvider.request<T>({
      method: 'GET',
      url,
      params: config?.params,
      headers: config?.headers,
      timeout: config?.timeout,
    })
    return toAxiosLikeResponse(response)
  },

  async post<T = any>(url: string, data?: unknown, config?: ApiRequestConfig): Promise<AxiosResponse<T>> {
    const response = await backendProvider.request<T>({
      method: 'POST',
      url,
      data,
      params: config?.params,
      headers: config?.headers,
      timeout: config?.timeout,
    })
    return toAxiosLikeResponse(response)
  },

  async put<T = any>(url: string, data?: unknown, config?: ApiRequestConfig): Promise<AxiosResponse<T>> {
    const response = await backendProvider.request<T>({
      method: 'PUT',
      url,
      data,
      params: config?.params,
      headers: config?.headers,
      timeout: config?.timeout,
    })
    return toAxiosLikeResponse(response)
  },

  async delete<T = any>(url: string, config?: ApiRequestConfig): Promise<AxiosResponse<T>> {
    const response = await backendProvider.request<T>({
      method: 'DELETE',
      url,
      params: config?.params,
      headers: config?.headers,
      timeout: config?.timeout,
    })
    return toAxiosLikeResponse(response)
  },
}

export async function getSceneGraph(id: string): Promise<ApiResponse<VNSceneGraph>> {
  const response = await apiClient.get(`/scenegraphs/${id}`)
  return response.data
}

export async function saveSceneGraph(
  id: string,
  data: VNSceneGraph
): Promise<ApiResponse<VNSceneGraph>> {
  const response = await apiClient.put(`/scenegraphs/${id}`, data)
  return response.data
}

export async function createNode(
  sceneGraphId: string,
  node: VNNode
): Promise<ApiResponse<VNNode>> {
  const response = await apiClient.post(`/scenegraphs/${sceneGraphId}/nodes`, {
    id: node.id,
    type: node.type,
    position: node.position,
    properties: node.properties,
    inputs: node.inputs,
    outputs: node.outputs,
  })
  return response.data
}

export async function updateNode(
  sceneGraphId: string,
  nodeId: string,
  updates: Partial<VNNode>
): Promise<ApiResponse<VNNode>> {
  const response = await apiClient.put(
    `/scenegraphs/${sceneGraphId}/nodes/${nodeId}`,
    {
      position: updates.position,
      properties: updates.properties,
      inputs: updates.inputs,
      outputs: updates.outputs,
    }
  )
  return response.data
}

export async function deleteNode(
  sceneGraphId: string,
  nodeId: string
): Promise<ApiResponse<void>> {
  const response = await apiClient.delete(`/scenegraphs/${sceneGraphId}/nodes/${nodeId}`)
  return response.data
}

export async function createEdge(
  sceneGraphId: string,
  edge: VNEdge
): Promise<ApiResponse<VNEdge>> {
  const response = await apiClient.post(`/scenegraphs/${sceneGraphId}/edges`, {
    id: edge.id,
    source: edge.source,
    sourcePort: edge.sourcePort,
    target: edge.target,
    targetPort: edge.targetPort,
    type: edge.type,
  })
  return response.data
}

export async function deleteEdge(
  sceneGraphId: string,
  edgeId: string
): Promise<ApiResponse<void>> {
  const response = await apiClient.delete(`/scenegraphs/${sceneGraphId}/edges/${edgeId}`)
  return response.data
}

export async function getSceneGraphList(): Promise<ApiResponse<string[]>> {
  const response = await apiClient.get('/scenegraphs/list')
  return response.data
}

export async function getProjectList(): Promise<ApiResponse<string[]>> {
  const response = await apiClient.get('/projects')
  return response.data
}

export async function getProjectResources(
  projectId: string
): Promise<ApiResponse<{ path: string; type: string }[]>> {
  const response = await apiClient.get(`/projects/${projectId}/resources`)
  return response.data
}

export interface LanguageInfo {
  code: string
  displayName: string
  isCurrent: boolean
}

export async function getLanguages(): Promise<ApiResponse<LanguageInfo[]>> {
  const response = await apiClient.get('/localization/languages')
  return response.data
}

export async function getTranslations(
  lang?: string
): Promise<ApiResponse<{ language: string; translations: Record<string, string> }>> {
  const params = lang ? { lang } : {}
  const response = await apiClient.get('/localization/translations', { params })
  return response.data
}

export async function switchLanguage(
  language: string
): Promise<ApiResponse<object>> {
  const response = await apiClient.post('/localization/language', { language })
  return response.data
}

export { apiClient }

export interface SceneVnsDocument {
  sceneId: string
  path: string
  content: string | null
  revision: string | null
  graph: VnsGraph | null
  sourceOutOfDate: boolean
  embedded: boolean
}

export interface SceneVnsEdit {
  revision: string | null
  content: string | null
  graph?: VnsGraph
  positions?: Record<string, { x: number; y: number }>
  refreshSource?: boolean
  relayout?: boolean
}

export const sceneVnsApi = {
  async read(sceneId: string) {
    const response = await apiClient.get<ApiResponse<SceneVnsDocument>>(`/scenegraphs/${encodeURIComponent(sceneId)}/vns`)
    if (!response.data.data) throw new Error('无法读取场景剧本')
    return response.data.data
  },
  async write(sceneId: string, edit: SceneVnsEdit) {
    const response = await apiClient.put<ApiResponse<SceneVnsDocument>>(`/scenegraphs/${encodeURIComponent(sceneId)}/vns`, edit)
    if (!response.data.data) throw new Error('无法保存场景剧本')
    return response.data.data
  },
}

export const sceneGraphApi = {
  get: async (id: string) => {
    return await apiClient.get(`/scenegraphs/${id}`)
  },

  put: async (id: string, data: any) => {
    return await apiClient.put(`/scenegraphs/${id}`, data)
  },

  post: async (data: any) => {
    return await apiClient.post('/scenegraphs', data)
  },

  delete: async (id: string) => {
    return await apiClient.delete(`/scenegraphs/${id}`)
  },

  save: async (sceneId: string, data: any) => {
    return await sceneGraphApi.put(sceneId, data)
  },

  copy: async (sourceSceneId: string, destinationSceneId: string, graph?: unknown) => {
    return await apiClient.post(`/scenegraphs/${encodeURIComponent(destinationSceneId)}/copy`, { sourceSceneId, graph })
  },

  create: async (data: any) => {
    return await sceneGraphApi.post(data)
  },

  exportScript: async (sceneId: string, scriptPath: string, graph: unknown) => {
    return await apiClient.put<ApiResponse<unknown> & { action: 'created' | 'updated' }>(
      `/scenegraphs/${encodeURIComponent(sceneId)}/vns-export`, { scriptPath, graph },
    )
  },

  list: async () => {
    return await apiClient.get('/scenegraphs/list')
  }
}

export const localizationApi = {
  get: async (lang?: string) => {
    const params = lang ? { lang } : {}
    return await apiClient.get('/localization/translations', { params })
  },

  getTranslations: async (lang?: string) => {
    return await localizationApi.get(lang)
  },

  setLanguage: async (language: string) => {
    return await apiClient.post('/localization/language', { language })
  },

  getLanguages: async () => {
    return await apiClient.get('/localization/languages')
  },

  /**
   * 写入项目译文：后端合并进 Locales/<lang>.po（已有条目更新，其它条目保留）。
   * key 取自场景节点的 textKey / choiceText_iKey。
   */
  saveTranslations: async (language: string, translations: Record<string, string>, sources?: Record<string, string>) => {
    return await apiClient.put('/localization/translations', { language, translations, sources })
  }
}

export const settingsApi = {
  get: async () => {
    return await apiClient.get<{ success: boolean; data?: { settings?: Record<string, unknown> }; error?: string }>('/settings')
  },

  put: async (settings: any) => {
    return await apiClient.put('/settings', settings)
  },

  getSettings: async () => {
    return await settingsApi.get()
  },

  saveSettings: async (settings: Record<string, unknown>) => {
    return await apiClient.put('/settings', { settings })
  },

  getMcpStatus: async () => {
    return await apiClient.get<{ success: boolean; data?: McpStatus; error?: string }>('/mcp/status')
  },

  runMcpCurlTest: async () => {
    return await apiClient.post<{ success: boolean; data?: { command: string; output: string; failed?: boolean }; error?: string }>('/mcp/curl-test')
  }
}

export interface McpRuntimeSummary {
  serverInfo: { name: string; version: string }
  protocolVersions: string[]
  latestProtocolVersion: string
  capabilities: Record<string, unknown>
  counts: { tools: number; resources: number; prompts: number }
  tools: string[]
  resources: string[]
  prompts: string[]
  sessions: number
  requests: number
  lastRequestAt: string | null
  startedAt: string | null
  endpoint?: string
}

export interface McpStatus {
  enabled: boolean
  endpoint: string
  curlCommand: string
  config: Record<string, unknown>
  logs: Array<{ timestamp: string; level: string; message: string }>
  runtime?: McpRuntimeSummary | null
}

export const projectApi = {
  openProject: async (projectId: string) => {
    return await apiClient.get(`/projects/${projectId}`)
  },

  saveProject: async (projectId: string, data: Record<string, unknown>) => {
    return await apiClient.put(`/projects/${projectId}`, data)
  },

  listProjects: async () => {
    return await apiClient.get('/projects')
  }
}

export const fileBrowserApi = {
  list: async (path?: string) => {
    if (path) {
      return await apiClient.get(`/files?path=${encodeURIComponent(path)}`)
    }
    return await apiClient.get('/files')
  },
  
  read: async (path: string) => {
    return await apiClient.get(`/files/read?path=${encodeURIComponent(path)}`)
  },
  
  write: async (path: string, content: string) => {
    return await apiClient.post('/files/write', { path, content })
  },
  
  create: async (path: string, isDirectory: boolean) => {
    return await apiClient.post('/files/create', { path, isDirectory })
  },
  
  delete: async (path: string) => {
    return await apiClient.delete(`/files?path=${encodeURIComponent(path)}`)
  }
}

// ==================== JSON ↔ Blueprint 转换 API ====================

export interface JsonExportResult {
  sceneId: string
  jsonContent: string
  exportedAt: string
}

export interface JsonImportResult {
  sceneId: string
  nodeCount: number
  edgeCount: number
  importedAt: string
}

export interface JsonValidationResult {
  valid: boolean
  errors: string[]
  warnings: string[]
  stats: {
    nodeCount: number
    edgeCount: number
    resourceCount: number
    uuidCount: number
  }
}

export interface UuidEntry {
  uuid: string
  entityType: string
  name: string
  displayName: string
  createdAt: string
  updatedAt: string
}

export const jsonConversionApi = {
  /** 导出蓝图为 JSON */
  exportJson: async (
    sceneId: string,
    options?: { displayName?: string; description?: string; author?: string }
  ): Promise<ApiResponse<JsonExportResult>> => {
    const params = new URLSearchParams()
    if (options?.displayName) params.set('displayName', options.displayName)
    if (options?.description) params.set('description', options.description)
    if (options?.author) params.set('author', options.author)
    const qs = params.toString() ? `?${params.toString()}` : ''
    const response = await apiClient.get(`/json/export/${sceneId}${qs}`)
    return response.data
  },

  /** 从 JSON 内容导入蓝图 */
  importJson: async (
    sceneId: string,
    jsonContent: string,
    clearExisting: boolean = true
  ): Promise<ApiResponse<JsonImportResult>> => {
    const response = await apiClient.post(`/json/import/${sceneId}`, {
      jsonContent,
      clearExisting,
    })
    return response.data
  },

  /** 上传 JSON 文件并导入 */
  uploadJson: async (
    sceneId: string,
    file: File
  ): Promise<ApiResponse<JsonImportResult>> => {
    const formData = new FormData()
    formData.append('file', file)
    const response = await apiClient.post(`/json/upload/${sceneId}`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return response.data
  },

  /** 验证 JSON 格式 */
  validateJson: async (
    jsonContent: string
  ): Promise<ApiResponse<JsonValidationResult>> => {
    const response = await apiClient.post('/json/validate', { jsonContent })
    return response.data
  },

  /** 获取 UUID 注册表 */
  getUuidRegistry: async (): Promise<ApiResponse<UuidEntry[]>> => {
    const response = await apiClient.get('/json/uuid-registry')
    return response.data
  },

  /** 按类型获取 UUID 注册表 */
  getUuidRegistryByType: async (
    entityType: string
  ): Promise<ApiResponse<UuidEntry[]>> => {
    const response = await apiClient.get(`/json/uuid-registry/${entityType}`)
    return response.data
  },

  /** 获取 UUID 详情 */
  getUuidDetail: async (uuid: string): Promise<ApiResponse<any>> => {
    const response = await apiClient.get(`/json/uuid-registry/detail/${uuid}`)
    return response.data
  },

  /** 获取 JSON 快照 */
  getJsonSnapshot: async (
    sceneId: string
  ): Promise<ApiResponse<{ sceneId: string; jsonContent: string }>> => {
    const response = await apiClient.get(`/json/snapshot/${sceneId}`)
    return response.data
  },
}

// ---------------------------------------------------------------------------
// 旧项目在 Assets/Scripts 中使用的独立 VNS 文本资产
// ---------------------------------------------------------------------------

export interface ScriptSummary {
  name: string
  path: string
  size: number
  updatedAt: string
}

export interface ScriptDocument extends ScriptSummary {
  content: string
}

export const scriptApi = {
  /** 列出 Assets/Scripts 下的全部 .vns */
  list: async (): Promise<ApiResponse<{ root: string; scripts: ScriptSummary[] }>> => {
    const response = await apiClient.get('/scripts')
    return response.data
  },

  /** 读取单个脚本 */
  read: async (scriptPath: string): Promise<ApiResponse<ScriptDocument>> => {
    const response = await apiClient.get('/scripts/content', { params: { path: scriptPath } })
    return response.data
  },

  /** 保存脚本正文 */
  write: async (scriptPath: string, content: string): Promise<ApiResponse<ScriptSummary>> => {
    const response = await apiClient.put('/scripts/content', { path: scriptPath, content })
    return response.data
  },

  /** 新建脚本（同名已存在时返回 409） */
  create: async (name: string, content = ''): Promise<ApiResponse<ScriptSummary>> => {
    const response = await apiClient.post('/scripts', { name, content })
    return response.data
  },

  /** 删除脚本 */
  remove: async (scriptPath: string): Promise<ApiResponse<ScriptSummary>> => {
    const response = await apiClient.delete('/scripts', { params: { path: scriptPath } })
    return response.data
  },
}

// ---------------------------------------------------------------------------
// VNScript（真 C# 脚本）：宿主进程提供的检查器数据
// 失败时后端额外带 code，面板据此区分「没装 .NET」和「脚本写错了」。
// ---------------------------------------------------------------------------

export type VnScriptValue = string | number | boolean | null | { X: number; Y: number } | { R: number; G: number; B: number; A: number }

export interface VnScriptMember {
  name: string
  kind: string
  type?: string
  header?: string | null
  tooltip?: string | null
  readOnly?: boolean
  value?: VnScriptValue
  range?: { min: number; max: number } | null
  asset?: string | null
  options?: string[] | null
  lines?: { min: number; max: number } | null
}

export interface VnScriptSchema {
  script: string
  type: string
  members: VnScriptMember[]
  valuesFile?: string
}

export interface VnScriptEntry extends ScriptSummary {
  id: string
  valuesPath: string
  loaded: boolean
  type: string | null
  hooks: string[]
}

export interface VnScriptListResult {
  root: string
  bundle: string | null
  rid: string
  host: { running: boolean; command: string; pending: number } | null
  executionEnabled: boolean
  scripts: VnScriptEntry[]
}

export interface VnScriptFieldError {
  name: string
  code?: string
  message: string
}

export interface VnScriptValuesResult {
  applied: string[]
  clamped: string[]
  errors: VnScriptFieldError[]
  values: Record<string, VnScriptValue>
  file: string
}

export interface VnScriptFailure {
  success: false
  error: string
  code: string
}

export interface VnScriptDiagnostic {
  severity: 'error' | 'warning' | 'info'
  id: string
  message: string
  file: string
  line: number
  column: number
}

export interface VnScriptCompileResult {
  compiled: boolean
  bundle: string | null
  rid?: string
  files?: number
  references?: number
  errors: number
  warnings: number
  elapsedMs: number
  diagnostics: VnScriptDiagnostic[]
}

export interface VnScriptDocument {
  id: string
  path: string
  content: string
}

export interface VnScriptFileSummary {
  id: string
  path: string
  size: number
  updatedAt: string
}

export const vnScriptApi = {
  /** 列出 VNScripts/*.vnscript，并附带宿主加载状态 */
  list: async (): Promise<ApiResponse<VnScriptListResult>> => {
    const response = await apiClient.get('/vnscript/scripts')
    return response.data
  },

  setExecution: async (enabled: boolean): Promise<{ enabled: boolean; error?: string }> => {
    const bridge = window.visunoviaDesktop
    if (!bridge?.setVnScriptExecution) return { enabled: false, error: '请使用桌面编辑器启用脚本执行' }
    return bridge.setVnScriptExecution(enabled)
  },

  /** 取检查器成员表（宿主的当前值） */
  schema: async (script: string): Promise<ApiResponse<VnScriptSchema>> => {
    const response = await apiClient.get('/vnscript/schema', { params: { script } })
    return response.data
  },

  /** 写入字段；宿主钳制/拒绝后返回 applied 与 errors */
  setValues: async (script: string, values: Record<string, VnScriptValue>): Promise<ApiResponse<VnScriptValuesResult>> => {
    const response = await apiClient.put('/vnscript/values', { script, values })
    return response.data
  },

  /** 重新载入当前已授权的程序集 */
  reload: async (): Promise<ApiResponse<unknown>> => {
    const response = await apiClient.post('/vnscript/reload', {})
    return response.data
  },

  /** Roslyn 编译 VNScripts/*.vnscript 并返回诊断 */
  compile: async (): Promise<ApiResponse<VnScriptCompileResult>> => {
    const response = await apiClient.post('/vnscript/compile', {}, { timeout: 130000 })
    return response.data
  },

  format: async (content: string): Promise<ApiResponse<{ content: string }>> => {
    const response = await apiClient.post('/vnscript/format', { content })
    return response.data
  },

  /** 读脚本源码（Monaco 加载用） */
  readScript: async (script: string): Promise<ApiResponse<VnScriptDocument>> => {
    const response = await apiClient.get('/vnscript/content', { params: { script } })
    return response.data
  },

  /** 保存脚本源码；不编译，编译由 compile() 单独触发 */
  writeScript: async (script: string, content: string): Promise<ApiResponse<VnScriptFileSummary>> => {
    const response = await apiClient.put('/vnscript/content', { script, content })
    return response.data
  },

  /** 新建脚本（同名已存在返回 409） */
  createScript: async (name: string, content?: string): Promise<ApiResponse<VnScriptFileSummary>> => {
    const response = await apiClient.post('/vnscript/scripts', { name, content })
    return response.data
  },

  /** 宿主进程状态，用于面板角标 */
  status: async (): Promise<ApiResponse<{ host: unknown; bundle: string | null; rid: string; scripts: string[] }>> => {
    const response = await apiClient.get('/vnscript/status')
    return response.data
  },
}

// ---------------------------------------------------------------------------
// 项目资源清单：剧本补全需要知道有哪些背景/音乐/音效/语音文件
// ---------------------------------------------------------------------------

export interface ProjectResourceScan {
  sprites: string[]
  backgrounds: string[]
  bgm: string[]
  voice: string[]
  sfx: string[]
}

export const resourceApi = {
  list: async (): Promise<ProjectResourceScan> => {
    const response = await apiClient.get('/resources')
    return response.data
  },
}
