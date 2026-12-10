import { ref } from 'vue'

const CHECK_INTERVAL_MS = 30_000
const RETRY_DELAY_MS = 2_000
const REQUIRED_FAILURES = 2

type HealthProbe = () => Promise<{ status: number; data: unknown }>

interface Monitor {
  probe: HealthProbe
  interval?: number
  retry?: number
  request?: Promise<void>
  activity: number
}

const visible = ref(false)
const lastError = ref('')
const lastCheckedAt = ref<Date | null>(null)
const retryCount = ref(0)

let monitor: Monitor | undefined
let dismissed = false

function clearRetry(active: Monitor) {
  window.clearTimeout(active.retry)
  active.retry = undefined
}

function markOnline(active: Monitor) {
  clearRetry(active)
  visible.value = false
  lastError.value = ''
  retryCount.value = 0
  dismissed = false
}

function checkBackendHealth(): Promise<void> | undefined {
  const active = monitor
  if (!active || active.request) return active?.request

  clearRetry(active)
  const activity = active.activity
  active.request = Promise.resolve()
    .then(() => active.probe())
    .then(({ status, data }) => {
      const health = data as { success?: boolean; status?: string } | null
      if (status !== 200) throw new Error(`HTTP ${status}`)
      if (health?.success !== true || health.status !== 'ok') throw new Error('后端返回的健康状态无效')
      if (monitor === active) markOnline(active)
    })
    .catch((error: unknown) => {
      // 健康检查等待期间已有新请求收到响应，当前通道仍能通信。
      if (monitor !== active || active.activity !== activity) return
      retryCount.value++
      lastError.value = error instanceof Error ? error.message : '无法连接到编辑器后端'
      if (retryCount.value >= REQUIRED_FAILURES) {
        visible.value = !dismissed
      } else {
        active.retry = window.setTimeout(checkBackendHealth, RETRY_DELAY_MS)
      }
    })
    .finally(() => {
      active.request = undefined
      if (monitor === active) lastCheckedAt.value = new Date()
    })
  return active.request
}

function startBackendHealthMonitor(probe: HealthProbe) {
  if (monitor) return
  monitor = { probe, activity: 0 }
  markOnline(monitor)
  monitor.interval = window.setInterval(checkBackendHealth, CHECK_INTERVAL_MS)
  void checkBackendHealth()
}

function stopBackendHealthMonitor() {
  if (!monitor) return
  window.clearInterval(monitor.interval)
  clearRetry(monitor)
  monitor = undefined
}

function dismissBackendConnectionModal() {
  dismissed = true
  visible.value = false
}

export function reportBackendRequestFailure() {
  if (monitor && monitor.retry === undefined) void checkBackendHealth()
}

export function reportBackendRequestSuccess() {
  if (!monitor) return
  monitor.activity++
  markOnline(monitor)
}

export function useBackendConnectionMonitor() {
  return {
    visible,
    lastError,
    lastCheckedAt,
    retryCount,
    startBackendHealthMonitor,
    stopBackendHealthMonitor,
    checkBackendHealth,
    dismissBackendConnectionModal,
  }
}
