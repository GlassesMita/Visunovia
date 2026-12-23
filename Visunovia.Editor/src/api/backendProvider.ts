import axios, { type AxiosInstance, type AxiosResponse } from 'axios'
import { desktopBridgeFor } from '@/utils/desktopBridge'
import { editorPreferences } from '@/utils/editorPreferences'
import { reportBackendRequestFailure, reportBackendRequestSuccess } from '@/composables/useBackendConnectionMonitor'

export interface BackendRequest {
  method: string
  url: string
  data?: unknown
  params?: unknown
  headers?: Record<string, string>
  /** 超时毫秒数；Electron IPC 请求默认 30s，防止后端无响应时永久挂起 */
  timeout?: number
}

export interface BackendResponse<T = unknown> {
  status: number
  data: T
}

type MultipartEntry = [name: string, value: string | { filename: string; contentType: string; bytes: ArrayBuffer }]
type ElectronRequest = BackendRequest & { multipart?: MultipartEntry[] }

export interface BackendProvider {
  request<T = unknown>(request: BackendRequest): Promise<BackendResponse<T>>
  checkHealth(): Promise<BackendResponse>
}

const HEALTH_REQUEST = { method: 'GET', url: '/system/health', timeout: 5_000 }

export class HttpBackendProvider implements BackendProvider {
  private readonly client: AxiosInstance

  constructor() {
    this.client = axios.create({
      headers: {
        'Content-Type': 'application/json',
      },
    })
  }

  async request<T = unknown>(request: BackendRequest): Promise<BackendResponse<T>> {
    try {
      const response = await this.client.request<T>({
        ...request,
        baseURL: editorPreferences.value.apiBaseUrl,
        timeout: request.timeout ?? editorPreferences.value.requestTimeout,
      })
      reportBackendRequestSuccess()
      return response
    } catch (error) {
      if (axios.isAxiosError(error) && error.response) {
        reportBackendRequestSuccess()
      } else if (axios.isAxiosError(error) && error.request && !axios.isCancel(error)) {
        reportBackendRequestFailure()
      }
      throw error
    }
  }

  checkHealth(): Promise<BackendResponse> {
    return this.client.request({ ...HEALTH_REQUEST, baseURL: editorPreferences.value.apiBaseUrl, validateStatus: () => true })
  }
}

export class ElectronBackendProvider implements BackendProvider {
  constructor(private readonly bridge: DesktopBridge) {}

  async request<T = unknown>(request: BackendRequest): Promise<BackendResponse<T>> {
    const payload = await toElectronRequest(request)
    let response: BackendResponse<T>
    try {
      response = await this.invoke<T>(payload)
    } catch (error) {
      reportBackendRequestFailure()
      throw error
    }
    reportBackendRequestSuccess()

    if (response.status >= 400) {
      const data = (response.data || {}) as { error?: string; code?: string }
      const message = String(data.error || `Backend request failed (${response.status})`)
      // 调用方需要区分工程状态和接口错误。
      throw Object.assign(new Error(message), { status: response.status, code: data.code })
    }
    return response
  }

  checkHealth(): Promise<BackendResponse> {
    return this.invoke(HEALTH_REQUEST)
  }

  private async invoke<T>(request: ElectronRequest): Promise<BackendResponse<T>> {
    const timeoutMs = request.timeout ?? editorPreferences.value.requestTimeout
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
    return Promise.race([
      this.bridge.request<T>(request),
      new Promise<never>((_resolve, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error(`Backend request timed out after ${timeoutMs}ms: ${request.method} ${request.url}`)), timeoutMs)
      }),
    ]).finally(() => clearTimeout(timeoutHandle))
  }
}

async function toElectronRequest(request: BackendRequest): Promise<ElectronRequest> {
  const { data, ...options } = request
  if (!(data instanceof FormData)) return toCloneableValue(request) as BackendRequest

  const multipart = await Promise.all(Array.from(data.entries(), async ([name, value]): Promise<MultipartEntry> => {
    if (typeof value === 'string') return [name, value]
    return [name, {
      filename: value.name,
      contentType: value.type || 'application/octet-stream',
      bytes: await value.arrayBuffer(),
    }]
  }))
  return { ...toCloneableValue(options) as BackendRequest, multipart }
}

function toCloneableValue(value: unknown): unknown {
  const seen = new WeakSet<object>()
  const serialized = JSON.stringify(value, (_key, nested) => {
    if (typeof nested === 'bigint') return nested.toString()
    if (typeof nested === 'function' || typeof nested === 'symbol') return undefined
    if (nested instanceof Error) {
      return { name: nested.name, message: nested.message, stack: nested.stack }
    }
    if (nested && typeof nested === 'object') {
      if (seen.has(nested)) return undefined
      seen.add(nested)
    }
    return nested
  })

  return serialized === undefined ? null : JSON.parse(serialized)
}

type DesktopBridge = NonNullable<Window['visunoviaDesktop']>

export interface StageWindowCommand {
  type: 'createWindow' | 'closeWindow' | 'showWindow' | 'hideWindow' | 'moveWindow' | 'resizeWindow' | 'setWindowAlwaysOnTop'
  targetWindow: number
  x?: number
  y?: number
  width?: number
  height?: number
  duration?: number
  alwaysOnTop?: boolean
}

export interface NativeDialogOptions {
  kind: 'file' | 'directory'
  title?: string
  defaultPath?: string
  extensions?: string[]
  filterName?: string
}

export interface EditorConsoleEntry {
  id?: string
  timestamp: string
  level: 'debug' | 'info' | 'success' | 'warning' | 'error'
  source: string
  message: string
}

export function createBackendProvider(): BackendProvider {
  const bridge = desktopBridgeFor('request')
  return bridge ? new ElectronBackendProvider(bridge) : new HttpBackendProvider()
}

export function toAxiosLikeResponse<T>(response: BackendResponse<T>): AxiosResponse<T> {
  return {
    data: response.data,
    status: response.status,
    statusText: String(response.status),
    headers: {},
    config: {},
  } as AxiosResponse<T>
}
