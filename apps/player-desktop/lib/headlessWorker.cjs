// Headless 过图工作进程。过图引擎和数据指令解释器均来自程序自身。
// 包内自定义事件只能使用受限的数据指令。
//
// 协议：向 stdout 输出一行 `__VNPKG_WALKTHROUGH__<JSON>`；
//   退出码 0 = 完成过图（无论 trace.errors 是否为空）；
//   退出码 2 = 内部失败（解包/引擎加载失败，报告见输出）。
'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { isDeepStrictEqual } = require('node:util')
const { runHeadlessCommands } = require('./headlessCommands.cjs')

const REPORT_MARKER = '__VNPKG_WALKTHROUGH__'
const MAX_SCENE_VISITS = 64

function emit(report) {
  process.stdout.write(`${REPORT_MARKER}${JSON.stringify(report)}\n`)
}

function repoRoot() {
  return path.resolve(__dirname, '..', '..', '..')
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function routePlans(routesPath) {
  if (!routesPath) return [{ id: 'default' }]
  if (fs.statSync(routesPath).size > 1024 * 1024) throw new Error('过图路线文件超过 1 MiB')
  const { routes } = JSON.parse(fs.readFileSync(routesPath, 'utf8'))
  if (!Array.isArray(routes) || routes.length === 0 || routes.length > 64) throw new Error('路线文件须包含 1 至 64 个 routes')
  const ids = new Set()
  for (const route of routes) {
    if (!isRecord(route) || typeof route.id !== 'string' || !route.id.trim() || ids.has(route.id)) {
      throw new Error('过图路线须使用独立的非空 id')
    }
    ids.add(route.id)
    if ((route.startScene !== undefined && typeof route.startScene !== 'string')
      || (route.seed !== undefined && !Number.isSafeInteger(route.seed))
      || (route.choices !== undefined && (!Array.isArray(route.choices) || route.choices.some((value) => !Number.isInteger(value) || value < 1 || value > 6)))
      || ['variables', 'persistent', 'expect'].some((key) => route[key] !== undefined && !isRecord(route[key]))) {
      throw new Error(`路线 ${route.id} 的入口、随机种子、选项或初始状态格式有误`)
    }
    const { terminal, scenes, visited, variables, persistent } = route.expect || {}
    if ((terminal !== undefined && typeof terminal !== 'string')
      || [scenes, visited].some((value) => value !== undefined && (!Array.isArray(value) || value.some((id) => typeof id !== 'string')))
      || [variables, persistent].some((value) => value !== undefined && !isRecord(value))) {
      throw new Error(`路线 ${route.id} 的断言格式有误`)
    }
  }
  return routes
}

function checkExpectations(expect, route, coverage) {
  if (!expect) return
  if (expect.terminal !== undefined && expect.terminal !== route.terminal) {
    route.errors.push(`预期结局 ${expect.terminal}，实际为 ${route.terminal}`)
  }
  if (expect.scenes && !isDeepStrictEqual(expect.scenes, route.sceneOrder)) {
    route.errors.push(`预期场景顺序 ${expect.scenes.join(' → ')}，实际为 ${route.sceneOrder.join(' → ')}`)
  }
  for (const node of expect.visited || []) {
    if (!coverage.has(node)) route.errors.push(`未到达预期节点 ${node}`)
  }
  for (const state of ['variables', 'persistent']) {
    for (const [name, value] of Object.entries(expect[state] || {})) {
      if (!Object.hasOwn(route[state], name) || !isDeepStrictEqual(route[state][name], value)) {
        route.errors.push(`${state}.${name} 与预期值不一致`)
      }
    }
  }
}

async function playRoute(engine, source, plan, graphs) {
  const manifest = source.manifest
  const runtime = new engine.GameRuntime({ manifest, seed: plan.seed ?? 0, variables: plan.variables, persistent: plan.persistent })
  const coverage = new Set()
  const route = { id: plan.id, sceneOrder: [], traces: [], terminal: null, errors: [] }
  let sceneId = plan.startScene ?? manifest.entryScene
  let choiceIndex = 0

  while (sceneId) {
    if (!manifest.scenes.includes(sceneId) || route.sceneOrder.includes(sceneId) || route.sceneOrder.length >= MAX_SCENE_VISITS) {
      route.errors.push(`场景跳转目标不存在、成环或过深：${[...route.sceneOrder, sceneId].join(' → ')}`)
      break
    }
    if (!graphs.has(sceneId)) graphs.set(sceneId, engine.normalizeSceneGraph(await source.readScene(sceneId), sceneId))
    const trace = { sceneId, dialogues: [], events: [], choices: [], visited: [], terminal: null, errors: [] }
    route.sceneOrder.push(sceneId)
    route.traces.push(trace)
    const driver = {
      async visitNode(nodeId) { coverage.add(`${sceneId}:${nodeId}`) },
      async showDialogue(entry) { trace.dialogues.push(entry) },
      async showChoices(options) {
        const available = options.filter((option) => option.available)
        const picked = plan.choices ? plan.choices[choiceIndex] : available[0]?.index
        choiceIndex += 1
        trace.choices.push({ options, picked: picked ?? null })
        if (!available.some((option) => option.index === picked)) {
          throw new Error(`路线 ${plan.id} 的第 ${choiceIndex} 个选项 ${picked ?? '(未提供)'} 不可用，可选项：${available.map(({ index }) => index).join(', ')}`)
        }
        return picked
      },
      async applyEvent(payload) { trace.events.push(payload.subType) },
      async applyCharacterControls(controls) { engine.applyCharacterControls(runtime, controls) },
      async runCustomScript({ nodeId, code, scriptRef }) {
        if (/\.(vnscript|csx)$/i.test(String(scriptRef))) {
          trace.errors.push(`无界面过图不支持 C# 自定义事件脚本 ${scriptRef}`)
          return
        }
        if (!code) return
        try {
          runHeadlessCommands(code, runtime, trace)
        } catch (error) {
          trace.errors.push(`自定义脚本 ${nodeId} 执行失败: ${error?.message}`)
        }
      },
      async log(level, message) { if (level === 'error') trace.errors.push(message) },
    }
    const result = await engine.createSceneRunner({ graph: graphs.get(sceneId), runtime, driver }).run()
    trace.visited = [...coverage].filter((node) => node.startsWith(`${sceneId}:`)).map((node) => node.slice(sceneId.length + 1))
    trace.terminal = result.kind === 'terminal' ? (result.action || 'endScene') : result.kind
    if (result.kind === 'error' && trace.errors.length === 0) trace.errors.push(result.error?.message || String(result.error))
    if (result.kind === 'aborted') trace.errors.push('场景意外中止')
    route.errors.push(...trace.errors.map((error) => `${sceneId}: ${error}`))
    route.terminal = trace.terminal
    if (trace.terminal === 'jumpScene') {
      runtime.characterSlots.clear()
      sceneId = result.sceneId
    } else if (trace.terminal === 'endScene') {
      runtime.characterSlots.clear()
      sceneId = manifest.scenes[manifest.scenes.indexOf(sceneId) + 1]
    } else break
  }
  if (!route.terminal) route.errors.push('路线未到达任何场景终点')
  if (plan.choices && choiceIndex < plan.choices.length) route.errors.push(`尚有 ${plan.choices.length - choiceIndex} 个指定选项没有出现`)
  route.variables = runtime.variables
  route.persistent = runtime.persistent
  checkExpectations(plan.expect, route, coverage)
  route.ok = route.errors.length === 0
  return route
}

async function runWalkthroughWithSource(engine, source, routesPath) {
  const scenes = Object.create(null)
  const routes = []
  const graphs = new Map()
  const coverage = Object.create(null)
  for (const plan of routePlans(routesPath)) {
    const route = await playRoute(engine, source, plan, graphs)
    routes.push(route)
    for (const trace of route.traces) {
      scenes[trace.sceneId] ??= trace
      coverage[trace.sceneId] ??= new Set()
      for (const nodeId of trace.visited) coverage[trace.sceneId].add(nodeId)
    }
  }
  return {
    scenes,
    routes,
    coverage: Object.fromEntries(source.manifest.scenes.map((sceneId) => [sceneId, [...(coverage[sceneId] || [])]])),
    completed: true,
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const packagePath = argv[0]
  const passphraseIndex = argv.indexOf('--passphrase')
  const passphrase = passphraseIndex >= 0 ? argv[passphraseIndex + 1] : null
  const routesIndex = argv.indexOf('--routes')
  const routesPath = routesIndex >= 0 ? argv[routesIndex + 1] : null
  const report = { package: packagePath ? path.resolve(packagePath) : null, scenes: Object.create(null), routes: [], completed: false, fatal: null }

  try {
    if (!packagePath) throw new Error('缺少包路径参数')
    const { openSource } = require('./source.cjs')
    const source = await openSource({ packagePath: path.resolve(packagePath), passphrase, savesRoot: null })
    try {
      const devEngine = path.join(repoRoot(), 'Visunovia.Core', 'src', 'index.mjs')
      const packedEngine = path.join(process.resourcesPath || '', 'core', 'index.mjs')
      const enginePath = process.env.VISUNOVIA_ENGINE_PATH
        || (fs.existsSync(devEngine) ? devEngine : packedEngine)
      if (!fs.existsSync(enginePath)) throw new Error(`引擎核心不存在: ${enginePath}`)
      const engine = await import(require('node:url').pathToFileURL(enginePath).href)
      const result = await runWalkthroughWithSource(engine, source, routesPath)
      report.scenes = result.scenes
      report.routes = result.routes
      report.coverage = result.coverage
    } finally {
      await source.close()
    }
    report.completed = true
    emit(report)
  } catch (error) {
    report.fatal = `${error?.code || ''} ${error?.message || error}`.trim()
    emit(report)
    process.exitCode = 2
  }
}

if (require.main === module) {
  main()
}

module.exports = { runWalkthroughWithSource }
