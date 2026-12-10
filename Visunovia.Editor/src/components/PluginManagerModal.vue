<script setup lang="ts">
import { AlertTriangle, Play, X } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import {
  disablePlugin,
  enablePlugin,
  getPluginAudit,
  installPlugin,
  invokePlugin,
  listPlugins,
  scanPlugin,
  uninstallPlugin,
  type PluginAuditEntry,
  type PluginListItem,
  type PluginScanReport,
} from '@/api/pluginApi'
import { useUIStore } from '@/stores/useUIStore'
import { useEditorExtensionStore } from '@/stores/useEditorExtensionStore'
import { useLocalization } from '@/composables/useLocalization'

const uiStore = useUIStore()
const extensionStore = useEditorExtensionStore()
const { t } = useLocalization()

const plugins = ref<PluginListItem[]>([])
const auditEntries = ref<PluginAuditEntry[]>([])
const isLoading = ref(false)
const error = ref('')
const notice = ref('')

const sourcePath = ref('')
const scanPreview = ref<{ id: string; report: PluginScanReport } | null>(null)
const expandedReportId = ref<string | null>(null)

const invokePluginId = ref('')
const invokeCommand = ref('')
const invokeArgs = ref('[]')
const invokeResult = ref('')
const invokeRunning = ref(false)

const isBusy = computed(() => isLoading.value || invokeRunning.value)
const runtimeLabel = (runtime: string) => runtime.toUpperCase()

watch(
  () => uiStore.showPluginManager,
  (visible) => {
    if (visible) refresh()
  }
)

