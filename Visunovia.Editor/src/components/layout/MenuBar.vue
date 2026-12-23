<template>
  <div ref="menuBarRef" class="menu-bar" role="menubar" aria-label="主菜单" @keydown="handleMenubarKeydown">
    <div class="menu-items">
      <div 
        v-for="menu in menus" 
        :key="menu.key" 
        class="menu-item"
        :class="{ active: activeMenu === menu.key }"
        role="menuitem"
        tabindex="0"
        aria-haspopup="menu"
        :aria-expanded="activeMenu === menu.key"
        :data-menu-key="menu.key"
        @click="toggleMenu(menu.key)"
      >
        <span class="menu-label">{{ t(menu.labelKey) }}</span>
        <div v-if="activeMenu === menu.key" class="menu-dropdown" role="menu" :aria-label="t(menu.labelKey)">
          <template v-for="item in menu.items" :key="item.key">
            <div v-if="item.divider" class="menu-divider" role="separator"></div>
            <div 
              v-else
              class="menu-dropdown-item"
              :class="{ disabled: item.disabled }"
              role="menuitem"
              tabindex="-1"
              :aria-disabled="item.disabled || undefined"
              :data-item-key="item.key"
              @click.stop="!item.disabled && executeAction(item.action!)"
            >
              <span class="item-label">{{ t(item.labelKey) }}<template v-if="item.suffixKey">{{ t(item.suffixKey) }}</template></span>
              <span v-if="item.shortcut" class="shortcut">{{ item.shortcut }}</span>
              <span v-if="item.checked !== undefined" class="checkmark" aria-hidden="true">
                <Check v-if="item.checked" :size="14" />
              </span>
            </div>
          </template>
        </div>
      </div>
    </div>
    <div class="menu-title" :title="windowTitle">
      {{ windowTitle }}
    </div>
    <Transition name="menu-error-fade">
      <div v-if="actionError" class="menu-action-error" role="alert">
        {{ actionError }}
      </div>
    </Transition>
    <Transition name="menu-error-fade">
      <div v-if="actionNotice" class="menu-action-notice" role="status">
        {{ actionNotice }}
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { Check } from 'lucide-vue-next'
import { useLocalization } from '@/composables/useLocalization'
import { useUIStore } from '@/stores/useUIStore'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useUndoRedoStore } from '@/stores/useUndoRedoStore'
import { useNodeOperations } from '@/composables/useNodeOperations'
import { useEditorExtensionStore } from '@/stores/useEditorExtensionStore'
import { getCurrentProject } from '@/api/projectApi'
import { desktopBridgeFor } from '@/utils/desktopBridge'
import { quitApplication } from '@/api/systemApi'
import { resolveAppRoute } from '@/utils/appRoutes'
import { usePanelWindows } from '@/composables/usePanelWindows'
import { getScriptWorkspaceCommands, type ScriptWorkspaceCommand } from '@/script/workspaceCommands'

interface MenuItem {
  key: string
  labelKey: string
  /** 追加在标题后的本地化后缀（如“（独立窗口）”） */
  suffixKey?: string
  action?: string
  shortcut?: string
  divider?: boolean
  disabled?: boolean
  checked?: boolean
}

interface Menu {
  key: string
  labelKey: string
  items: MenuItem[]
}

const { t } = useLocalization()
const uiStore = useUIStore()
const editorStore = useEditorStore()
const nodeGraphStore = useNodeGraphStore()
const undoRedoStore = useUndoRedoStore()
const { saveSceneGraph, newGraph } = useNodeOperations()
const { floatPanel, dockAllPanels, togglePanel, isPanelActive } = usePanelWindows()
const extensionStore = useEditorExtensionStore()

const activeMenu = ref<string | null>(null)
const menuBarRef = ref<HTMLElement | null>(null)
const actionError = ref('')
const actionNotice = ref('')
let actionErrorTimer: ReturnType<typeof setTimeout> | null = null
let actionNoticeTimer: ReturnType<typeof setTimeout> | null = null

function reportActionError(error: unknown) {
  actionError.value = error instanceof Error ? error.message : String(error)
  if (actionErrorTimer) clearTimeout(actionErrorTimer)
  actionErrorTimer = setTimeout(() => { actionError.value = '' }, 6000)
}

