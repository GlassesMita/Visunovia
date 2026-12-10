// Visunovia.Core 的结构守卫。
//
// 目标不是测业务，而是把「参照 Unity 的分层」变成 CI 能拒绝的约束：
//   - Core 纯运行时，不依赖 Vue/DOM/Node/Electron；
//   - 编辑器与播放器都只通过 @core 取核心，互不引用；
//   - 播放器不再保留第二份 engine-core，编辑器不再通过 @player 反向依赖播放器；
//   - 编辑器节点面板的节点类型必须在 Core 的词汇表里。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const REPO = path.resolve(__dirname, '..')
const CORE = path.join(REPO, 'Visunovia.Core')
const CORE_SRC = path.join(CORE, 'src')
const EDITOR = path.join(REPO, 'Visunovia.Editor')
const PLAYER = path.join(REPO, 'Visunovia.Player')

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (/\.(mjs|ts|vue|json)$/.test(entry.name)) out.push(full)
  }
  return out
}

const core = require('../Visunovia.Core/src/index.mjs')

test('Core: 包元数据与公开入口齐备', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(CORE, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@visunovia/core')
  assert.equal(pkg.type, 'module')
  for (const file of ['index.mjs', 'index.d.mts', 'schema.mjs', 'expression.mjs', 'graph.mjs', 'runtime.mjs']) {
    assert.ok(fs.existsSync(path.join(CORE_SRC, file)), `缺少 Core 文件 ${file}`)
  }
})