async function refresh() {
  isLoading.value = true
  error.value = ''
  try {
    plugins.value = await listPlugins()
    auditEntries.value = await getPluginAudit()
    await extensionStore.load(true)
    if (!plugins.value.find((item) => item.id === invokePluginId.value)) {
      invokePluginId.value = plugins.value[0]?.id ?? ''
      invokeCommand.value = ''
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    isLoading.value = false
  }
}

async function toggleEditorExtension(id: string, enabled: boolean) {
  error.value = ''
  notice.value = ''
  try {
    if (enabled) await extensionStore.disable(id)
    else await extensionStore.enable(id)
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

async function runEditorCommand(extensionId: string, commandId: string) {
  error.value = ''
  notice.value = ''
  try {
    const result = await extensionStore.invoke(extensionId, commandId)
    notice.value = result === undefined || result === null
      ? `已运行 ${commandId}`
      : `${commandId}: ${String(result).slice(0, 300)}`
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

async function handleScan() {
  error.value = ''
  notice.value = ''
  scanPreview.value = null
  if (!sourcePath.value.trim()) {
    error.value = t('plugins.errorPathRequired', '请填写插件源目录路径')
    return
  }
  isLoading.value = true
  try {
    const result = await scanPlugin(sourcePath.value.trim())
    scanPreview.value = { id: result.id, report: result.report }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    isLoading.value = false
  }
}

async function handleInstall() {
  error.value = ''
  notice.value = ''
  isLoading.value = true
  try {
    const installed = await installPlugin(sourcePath.value.trim())
    // PLG-6：升级新增权限要当场告知，而不是等用户点「启用」才发现
    const added = installed.permissionDiff?.added ?? []
    notice.value = added.length > 0
      ? t('plugins.installedNoticeWithNewPermissions', '已安装 {id}（默认停用）。此版本新增权限：{list}，启用时需要再次确认。')
          .replace('{id}', installed.id)
          .replace('{list}', added.join(', '))
      : t('plugins.installedNotice', '已安装 {id}（默认停用，请手动启用）').replace('{id}', installed.id)
    scanPreview.value = null
    sourcePath.value = ''
    await refresh()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    isLoading.value = false
  }
}

async function toggleEnabled(plugin: PluginListItem) {
  error.value = ''
  notice.value = ''
  isLoading.value = true
  try {
    if (plugin.enabled) {
      await disablePlugin(plugin.id)
    } else {
      // PLG-6：待确认权限必须让用户明确同意——插件能拿到项目数据/存储，
      // 不能因为「点了一下启用」就静默授权，升级新增的权限同样要过这一关。
      const pending = plugin.pendingPermissions ?? []
      let acceptPermissions = false
      if (pending.length > 0) {
        acceptPermissions = window.confirm(
          t('plugins.confirmPermissions', '插件 {name} 申请以下权限，允许后它可以读取或修改项目数据：\n\n{list}\n\n是否允许并启用？')
            .replace('{name}', plugin.name)
            .replace('{list}', pending.join('\n'))
        )
        if (!acceptPermissions) {
          isLoading.value = false
          return
        }
      }
      await enablePlugin(plugin.id, { acceptPermissions })
    }
    await refresh()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
    await refresh()
  } finally {
    isLoading.value = false
  }
}

async function handleUninstall(plugin: PluginListItem) {
  if (!window.confirm(t('plugins.confirmUninstall', '确定卸载插件 {id}？磁盘文件将一并删除。').replace('{id}', plugin.id))) return
  error.value = ''
  isLoading.value = true
  try {
    await uninstallPlugin(plugin.id)
    await refresh()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    isLoading.value = false
  }
}

function verdictLabel(report: PluginScanReport | undefined): string {
  if (!report) return t('plugins.verdictUnknown', '未扫描')
  return report.verdict === 'allow'
    ? t('plugins.verdictAllow', '扫描通过')
    : t('plugins.verdictReject', '扫描拒绝')
}

async function handleInvoke() {
  invokeResult.value = ''
  invokeRunning.value = true
  error.value = ''
  try {
    let args: unknown[] = []
    if (invokeArgs.value.trim()) {
      args = JSON.parse(invokeArgs.value)
      if (!Array.isArray(args)) throw new Error(t('plugins.errorArgsArray', '参数必须是 JSON 数组'))
    }
    const outcome = await invokePlugin(invokePluginId.value, invokeCommand.value.trim(), args)
    invokeResult.value = JSON.stringify({ result: outcome.result, elapsedMs: outcome.elapsedMs, logs: outcome.logs }, null, 2)
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    invokeRunning.value = false
  }
}

function toggleReport(id: string) {
  expandedReportId.value = expandedReportId.value === id ? null : id
}
</script>

<template>
  <Teleport to="body">
    <Transition name="plugin-modal-fade">
      <div v-if="uiStore.showPluginManager" class="plugin-overlay" @click.self="uiStore.closePluginManager()">
        <section class="plugin-manager" role="dialog" aria-modal="true" aria-labelledby="plugin-manager-title">
          <header class="plugin-header">
            <div>
              <h3 id="plugin-manager-title">{{ t('plugins.title', '插件管理器') }}</h3>
              <p>{{ t('plugins.subtitle', '加载外部代码（JS / WASM / IL）。所有程序集在安装与启用前都会经过静态安全扫描，混淆或危险 API 的程序集将被拒绝。') }}</p>
            </div>
            <button class="icon-button" type="button" :aria-label="t('common.close', 'Close')" @click="uiStore.closePluginManager()"><X :size="16" aria-hidden="true" /></button>
          </header>

          <section class="editor-extensions">
            <div class="extension-head">
              <div>
                <h4>项目扩展（Editor/）</h4>
                <p>把 JS 扩展放到项目根目录的 Editor/ 下。它们只会在编辑器中加载，打包为 .vnpkg 时整个 Editor/ 会被排除，Player 永远不会执行。</p>
              </div>
              <button type="button" :disabled="extensionStore.loading" @click="extensionStore.reload()">
                {{ extensionStore.loading ? '扫描中…' : '重新扫描' }}
              </button>
            </div>
            <p v-if="extensionStore.root" class="extension-root">{{ extensionStore.root }}</p>
            <p v-if="extensionStore.error" class="extension-error">{{ extensionStore.error }}</p>
            <p v-if="!extensionStore.exists" class="extension-empty">
              当前项目没有 Editor/ 目录。创建 <code>Editor/hello.js</code> 或 <code>Editor/hello/extension.json</code> 后重新扫描。
            </p>
            <p v-else-if="extensionStore.extensions.length === 0" class="extension-empty">
              Editor/ 下还没有 .js 脚本或带 extension.json 的扩展目录。
            </p>

            <div
              v-for="extension in extensionStore.extensions"
              :key="extension.id"
              class="extension-item"
              :class="{ active: extension.active, invalid: extension.invalid }"
            >
              <div class="extension-item-head">
                <div class="extension-title">
                  <strong>{{ extension.name }}</strong>
                  <span class="extension-chip">{{ extension.kind === 'script' ? '单文件' : '目录扩展' }}</span>
                  <span class="extension-chip">v{{ extension.version }}</span>
                  <span class="extension-status" :class="{ on: extension.enabled }">
                    {{ extension.active ? '运行中' : extension.enabled ? '已启用（未激活）' : '未启用' }}
                  </span>
                </div>
                <button
                  type="button"
                  class="primary"
                  :disabled="extensionStore.loading || extension.invalid"
                  @click="toggleEditorExtension(extension.id, extension.enabled)"
                >
                  {{ extension.enabled ? '停用' : '启用' }}
                </button>
              </div>

              <p class="extension-path">{{ extension.entry || extension.sourcePath }}</p>
              <div class="extension-meta">
                <span class="plugin-id">{{ extension.id }}</span>
                <span v-for="permission in extension.permissions" :key="permission" class="permission-chip">{{ permission }}</span>
              </div>
              <div v-if="extension.commands.length" class="extension-commands">
                <button
                  v-for="command in extension.commands"
                  :key="command.id"
                  type="button"
                  :disabled="!extension.active || extensionStore.loading || !extension.registeredCommands.includes(command.id)"
                  :title="extension.registeredCommands.includes(command.id) ? command.id : '脚本未注册该命令'"
                  @click="runEditorCommand(extension.id, command.id)"
                >
                  <Play :size="12" aria-hidden="true" />
                  {{ command.title }}
                </button>
              </div>
              <p v-if="extension.issues.length" class="extension-issue">{{ extension.issues.join('；') }}</p>
              <p v-if="extension.error" class="extension-error"><AlertTriangle :size="12" aria-hidden="true" /> {{ extension.error }}</p>
            </div>
          </section>

          <div class="plugin-install-row">
            <input
              v-model="sourcePath"
              type="text"
              :placeholder="t('plugins.pathPlaceholder', '插件目录路径（含 plugin.json）')"
              :disabled="isBusy"
            />
            <button type="button" :disabled="isBusy || !sourcePath.trim()" @click="handleScan">
              {{ t('plugins.scan', '扫描') }}
            </button>
            <button type="button" class="primary" :disabled="isBusy || !sourcePath.trim()" @click="handleInstall">
              {{ t('plugins.install', '安装') }}
            </button>
          </div>

          <div v-if="scanPreview" class="plugin-scan-preview" :class="scanPreview.report.verdict">
            <strong>{{ scanPreview.id }}</strong>
            <span class="verdict-badge" :class="scanPreview.report.verdict">{{ verdictLabel(scanPreview.report) }}</span>
            <ul>
              <li v-for="(reason, index) in scanPreview.report.reasons" :key="index" :class="reason.severity">
                [{{ reason.severity }}] {{ reason.code }} — {{ reason.detail }}
              </li>
            </ul>
          </div>

          <p v-if="error" class="plugin-error">{{ error }}</p>
          <p v-if="notice" class="plugin-notice">{{ notice }}</p>

          <div class="plugin-list">
            <div v-if="isLoading && plugins.length === 0" class="plugin-empty">{{ t('plugins.loading', '正在加载...') }}</div>
            <div v-else-if="plugins.length === 0" class="plugin-empty">{{ t('plugins.empty', '尚未安装任何插件') }}</div>

            <div v-for="plugin in plugins" v-else :key="plugin.id" class="plugin-item" :class="{ enabled: plugin.enabled }">
              <div class="plugin-item-head">
                <div class="plugin-title">
                  <strong>{{ plugin.name }}</strong>
                  <span class="runtime-chip" :class="plugin.runtime">{{ runtimeLabel(plugin.runtime) }}</span>
                  <span class="version">v{{ plugin.version }}</span>
                  <span class="verdict-badge" :class="plugin.scanReport?.verdict">{{ verdictLabel(plugin.scanReport) }}</span>
                </div>
                <div class="plugin-actions">
                  <button type="button" class="primary" :disabled="isBusy" @click="toggleEnabled(plugin)">
                    {{ plugin.enabled ? t('plugins.disable', '停用') : t('plugins.enable', '启用') }}
                  </button>
                  <button type="button" class="danger" :disabled="isBusy" @click="handleUninstall(plugin)">
                    {{ t('plugins.uninstall', '卸载') }}
                  </button>
                  <button type="button" :disabled="isBusy" @click="toggleReport(plugin.id)">
                    {{ expandedReportId === plugin.id ? t('plugins.hideReport', '收起报告') : t('plugins.showReport', '扫描报告') }}
                  </button>
                </div>
              </div>

              <div class="plugin-meta">
                <span class="plugin-id">{{ plugin.id }}</span>
                <span v-for="permission in plugin.permissions" :key="permission" class="permission-chip">{{ permission }}</span>
                <span v-if="plugin.permissions.length === 0" class="permission-chip none">{{ t('plugins.noPermissions', '无权限') }}</span>
                <span v-if="plugin.lastError" class="plugin-last-error"><AlertTriangle :size="12" aria-hidden="true" /> {{ plugin.lastError }}</span>
              </div>

              <div v-if="expandedReportId === plugin.id && plugin.scanReport" class="plugin-report">
                <div v-if="plugin.scanReport.capabilities.length" class="report-line">
                  {{ t('plugins.capabilities', '检测到能力诉求') }}: {{ plugin.scanReport.capabilities.join(', ') }}
                </div>
                <ul>
                  <li v-for="(reason, index) in plugin.scanReport.reasons" :key="index" :class="reason.severity">
                    [{{ reason.severity }}] {{ reason.code }} — {{ reason.detail }}
                  </li>
                  <li v-if="plugin.scanReport.reasons.length === 0" class="info">{{ t('plugins.noFindings', '未发现风险项') }}</li>
                </ul>
              </div>

              <div v-if="plugin.enabled" class="plugin-invoke">
                <select v-model="invokePluginId" class="invoke-select" :disabled="invokeRunning">
                  <option v-for="candidate in plugins.filter((item) => item.enabled)" :key="candidate.id" :value="candidate.id">
                    {{ candidate.name }}
                  </option>
                </select>
                <select v-model="invokeCommand" class="invoke-select" :disabled="invokeRunning || plugin.commands.length === 0">
                  <option value="" disabled>{{ t('plugins.commandPlaceholder', '选择命令') }}</option>
                  <option v-for="command in plugin.commands" :key="command" :value="command">{{ command }}</option>
                </select>
                <input
                  v-model="invokeArgs"
                  type="text"
                  class="invoke-args"
                  :placeholder="t('plugins.argsPlaceholder', 'JSON 参数，如 [1, 2]')"
                  :disabled="invokeRunning"
                />
                <button type="button" class="primary" :disabled="invokeRunning || !invokePluginId || !invokeCommand" @click="handleInvoke">
                  {{ t('plugins.run', '运行') }}
                </button>
              </div>
              <pre v-if="invokeResult && invokePluginId === plugin.id" class="invoke-result">{{ invokeResult }}</pre>
            </div>
          </div>

          <details class="plugin-audit">
            <summary>{{ t('plugins.auditLog', '审计日志') }}（{{ auditEntries.length }}）</summary>
            <ul>
              <li v-for="(entry, index) in auditEntries" :key="index" :class="entry.level">
                <span class="audit-time">{{ entry.timestamp.slice(11, 19) }}</span>
                [{{ entry.pluginId || 'system' }}] {{ entry.message }}
              </li>
            </ul>
          </details>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.plugin-overlay {
  position: fixed;
  inset: 0;
  z-index: 10020;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--vn-scrim);
  backdrop-filter: blur(6px);
}

.plugin-manager {
  width: 760px;
  max-width: calc(100vw - 40px);
  max-height: calc(100vh - 80px);
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
  border-radius: 0;
  background: var(--surface, var(--vn-bg));
  color: var(--text, #e8e8ea);
  overflow-y: auto;
}

.plugin-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.plugin-header h3 {
  margin: 0 0 4px;
  font-size: 17px;
}

.plugin-header p {
  margin: 0;
  font-size: 12px;
  opacity: 0.75;
  max-width: 560px;
}

.plugin-install-row {
  display: flex;
  gap: 8px;
}

.editor-extensions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid #33333f;
  border-radius: 0;
  background: var(--vn-hover);
}

.extension-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.extension-head h4 {
  margin: 0 0 3px;
  font-size: 14px;
}

.extension-head p {
  margin: 0;
  max-width: 560px;
  font-size: 11px;
  line-height: 1.5;
  opacity: 0.72;
}

.extension-root,
.extension-empty {
  margin: 0;
  font-size: 11px;
  opacity: 0.65;
  word-break: break-all;
}

.extension-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: 1px solid #343440;
  border-radius: 0;
  background: rgba(0, 0, 0, 0.14);
}

.extension-item.active {
  border-color: rgba(100, 220, 150, 0.4);
}

.extension-item.invalid {
  opacity: 0.7;
}

.extension-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.extension-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.extension-chip {
  padding: 1px 7px;
  border-radius: 0;
  background: var(--vn-hover-strong);
  font-size: 10px;
}

.extension-status {
  font-size: 10px;
  color: #a0a6b4;
}

.extension-status.on {
  color: var(--vn-success);
}

.extension-path {
  margin: 0;
  font-size: 11px;
  opacity: 0.6;
  word-break: break-all;
}

.extension-meta,
.extension-commands {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.extension-commands button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  font-size: 11px;
}

.extension-issue,
.extension-error {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
}

.extension-issue {
  color: var(--vn-warning);
}

.extension-error {
  color: var(--vn-danger);
}

.plugin-install-row input {
  flex: 1;
}

.plugin-scan-preview {
  padding: 10px 12px;
  border-radius: 0;
  font-size: 12px;
  border: 1px solid;
}

.plugin-scan-preview.allow { border-color: rgba(80, 200, 120, 0.5); }
.plugin-scan-preview.reject { border-color: rgba(230, 90, 90, 0.6); }
.plugin-scan-preview ul { margin: 8px 0 0; padding-left: 18px; }
.plugin-scan-preview li.critical { color: var(--vn-danger); }
.plugin-scan-preview li.warning { color: var(--vn-warning); }

.verdict-badge {
  margin-left: 8px;
  padding: 1px 8px;
  border-radius: 0;
  font-size: 11px;
}
.verdict-badge.allow { background: rgba(80, 200, 120, 0.18); color: var(--vn-success); }
.verdict-badge.reject { background: rgba(230, 90, 90, 0.2); color: var(--vn-danger); }

.plugin-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.plugin-item {
  padding: 12px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
}

.plugin-item.enabled {
  border-color: rgba(80, 200, 120, 0.35);
}

.plugin-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.plugin-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.runtime-chip {
  padding: 1px 7px;
  border-radius: 0;
  font-size: 11px;
  font-weight: 600;
}
.runtime-chip.js { background: rgba(240, 200, 80, 0.2); color: var(--vn-warning); }
.runtime-chip.wasm { background: rgba(100, 160, 240, 0.2); color: #7aa7e8; }
.runtime-chip.il { background: rgba(180, 120, 240, 0.2); color: #bb8ee8; }

.version { opacity: 0.6; font-size: 12px; }

.plugin-actions {
  display: flex;
  gap: 6px;
}

.plugin-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}

.plugin-id { opacity: 0.55; margin-right: 4px; }

.permission-chip {
  padding: 0 6px;
  border-radius: 0;
  background: rgba(120, 180, 255, 0.14);
  color: #8fb8ea;
  font-size: 11px;
}
.permission-chip.none { background: rgba(128, 128, 128, 0.15); color: inherit; opacity: 0.6; }

.plugin-last-error { color: var(--vn-danger); }

.extension-error svg,
.plugin-last-error svg {
  display: inline-block;
  vertical-align: -2px;
}

.plugin-report {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 0;
  background: rgba(0, 0, 0, 0.25);
  font-size: 12px;
}
.plugin-report ul { margin: 6px 0 0; padding-left: 18px; }
.plugin-report li.critical { color: var(--vn-danger); }
.plugin-report li.warning { color: var(--vn-warning); }
.plugin-report li.info { opacity: 0.7; }

.plugin-invoke {
  display: flex;
  gap: 6px;
  margin-top: 10px;
  flex-wrap: wrap;
}

.invoke-select, .invoke-args {
  font-size: 12px;
}
.invoke-args { flex: 1; min-width: 160px; }

.invoke-result {
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: 0;
  background: rgba(0, 0, 0, 0.35);
  font-size: 12px;
  max-height: 160px;
  overflow: auto;
}

.plugin-error { color: var(--vn-danger); font-size: 12px; margin: 0; }
.plugin-notice { color: var(--vn-success); font-size: 12px; margin: 0; }
.plugin-empty { opacity: 0.6; font-size: 13px; padding: 12px 0; }

.plugin-audit {
  font-size: 12px;
}
.plugin-audit ul {
  margin: 8px 0 0;
  padding-left: 18px;
  max-height: 140px;
  overflow: auto;
}
.plugin-audit li.error { color: var(--vn-danger); }
.plugin-audit li.success { color: var(--vn-success); }
.audit-time { opacity: 0.55; margin-right: 6px; }

.plugin-modal-fade-enter-active,
.plugin-modal-fade-leave-active {
  transition: opacity 0.18s ease;
}
.plugin-modal-fade-enter-from,
.plugin-modal-fade-leave-to {
  opacity: 0;
}
</style>
