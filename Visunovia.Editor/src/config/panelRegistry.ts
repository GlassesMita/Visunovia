import type { Component } from 'vue'
import type { DockPaneName } from '@/stores/useUIStore'
import HierarchyPanel from '@/components/panels/HierarchyPanel.vue'
import InspectorPanel from '@/components/panels/InspectorPanel.vue'
import ConsolePanel from '@/components/panels/ConsolePanel.vue'
import ProjectPanel from '@/components/panels/ProjectPanel.vue'
import ScriptEditorPanel from '@/components/panels/ScriptEditorPanel.vue'
import VnScriptPanel from '@/components/panels/VnScriptPanel.vue'

/**
 * 面板可停靠的位置
 *
 * center 是「文档区」：像 Unity 的 Scene | Game 标签页，代码编辑器这类需要大面积的面板
 * 放这里，和节点图并列切换，而不是挤在检查器那么宽的右栏里。
 */
export type DockLocation = DockPaneName

/**
 * 面板定义（数据驱动渲染）
 *
 * 多窗口预留：每个面板是一个自包含组件（不依赖宿主窗口的上下文），
 * 后续多窗口阶段可将任意 floatable 面板渲染进独立的 BrowserWindow
 * （通过 ?panelWindow=<panelId> 路由参数挂载），主窗口停靠布局与本注册表共用。
 */
export interface PanelDefinition {
  /** 面板唯一标识（持久化与窗口路由参数使用） */
  id: string
  /** 本地化标题键 */
  titleKey: string
  /** 标题回退文本 */
  titleFallback: string
  /** 面板组件（自包含，可直接挂载到任意窗口/停靠槽位） */
  component: Component
  /** 默认停靠位置 */
  defaultDock: DockLocation
  /** 是否支持在独立窗口中打开（多窗口阶段使用） */
  floatable: boolean
}

export const panelRegistry: PanelDefinition[] = [
  {
    id: 'hierarchy',
    titleKey: 'panels.hierarchy',
    titleFallback: '层级',
    component: HierarchyPanel,
    defaultDock: 'left',
    floatable: true,
  },
  {
    id: 'inspector',
    titleKey: 'panels.inspector',
    titleFallback: '属性',
    component: InspectorPanel,
    defaultDock: 'right',
    floatable: true,
  },
  {
    id: 'project',
    titleKey: 'panels.project',
    titleFallback: '项目',
    component: ProjectPanel,
    defaultDock: 'bottom',
    floatable: true,
  },
  {
    id: 'console',
    titleKey: 'panels.console',
    titleFallback: '控制台',
    component: ConsolePanel,
    defaultDock: 'bottom',
    floatable: true,
  },
  {
    // 剧本脚本与蓝图共享 LOR 场景，代码编辑器使用中央文档区。
    id: 'script',
    titleKey: 'panels.script',
    titleFallback: '剧本',
    component: ScriptEditorPanel,
    defaultDock: 'center',
    floatable: true,
  },
  {
    // VNScript：真 C# 脚本的编辑器 + 检查器，值存 VNScripts/<id>.values.json
    // 停靠在中央文档区，和节点图并列成标签页——代码需要整块高度和宽度
    id: 'vnscript',
    titleKey: 'panels.vnscript',
    titleFallback: 'VNScript',
    component: VnScriptPanel,
    defaultDock: 'center',
    floatable: true,
  },
]

export function getPanelDefinition(id: string): PanelDefinition | undefined {
  return panelRegistry.find((panel) => panel.id === id)
}

/** 按停靠位置过滤面板（保持注册顺序） */
export function getPanelsForDock(dock: DockLocation): PanelDefinition[] {
  return panelRegistry.filter((panel) => panel.defaultDock === dock)
}
