<template>
  <div class="panel-window">
    <header class="panel-window-titlebar">
      <span class="panel-window-title">{{ panelTitle }}</span>
      <span
        class="panel-window-status"
        :class="{ connected }"
        role="status"
        :aria-label="connected ? t('panels.followingHint', '已跟随主窗口的场景与选择') : t('panels.waitingHint', '正在等待主窗口…')"
        :title="connected ? t('panels.followingHint', '已跟随主窗口的场景与选择') : t('panels.waitingHint', '正在等待主窗口…')"
      >
        <span class="panel-window-status-dot" aria-hidden="true"></span>
        <span class="panel-window-status-text">
          {{ connected ? t('panels.followingMain', '已跟随主窗口') : t('panels.waitingMain', '等待主窗口…') }}
        </span>
      </span>
      <button
        type="button"
        class="panel-window-action"
        :class="{ active: pinned }"
        :title="pinned ? t('panels.unpin', '取消置顶') : t('panels.pin', '置顶窗口')"
        :aria-label="pinned ? t('panels.unpin', '取消置顶') : t('panels.pin', '置顶窗口')"
        :aria-pressed="pinned"
        @click="togglePinned"
      >
        <svg class="panel-window-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="currentColor"
            d="M16 9V4h1a1 1 0 0 0 0-2H7a1 1 0 0 0 0 2h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"
          />
        </svg>
      </button>
      <button
        type="button"
        class="panel-window-action panel-window-dock-back"
        :title="t('panels.dockBack', '并入主窗口')"
        :aria-label="t('panels.dockBack', '并入主窗口')"
        @click="dockBack"
      >
        <span class="panel-window-dock-label">{{ t('panels.dockBackShort', '并入') }}</span>
      </button>
    </header>
    <div class="panel-window-body">
      <div v-if="!localizationReady" class="panel-window-loading" role="status">
        <span class="panel-window-spinner" aria-hidden="true"></span>
        <span>{{ t('app.loading', '加载中…') }}</span>
      </div>
      <component :is="panelComponent" v-else-if="panelComponent" />
      <div v-else class="panel-window-missing">
        {{ t('panels.missing', '未找到面板') }}：{{ panelId || '(未指定)' }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import { prepareScriptTransfer } from '@/script/workspaceCommands'
import { useRoute } from 'vue-router'
import { getPanelDefinition } from '@/config/panelRegistry'
import { useLocalization } from '@/composables/useLocalization'
import { useLocalizationStore } from '@/stores/useLocalizationStore'
import { useUIStore } from '@/stores/useUIStore'
import { usePanelWindowClient } from '@/composables/usePanelWindowSync'
import { PANEL_CHANNEL_NAME } from '@/composables/usePanelWindows'

const route = useRoute()
const { t } = useLocalization()
const localizationStore = useLocalizationStore()
const uiStore = useUIStore()
// 面板窗口是独立渲染进程：必须等到语言包加载完成再挂载面板，
// 否则 tSync 首次渲染会拿到原始 key，而且不会因缓存更新而重渲染。
const localizationReady = computed(() => localizationStore.isReady || Boolean(localizationStore.error))

function resolvePanelId(): string {
  const fromRoute = String(route.query.panel || '')
  if (fromRoute) return fromRoute
  try {
    return String(new URLSearchParams(window.location.search).get('panel') || '')
  } catch {
    return ''
  }
}

const panelId = computed(resolvePanelId)
const definition = computed(() => getPanelDefinition(panelId.value))
const panelComponent = computed(() => definition.value?.component || null)
const panelTitle = computed(() => {
  const panel = definition.value
  return panel ? `${t(panel.titleKey, panel.titleFallback)} - Visunovia` : 'Visunovia'
})

const { connected } = usePanelWindowClient(panelId)
const pinned = ref(false)

type ProjectPanelMessage =
  | { type: 'project-open-scene'; sceneId: string }
  | { type: 'project-open-settings' }

function notifyProjectHost(message: ProjectPanelMessage) {
  if (panelId.value !== 'project' || typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(PANEL_CHANNEL_NAME)
  channel.postMessage(message)
  channel.close()
}

watch(() => uiStore.openingFilePath, (filePath) => {
  if (panelId.value !== 'project' || !filePath) return
  const filename = filePath.split(/[\\/]/).pop() || ''
  const sceneId = filename.replace(/\.lor$/i, '')
  if (sceneId) notifyProjectHost({ type: 'project-open-scene', sceneId })
  uiStore.openingFilePath = null
})

watch(() => uiStore.showProjectPreferences, (visible) => {
  if (panelId.value !== 'project' || !visible) return
  notifyProjectHost({ type: 'project-open-settings' })
  uiStore.closeProjectPreferences()
})

watchEffect(() => {
  document.title = panelTitle.value
  void window.visunoviaDesktop?.setWindowTitle?.(panelTitle.value)
})

async function togglePinned() {
  const nextPinned = !pinned.value
  const bridge = window.visunoviaDesktop
  if (bridge?.setPanelAlwaysOnTop) {
    try {
      const result = await bridge.setPanelAlwaysOnTop({ panelId: panelId.value, alwaysOnTop: nextPinned })
      if (!result?.ok) return
    } catch {
      return
    }
  }
  pinned.value = nextPinned
}

async function dockBack() {
  if (!await prepareScriptTransfer(panelId.value, true)) return
  const bridge = window.visunoviaDesktop
  if (bridge?.dockPanelBack) {
    void bridge.dockPanelBack({ panelId: panelId.value })
    return
  }
  // Web 模式：广播给主窗口后关闭自身
  try {
    const channel = new BroadcastChannel(PANEL_CHANNEL_NAME)
    channel.postMessage({ type: 'dock-back', panelId: panelId.value })
    channel.close()
  } catch {
    // BroadcastChannel 不可用时只关闭窗口
  }
  window.close()
}

let dockChannel: BroadcastChannel | undefined
onMounted(() => {
  const bridge = window.visunoviaDesktop
  if (!bridge?.dockPanelBack && typeof BroadcastChannel !== 'undefined') {
    dockChannel = new BroadcastChannel(PANEL_CHANNEL_NAME)
    dockChannel.onmessage = ({ data }) => {
      if (data?.type === 'request-dock-back' && data.panelId === panelId.value) void dockBack()
    }
  }
  if (bridge?.notifyReady) bridge.notifyReady()
  void localizationStore.initialize().catch(() => { /* 失败时回退显示原始 key */ })
})
onBeforeUnmount(() => dockChannel?.close())
</script>

<style scoped>
/* 面板窗口是独立文档：禁止文档级滚动条，滚动交给各面板内部，
   否则 100vw 会叠加滚动条宽度，把标题栏右侧按钮挤出窗口。 */
:global(html),
:global(body) {
  width: 100%;
  height: 100%;
  margin: 0;
  /* 全局样式给 body 设了 min-width: 320px，窄面板窗口（如 320 外层宽的层级）
     内容区只有 ~304px，会把右侧按钮和徽章挤出可视区。 */
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.panel-window {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--md-sys-color-surface-container);
  color: var(--md-sys-color-on-surface);
}

.panel-window-titlebar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  min-height: 32px;
  padding: 0 8px 0 10px;
  background: var(--md-sys-color-surface-container-high);
  border-bottom: 1px solid var(--md-sys-color-outline-variant);
  user-select: none;
}

.panel-window-title {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--md-sys-color-on-surface-variant);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.panel-window-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 0;
  font-size: 10px;
  color: var(--md-sys-color-on-surface-variant);
  background: color-mix(in srgb, var(--md-sys-color-on-surface-variant) 10%, transparent);
}

