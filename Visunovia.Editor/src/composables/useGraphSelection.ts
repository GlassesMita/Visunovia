import { toRaw } from 'vue'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'

/** The inspector tracks one primary node, while Baklava may select multiple. */
export function useGraphSelection() {
  const editor = useEditorStore()
  const store = useNodeGraphStore()

  function selectIds(ids: string[]) {
    const graph = store.editor?.graph
    if (!graph?.selectedNodes) {
      // A detached panel has a snapshot, not a Baklava instance.
      editor.selectNode(store.nodes.find(node => node.id === ids[0])?.id ?? null)
      return
    }
    const byId = new Map(graph.nodes.map(node => [node.id, node]))
    const selected = ids.flatMap(id => byId.get(id) ?? [])
    graph.selectedNodes.splice(0, graph.selectedNodes.length, ...selected)
    editor.selectNode(selected[0]?.id ?? null)
  }

  function selectNode(id: string | null) {
    selectIds(id ? [id] : [])
  }

  function selectedIds() {
    const graph = store.editor?.graph
    if (!graph?.selectedNodes) return []
    // Do not apply an old selection to a different node reusing the same ID.
    const live = new Set(graph.nodes.map(node => toRaw(node)))
    return graph.selectedNodes.filter(node => live.has(toRaw(node))).map(node => node.id)
  }

  return { selectIds, selectNode, selectedIds }
}
