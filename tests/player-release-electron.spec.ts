import { test, expect, _electron as electron } from '@playwright/test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const run = promisify(execFile)
const { exportGame } = require('../apps/player-desktop/lib/exportGame.cjs')

test.skip(({ browserName }) => browserName !== 'chromium' || !process.env.VISUNOVIA_PACKED_PLAYER, '需要当前平台的已打包 Player 模板')

test('独立发行直接打开内置作品，可重试游戏包口令', async () => {
  test.setTimeout(90_000)
  // 与导出器的目标路径一致，消除 Windows 短路径和 macOS /var 别名。
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-standalone-e2e-')))
  try {
    const projectDir = path.join(tmp, 'project')
    await run(process.execPath, [path.resolve('scripts/make-sample-project.cjs'), projectDir])
    const outputDir = path.join(tmp, 'game')
    const playerExecutable = process.env.VISUNOVIA_PACKED_PLAYER!
    const executableDirectory = path.dirname(playerExecutable)
    const playerTemplateDir = process.platform === 'darwin' ? path.resolve(executableDirectory, '../..') : executableDirectory
    // Playwright 的 Electron 控制通道依赖 Node inspector。只在此测试进程构建的
    // 临时 GUI 样例中保留它，正式导出和 verify-packed-player 不加载本测试文件。
    const fuses = require('@electron/fuses')
    const original = fuses.flipFuses
    const inspect = fuses.FuseV1Options.EnableNodeCliInspectArguments
    let executablePath: string
    try {
      fuses.flipFuses = (file: string, config: Record<string, unknown>) => {
        expect(config[inspect]).toBe(false)
        expect(path.relative(outputDir, file).startsWith('..')).toBe(false)
        return original(file, { ...config, [inspect]: true })
      }
      const result = await exportGame({ projectDir, outputDir, playerTemplateDir, passphrase: 'release-test-password' })
      executablePath = result.executablePath
    } finally {
      fuses.flipFuses = original
    }
    const app = await electron.launch({ executablePath, args: [`--user-data-dir=${path.join(tmp, 'user-data')}`] })
    try {
      const prompt = await app.firstWindow()
      await prompt.locator('#password').fill('incorrect-password')
      const [retry] = await Promise.all([
        app.waitForEvent('window'),
        prompt.getByRole('button', { name: '打开游戏' }).click(),
      ])
      await expect(retry.locator('label')).toContainText('请检查口令')
      await retry.locator('#password').fill('release-test-password')
      const [player] = await Promise.all([
        app.waitForEvent('window'),
        retry.getByRole('button', { name: '打开游戏' }).click(),
      ])
      await expect(player.getByTestId('game-title')).toHaveText('放学后的方程式')
    } finally {
      await app.close()
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})