test('Core: 运行时保持纯净（无 Vue / DOM / Node / Electron）', () => {
  for (const file of walk(CORE_SRC)) {
    const source = fs.readFileSync(file, 'utf8')
    for (const banned of [
      /from\s+['"]vue['"]/,
      /from\s+['"]electron['"]/,
      /from\s+['"]node:/,
      /\brequire\s*\(/,
      /\bdocument\.|\bwindow\.|\blocalStorage\./,
    ]) {
      assert.doesNotMatch(source, banned, `${path.relative(REPO, file)} 不应包含 ${banned}`)
    }
  }
})

test('Core: 只依赖自身模块，不反向依赖 Editor/Player', () => {
  for (const file of walk(CORE_SRC)) {
    const source = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(source,
      /(?:from\s+|import\s*\(\s*)['"][^'"]*(?:Visunovia\.Editor|Visunovia\.Player|@editor|@player)/,
      `${path.relative(REPO, file)} 反向依赖了上层`)
    for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)) {
      const spec = match[1]
      if (!spec.startsWith('.')) continue
      const resolved = path.resolve(path.dirname(file), spec)
      assert.ok(resolved.startsWith(CORE_SRC), `${path.relative(REPO, file)} 引用了 Core 之外的 ${spec}`)
    }
  }
})

test('Core: 公开 API 覆盖编辑器/播放器所需能力', () => {
  for (const name of [
    'NODE_TYPE', 'NODE_TYPES', 'EXEC_PORT', 'CHOICE_OPTION_LIMITS',
    'evaluateCondition', 'compareValues', 'extractIdentifiers',
    'normalizeSceneGraph', 'validateSceneGraph',
    'GameRuntime', 'SceneRunner', 'createSceneRunner', 'applyCharacterControls',
    'applyVariableOperation',
    'expectedOutputPorts', 'readLabelName', 'canonicalizeNodeType',
  ]) {
    assert.ok(name in core, `Core 缺少导出 ${name}`)
  }
})

test('Core: 节点词汇表覆盖编辑器注册的所有节点类型', () => {
  const registry = fs.readFileSync(path.join(EDITOR, 'src', 'baklava', 'nodeRegistry.ts'), 'utf8')
  const imported = [...registry.matchAll(/from\s+['"]@\/components\/baklava-nodes\/([A-Za-z0-9_]+)['"]/g)]
    .map((match) => match[1])
  assert.ok(imported.length >= 10, '未能从 nodeRegistry 解析出节点类型')
  for (const name of imported) {
    assert.ok(core.NODE_TYPES.includes(name), `Core.NODE_TYPE 缺少编辑器节点 ${name}`)
  }
})

test('Core: 场景检查器复用 Core 的端口/表达式实现', () => {
  const sceneLint = require('../Visunovia.Editor/src/graph/sceneLint.mjs')
  assert.equal(sceneLint.expectedOutputPorts, core.expectedOutputPorts)
  assert.equal(sceneLint.extractIdentifiers, core.extractIdentifiers)
  assert.equal(sceneLint.readLabelName, core.readLabelName)
  assert.deepEqual(
    sceneLint.expectedOutputPorts({ type: 'ChoiceNode', data: { optionCount: '2' } }),
    ['execOut_1', 'execOut_2'],
  )
})

test('编辑器: 只通过 @core 取核心，不再依赖 @player / Player 源码', () => {
  const config = fs.readFileSync(path.join(EDITOR, 'vite.config.ts'), 'utf8')
  assert.match(config, /'@core'/)
  assert.doesNotMatch(config, /'@player'/)

  const tsconfig = fs.readFileSync(path.join(EDITOR, 'tsconfig.json'), 'utf8')
  assert.match(tsconfig, /"@core"/)
  assert.doesNotMatch(tsconfig, /"@player/)

  const preview = path.join(EDITOR, 'src', 'components', 'PlayerInterfacePreview.vue')
  const previewImports = [
    "'../../../Visunovia.Player/src/App.vue'",
    "'../../../Visunovia.Player/src/style.css?inline'",
    "'../../../Visunovia.Player/src/state/gameState'",
  ]
  for (const file of walk(path.join(EDITOR, 'src'))) {
    let source = fs.readFileSync(file, 'utf8')
    // The isolated interface preview uses the shipped view and mock presentation state.
    if (file === preview) for (const specifier of previewImports) source = source.replace(specifier, '')
    assert.doesNotMatch(source, /@player|Visunovia\.Player/, `${path.relative(REPO, file)} 仍依赖播放器`)
  }
})

test('播放器: 已删除本地 engine-core，核心引用只出现在 runtime 层', () => {
  assert.equal(fs.existsSync(path.join(PLAYER, 'src', 'engine')), false)
  const config = fs.readFileSync(path.join(PLAYER, 'vite.config.ts'), 'utf8')
  assert.match(config, /'@core'/)

  for (const file of walk(path.join(PLAYER, 'src'))) {
    const source = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(source,
      /(?:from\s+|import\s*\(\s*)['"][^'"]*(?:Visunovia\.Editor|@editor)/,
      `${path.relative(REPO, file)} 依赖了编辑器`)
    if (/from\s+['"]@core['"]/.test(source)) {
      assert.ok(file.includes(`${path.sep}runtime${path.sep}`), `${path.relative(REPO, file)} 越层引用 @core`)
    }
  }
})

test('宿主: 主进程/无头 worker/打包配置都指向 Core', () => {
  const main = fs.readFileSync(path.join(REPO, 'apps', 'player-desktop', 'main.cjs'), 'utf8')
  assert.match(main, /Visunovia\.Core/)
  assert.doesNotMatch(main, /Visunovia\.Player', 'src', 'engine'/)

  const worker = fs.readFileSync(path.join(REPO, 'apps', 'player-desktop', 'lib', 'headlessWorker.cjs'), 'utf8')
  assert.match(worker, /Visunovia\.Core/)

  const builder = JSON.parse(fs.readFileSync(path.join(REPO, 'apps', 'player-desktop', 'electron-builder.json'), 'utf8'))
  const coreResource = builder.extraResources.find((item) => item.to === 'core')
  assert.ok(coreResource, 'extraResources 必须把 Core 复制到 resources/core')
  assert.match(coreResource.from, /Visunovia\.Core/)
})