function reportActionNotice(message: string) {
  actionNotice.value = message
  if (actionNoticeTimer) clearTimeout(actionNoticeTimer)
  actionNoticeTimer = setTimeout(() => { actionNotice.value = '' }, 4000)
}

function extensionMenuItems(menu: string): MenuItem[] {
  return extensionStore.commandsForMenu(menu).map((entry) => ({
    key: `extension:${entry.extensionId}:${entry.command.id}`,
    labelKey: entry.command.title,
    action: `extension:${entry.extensionId}:${entry.command.id}`,
  }))
}

function openPopup(route: string, name: string, features: string) {
  const opened = window.open(resolveAppRoute(route), name, features)
  if (!opened) reportActionError('窗口被浏览器/桌面壳拦截，请检查窗口策略。')
  return opened
}
const projectName = ref('Visunovia')
const sceneName = computed(() => nodeGraphStore.currentSceneId || editorStore.currentFileName.replace(/\.lor$/i, '') || 'Untitled')
const sceneTitle = computed(() => `${sceneName.value}${nodeGraphStore.isDirty ? ' [*]' : ''}`)
const windowTitle = computed(() => `${projectName.value} - ${sceneTitle.value} - Visunovia`)

const activeScriptWorkspace = computed(() => {
  const workspace = uiStore.dockLayout.center.activeTab
  return (workspace === 'script' || workspace === 'vnscript') && !uiStore.isPanelFloating(workspace) ? workspace : null
})

function scriptMenuItem(command: ScriptWorkspaceCommand, labelKey: string, shortcut: string): MenuItem {
  const workspace = activeScriptWorkspace.value
  return {
    key: command,
    labelKey,
    action: `script:${command}`,
    shortcut,
    disabled: !workspace || !getScriptWorkspaceCommands(workspace)?.canRun(command),
  }
}

