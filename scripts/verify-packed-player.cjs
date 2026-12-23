#!/usr/bin/env node
// 对「构建后的 Player」做端到端验证（不依赖 GUI 自动化）：
//   1. 用样例项目生成加密包
//   2. VisunoviaPlayer.exe --selftest <pkg>      容器/场景静态校验
//   3. VisunoviaPlayer.exe --headless-run <pkg>  解释器完整过图
//   4. 用本机模板导出独立发行版，检查分片布局并重复静态校验和双路线过图
// 退出码非 0 即失败。GUI 全流程由 tests/player-electron.spec.ts 覆盖。
'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { exportGame, resolvePlayerTemplate } = require('../apps/player-desktop/lib/exportGame.cjs')
const { embeddedGame } = require('../apps/player-desktop/lib/embeddedGame.cjs')

const repoRoot = path.resolve(__dirname, '..')

function verifyPlayerLicenses(directory) {
  const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  assert.equal(read(path.join(directory, 'LICENSE-PLAYER.txt')), read(path.join(repoRoot, 'LICENSE-PLAYER')))
  assert.equal(read(path.join(directory, 'LICENSE-VUE.txt')), read(path.join(repoRoot, 'Visunovia.Player/node_modules/vue/LICENSE')))
}

function verifyStaticRuntime(resources, locked) {
  const asar = require('@electron/asar')
  const archive = path.join(resources, 'app.asar')
  const files = asar.listPackage(archive).map((name) => name.replace(/\\/g, '/').replace(/^\//, ''))
  const read = (name) => asar.extractFile(archive, path.normalize(name)).toString('utf8')
  const root = 'apps/player-desktop'
  assert.equal(JSON.parse(read('package.json')).main, root + '/main.cjs')
  for (const name of [root + '/main.cjs', root + '/lib/releaseBinding.cjs', 'Visunovia.Core/src/index.mjs']) {
    assert.ok(files.includes(name), name)
  }
  const config = JSON.parse(read(root + '/lib/release.json'))
  const fields = ['exportNames', 'proofMask', 'proofTarget', 'wasmName']
  if (locked) {
    fields.push('offlineUnlock')
    assert.equal(config.offlineUnlock.version, 1)
    assert.deepEqual(Object.keys(config.offlineUnlock).sort(), ['data', 'version'])
  }
  assert.deepEqual(Object.keys(config).sort(), fields.sort())
  assert.ok(files.includes(root + '/lib/' + config.wasmName))
  const modules = files.filter((name) => /\.(?:cjs|mjs|js)$/.test(name))
  for (const name of files) {
    assert.doesNotMatch(name, /\.bin$|\/(?:keys|projectKeys|wasmVaultBuilder|jitMethodVault|jsRuntime|wasmRuntime)\.cjs$/, name)
  }
  // 扫描器自身包含 'eval(' 和 'Function(' 两个匹配字符串。
  for (const name of modules) {
    assert.doesNotMatch(read(name), /(?<!['"])\b(?:eval|Function|registerHooks|compileFunction|_compile)\s*\(|\beval\s*:\s*true\b/, name)
  }
  const game = path.join(resources, 'visunovia-game')
  assert.ok(fs.existsSync(path.join(game, 'ui.pak')))
  for (const name of ['methods.pak', 'core.pak']) assert.ok(!fs.existsSync(path.join(game, name)), name)
  console.log('[Verify] ASAR 静态模块检查通过，模块数 ' + modules.length)
}

async function verifyStandaloneLayout(standalone, locked = false) {
  assert.equal(standalone.signed, true, '独立发行版必须签名')
  assert.equal(standalone.fusesApplied, true, '未应用发行安全设置')
  if (process.platform === 'win32') assert.equal(standalone.asarIntegrityUpdated, true)
  assert.equal(standalone.sharded, true, '独立发行版必须使用分包')
  assert.equal(standalone.shardVersion, 4, '独立发行版必须使用 v4 分包')
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses')
  const wire = await getCurrentFuseWire(standalone.executablePath)
  // @electron/fuses 1.x 读取的是 ASCII 字节。独立发行验证始终使用正式设置。
  for (const option of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments']) {
    assert.equal(wire[FuseV1Options[option]], '0'.charCodeAt(0), option)
  }
  assert.equal(wire[FuseV1Options.OnlyLoadAppFromAsar], '1'.charCodeAt(0))
  if (process.platform === 'win32') assert.equal(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], '1'.charCodeAt(0))
  // 从实际导出路径定位 Resources，兼容已重命名的 macOS .app。
  const resources = path.dirname(path.dirname(standalone.packagePath))
  verifyPlayerLicenses(resources)
  verifyStaticRuntime(resources, locked)
  const found = embeddedGame(resources)
  assert.equal(found?.sharded, true, 'Player 未识别到内置分包')
  assert.equal(found.packagePath, standalone.packagePath)
  const entries = fs.readdirSync(standalone.outputDir, { recursive: true, withFileTypes: true })
  for (const entry of entries) {
    assert.doesNotMatch(entry.name, /\.vnpkg$|^\.(?:staging|vnpkg)-/i, `发行目录残留单包或暂存文件 ${entry.name}`)
  }
  console.log('[Verify] 独立发行版分包布局通过')
}

function runPlayer(executable, args, passphrase) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.VISUNOVIA_GAME_PASSPHRASE
  if (passphrase) env.VISUNOVIA_GAME_PASSPHRASE = passphrase
  // Linux CI（Ubuntu 24.04）默认禁止非特权 user namespace，Electron 的 setuid
  // sandbox 在无显示/无 setuid 的 runner 上会直接启动失败；验证脚本只做无头检查，
  // 关闭 Chromium sandbox 并禁用 GPU 即可，不影响播放器本体。
  const finalArgs = process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu', ...args] : args
  const result = spawnSync(executable, finalArgs, { encoding: 'utf8', timeout: 120000, windowsHide: true, env })
  let report = null
  try {
    report = JSON.parse(result.stdout || '{}')
  } catch {
    report = null
  }
  return { status: result.status, report, stderr: result.stderr }
}

async function main() {
  const explicitExecutable = process.env.VISUNOVIA_PACKED_PLAYER
  const template = explicitExecutable ? null : resolvePlayerTemplate()
  const executable = explicitExecutable || template.executable
  console.log(`[Verify] Player: ${executable}`)

  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-verify-'))
  const projectDir = path.join(workRoot, 'sample-project')
  const packagePath = path.join(workRoot, 'sample.vnpkg')
  const routesPath = path.join(workRoot, 'routes.json')
  let failures = 0

  try {
    for (const [label, script, args] of [
      ['样例项目', 'make-sample-project.cjs', [projectDir]],
      ['加密打包', 'pack-project.cjs', [projectDir, '-o', packagePath]],
    ]) {
      const step = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', script), ...args], { cwd: repoRoot, encoding: 'utf8' })
      if (step.status !== 0) {
        console.error(`[Verify] ${label}失败: ${step.stderr}`)
        process.exit(1)
      }
      console.log(`[Verify] ${label}完成`)
    }

    fs.writeFileSync(routesPath, JSON.stringify({ routes: [
      { id: 'library', choices: [1], expect: { scenes: ['start', 'second'], terminal: 'endGame', visited: ['start:d_lib'], variables: { trust: 1 } } },
      { id: 'store', choices: [2], expect: { scenes: ['start', 'second'], terminal: 'endGame', visited: ['start:d_food'], variables: { trust: 1 } } },
    ] }))

    const checks = [
      { name: 'selftest', exe: executable, args: ['--selftest', packagePath] },
      { name: 'headless-run', exe: executable, args: ['--headless-run', packagePath, '--routes', routesPath] },
    ]
    if (template) {
      verifyPlayerLicenses(template.resources)
      verifyPlayerLicenses(path.join(template.resources, 'www_player_build'))
      const standalone = await exportGame({ projectDir, outputDir: path.join(workRoot, 'standalone'), playerTemplateDir: template.directory })
      await verifyStandaloneLayout(standalone)
      checks.push({ name: 'embedded-selftest', exe: standalone.executablePath, args: ['--selftest'] })
      checks.push({ name: 'embedded-headless-run', exe: standalone.executablePath, args: [
        '--js-flags=--disallow-code-generation-from-strings', '--headless-run', '--routes', routesPath,
      ] })
      const passphrase = require('node:crypto').randomBytes(24).toString('base64url')
      const locked = await exportGame({ projectDir, outputDir: path.join(workRoot, 'locked'), playerTemplateDir: template.directory, passphrase })
      await verifyStandaloneLayout(locked, true)
      const missing = runPlayer(locked.executablePath, ['--selftest'])
      const wrong = runPlayer(locked.executablePath, ['--selftest'], 'incorrect-test-input')
      assert.notEqual(missing.status, 0)
      assert.match(missing.report?.error || '', /^EPASSPHRASE /)
      assert.notEqual(wrong.status, 0)
      assert.match(wrong.report?.error || '', /^EWRONGKEY /)
      console.log('[Verify] 认证版拒绝缺失和错误的认证字符串')
      checks.push({ name: 'locked-headless-run', exe: locked.executablePath, args: ['--headless-run', '--routes', routesPath], passphrase })
    }

    for (const { name, exe, args, passphrase } of checks) {
      const { status, report, stderr } = runPlayer(exe, args, passphrase)
      const ok = status === 0 && report?.ok === true
      if (ok && args.includes('--headless-run')) {
        assert.deepEqual(report.routes?.map((route) => route.id), ['library', 'store'], `${name} 未运行两条指定路线`)
      }
      console.log(`[Verify] ${name}: ${ok ? '通过' : '失败'} (exit=${status})${stderr ? `\n  stderr: ${stderr.slice(0, 400)}` : ''}`)
      if (!ok) {
        failures += 1
        // GitHub Actions annotation：CI 里即使拿不到完整日志，也能看到失败项与原因。
        const reason = report?.error || report?.walkthroughError || (stderr || '').split('\n').find(line => line.trim()) || `exit=${status}`
        console.log(`::error title=Packed player ${name} failed::${String(reason).slice(0, 500)}`)
        console.log(JSON.stringify(report ?? { stdout: '(no json)' }, null, 2).slice(0, 2000))
      }
    }
  } finally {
    // Windows 上 Electron/导出的独立播放器可能还没完全释放临时目录句柄，
    // fs.rm 偶发 EPERM。清理失败不应改变验证结论，只重试并降级为警告。
    try {
      fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch (error) {
      console.warn(`[Verify] 清理临时目录失败（不影响验证结果）：${error.message}`)
    }
  }

  if (failures > 0) {
    console.error(`[Verify] ${failures} 项验证失败`)
    process.exit(1)
  }
  console.log('[Verify] 构建后的 Player 全部验证通过')
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[Verify] ${message}`)
  console.log(`::error title=Packed player verification crashed::${message.slice(0, 500)}`)
  process.exitCode = 1
})
