/**
 * 编辑器运行时适配层。
 *
 * 真正的场景图规范化/解释器在 Visunovia.Core（编辑器与播放器共用）。
 * 这里只保留编辑器预览需要的两件事：
 *   1. 本地化查找（PreviewPopup 的 sceneRuntime）
 *   2. 把 Core 的规范图投影成预览组件使用的 nextNodeUuids 形状
 *
 * 对照 Unity：这是 UnityEditor 里的预览工具，不应再复制一份引擎逻辑。
 */
import { normalizeSceneGraph } from '@core'

export interface CoreRTLocalization {
  setLanguage(lang: string): void
  setTranslations(translations: Map<string, string>): void
  translate(key: string): string
}

export function createCoreRTLocalization(options: {
  language: string
  fallbackLanguage: string
}): CoreRTLocalization {
  let currentLang = options.language
  let fallbackLang = options.fallbackLanguage
  let translations: Map<string, string> = new Map()

  return {
    setLanguage(lang: string) {
      currentLang = lang
    },
    setTranslations(newTranslations: Map<string, string>) {
      translations = newTranslations
    },
    translate(key: string): string {
      const lowerKey = key.toLowerCase()
      return translations.get(key) || translations.get(lowerKey) || key
    },
  }
}

interface RuntimeGraphNode {
  id: string
  type: string
  data: Record<string, unknown>
  nextNodeUuids: string[]
}

interface RuntimeGraphConnection {
  id: string
  from: { nodeId: string; port: string }
  to: { nodeId: string; port: string }
}

export function normalizeRuntimeSceneGraph(input: unknown): {
  nodes: RuntimeGraphNode[]
  connections: RuntimeGraphConnection[]
} {
  const source = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const graph = normalizeSceneGraph(input, String(source.id || 'preview'))
  const nodes = graph.nodes.map((node) => ({
    id: node.id,
    type: node.type,
    data: node.data,
    nextNodeUuids: (graph.outgoing.get(node.id) || []).map((edge) => edge.to.nodeId),
  }))
  return { nodes, connections: graph.connections }
}
