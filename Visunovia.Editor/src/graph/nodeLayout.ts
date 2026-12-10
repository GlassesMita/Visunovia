/**
 * 节点图分层自动布局
 *
 * 目标不是做「最美」的图布局，而是把散乱/重叠的节点整理成可以直接读的
 * 从左到右执行流：入度为 0 的节点在最左列，沿连线逐层向右推进；
 * 同层节点保持用户原来的纵向顺序，避免整理后完全找不到刚才在看的节点。
 *
 * 纯函数实现，便于在 store / 测试 / 其他窗口复用。
 */

export interface LayoutNodeInput {
  id: string
  position: { x: number; y: number }
}

export interface LayoutConnectionInput {
  from: { nodeId: string }
  to: { nodeId: string }
}

export interface LayoutNodeSize {
  width: number
  height: number
}

export interface LayeredLayoutOptions {
  originX?: number
  originY?: number
  /** 列与列之间的水平留白 */
  columnGap?: number
  /** 同列节点之间的垂直留白 */
  rowGap?: number
  defaultWidth?: number
  defaultHeight?: number
}

const DEFAULTS = {
  originX: 80,
  originY: 80,
  columnGap: 100,
  rowGap: 40,
  defaultWidth: 236,
  defaultHeight: 140,
}

/** 环检测：返回每个节点的层级（0 为入口层） */
function computeRanks(
  nodes: LayoutNodeInput[],
  connections: LayoutConnectionInput[],
): Map<string, number> {
  const nodeIds = new Set(nodes.map(node => node.id))
  const predecessors = new Map<string, string[]>()
  for (const node of nodes) predecessors.set(node.id, [])
  for (const connection of connections) {
    const from = connection.from?.nodeId
    const to = connection.to?.nodeId
    if (!from || !to || !nodeIds.has(from) || !nodeIds.has(to) || from === to) continue
    predecessors.get(to)!.push(from)
  }

  const rank = new Map<string, number>()
  const visiting = new Set<string>()

  // DFS 求最长前驱路径；遇到环时忽略回边而不是死循环
  const visit = (id: string): number => {
    const cached = rank.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id)) return -1
    visiting.add(id)
    let value = 0
    for (const predecessor of predecessors.get(id) || []) {
      const predecessorRank = visit(predecessor)
      if (predecessorRank >= 0) value = Math.max(value, predecessorRank + 1)
    }
    visiting.delete(id)
    rank.set(id, value)
    return value
  }

  for (const node of nodes) visit(node.id)
  return rank
}

/** 无连线的散乱节点：按接近正方的网格排布，避免全部堆成一列 */
function layoutGrid(
  nodes: LayoutNodeInput[],
  sizes: Map<string, LayoutNodeSize>,
  options: Required<LayeredLayoutOptions>,
): Record<string, { x: number; y: number }> {
  const result: Record<string, { x: number; y: number }> = {}
  const columnCount = Math.max(1, Math.ceil(Math.sqrt(nodes.length)))
  const ordered = [...nodes].sort((a, b) => (a.position.y - b.position.y) || (a.position.x - b.position.x))
  const columnWidths: number[] = []
  const rowHeights: number[] = []

  ordered.forEach((node, index) => {
    const column = index % columnCount
    const row = Math.floor(index / columnCount)
    const size = sizes.get(node.id) || { width: options.defaultWidth, height: options.defaultHeight }
    columnWidths[column] = Math.max(columnWidths[column] || 0, size.width)
    rowHeights[row] = Math.max(rowHeights[row] || 0, size.height)
  })

  const columnOffsets: number[] = []
  columnWidths.reduce((offset, width, column) => {
    columnOffsets[column] = offset
    return offset + width + options.columnGap
  }, options.originX)
  const rowOffsets: number[] = []
  rowHeights.reduce((offset, height, row) => {
    rowOffsets[row] = offset
    return offset + height + options.rowGap
  }, options.originY)

  ordered.forEach((node, index) => {
    const column = index % columnCount
    const row = Math.floor(index / columnCount)
    result[node.id] = { x: columnOffsets[column], y: rowOffsets[row] }
  })
  return result
}

