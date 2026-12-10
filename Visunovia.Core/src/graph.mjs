// Visunovia Core —— 场景图规范化与静态校验
//
// 编辑器与播放器读取的是同一批 `.lor` / 场景 JSON，但历史数据里出现过：
//   - connections / edges 同时存在（内容相同）
//   - from/source、to/target、fromHandle 等多种端点写法
//   - properties / data 两种节点字段
//   - dialogue / dialogue_node / DIALOGUE_NODE 等类型拼写
// 本模块把这些差异收敛成一份稳定的内存图，播放器与编辑器检查器都只看规范结果。

import {
  EXEC_PORT,
  NODE_TYPE,
  expectedOutputPorts,
  canonicalizeNodeType,
  readLabelName,
} from './schema.mjs'

function connectionEndpoint(endpoint, fallbackPort) {
  if (endpoint && typeof endpoint === 'object') {
    return {
      nodeId: String(endpoint.nodeId ?? endpoint.id ?? ''),
      port: String(endpoint.port ?? endpoint.name ?? fallbackPort),
    }
  }
  return { nodeId: String(endpoint ?? ''), port: fallbackPort }
}

function normalizeNode(node, index, sceneId) {
  const source = node && typeof node === 'object' ? node : {}
  const id = String(source.id ?? source.uuid ?? `${sceneId}-node-${index + 1}`)
  const typeInput = String(source.type ?? source.nodeType ?? 'UnknownNode')
  const data = source.data && typeof source.data === 'object'
    ? { ...source.data }
    : source.properties && typeof source.properties === 'object'
      ? { ...source.properties }
      : {}
  const subType = source.subType ?? data.subType
  if (subType !== undefined && subType !== null && subType !== '') data.subType = subType
  return {
    ...source,
    id,
    type: canonicalizeNodeType(typeInput),
    position: {
      x: Number(source.position?.x) || 0,
      y: Number(source.position?.y) || 0,
    },
    data,
    inputs: source.inputs || {},
    outputs: source.outputs || {},
  }
}

/**
 * 把任意来源的场景图规范化为运行时图。
 *
 * @param {unknown} rawGraph 场景 JSON（connections / edges / nodes / sceneConfig…）
 * @param {string} sceneId 场景 id（作为缺省 id 与节点 id 前缀）
 * @returns {{
 *   id: string,
 *   sceneConfig: Record<string, unknown>,
 *   viewport: { x: number, y: number, zoom: number },
 *   nodes: Array<Record<string, any>>,
 *   nodeMap: Map<string, Record<string, any>>,
 *   connections: Array<{ id: string, from: { nodeId: string, port: string }, to: { nodeId: string, port: string } }>,
 *   edges: Array<{ id: string, from: { nodeId: string, port: string }, to: { nodeId: string, port: string } }>,
 *   outgoing: Map<string, Array<{ id: string, from: { nodeId: string, port: string }, to: { nodeId: string, port: string } }>>,
 *   labels: Map<string, string>,
 *   startNodeId: string | null
 * }}
 */
export function normalizeSceneGraph(rawGraph, sceneId) {
  const graph = rawGraph && typeof rawGraph === 'object' ? rawGraph : {}
  const nodes = (Array.isArray(graph.nodes) ? graph.nodes : [])
    .map((node, index) => normalizeNode(node, index, sceneId))
  const nodeMap = new Map(nodes.map((node) => [node.id, node]))

  const rawConnections = [
    ...(Array.isArray(graph.connections) ? graph.connections : []),
    ...(Array.isArray(graph.edges) ? graph.edges : []),
  ]
  // ENG-2：编辑器会把同一批连线同时写进 connections 与 edges，旧实现直接拼接，
  // 于是每条边在 outgoing 里出现两次。按「出口端点 → 入口端点」去重。
  const seenEdgeKeys = new Set()
  const connections = rawConnections
    .map((connection, index) => ({
      id: String(connection?.id ?? connection?.uuid ?? `edge-${index}`),
      from: connectionEndpoint(connection?.from ?? connection?.source, EXEC_PORT.OUT),
      to: connectionEndpoint(connection?.to ?? connection?.target, EXEC_PORT.IN),
    }))
    .filter((edge) => nodeMap.has(edge.from.nodeId) && nodeMap.has(edge.to.nodeId))
    .filter((edge) => {
      const key = [edge.from.nodeId, edge.from.port, edge.to.nodeId, edge.to.port].join('\u0000')
      if (seenEdgeKeys.has(key)) return false
      seenEdgeKeys.add(key)
      return true
    })

  const outgoing = new Map()
  for (const edge of connections) {
    if (!outgoing.has(edge.from.nodeId)) outgoing.set(edge.from.nodeId, [])
    outgoing.get(edge.from.nodeId).push(edge)
  }

  const labels = new Map()
  for (const node of nodes) {
    if (node.type !== NODE_TYPE.LABEL) continue
    const label = readLabelName(node)
    if (label) labels.set(label, node.id)
  }

  return {
    id: graph.id || sceneId,
    sceneConfig: graph.sceneConfig || {},
    viewport: graph.viewport || { x: 0, y: 0, zoom: 1 },
    nodes,
    nodeMap,
    connections,
    // 兼容旧调用方：edges 与 connections 指向同一份去重结果。
    edges: connections,
    outgoing,
    labels,
    startNodeId: nodes.find((node) => node.type === NODE_TYPE.START)?.id || null,
  }
}

/**
 * 静态体检：无头 selftest / 加载时提示用。
 * 只报告「运行时一定出错」的结构问题；更细的作者体验由编辑器 sceneLint 负责。
 */
export function validateSceneGraph(graph) {
  const problems = []
  if (!graph.startNodeId) problems.push('缺少 StartNode')
  if (!graph.nodes.some((node) => node.type === NODE_TYPE.END)) problems.push('缺少 EndNode')
  for (const node of graph.nodes) {
    const outs = graph.outgoing.get(node.id) || []
    if (expectedOutputPorts(node).length && outs.length === 0) problems.push(`节点 ${node.id}(${node.type}) 没有出边`)
    if (node.type === NODE_TYPE.LOGIC && node.data?.subType === 'call' && !graph.labels.has(String(node.data.targetLabel ?? '').trim())) {
      problems.push(`调用节点 ${node.id} 的标签不存在`)
    }
    for (const edge of outs) {
      if (!graph.nodeMap.has(edge.to.nodeId)) problems.push(`连线 ${edge.id} 指向不存在的节点`)
    }
  }
  return problems
}
