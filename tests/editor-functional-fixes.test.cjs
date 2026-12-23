// 功能缺陷回归测试（审计报告 DATA-* / ENG-* 项）。
//
// 覆盖可脱离浏览器验证的部分：
//   DATA-6  场景自愈不再凭空造连线（保存路径完全不自愈；打开路径需要损坏证据）
//   ENG-1   多出口节点端口不匹配时必须报错，不能静默走第一条边
//   其余前端 store 级修复（DATA-1/3/4/5、ENG-6/7）以「不变量断言」看住代码形态，
//   因为仓库没有安装前端测试运行器（vitest），这些改动由 vue-tsc 与 Playwright 覆盖。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')
const {
  normalizeSceneGraph,
  GameRuntime,
  SceneRunner,
} = require('../Visunovia.Core/src/index.mjs')

const REPO = path.resolve(__dirname, '..')

function createTestApp(userData) {
  return {
    getAppPath: () => REPO,
    getPath: () => userData,
    quit: () => {},
  }
}

function request(state, app, method, url, data, params) {
  return handleBackendRequest({ method, url, data, params }, app, state)
}

async function createProjectFixture(root, name) {
  const app = createTestApp(path.join(root, 'user-data'))
  const state = createBackendState()
  const response = await request(state, app, 'POST', '/project/new', { name, path: root })
  assert.equal(response.data.success, true, `project fixture failed: ${JSON.stringify(response.data)}`)
  return { app, state, projectPath: path.join(root, name) }
}

// 用户刚拖出来的两个节点，还一条线都没连
function unconnectedGraph() {
  return {
    id: 'draft',
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      { id: 'n-start', type: 'StartNode', position: { x: 0, y: 0 }, data: {} },
      { id: 'n-dia', type: 'DialogueNode', position: { x: 220, y: 0 }, data: { text: '还没连线' } },
      { id: 'n-end', type: 'EndNode', position: { x: 440, y: 0 }, data: {} },
    ],
    connections: [],
  }
}

test('DATA-6: 保存不会给「还没连线的场景」凭空造出连线', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-data6-save-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'Draft Project')

  const saveResponse = await request(state, app, 'PUT', '/scenegraphs/start', unconnectedGraph())
  assert.equal(saveResponse.data.success, true)

  // 磁盘上必须保持 0 条连线
  const graphPath = path.join(projectPath, 'Scripts', 'Main', 'start.lor')
  const onDisk = JSON.parse(await fs.readFile(graphPath, 'utf8'))
  assert.deepEqual(
    (onDisk.connections || onDisk.edges || []).map(connection => connection.id),
    [],
    '保存路径绝不能改写用户拓扑'
  )

  const getResponse = await request(state, app, 'GET', '/scenegraphs/start')
  assert.equal(getResponse.data.data.connections.length, 0, '读回也必须保持无连线状态')
})

test('DATA-6: 重开工程不会给「还没连线的场景」补连线', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-data6-open-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'Draft Open Project')

  await request(state, app, 'PUT', '/scenegraphs/start', unconnectedGraph())

  const reopenedState = createBackendState()
  const openResponse = await request(reopenedState, app, 'POST', '/project/import', { projectPath })
  assert.equal(openResponse.data.success, true)

  const getResponse = await request(reopenedState, app, 'GET', '/scenegraphs/start')
  const graph = getResponse.data.data
  assert.equal(graph.connections.length, 0, '没有损坏证据时不得自愈')
  assert.equal(graph.selfHeal, undefined, '不存在的损坏不应产出 selfHeal 报告')

  const graphPath = path.join(projectPath, 'Scripts', 'Main', 'start.lor')
  const onDisk = JSON.parse(await fs.readFile(graphPath, 'utf8'))
  assert.equal((onDisk.connections || onDisk.edges || []).length, 0, '打开也不得把连线写盘')
})

