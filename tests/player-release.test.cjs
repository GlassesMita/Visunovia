'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { exportGame } = require('../apps/player-desktop/lib/exportGame.cjs')
const { exportMobile } = require('../apps/player-desktop/lib/exportMobile.cjs')
const { exportWeb } = require('../apps/player-desktop/lib/exportWeb.cjs')
const { embeddedGame, GAME_DIRECTORY, GAME_PACKAGE, GAME_METADATA } = require('../apps/player-desktop/lib/embeddedGame.cjs')
const { packProject, loadPackage } = require('../apps/player-desktop/lib/vnpkg.cjs')

const run = promisify(execFile)
const root = path.resolve(__dirname, '..')

async function assertPlayerLicenses(directory) {
  for (const [fileName, source] of [
    ['LICENSE-PLAYER.txt', 'LICENSE-PLAYER'],
    ['LICENSE-VUE.txt', 'Visunovia.Player/LICENSE-VUE.txt'],
  ]) {
    assert.deepEqual(await fs.readFile(path.join(directory, fileName)), await fs.readFile(path.join(root, source)))
  }
}

async function sample(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-release-test-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const projectDir = path.join(temp, 'project')
  await run(process.execPath, [path.join(root, 'scripts/make-sample-project.cjs'), projectDir])
  return { temp, projectDir }
}

async function mockPlayerTemplate(temp) {
  const playerTemplateDir = path.join(temp, 'player')
  const bundle = path.join(playerTemplateDir, 'VisunoviaPlayer.app', 'Contents')
  const resources = process.platform === 'darwin' ? path.join(bundle, 'Resources') : path.join(playerTemplateDir, 'resources')
  const executable = process.platform === 'darwin' ? path.join(bundle, 'MacOS', 'VisunoviaPlayer')
    : path.join(playerTemplateDir, process.platform === 'win32' ? 'VisunoviaPlayer.exe' : 'visunovia-player')
  await Promise.all([fs.mkdir(resources, { recursive: true }), fs.mkdir(path.dirname(executable), { recursive: true })])
  await Promise.all([
    fs.writeFile(path.join(resources, 'app.asar'), 'template'),
    process.platform === 'win32' ? fs.copyFile(process.execPath, executable) : fs.writeFile(executable, 'template'),
  ])
  return { playerTemplateDir, resources }
}

test('默认桌面发行拒绝无效 ASAR，不会静默降级为旧版单包或留下输出', async (t) => {
  const { temp, projectDir } = await sample(t)
  const { playerTemplateDir } = await mockPlayerTemplate(temp)
  const outputDir = path.join(temp, 'game')
  await assert.rejects(exportGame({ projectDir, playerTemplateDir, outputDir }), { code: 'EPLAYER_TEMPLATE_ASAR' })
  await assert.rejects(fs.stat(outputDir), { code: 'ENOENT' })
})

test('旧版 ASAR 缺少静态绑定时拒绝导出并清理输出', async (t) => {
  const { temp, projectDir } = await sample(t)
  const { playerTemplateDir, resources } = await mockPlayerTemplate(temp)
  const oldApp = path.join(temp, 'old-app')
  await fs.mkdir(oldApp)
  await fs.writeFile(path.join(oldApp, 'main.cjs'), "'use strict'")
  await require('@electron/asar').createPackage(oldApp, path.join(resources, 'app.asar'))
  const outputDir = path.join(temp, 'game')
  await assert.rejects(exportGame({ projectDir, playerTemplateDir, outputDir }), { code: 'EPLAYER_TEMPLATE_BINDING' })
  await assert.rejects(fs.stat(outputDir), { code: 'ENOENT' })
})

test('显式兼容发行保留可定位的旧版单包，拒绝覆盖或把发行物写回工程', { skip: process.platform === 'darwin' }, async (t) => {
  const { temp, projectDir } = await sample(t)
  const { playerTemplateDir } = await mockPlayerTemplate(temp)
  const outputDir = path.join(temp, 'game')
  const options = { projectDir, playerTemplateDir, legacyV1: true }
  const result = await exportGame({ ...options, outputDir })
  assert.equal(result.sharded, false)
  assert.equal(path.basename(result.packagePath), GAME_PACKAGE)
  assert.equal(path.basename(result.executablePath, process.platform === 'win32' ? '.exe' : ''), result.title)
  const executable = await fs.stat(result.executablePath)
  assert.ok(executable.isFile())
  if (process.platform === 'win32') assert.equal((await fs.readFile(result.executablePath)).subarray(0, 2).toString(), 'MZ')
  const found = embeddedGame(path.join(result.outputDir, 'resources'))
  await assertPlayerLicenses(path.join(result.outputDir, 'resources'))
  assert.equal(found.packagePath, result.packagePath)
  assert.ok(found.packageId)
  await assert.rejects(exportGame({ ...options, outputDir }), { code: 'EEXIST' })
  await assert.rejects(exportGame({ ...options, outputDir: path.join(projectDir, 'output') }), { code: 'EEXPORTPATH' })
  await assert.rejects(exportGame({ projectDir, outputDir, playerTemplateDir: path.join(temp, 'missing') }), { code: 'EPLAYER_TEMPLATE_MISSING' })
  assert.equal((await fs.stat(result.executablePath)).size, executable.size)
})