export function computeLayeredLayout(
  nodes: LayoutNodeInput[],
  connections: LayoutConnectionInput[],
  sizes: Map<string, LayoutNodeSize>,
  options: LayeredLayoutOptions = {},
): Record<string, { x: number; y: number }> {
  const settings: Required<LayeredLayoutOptions> = {
    originX: options.originX ?? DEFAULTS.originX,
    originY: options.originY ?? DEFAULTS.originY,
    columnGap: options.columnGap ?? DEFAULTS.columnGap,
    rowGap: options.rowGap ?? DEFAULTS.rowGap,
    defaultWidth: options.defaultWidth ?? DEFAULTS.defaultWidth,
    defaultHeight: options.defaultHeight ?? DEFAULTS.defaultHeight,
  }
  if (nodes.length === 0) return {}

  const validConnections = connections.filter((connection) => {
    const from = connection.from?.nodeId
    const to = connection.to?.nodeId
    return from && to && nodes.some(node => node.id === from) && nodes.some(node => node.id === to)
  })
  if (validConnections.length === 0) {
    return layoutGrid(nodes, sizes, settings)
  }

  const ranks = computeRanks(nodes, validConnections)
  const columns = new Map<number, LayoutNodeInput[]>()
  for (const node of nodes) {
    const rank = ranks.get(node.id) ?? 0
    if (!columns.has(rank)) columns.set(rank, [])
    columns.get(rank)!.push(node)
  }

  // 同列顺序：沿用原 y 坐标，保证「刚看过的节点还在附近」
  for (const column of columns.values()) {
    column.sort((a, b) => (a.position.y - b.position.y) || (a.position.x - b.position.x) || a.id.localeCompare(b.id))
  }

  const sortedRanks = [...columns.keys()].sort((a, b) => a - b)
  const columnMetrics = sortedRanks.map((rank) => {
    const columnNodes = columns.get(rank)!
    const width = Math.max(
      settings.defaultWidth,
      ...columnNodes.map(node => (sizes.get(node.id) || { width: settings.defaultWidth }).width),
    )
    const height = columnNodes.reduce((total, node, index) => {
      const size = sizes.get(node.id) || { width: settings.defaultWidth, height: settings.defaultHeight }
      return total + size.height + (index > 0 ? settings.rowGap : 0)
    }, 0)
    return { rank, nodes: columnNodes, width, height }
  })

  const maxHeight = Math.max(...columnMetrics.map(metric => metric.height), 0)
  const result: Record<string, { x: number; y: number }> = {}
  let x = settings.originX

  for (const column of columnMetrics) {
    let y = settings.originY + Math.max(0, (maxHeight - column.height) / 2)
    for (const node of column.nodes) {
      result[node.id] = { x, y }
      const size = sizes.get(node.id) || { width: settings.defaultWidth, height: settings.defaultHeight }
      y += size.height + settings.rowGap
    }
    x += column.width + settings.columnGap
  }

  return result
}

interface SceneLayoutGraph {
  nodes: Array<LayoutNodeInput & { type?: string; data?: object | null }>
  connections: LayoutConnectionInput[]
}

/**
 * Arrange a scene snapshot while the blueprint canvas may be hidden. Use measured
 * sizes when available, and reserve space for taller collapsed dialogue and choice cards.
 */
export function formatSceneGraphLayout<Graph extends SceneLayoutGraph>(
  graph: Graph,
  measuredSizes?: ReadonlyMap<string, LayoutNodeSize>,
  options: LayeredLayoutOptions = {},
): Graph {
  const settings = {
    ...options,
    originX: options.originX ?? 260,
    columnGap: options.columnGap ?? 104,
    rowGap: options.rowGap ?? 44,
    defaultHeight: options.defaultHeight ?? 180,
  }
  const sizes = new Map(measuredSizes)
  const width = settings.defaultWidth ?? DEFAULTS.defaultWidth
  for (const node of graph.nodes) {
    if (sizes.has(node.id)) continue
    if (node.type === 'DialogueNode') {
      sizes.set(node.id, { width, height: Math.max(settings.defaultHeight, 260) })
    } else if (node.type === 'ChoiceNode') {
      const optionCount = Object.keys(node.data ?? {}).filter(key => /^choiceText_\d+$/.test(key)).length
      sizes.set(node.id, { width, height: Math.max(settings.defaultHeight, 100 + optionCount * 58) })
    }
  }

  const positions = computeLayeredLayout(graph.nodes, graph.connections, sizes, settings)
  let moved = false
  const nodes = graph.nodes.map(node => {
    const position = positions[node.id]
    if (!position || (position.x === node.position.x && position.y === node.position.y)) return node
    moved = true
    return { ...node, position: { ...node.position, ...position } }
  })
  return moved ? { ...graph, nodes } : graph
}
