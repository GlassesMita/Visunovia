#!/usr/bin/env node
// 对「构建后的 Player」做端到端验证（不依赖 GUI 自动化）：
//   1. 用样例项目生成加密包
//   2. VisunoviaPlayer.exe --selftest <pkg>      容器/场景静态校验
//   3. VisunoviaPlayer.exe --headless-run <pkg>  解释器完整过图
// 退出码非 0 即失败。GUI 全流程由 tests/player-electron.spec.ts 覆盖。
'use strict'

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { exportGame, resolvePlayerTemplate } = require('../apps/player-desktop/lib/exportGame.cjs')

const repoRoot = path.resolve(__dirname, '..')

function runPlayer(executable, args) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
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
      const standalone = await exportGame({ projectDir, outputDir: path.join(workRoot, 'standalone'), playerTemplateDir: template.directory })
      checks.push({ name: 'embedded-selftest', exe: standalone.executablePath, args: ['--selftest'] })
    }

    for (const { name, exe, args } of checks) {
      const { status, report, stderr } = runPlayer(exe, args)
      const ok = status === 0 && report?.ok === true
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