test('网页发行保留 Player 界面数据，并要求模板包含独立脚本沙箱页', async (t) => {
  const { temp, projectDir } = await sample(t)
  const rendererDir = path.join(temp, 'renderer')
  const outputDir = path.join(temp, 'website')
  await fs.mkdir(rendererDir)
  await fs.writeFile(path.join(rendererDir, 'index.html'), '<html><head><title>Player</title></head><body></body></html>')
  const playerInterface = {
    version: 1,
    elements: { 'title-name': { fontSize: 44 } },
    css: '[data-vn-element="title-name"] { letter-spacing: 2px; }',
    script: 'visunoviaUI.setClass("wide");',
  }
  await fs.writeFile(path.join(projectDir, 'PlayerInterface.json'), JSON.stringify(playerInterface))
  await assert.rejects(exportWeb({ projectDir, rendererDir, outputDir }), { code: 'EWEB_TEMPLATE_INTERFACE_MISSING' })
  await assert.rejects(fs.stat(outputDir), { code: 'ENOENT' })

  const sandboxPage = 'player-interface-sandbox.html'
  const sandboxHtml = '<html><head><title>Player interface sandbox</title></head></html>'
  await fs.writeFile(path.join(rendererDir, sandboxPage), sandboxHtml)
  await fs.writeFile(path.join(rendererDir, 'LICENSE-VUE.txt'), 'Original template notice')
  await exportWeb({ projectDir, rendererDir, outputDir })
  await assertPlayerLicenses(outputDir)
  assert.equal(await fs.readFile(path.join(outputDir, 'LICENSE-VUE.template.txt'), 'utf8'), 'Original template notice')
  assert.equal(await fs.readFile(path.join(rendererDir, 'LICENSE-VUE.txt'), 'utf8'), 'Original template notice')
  const release = JSON.parse(await fs.readFile(path.join(outputDir, 'web-project', 'data.json'), 'utf8'))
  assert.deepEqual(release.playerInterface, playerInterface)
  assert.equal(await fs.readFile(path.join(outputDir, sandboxPage), 'utf8'), sandboxHtml)
  await assert.rejects(exportWeb({ projectDir, rendererDir, outputDir }), { code: 'EEXIST' })
})

test('发行旧版主题脚本时拒绝缺少兼容沙箱的播放器模板', async (t) => {
  const { temp, projectDir } = await sample(t)
  const { playerTemplateDir, resources } = await mockPlayerTemplate(temp)
  const rendererDir = path.join(resources, 'www_player_build')
  await fs.mkdir(rendererDir, { recursive: true })
  await Promise.all([
    fs.writeFile(path.join(projectDir, 'UI', 'Theme', 'dialogue.js'), 'visunoviaUI.setThemeClass("night")'),
    fs.writeFile(path.join(rendererDir, 'index.html'), '<html><head><title>Player</title></head></html>'),
    fs.writeFile(path.join(rendererDir, 'player-interface-sandbox.html'), '<html></html>'),
  ])

  const desktop = path.join(temp, 'desktop')
  const web = path.join(temp, 'website')
  await assert.rejects(exportGame({ projectDir, outputDir: desktop, playerTemplateDir, legacyV1: true }), { code: 'EPLAYER_TEMPLATE_THEME_SANDBOX_MISSING' })
  await assert.rejects(exportWeb({ projectDir, outputDir: web, rendererDir }), { code: 'EWEB_TEMPLATE_INTERFACE_MISSING' })
  await assert.rejects(fs.stat(desktop), { code: 'ENOENT' })
  await assert.rejects(fs.stat(web), { code: 'ENOENT' })
})

test('内置游戏只读取固定资源包，拒绝不规范的 ID 和无效发行信息', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-embedded-test-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const embedded = path.join(temp, GAME_DIRECTORY)
  await fs.mkdir(embedded)
  await fs.writeFile(path.join(embedded, GAME_PACKAGE), '')
  const metadata = path.join(embedded, GAME_METADATA)
  for (const value of [null, { packageId: '../../bad' }, { packageId: '/absolute' }]) {
    await fs.writeFile(metadata, JSON.stringify(value))
    assert.equal(embeddedGame(temp), null)
  }
  await fs.writeFile(metadata, JSON.stringify({ packageId: 'valid.id', packagePath: '../other.vnpkg' }))
  assert.deepEqual(embeddedGame(temp), { packagePath: path.join(embedded, GAME_PACKAGE), packageId: 'valid.id' })
})