const menus = computed<Menu[]>(() => [
  {
    key: 'file',
    labelKey: 'menu.file',
    items: [
      ...(activeScriptWorkspace.value
        ? [scriptMenuItem('save', 'menu.save', 'Ctrl+S')]
        : [
            { key: 'new', labelKey: 'menu.new', action: 'newFile', shortcut: 'Ctrl+N' },
            { key: 'open', labelKey: 'menu.open', action: 'openFile', shortcut: 'Ctrl+O' },
            { key: 'save', labelKey: 'menu.save', action: 'saveFile', shortcut: 'Ctrl+S' },
            { key: 'saveAs', labelKey: 'menu.saveAs', action: 'saveFileAs', shortcut: 'Ctrl+Shift+S' },
          ]),
      { key: 'divider1', labelKey: '', divider: true },
      { key: 'projectPreferences', labelKey: 'Menu.ProjectPreferences', action: 'openProjectPreferences' },
      { key: 'sceneManager', labelKey: 'menu.sceneManager', action: 'openSceneManager' },
      { key: 'projectCheck', labelKey: 'projectCheck.menu', action: 'openProjectCheck' },
      { key: 'previewPlayer', labelKey: 'menu.previewPlayer', action: 'previewPlayer', disabled: !window.visunoviaDesktop?.exportGame },
      { key: 'exportGame', labelKey: 'menu.exportGame', action: 'exportGame', disabled: !window.visunoviaDesktop?.exportGame },
      ...(window.visunoviaDesktop?.exportNative
        ? [{ key: 'exportNative', labelKey: 'menu.exportNative', action: 'exportNative' as const }] : []),
      { key: 'exportWeb', labelKey: 'menu.exportWeb', action: 'exportWeb', disabled: !window.visunoviaDesktop?.exportGame },
      { key: 'exportMobile', labelKey: 'menu.exportMobile', action: 'exportMobile', disabled: !window.visunoviaDesktop?.exportGame },
      { key: 'localization', labelKey: 'localization.menu', action: 'openLocalization' },
      { key: 'pluginManager', labelKey: 'plugins.menu', action: 'openPluginManager' },
      { key: 'lorImport', labelKey: 'lorImport.menuImport', action: 'openLorImport' },
      { key: 'divider2', labelKey: '', divider: true },
      { key: 'exit', labelKey: 'menu.exit', action: 'exitApp' },
      ...extensionMenuItems('file'),
    ],
  },
  {
    key: 'edit',
    labelKey: 'menu.edit',
    items: [
      ...(activeScriptWorkspace.value
        ? [
            scriptMenuItem('undo', 'menu.undo', 'Ctrl+Z'),
            scriptMenuItem('redo', 'menu.redo', 'Ctrl+Y'),
            scriptMenuItem('selectAll', 'menu.selectAllText', 'Ctrl+A'),
            scriptMenuItem('format', 'menu.formatDocument', 'Shift+Alt+F'),
          ]
        : [
            { key: 'undo', labelKey: 'menu.undo', action: 'undo', shortcut: 'Ctrl+Z', disabled: !editorStore.canUndo },
            { key: 'redo', labelKey: 'menu.redo', action: 'redo', shortcut: 'Ctrl+Y', disabled: !editorStore.canRedo },
          ]),
      ...extensionMenuItems('edit'),
    ],
  },
  {
    key: 'view',
    labelKey: 'menu.view',
    items: [
      {
        key: 'hierarchy',
        labelKey: 'panels.hierarchy',
        action: 'toggleDockHierarchy',
        checked: isPanelActive('hierarchy'),
      },
      {
        key: 'inspector',
        labelKey: 'panels.inspector',
        action: 'toggleDockInspector',
        checked: isPanelActive('inspector'),
      },
      {
        key: 'console',
        labelKey: 'panels.console',
        action: 'toggleDockBottom',
        checked: isPanelActive('console'),
      },
      {
        key: 'project',
        labelKey: 'panels.project',
        action: 'toggleDockProject',
        checked: isPanelActive('project'),
      },
      {
        key: 'script',
        labelKey: 'panels.script',
        action: 'toggleDockScript',
        checked: isPanelActive('script'),
      },
      {
        key: 'centerGraph',
        labelKey: 'menu.blueprint',
        action: 'showCenterGraph',
        checked: uiStore.dockLayout.center.activeTab === 'graph',
      },
      {
        key: 'centerVnscript',
        labelKey: 'VNScript',
        action: 'showCenterVnscript',
        checked: isPanelActive('vnscript'),
      },
      { key: 'dividerPanels', labelKey: '', divider: true },
      { key: 'floatHierarchy', labelKey: 'panels.hierarchy', suffixKey: 'menu.view.detachSuffix', action: 'floatHierarchy' },
      { key: 'floatInspector', labelKey: 'panels.inspector', suffixKey: 'menu.view.detachSuffix', action: 'floatInspector' },
      { key: 'floatConsole', labelKey: 'panels.console', suffixKey: 'menu.view.detachSuffix', action: 'floatConsole' },
      { key: 'floatProject', labelKey: 'panels.project', suffixKey: 'menu.view.detachSuffix', action: 'floatProject' },
      { key: 'floatScript', labelKey: 'panels.script', suffixKey: 'menu.view.detachSuffix', action: 'floatScript' },
      { key: 'floatVnscript', labelKey: 'VNScript', suffixKey: 'menu.view.detachSuffix', action: 'floatVnscript' },
      { key: 'dockAllPanels', labelKey: 'menu.view.dockAll', action: 'dockAllPanels', disabled: Object.keys(uiStore.floatingPanels).length === 0 },
      { key: 'divider1', labelKey: '', divider: true },
      { key: 'fileBrowser', labelKey: 'menu.resourceBrowser', action: 'openFileBrowser' },
      { key: 'autoLayout', labelKey: 'menu.autoLayout', action: 'autoLayout', shortcut: 'Ctrl+Shift+L', disabled: Boolean(activeScriptWorkspace.value) },
      { key: 'stageEditor', labelKey: 'menu.stageThemeEditor', action: 'openStageEditor' },
      { key: 'playerInterface', labelKey: 'menu.playerInterface', action: 'openPlayerInterface' },
      { key: 'divider2', labelKey: '', divider: true },
      { key: 'fullscreen', labelKey: 'menu.fullscreen', action: 'toggleFullscreen', shortcut: 'F11', checked: Boolean(document.fullscreenElement) },
      { key: 'divider3', labelKey: '', divider: true },
      { key: 'preferences', labelKey: 'menu.preferences', action: 'openPreferences' },
      ...extensionMenuItems('view'),
    ],
  },
  {
    key: 'extensions',
    labelKey: 'menu.extensions',
    items: [
      ...extensionMenuItems('extensions'),
      ...extensionMenuItems('tools'),
      { key: 'extensionsDivider', labelKey: '', divider: true },
      { key: 'extensionManager', labelKey: 'menu.extensionManager', action: 'openPluginManager' },
    ],
  },
  {
    key: 'help',
    labelKey: 'menu.help',
    items: [
      { key: 'about', labelKey: 'menu.about', action: 'showAbout' },
      ...extensionMenuItems('help'),
    ],
  },
])