.panel-window-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--md-sys-color-outline, #938f99);
}

.panel-window-status.connected .panel-window-status-dot {
  background: #3fb950;
}

.panel-window-status.connected {
  color: var(--md-sys-color-on-surface);
}

.panel-window-action {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: var(--md-sys-shape-corner-small, 3px);
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font-size: 11px;
  padding: 3px 8px;
  cursor: pointer;
  line-height: 1.4;
}

.panel-window-action:hover {
  background: var(--md-sys-color-secondary-container, #37373d);
}

.panel-window-action.active {
  border-color: var(--md-sys-color-primary);
  background: color-mix(in srgb, var(--md-sys-color-primary) 18%, transparent);
}

.panel-window-icon {
  width: 14px;
  height: 14px;
  display: block;
}

.panel-window-dock-back:hover {
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
}

.panel-window-body {
  flex: 1;
  overflow: hidden;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--md-sys-color-surface-container);
}

.panel-window-body > :deep(*) {
  flex: 1;
  min-height: 0;
}

.panel-window-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  height: 100%;
  color: var(--md-sys-color-on-surface-variant);
  font-size: 12px;
}

.panel-window-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid color-mix(in srgb, var(--md-sys-color-on-surface-variant) 30%, transparent);
  border-top-color: var(--md-sys-color-primary);
  border-radius: 50%;
  animation: panel-window-spin 0.8s linear infinite;
}

@keyframes panel-window-spin {
  to { transform: rotate(360deg); }
}

.panel-window-missing {
  margin: auto;
  color: var(--md-sys-color-on-surface-variant);
  font-size: 13px;
}

/* 窄面板窗口（例如 320px 宽的层级）优先保证标题可见：状态只留圆点，“并入”继续显示 */
@media (max-width: 480px) {
  .panel-window-status-text {
    display: none;
  }

  .panel-window-status {
    padding: 2px 5px;
  }

  .panel-window-titlebar {
    gap: 5px;
    padding: 0 6px 0 8px;
  }

  .panel-window-action {
    padding: 3px 6px;
  }
}

@media (max-width: 300px) {
  .panel-window-dock-label {
    display: none;
  }

  .panel-window-dock-back::before {
    content: '⇤';
    font-size: 12px;
  }
}
</style>