test('DATA-6: 旧项目的独立场景图连线表损坏时仍然自愈并写盘', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-data6-heal-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { app, state, projectPath } = await createProjectFixture(root, 'Corrupt Project')

  await fs.writeFile(path.join(projectPath, 'Scripts', 'Main', 'corrupt.lor'), JSON.stringify({ id: 'corrupt', dialogues: [] }))

  // 连线表存在，但两条边的端点都不存在 —— 这才是真实损坏形态
  const graphPath = path.join(projectPath, 'Settings', 'Editor', 'corrupt.scenegraph.json')
  await fs.writeFile(graphPath, JSON.stringify({
    id: 'corrupt',
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      { id: 'n-start', type: 'StartNode', position: { x: 0, y: 0 }, data: {} },
      { id: 'n-dia', type: 'DialogueNode', position: { x: 220, y: 0 }, data: { text: '一句' } },
      { id: 'n-end', type: 'EndNode', position: { x: 440, y: 0 }, data: {} },
    ],
    connections: [
      { id: 'c1', from: { nodeId: 'n-start', port: 'execOut' }, to: { nodeId: 'ghost-a', port: 'execIn' } },
      { id: 'c2', from: { nodeId: 'ghost-b', port: 'execOut' }, to: { nodeId: 'n-end', port: 'execIn' } },
    ],
  }, null, 2), 'utf8')

  const reopenedState = createBackendState()
  const openResponse = await request(reopenedState, app, 'POST', '/project/import', { projectPath })
  assert.equal(openResponse.data.success, true)

  const healed = (await request(reopenedState, app, 'GET', '/scenegraphs/corrupt')).data.data
  assert.equal(healed.connections.length, 2, `期望重建 start→dia→end，实得 ${JSON.stringify(healed.connections)}`)
  assert.deepEqual(healed.connections.map((connection) => [connection.from.nodeId, connection.to.nodeId]), [
    ['n-start', 'n-dia'],
    ['n-dia', 'n-end'],
  ])
  assert.ok(healed.selfHeal?.actions?.length > 0, '自愈必须留下可见报告')

  const onDisk = JSON.parse(await fs.readFile(graphPath, 'utf8'))
  assert.equal((onDisk.connections || []).length, 2, '自愈结果必须落盘')
})

function runnerFrom(nodes, connections) {
  const graph = normalizeSceneGraph({ id: 's', nodes, connections }, 's')
  return new SceneRunner({ graph, runtime: new GameRuntime(), driver: {} })
}

test('ENG-1: 多出口节点端口不匹配时报错，不再静默走第一条边', async () => {
  // Choice 有两个出口，只连了 execOut_1；运行时要 execOut_2（越界选项）
  const runner = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'ch', type: 'ChoiceNode', data: { optionCount: '1', option1: '只有一个' } },
    { id: 'd1', type: 'DialogueNode', data: { text: '分支一', voiceCount: '0' } },
    { id: 'en', type: 'EndNode', data: {} },
  ], [
    { id: 'e0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'ch', port: 'execIn' } },
    { id: 'e1', from: { nodeId: 'ch', port: 'execOut_1' }, to: { nodeId: 'd1', port: 'execIn' } },
    { id: 'e2', from: { nodeId: 'd1', port: 'execOut' }, to: { nodeId: 'en', port: 'execIn' } },
  ])

  // 直接查询不存在的端口：必须拿不到边（旧实现会返回 edges[0] 造成走错分支）
  assert.equal(runner.outgoingPort('ch', 'execOut_9'), null)
  // 存在的端口照常解析
  assert.equal(runner.outgoingPort('ch', 'execOut_1')?.to.nodeId, 'd1')
})