function toggleMenu(key: string) {
  activeMenu.value = activeMenu.value === key ? null : key
}

function getTopMenuButtons(): HTMLElement[] {
  return Array.from(menuBarRef.value?.querySelectorAll<HTMLElement>('.menu-items > .menu-item') ?? [])
}

function getTopMenuButton(key: string): HTMLElement | null {
  return getTopMenuButtons().find(button => button.dataset.menuKey === key) ?? null
}

function getDropdownItems(key: string | null): HTMLElement[] {
  if (!key || !menuBarRef.value) return []
  const dropdown = menuBarRef.value.querySelector<HTMLElement>(`.menu-item[data-menu-key="${key}"] .menu-dropdown`)
  return Array.from(dropdown?.querySelectorAll<HTMLElement>('.menu-dropdown-item:not(.disabled)') ?? [])
}

async function openMenu(key: string, focus: 'first' | 'last' | 'none' = 'first') {
  activeMenu.value = key
  if (focus === 'none') return
  await nextTick()
  const items = getDropdownItems(key)
  if (items.length === 0) return
  ;(focus === 'last' ? items[items.length - 1] : items[0])?.focus()
}

function closeMenu(refocusTrigger = true) {
  const key = activeMenu.value
  if (!key) return
  activeMenu.value = null
  if (refocusTrigger) void nextTick(() => getTopMenuButton(key)?.focus())
}

function switchTopMenu(currentKey: string, offset: number) {
  const buttons = getTopMenuButtons()
  if (buttons.length === 0) return
  const index = buttons.findIndex(button => button.dataset.menuKey === currentKey)
  if (index < 0) return
  const nextButton = buttons[(index + offset + buttons.length) % buttons.length]
  const nextKey = nextButton.dataset.menuKey
  nextButton.focus()
  if (nextKey && activeMenu.value) void openMenu(nextKey, 'first')
}

function focusDropdownItem(items: HTMLElement[], index: number) {
  if (items.length === 0) return
  const wrapped = ((index % items.length) + items.length) % items.length
  items[wrapped]?.focus()
}

function handleMenubarKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (!target) return

  const dropdownItem = target.closest<HTMLElement>('.menu-dropdown-item')
  const topMenu = target.closest<HTMLElement>('.menu-item[data-menu-key]')

  if (event.key === 'Escape') {
    if (!activeMenu.value) return
    event.preventDefault()
    event.stopPropagation()
    closeMenu(true)
    return
  }

  if (dropdownItem && activeMenu.value) {
    const items = getDropdownItems(activeMenu.value)
    const index = items.indexOf(dropdownItem)
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusDropdownItem(items, index + 1)
        break
      case 'ArrowUp':
        event.preventDefault()
        if (index <= 0) getTopMenuButton(activeMenu.value)?.focus()
        else focusDropdownItem(items, index - 1)
        break
      case 'Home':
        event.preventDefault()
        focusDropdownItem(items, 0)
        break
      case 'End':
        event.preventDefault()
        focusDropdownItem(items, items.length - 1)
        break
      case 'ArrowRight':
        event.preventDefault()
        switchTopMenu(activeMenu.value, 1)
        break
      case 'ArrowLeft':
        event.preventDefault()
        switchTopMenu(activeMenu.value, -1)
        break
      case 'Enter':
      case ' ':
      case 'Spacebar':
        event.preventDefault()
        dropdownItem.click()
        break
      case 'Tab':
        // 允许 Tab 离开菜单，但不要留下一个孤立的展开菜单。
        activeMenu.value = null
        break
      default:
        break
    }
    return
  }

  if (!topMenu) return
  const key = topMenu.dataset.menuKey || ''
  switch (event.key) {
    case 'Enter':
    case ' ':
    case 'Spacebar':
    case 'ArrowDown':
      event.preventDefault()
      void openMenu(key, 'first')
      break
    case 'ArrowUp':
      event.preventDefault()
      void openMenu(key, 'last')
      break
    case 'ArrowRight':
      event.preventDefault()
      switchTopMenu(key, 1)
      break
    case 'ArrowLeft':
      event.preventDefault()
      switchTopMenu(key, -1)
      break
    case 'Home':
      event.preventDefault()
      getTopMenuButtons()[0]?.focus()
      break
    case 'End': {
      event.preventDefault()
      const buttons = getTopMenuButtons()
      buttons[buttons.length - 1]?.focus()
      break
    }
    default:
      break
  }
}

