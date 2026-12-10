'use strict'

const { createHash } = require('node:crypto')

function getLorVns(document) {
  return typeof document?.vns?.source === 'string' ? document.vns : null
}

function sceneDigest(content) {
  return createHash('sha256').update(content).digest('hex')
}

function sortedObjectKeys(_key, value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  }
  return value
}

// Moving nodes or panning the viewport must not invalidate the source.
function semanticSceneDigest(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const connections = Array.isArray(graph?.connections) ? graph.connections
    : Array.isArray(graph?.edges) ? graph.edges : []
  return sceneDigest(JSON.stringify({
    nodes: nodes.map(node => [node?.id, node?.type, node?.data || node?.properties || {}]),
    connections: connections.map(connection => [connection?.from, connection?.to]),
    sceneConfig: graph?.sceneConfig || {},
  }, sortedObjectKeys))
}

module.exports = { getLorVns, sceneDigest, semanticSceneDigest }
