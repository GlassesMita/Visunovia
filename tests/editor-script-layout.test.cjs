const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('../Visunovia.Editor/node_modules/typescript')
const { compileVns } = require('../Visunovia.Editor/src/script/vnsCompile.mjs')

const layoutPath = require.resolve('../Visunovia.Editor/src/graph/nodeLayout.ts')
const layoutModule = ts.transpileModule(readFileSync(layoutPath, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020 },
}).outputText

test('formatting a script graph arranges parallel branches while preserving scene content', async () => {
  const { formatSceneGraphLayout } = await import('data:text/javascript;base64,' + Buffer.from(layoutModule).toString('base64'))
  const { graph, errorCount } = compileVns([
    'if trust >= 1',
    '  choice',
    '    - One',
    '    - Two',
    '    - Three',
    '    - Four',
    '    - Five',
    '    - Six',
    '  endchoice',
    'else',
    '  Narrator: Other route',
    'endif',
    'end',
  ].join('\n'), { sceneId: 'branches' })
  assert.equal(errorCount, 0)

  const source = {
    ...graph,
    nodes: graph.nodes.map(node => node.type === 'ChoiceNode'
      ? { ...node, position: { ...node.position, y: -20 } }
      : node),
    viewport: { panX: 30, panY: -26, zoom: 0.85 },
  }
  const original = structuredClone(source)
  const formatted = formatSceneGraphLayout(source)
  assert.deepEqual(source, original)
  assert.notDeepEqual(formatted.nodes.map(node => node.position), original.nodes.map(node => node.position))
  assert.deepEqual({
    ...formatted,
    nodes: formatted.nodes.map((node, index) => ({ ...node, position: original.nodes[index].position })),
  }, original)

  const choice = formatted.nodes.find(node => node.type === 'ChoiceNode')
  const narrative = formatted.nodes.find(node => node.type === 'DialogueNode')
  assert.equal(choice.position.x, narrative.position.x)
  assert.ok(narrative.position.y - choice.position.y >= 440)
  assert.equal(formatSceneGraphLayout(formatted), formatted)
  assert.deepEqual(formatSceneGraphLayout(source, undefined, { defaultHeight: undefined }), formatted)

  const measured = formatSceneGraphLayout(source, new Map([[choice.id, { width: 236, height: 270 }]]))
  const measuredChoice = measured.nodes.find(node => node.id === choice.id)
  const measuredNarrative = measured.nodes.find(node => node.id === narrative.id)
  assert.equal(measuredNarrative.position.y - measuredChoice.position.y, 270 + 44)
})