/** 菜单通过鼠标打开、焦点不在菜单内时，Esc 仍要能关闭。 */
function handleMenuWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !activeMenu.value) return
  const trigger = getTopMenuButton(activeMenu.value)
  const focusIsInMenuBar = Boolean(menuBarRef.value?.contains(document.activeElement))
  activeMenu.value = null
  if (focusIsInMenuBar) void nextTick(() => trigger?.focus())
}

async function executeAction(action: string) {
  activeMenu.value = null

  try {
    if (action.startsWith('script:')) {
      const workspace = activeScriptWorkspace.value
      const command = action.slice('script:'.length) as ScriptWorkspaceCommand
      const actions = workspace && getScriptWorkspaceCommands(workspace)
      if (actions && actions.canRun(command)) await actions.run(command)
      return
    }

    if (action.startsWith('extension:')) {
      const [, extensionId, ...commandParts] = action.split(':')
      const commandId = commandParts.join(':')
      if (!extensionId || !commandId) throw new Error(`扩展命令无效: ${action}`)
      const result = await extensionStore.invoke(extensionId, commandId)
      if (result !== undefined && result !== null) {
        const text = typeof result === 'string' ? result : JSON.stringify(result)
        reportActionNotice(text.slice(0, 300))
      } else {
        reportActionNotice('扩展命令已执行')
      }
      return
    }

    switch (action) {
      case 'newFile':
        // BUG-NEW-2：菜单新建与 Ctrl+N 走同一套确认 + 状态复位，
        // 旧实现直接 newGraph()，未保存的图连提示都没有就没了。
        if (nodeGraphStore.isDirty && !confirm(t('shortcuts.newProjectConfirm', 'Create new project? Unsaved changes will be lost.'))) break
        newGraph()
        // 新建文档的撤销基线必须重置，否则 Ctrl+Z 会把上一个项目的节点搬进来
        undoRedoStore.initializeWithState({ nodes: nodeGraphStore.nodes, connections: nodeGraphStore.connections })
        break
      case 'openFile':
        // 使用项目内的场景列表选择要打开的场景；Electron 不支持 window.prompt。
        uiStore.openSceneManager()
        break
      case 'saveFile': {
        const sceneId = nodeGraphStore.currentSceneId
          || editorStore.currentFileName.replace(/\.lor$/i, '')
        if (!sceneId || sceneId === 'Untitled') {
          uiStore.openSceneSaveAs()
          break
        }
        const saved = await saveSceneGraph(sceneId)
        if (!saved) throw new Error(editorStore.error || '保存场景失败')
        break
      }
      case 'saveFileAs':
        // 使用应用内对话框；Electron 不支持 window.prompt。
        uiStore.openSceneSaveAs()
        break
      case 'exportGame':
      case 'exportNative':
      case 'exportWeb':
      case 'previewPlayer':
      case 'exportMobile': {
        if (nodeGraphStore.isDirty) {
          const sceneId = nodeGraphStore.currentSceneId
          if (!sceneId) {
            uiStore.openSceneSaveAs()
            reportActionNotice(t('menu.exportRequiresSave', '请先保存当前场景，再导出游戏。'))
            break
          }
          if (!await saveSceneGraph(sceneId)) throw new Error(editorStore.error || '保存场景失败')
        }
        const target = { exportGame: 'desktop', exportWeb: 'web', exportMobile: 'mobile', previewPlayer: 'preview' } as const
        const result = action === 'exportNative'
          ? await window.visunoviaDesktop?.exportNative?.()
          : await window.visunoviaDesktop?.exportGame?.(target[action])
        if (result?.outputDir) reportActionNotice(`${t('menu.exportFinished', '已导出游戏')} ${result.outputDir}`)
        break
      }
      case 'exitApp':
        await quitApplication().catch((error) => {
          console.warn('Quit request failed:', error)
        })
        window.close()
        break
      case 'undo':
        editorStore.undo()
        break
      case 'redo':
        editorStore.redo()
        break
      case 'toggleDockHierarchy':
        await togglePanel('hierarchy')
        break
      case 'toggleDockInspector':
        await togglePanel('inspector')
        break
      case 'toggleDockBottom':
        await togglePanel('console')
        break
      case 'toggleDockProject':
        await togglePanel('project')
        break
      case 'toggleDockScript':
        await togglePanel('script')
        break
      case 'showCenterGraph':
        uiStore.openCenterView('graph')
        break
      case 'showCenterVnscript':
        await togglePanel('vnscript')
        break
      case 'floatHierarchy':
        await floatPanel('hierarchy')
        break
      case 'floatInspector':
        await floatPanel('inspector')
        break
      case 'floatConsole':
        await floatPanel('console')
        break
      case 'floatProject':
        await floatPanel('project')
        break
      case 'floatScript':
        await floatPanel('script')
        break
      case 'floatVnscript':
        await floatPanel('vnscript')
        break
      case 'dockAllPanels':
        dockAllPanels()
        break
      case 'openProjectPreferences':
        uiStore.openProjectPreferences()
        break
      case 'openSceneManager':
        uiStore.openSceneManager()
        break
      case 'openProjectCheck':
        uiStore.openProjectCheck()
        break
      case 'openLocalization':
        uiStore.openLocalization()
        break
      case 'openPluginManager':
        uiStore.openPluginManager()
        break
      case 'openLorImport':
        uiStore.openLorImportDialog()
        break
      case 'toggleConsole':
        uiStore.toggleDockPane('bottom')
        break
      case 'openFileBrowser': {
        const bridge = desktopBridgeFor('openFileBrowser')
        if (bridge) {
          void bridge.openFileBrowser()
        } else {
          openPopup('/FileBrowser', 'VisunoviaFileBrowser', 'width=1080,height=720,scrollbars=no,resizable=yes')
        }
        break
      }
      case 'openStageEditor':
        openPopup('/Stage', 'VisunoviaStageEditor', 'width=1440,height=900,scrollbars=no,resizable=yes')
        break
      case 'openPlayerInterface':
        openPopup('/PlayerInterface', 'VisunoviaPlayerInterface', 'width=1440,height=900,scrollbars=yes,resizable=yes')
        break
      case 'autoLayout':
        nodeGraphStore.requestAutoLayout()
        break
      case 'toggleFullscreen':
        await toggleFullscreen()
        break
      case 'openPreferences':
        // 使用独立 Preferences 窗口（Popup）
        openPopup('/Preferences', 'Preferences', 'width=800,height=600,scrollbars=yes,resizable=no')
        break
      case 'showAbout':
        // 使用独立 About 窗口（Popup）
        openPopup('/About', 'About', 'width=720,height=560,scrollbars=yes,resizable=no')
        break
      default:
        throw new Error(`菜单动作未实现: ${action}`)
    }
  } catch (error) {
    console.error(`[MenuBar] Action "${action}" failed:`, error)
    reportActionError(error)
  }
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen()
    } else {
      await document.documentElement.requestFullscreen()
    }
  } catch (error) {
    reportActionError(error)
  }
}