test('无界面跑多条显式路线，保留跨场景状态并报告断言失败和节点覆盖', async (t) => {
  const { temp, projectDir } = await sample(t)
  const packagePath = path.join(temp, 'sample.vnpkg')
  const routesPath = path.join(temp, 'routes.json')
  await packProject({ projectDir, outputPath: packagePath })
  await fs.writeFile(routesPath, JSON.stringify({
    routes: [
      { id: 'library', choices: [1], expect: { terminal: 'endGame', scenes: ['start', 'second'], visited: ['start:d_lib', 'second:d_final'], variables: { trust: 1 } } },
      { id: 'store', choices: [2], expect: { visited: ['start:d_food'], variables: { trust: 1 } } },
      { id: 'bad-assertion', choices: [2], expect: { visited: ['start:d_lib'], variables: { trust: 2 } } },
      { id: 'bad-choice', choices: [3] },
    ],
  }))
  const worker = path.join(root, 'apps/player-desktop/lib/headlessWorker.cjs')
  const { stdout } = await run(process.execPath, [worker, packagePath, '--routes', routesPath])
  const report = JSON.parse(stdout.trim().replace(/^__VNPKG_WALKTHROUGH__/, ''))
  assert.equal(report.completed, true)
  assert.deepEqual(report.routes.map(({ ok }) => ok), [true, true, false, false])
  assert.deepEqual(report.routes[0].sceneOrder, ['start', 'second'])
  assert.match(report.routes[2].errors.join(' '), /start:d_lib.*variables.trust/)
  assert.match(report.routes[3].errors.join(' '), /选项 3 不可用/)
  assert.ok(report.coverage.start.includes('d_lib'))
  assert.ok(report.coverage.start.includes('d_food'))
})

test('媒体 Range 并发复用已验证资源，并在关闭包时清除缓存', async (t) => {
  const { temp, projectDir } = await sample(t)
  const media = 'Assets/sample.mp4'
  const bytes = Buffer.from('a mock video stream for range testing')
  await fs.writeFile(path.join(projectDir, media), bytes)
  const packagePath = path.join(temp, 'media.vnpkg')
  await packProject({ projectDir, outputPath: packagePath })
  const reader = await loadPackage({ packagePath })
  let decryptions = 0
  const decrypt = reader._decryptMediaToFile.bind(reader)
  reader._decryptMediaToFile = (...args) => {
    decryptions += 1
    return decrypt(...args)
  }
  const slice = async (start, end) => {
    const { stream, length } = await reader.openMediaRange(media, start, end)
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    const result = Buffer.concat(chunks)
    assert.equal(result.length, length)
    return result
  }
  try {
    const [head, tail] = await Promise.all([slice(0, 9), slice(17, bytes.length - 1)])
    assert.deepEqual(head, bytes.subarray(0, 10))
    assert.deepEqual(tail, bytes.subarray(17))
    assert.equal(decryptions, 1)
  } finally {
    await reader.close()
  }
  const cacheDirectory = await reader._mediaCache.directory
  await assert.rejects(fs.access(cacheDirectory), { code: 'ENOENT' })
})

test('移动端导出携带游戏资源，生成对应平台的可同步 Capacitor 项目', async (t) => {
  const { temp, projectDir } = await sample(t)
  const rendererDir = path.join(temp, 'renderer')
  await fs.mkdir(rendererDir)
  await fs.writeFile(path.join(rendererDir, 'index.html'), '<html><head><title>Template</title></head><body></body></html>')
  const outputDir = path.join(temp, 'mobile')
  const result = await exportMobile({ projectDir, outputDir, rendererDir, target: 'android', appId: 'com.example.story' })
  await assertPlayerLicenses(path.join(outputDir, 'www'))
  const read = async (name) => JSON.parse(await fs.readFile(path.join(outputDir, name), 'utf8'))
  const config = await read('capacitor.config.json')
  const pkg = await read('package.json')
  assert.deepEqual(config, { appId: result.appId, appName: result.title, webDir: 'www' })
  assert.equal(pkg.scripts['init:android'], 'cap add android')
  assert.equal(pkg.scripts['sync:ios'], undefined)
  assert.equal(pkg.dependencies['@capacitor/android'], pkg.dependencies['@capacitor/core'])
  const data = await read('www/web-project/data.json')
  assert.equal(data.manifest.title, result.title)
  assert.ok(data.scenes.start)
  assert.equal((await fs.stat(path.join(outputDir, 'www/web-project/content/Assets/Backgrounds/classroom.png'))).isFile(), true)
  await assert.rejects(exportMobile({ projectDir, outputDir, rendererDir }), { code: 'EEXIST' })
  await assert.rejects(exportMobile({ projectDir, outputDir: path.join(temp, 'other'), rendererDir, appId: '../bad' }), /应用标识/)
})
