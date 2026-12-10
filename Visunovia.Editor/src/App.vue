<template>
  <div id="app">
    <BackendConnectionModal />
    <ExtensionInterferenceModal />
    <div v-if="localizationStore.isLoading && isEditorRoute" class="loading-screen">
      <div class="loading-spinner"></div>
      <p>{{ t('app.loading') }}</p>
    </div>
    <RouterView v-else />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import { checkBackendConnection } from '@/api'
import { useLocalization } from '@/composables/useLocalization'
import { useLocalizationStore } from '@/stores/useLocalizationStore'
import { useBackendConnectionMonitor } from '@/composables/useBackendConnectionMonitor'
import { useTheme } from '@/composables/useTheme'
import { useThemePacks } from '@/theme'
import BackendConnectionModal from '@/components/BackendConnectionModal.vue'
import ExtensionInterferenceModal from '@/components/ExtensionInterferenceModal.vue'
const { t } = useLocalization()
const localizationStore = useLocalizationStore()
const route = useRoute()
const { startBackendHealthMonitor, stopBackendHealthMonitor } = useBackendConnectionMonitor()
const { loadTheme } = useTheme()
const { loadThemePacks } = useThemePacks()

// 编辑器页面需要等待本地化初始化，其他页面（Preferences/About 等 Popup）可直接渲染
const isEditorRoute = computed(() => route.path === '/' || route.name === 'editor')

onMounted(async () => {
  startBackendHealthMonitor(checkBackendConnection)
  await loadTheme()
  // 主题包在旧主题之后加载：包是配色最终来源，舞台 scope 在此一并注入
  await loadThemePacks()

  try {
    await localizationStore.initialize()
  } catch (error) {
    console.error('Failed to initialize:', error)
  } finally {
    window.visunoviaDesktop?.notifyReady?.()
  }
})

onUnmounted(stopBackendHealthMonitor)
</script>

<style scoped>
.loading-screen {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100vh;
  gap: 1rem;
  background: var(--vn-bg);
  color: var(--vn-text);
}

.loading-spinner {
  width: 40px;
  height: 40px;
  border: 3px solid var(--vn-border);
  border-top-color: var(--vn-accent);
  border-radius: 50%;
  animation: spin 1s linear infinite;
}

@keyframes spin {
  0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }
}
</style>