function handleClickOutside(event: MouseEvent) {
  const target = event.target as HTMLElement
  if (!target.closest('.menu-bar')) {
    activeMenu.value = null
  }
}

async function refreshProjectName() {
  try {
    const currentProject = await getCurrentProject()
    projectName.value = currentProject.data?.projectName || 'Visunovia'
  } catch {
    projectName.value = 'Visunovia'
  }
}

function handleProjectChanged() {
  void refreshProjectName()
  void extensionStore.load(true)
}

watch(
  () => nodeGraphStore.currentSceneId,
  () => {
    refreshProjectName()
  }
)

watch(
  () => uiStore.projectInfoRefreshToken,
  () => {
    refreshProjectName()
  }
)

watch(
  windowTitle,
  (title) => {
    document.title = title
    window.visunoviaDesktop?.setWindowTitle?.(title)
  },
  { immediate: true }
)

onMounted(() => {
  document.addEventListener('click', handleClickOutside)
  window.addEventListener('keydown', handleMenuWindowKeydown)
  window.addEventListener('visunovia:project-changed', handleProjectChanged)
  refreshProjectName()
  void extensionStore.load(true)
})

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside)
  window.removeEventListener('keydown', handleMenuWindowKeydown)
  window.removeEventListener('visunovia:project-changed', handleProjectChanged)
  if (actionErrorTimer) clearTimeout(actionErrorTimer)
  if (actionNoticeTimer) clearTimeout(actionNoticeTimer)
})
</script>