test('ENG-1: 单出口节点仍容忍历史端口名（兼容旧工程）', async () => {
  const runner = runnerFrom([
    { id: 'st', type: 'StartNode', data: {} },
    { id: 'd1', type: 'DialogueNode', data: { text: '一句', voiceCount: '0' } },
    { id: 'en', type: 'EndNode', data: {} },
  ], [
    { id: 'e0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'd1', port: 'execIn' } },
    // 历史工程把单出口写成了 next，运行时要 execOut
    { id: 'e1', from: { nodeId: 'd1', port: 'next' }, to: { nodeId: 'en', port: 'execIn' } },
  ])
  assert.equal(runner.outgoingPort('d1', 'execOut')?.from.port, 'next', '唯一出边时允许端口名容错')
})

test('ENG-1: 端口缺失在实际执行中给出明确错误而非走错分支', async () => {
  const graph = normalizeSceneGraph({
    id: 's',
    nodes: [
      { id: 'st', type: 'StartNode', data: {} },
      { id: 'ch', type: 'ChoiceNode', data: { optionCount: '2', option1: 'A', option2: 'B' } },
      { id: 'a', type: 'DialogueNode', data: { text: 'A 分支', voiceCount: '0' } },
      { id: 'b', type: 'DialogueNode', data: { text: 'B 分支', voiceCount: '0' } },
      { id: 'en', type: 'EndNode', data: {} },
    ],
    connections: [
      { id: 'e0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'ch', port: 'execIn' } },
      { id: 'e1', from: { nodeId: 'ch', port: 'execOut_1' }, to: { nodeId: 'a', port: 'execIn' } },
      // execOut_2 故意缺失
      { id: 'e3', from: { nodeId: 'a', port: 'execOut' }, to: { nodeId: 'en', port: 'execIn' } },
      { id: 'e4', from: { nodeId: 'b', port: 'execOut' }, to: { nodeId: 'en', port: 'execIn' } },
    ],
  }, 's')
  const runner = new SceneRunner({
    graph,
    runtime: new GameRuntime(),
    driver: { async showChoices() { return 2 }, async showDialogue() {}, async applyEvent() {} },
  })
  const outcome = await runner.run()
  assert.equal(outcome.kind, 'error', '缺连线的分支必须报错')
  // 引擎对「端口没连线」返回字符串（便于 headless 报告直接序列化），两种形态都读
  const message = String(outcome.error?.message ?? outcome.error)
  assert.match(message, /execOut_2/, '错误信息应指明缺失的端口')
})

// ---- 变量条件语义（ENG-10 / ENG-11） ----

/** 跑一个只含 LogicNode.conditional 的最小场景，返回走了哪个分支 */
async function runConditional(variableValue, operator, compareValue) {
  const graph = normalizeSceneGraph({
    id: 's',
    nodes: [
      { id: 'st', type: 'StartNode', data: {} },
      {
        id: 'logic',
        type: 'LogicNode',
        data: { subType: 'conditional', variable: 'route', operator, compareValue },
      },
      { id: 'yes', type: 'DialogueNode', data: { text: '真', voiceCount: '0' } },
      { id: 'no', type: 'DialogueNode', data: { text: '假', voiceCount: '0' } },
      { id: 'en', type: 'EndNode', data: {} },
    ],
    connections: [
      { id: 'e0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'logic', port: 'execIn' } },
      { id: 'e1', from: { nodeId: 'logic', port: 'execTrue' }, to: { nodeId: 'yes', port: 'execIn' } },
      { id: 'e2', from: { nodeId: 'logic', port: 'execFalse' }, to: { nodeId: 'no', port: 'execIn' } },
      { id: 'e3', from: { nodeId: 'yes', port: 'execOut' }, to: { nodeId: 'en', port: 'execIn' } },
      { id: 'e4', from: { nodeId: 'no', port: 'execOut' }, to: { nodeId: 'en', port: 'execIn' } },
    ],
  }, 's')
  const runtime = new GameRuntime()
  runtime.setVariable('route', variableValue)
  const spoken = []
  const runner = new SceneRunner({
    graph,
    runtime,
    driver: { async showDialogue(payload) { spoken.push(payload.text) }, async applyEvent() {} },
  })
  const outcome = await runner.run()
  assert.equal(outcome.kind, 'terminal', `场景应当正常走完，实得 ${outcome.kind}`)
  return spoken[0]
}

test('ENG-10: 字符串变量条件判断按值比较，不再恒为假', async () => {
  assert.equal(await runConditional('left', '==', 'left'), '真', 'route="left" == "left" 必须为真')
  assert.equal(await runConditional('left', '==', 'right'), '假')
  assert.equal(await runConditional('left', '!=', 'right'), '真')
})

test('ENG-10: 数字变量按数值比较（含数字字符串）', async () => {
  assert.equal(await runConditional(3, '>=', '2'), '真')
  assert.equal(await runConditional('3', '>', '2'), '真', '数字字符串也按数值比')
  assert.equal(await runConditional(1, '>', '2'), '假')
})

test('ENG-11: 变量值里的运算符不再能改写判断（存档注入）', async () => {
  // 旧实现拼成 `1 || 0 == "no"` → truthy，于是「不等于 no」被判为真
  assert.equal(await runConditional('1 || 0', '==', 'no'), '假', '带 || 的值必须按字面字符串比较')
  // 旧实现拼成 `true == "true"` 完全不过，这里应正常判真
  assert.equal(await runConditional('true', '==', 'true'), '真')
})

test('ENG-2: connections 与 edges 内容重复时不重复入边', async () => {
  const connection = { id: 'e0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'en', port: 'execIn' } }
  // 编辑器会同时写 connections 与 edges（内容相同）——旧实现把它们拼接
  const graph = normalizeSceneGraph({
    id: 's',
    nodes: [
      { id: 'st', type: 'StartNode', data: {} },
      { id: 'en', type: 'EndNode', data: {} },
    ],
    connections: [connection],
    edges: [{ ...connection }],
  }, 's')
  assert.equal(graph.outgoing.get('st').length, 1, '同一条连线只能有一条出边记录')

  // 真正的两条不同连线仍然保留
  const two = normalizeSceneGraph({
    id: 's2',
    nodes: [
      { id: 'st', type: 'StartNode', data: {} },
      { id: 'd1', type: 'DialogueNode', data: {} },
      { id: 'en', type: 'EndNode', data: {} },
    ],
    connections: [
      { id: 'a', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'd1', port: 'execIn' } },
      { id: 'b', from: { nodeId: 'd1', port: 'execOut' }, to: { nodeId: 'en', port: 'execIn' } },
    ],
  }, 's2')
  assert.equal(two.outgoing.get('st').length, 1)
  assert.equal(two.outgoing.get('d1').length, 1)
})

test('ENG-4: 存档前进一格，读档不再重放当前台词', async () => {
  const graph = normalizeSceneGraph({
    id: 's',
    nodes: [
      { id: 'st', type: 'StartNode', data: {} },
      { id: 'd1', type: 'DialogueNode', data: { text: '第一句', voiceCount: '0' } },
      { id: 'd2', type: 'DialogueNode', data: { text: '第二句', voiceCount: '0' } },
      { id: 'ch', type: 'ChoiceNode', data: { optionCount: '1', option1: 'A' } },
      { id: 'en', type: 'EndNode', data: {} },
    ],
    connections: [
      { id: 'e0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'd1', port: 'execIn' } },
      { id: 'e1', from: { nodeId: 'd1', port: 'execOut' }, to: { nodeId: 'd2', port: 'execIn' } },
      { id: 'e2', from: { nodeId: 'd2', port: 'execOut' }, to: { nodeId: 'ch', port: 'execIn' } },
      { id: 'e3', from: { nodeId: 'ch', port: 'execOut_1' }, to: { nodeId: 'en', port: 'execIn' } },
    ],
  }, 's')
  const runner = new SceneRunner({ graph, runtime: new GameRuntime(), driver: {} })

  // 停在 d1（台词已显示、正在等点击）→ 存档应指向 d2
  runner.currentNodeId = 'd1'
  assert.equal(runner.resumePointAfterCurrent(), 'd2', '单出口节点前进一步，避免重放')

  // 停在选择题上（还没选）→ 只能原样重放提示
  runner.currentNodeId = 'ch'
  assert.equal(runner.resumePointAfterCurrent(), null, '多出口节点选择未决，不能跳过')

  // 停在末节点 → 没有下一条边
  runner.currentNodeId = 'en'
  assert.equal(runner.resumePointAfterCurrent(), null)
})


test('ENG-5: 存档指向不存在的节点时明确报错，不再静默空白', async () => {
  const graph = normalizeSceneGraph({
    id: 's',
    nodes: [
      { id: 'st', type: 'StartNode', data: {} },
      { id: 'en', type: 'EndNode', data: {} },
    ],
    connections: [{ id: 'e0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'en', port: 'execIn' } }],
  }, 's')
  const runner = new SceneRunner({ graph, runtime: new GameRuntime(), driver: {} })

  // 存档里的 nodeId 已被删除 → 必须报错并说明是哪个节点
  const missing = await runner.run({ startNodeId: 'ghost-node' })
  assert.equal(missing.kind, 'error', '旧实现返回 aborted，客户端会当成没事发生')
  assert.match(String(missing.error?.message ?? missing.error), /ghost-node/)

  // 正常入口不受影响
  const normal = await runner.run()
  assert.equal(normal.kind, 'terminal')
})

test('ENG-5: 连线指向不存在的节点时报错（数据损坏）', async () => {
  const graph = normalizeSceneGraph({
    id: 's',
    nodes: [
      { id: 'st', type: 'StartNode', data: {} },
      { id: 'd1', type: 'DialogueNode', data: { text: '一句', voiceCount: '0' } },
    ],
    connections: [{ id: 'e0', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'd1', port: 'execIn' } }],
  }, 's')
  // 手工制造悬空边：从 d1 指向不存在的节点
  graph.outgoing.set('d1', [{ id: 'e1', from: { nodeId: 'd1', port: 'execOut' }, to: { nodeId: 'ghost', port: 'execIn' } }])
  const runner = new SceneRunner({
    graph,
    runtime: new GameRuntime(),
    driver: { async showDialogue() {}, async applyEvent() {} },
  })
  const outcome = await runner.run()
  assert.equal(outcome.kind, 'error')
  assert.match(String(outcome.error?.message ?? outcome.error), /不存在的节点/)
})


async function readSource(relativePath) {
  return fs.readFile(path.join(REPO, relativePath), 'utf8')
}

test('DATA-1: 撤销/重做不得把图标记为已保存', async () => {
  const graphStore = await readSource('Visunovia.Editor/src/stores/useNodeGraphStore.ts')
  assert.match(
    graphStore,
    /isDirty\.value = !markSaved/,
    'deserializeGraph 必须按 markSaved 决定 dirty，而不是无条件置 false'
  )
  const editorStore = await readSource('Visunovia.Editor/src/stores/useEditorStore.ts')
  assert.equal(
    editorStore.match(/deserializeGraph\([\s\S]{0,120}?\{ markSaved: false \}\)/g)?.length,
    2,
    'useEditorStore 的撤销和重做均须传 markSaved:false'
  )
  const shortcuts = await readSource('Visunovia.Editor/src/composables/useShortcuts.ts')
  assert.match(shortcuts, /'Ctrl\+Z': \(\) => editor\.undo\(\)/, '撤销快捷键应走 useEditorStore.undo')
  assert.match(shortcuts, /'Ctrl\+Y': \(\) => editor\.redo\(\)/, '重做快捷键应走 useEditorStore.redo')
  assert.match(shortcuts, /'Ctrl\+Shift\+Z': \(\) => editor\.redo\(\)/, 'macOS 重做也应走 useEditorStore.redo')
  assert.match(shortcuts, /deserializeGraph\(before, \{ markSaved: false \}\)/, '批量粘贴失败时回滚也不能清空脏标记')
})

test('DATA-3/DATA-4: 切换场景重置撤销栈并压入基线', async () => {
  const graphStore = await readSource('Visunovia.Editor/src/stores/useNodeGraphStore.ts')
  assert.match(
    graphStore,
    /useUndoRedoStore\(\)\.initializeWithState\(\{ nodes: nodes\.value, connections: connections\.value \}\)/,
    'restoreScene 必须用刚加载的图作为撤销基线（同时清掉上一场景的历史）'
  )
  const editorStore = await readSource('Visunovia.Editor/src/stores/useEditorStore.ts')
  assert.doesNotMatch(editorStore, /undoRedoStore\.clearHistory\(\)/, 'load 后不能只清空历史，必须压基线')
})

test('DATA-2: 存在未保存内容时的卸载守卫', async () => {
  const graphStore = await readSource('Visunovia.Editor/src/stores/useNodeGraphStore.ts')
  assert.match(graphStore, /installUnloadGuard/, 'store 必须提供卸载守卫')
  assert.match(graphStore, /addEventListener\('beforeunload'/, '必须监听 beforeunload')
  assert.match(graphStore, /addEventListener\('visibilitychange'/, '页面隐藏时也应冲刷自动保存')
  const main = await readSource('apps/editor-desktop/main.cjs')
  assert.match(main, /will-prevent-unload/, '主进程必须处理 will-prevent-unload，否则窗口永远关不掉')
})

test('DATA-5: 复制/粘贴节点不再依赖固定毫秒定时器', async () => {
  const shortcuts = await readSource('Visunovia.Editor/src/composables/useShortcuts.ts')
  // 只针对「等接口重建再写属性」的那几处 setTimeout，用 60/120ms 的写法必须消失
  assert.doesNotMatch(shortcuts, /\}, 60\)/, 'duplicateSelectedNodes/pasteNodes 不得再用 60ms 定时器写属性')
  assert.doesNotMatch(shortcuts, /\}, 120\)/, 'pasteNodes 恢复内部连线不得再用 120ms 定时器')
  assert.match(shortcuts, /await nextTick\(\)/, '应改为 nextTick 后对活节点复核')
  const baklava = await readSource('Visunovia.Editor/src/components/BaklavaEditor.vue')
  assert.doesNotMatch(baklava, /\}, 60\)/, 'duplicateContextNode 不得再用 60ms 定时器')
})

test('ENG-7: 自动播放不再卡在打字机分支', async () => {
  const dialogueBox = await readSource('Visunovia.Player/src/runtime/dialogueBox.ts')
  // 自动：打字机结束时重新排自动推进
  assert.match(
    dialogueBox,
    /if \(game\.autoMode && !game\.skipMode && game\.screen === 'stage'[\s\S]{0,160}?this\.scheduleAutoAdvance\(\)/,
    'finishTypewriter 结束时必须为自动模式重排计时器'
  )
})

test('SEC: 编辑器所有窗口均启用 sandbox 与导航守卫', async () => {
  const main = await readSource('apps/editor-desktop/main.cjs')
  const windowCount = (main.match(/new BrowserWindow\(/g) || []).length
  const sandboxCount = (main.match(/sandbox: true/g) || []).length
  assert.equal(sandboxCount, windowCount + 1, '每个 BrowserWindow（含弹窗 override）都必须 sandbox:true')
  assert.equal((main.match(/hardenWebContents\(/g) || []).length, windowCount + 1, '每个窗口都必须挂导航守卫')
})
