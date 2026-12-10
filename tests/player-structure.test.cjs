// Player 前端分层结构的守卫测试。
//
// 结构不是靠文档自律，而是靠这条测试看住：任何跨层引用都会在 `npm run player:test`
// 里直接失败。规则与 docs/player-architecture.md 的「依赖方向」一节一一对应。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const SRC = path.join(__dirname, '..', 'Visunovia.Player', 'src')
const CORE = path.join(__dirname, '..', 'Visunovia.Core', 'src')

// 引擎已抽到 Visunovia.Core（编辑器与播放器共用），Player 不再有 src/engine。
const LAYERS = ['core', 'state', 'services', 'runtime', 'components', 'utils']

/** 允许的依赖方向：key 层只能 import value 里的层。 */
const ALLOWED = {
  core: ['core'],
  state: ['state', 'core'],
  services: ['services', 'state', 'core', 'utils'],
  runtime: ['runtime', 'services', 'state', 'core', 'utils'],
  components: ['components', 'runtime', 'state', 'core', 'utils'],
  utils: ['utils'],
  // main.ts / App.vue 是装配层，允许引用任意实现层
  root: [...LAYERS, 'root'],
}

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (/\.(ts|vue|mjs)$/.test(entry.name)) out.push(full)
  }
  return out
}

function layerOf(relativePath) {
  const top = relativePath.split('/')[0]
  return LAYERS.includes(top) ? top : 'root'
}

function specifiersOf(source) {
  const found = new Set()
  const patterns = [
    /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) found.add(match[1])
  }
  return [...found].filter((spec) => spec.startsWith('.'))
}

test('结构: 层级目录齐备且不残留 legacy game/ 与重复 engine/ 目录', () => {
  for (const layer of LAYERS) {
    const target = path.join(SRC, layer)
    assert.ok(fs.existsSync(target), `缺少分层目录 src/${layer}`)
  }
  assert.equal(fs.existsSync(path.join(SRC, 'game')), false, 'legacy src/game 应已拆解，不能再出现')
  assert.equal(fs.existsSync(path.join(SRC, 'engine')), false, '引擎已抽到 Visunovia.Core，Player 不得再保留第二份')
})

test('结构: 所有 import 均符合分层依赖方向', () => {
  const violations = []
  for (const file of walk(SRC)) {
    const relative = path.relative(SRC, file).split(path.sep).join('/')
    const fromLayer = layerOf(relative)
    const allowed = ALLOWED[fromLayer]
    assert.ok(allowed, `未知分层: ${relative}`)
    const source = fs.readFileSync(file, 'utf8')
    for (const spec of specifiersOf(source)) {
      const resolved = path.relative(SRC, path.resolve(path.dirname(file), spec)).split(path.sep).join('/')
      if (resolved.startsWith('..')) continue // 引用仓库外资源，不参与分层判定
      const toLayer = layerOf(resolved)
      if (!allowed.includes(toLayer)) {
        violations.push(`${fromLayer}/ → ${toLayer}/  ${relative} → ${spec}`)
      }
    }
  }
  assert.deepEqual(violations, [], `存在跨层引用：\n${violations.join('\n')}`)
})

test('结构: 共享核心保持纯净（不依赖 Vue / DOM / 宿主）', () => {
  for (const file of walk(CORE)) {
    const source = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(source, /from\s+['"]vue['"]/, `${file} 不得依赖 vue`)
    assert.doesNotMatch(source, /\bdocument\.|\bwindow\./, `${file} 不得直接操作 DOM`)
    assert.doesNotMatch(source, /require\(|from\s+['"]node:/, `${file} 必须能在渲染进程直接运行`)
  }
})

test('结构: 视图层不直接依赖服务层与核心实现', () => {
  const componentsDir = path.join(SRC, 'components')
  for (const file of walk(componentsDir)) {
    const relative = path.relative(SRC, file).split(path.sep).join('/')
    const source = fs.readFileSync(file, 'utf8')
    for (const spec of specifiersOf(source)) {
      const resolved = path.relative(SRC, path.resolve(path.dirname(file), spec)).split(path.sep).join('/')
      assert.ok(
        !resolved.startsWith('services/') && !resolved.startsWith('engine/'),
        `${relative} 不应直接 import ${spec}；请经 runtime/ 门面或 core/ 平台层`,
      )
    }
    assert.doesNotMatch(source, /from\s+['"]@core['"]/, `${relative} 不应直接 import @core；请经 runtime/ 门面`)
  }
})

test('结构: 只有 runtime 层引用共享核心，且不得反向依赖编辑器', () => {
  for (const file of walk(SRC)) {
    const relative = path.relative(SRC, file).split(path.sep).join('/')
    const top = layerOf(relative)
    const source = fs.readFileSync(file, 'utf8')
    if (/from\s+['"]@core['"]/.test(source)) {
      assert.equal(top, 'runtime', `@core 只允许在 runtime 层使用，${relative} 越界`)
    }
    assert.doesNotMatch(
      source,
      /(?:from\s+|import\s*\(\s*)['"][^'"]*(?:Visunovia\.Editor|@editor)/,
      `${relative} 不得依赖编辑器`,
    )
  }
})

test('结构: runtime 是服务/引擎与视图之间的唯一门面', () => {
  const session = fs.readFileSync(path.join(SRC, 'runtime', 'gameSession.ts'), 'utf8')
  for (const method of ['boot', 'startGame', 'advance', 'rollback', 'saveToSlot', 'loadFromSlot']) {
    assert.match(session, new RegExp(`\\b${method}\\s*\\(`), `GameSession 必须暴露命令 ${method}()`)
  }
  assert.match(session, /export const gameClient = new GameSession\(\)/, '必须导出单例 gameClient')
})