<style scoped>
.menu-bar {
  position: relative;
  display: flex;
  align-items: stretch;
  height: 100%;
  padding: 0 6px;
  background: var(--vn-toolbar);
  user-select: none;
}

.menu-title {
  position: absolute;
  right: 12px;
  top: 50%;
  max-width: 34vw;
  transform: translateY(-50%);
  color: var(--vn-text-muted);
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

.menu-items {
  display: flex;
  align-items: stretch;
}

.menu-item {
  position: relative;
  display: flex;
  align-items: center;
  padding: 0 9px;
  color: var(--vn-text-soft);
  cursor: pointer;
  font-size: 12px;
  transition: background-color 0.08s ease, color 0.08s ease;
}

.menu-item:hover,
.menu-item.active {
  background: var(--vn-hover-strong);
  color: var(--vn-text);
}

.menu-item:focus-visible {
  outline: 2px solid var(--vn-focus-ring, var(--vn-accent));
  outline-offset: -2px;
  background: var(--vn-hover-strong);
  color: var(--vn-text);
}

.menu-item.active {
  background: var(--vn-surface);
  box-shadow: inset 0 -2px 0 var(--vn-focus-ring, var(--vn-accent));
}

.menu-label {
  white-space: nowrap;
}

.menu-dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  min-width: 224px;
  background: var(--vn-surface);
  border: 1px solid var(--vn-border-strong);
  box-shadow: var(--vn-shadow-2);
  z-index: 1000;
  padding: 3px 0;
}

.menu-dropdown-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  min-height: 24px;
  padding: 3px 10px 3px 12px;
  color: var(--vn-text);
  cursor: pointer;
  font-size: 12px;
  transition: background-color 0.06s ease, color 0.06s ease;
}

.menu-dropdown-item:hover:not(.disabled) {
  background: var(--vn-selection);
  color: var(--vn-selection-text, var(--vn-text));
  box-shadow: inset 2px 0 0 var(--vn-focus-ring, var(--vn-accent));
}

.menu-dropdown-item:focus-visible {
  outline: 2px solid var(--vn-focus-ring, var(--vn-accent));
  outline-offset: -2px;
  background: var(--vn-selection);
  color: var(--vn-selection-text, var(--vn-text));
}

.menu-dropdown-item:hover:not(.disabled) .shortcut {
  color: var(--vn-selection-text, var(--vn-text));
  opacity: 0.85;
}

.menu-dropdown-item.disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.item-label {
  flex: 1;
}

.shortcut {
  color: var(--vn-text-muted);
  font-size: 10.5px;
  margin-left: 24px;
  font-family: var(--vn-font-mono, 'Cascadia Mono', Consolas, monospace);
  white-space: nowrap;
}

.checkmark {
  color: var(--vn-focus-ring, var(--vn-accent));
  margin-left: 8px;
  width: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.menu-divider {
  height: 1px;
  background: var(--vn-border);
  margin: 3px 0;
}

.menu-action-error {
  position: fixed;
  top: 34px;
  right: 12px;
  z-index: 10050;
  max-width: min(480px, calc(100vw - 24px));
  padding: 8px 12px;
  border: 1px solid var(--vn-danger);
  border-inline-start: 3px solid var(--vn-danger);
  background: var(--vn-danger-soft, var(--md-sys-color-error-container));
  color: var(--vn-danger-text, var(--md-sys-color-on-error-container));
  font-size: 12px;
  line-height: 1.45;
  box-shadow: var(--vn-shadow-2);
}

.menu-action-notice {
  position: fixed;
  top: 34px;
  right: 12px;
  z-index: 10050;
  max-width: min(480px, calc(100vw - 24px));
  padding: 8px 12px;
  border: 1px solid var(--vn-focus-ring, var(--vn-accent));
  border-inline-start: 3px solid var(--vn-focus-ring, var(--vn-accent));
  background: var(--vn-surface);
  color: var(--vn-text);
  font-size: 12px;
  line-height: 1.45;
  box-shadow: var(--vn-shadow-2);
}

.menu-error-fade-enter-active,
.menu-error-fade-leave-active {
  transition: opacity 0.14s ease, transform 0.14s ease;
}

.menu-error-fade-enter-from,
.menu-error-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
