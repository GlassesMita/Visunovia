import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { exportStandaloneForGuiTest } from './helpers/player-release'

const run = promisify(execFile)

async function clickPromptButton(prompt: Page, name: string) {
  // Electron may dispose the prompt before the renderer acknowledges mouse-up.
  // The caller still has to observe the next window or application exit.
  try {
    await prompt.getByRole('button', { name }).click()
  } catch (error) {
    if (!prompt.isClosed() || !String(error).includes('has been closed')) throw error
  }
}

test.skip(({ browserName }) => browserName !== 'chromium' || !process.env.VISUNOVIA_PACKED_PLAYER, '需要当前平台的已打包 Player 模板')

async function releaseDigests(executablePath: string) {
  const resources = path.resolve(path.dirname(executablePath), process.platform === 'darwin' ? '../Resources' : 'resources')
  const game = path.join(resources, 'visunovia-game')
  const entries = await fs.readdir(game, { recursive: true, withFileTypes: true })
  const files = [path.join(resources, 'app.asar'), ...entries.filter(file => file.isFile()).map(file => path.join(file.parentPath, file.name))]
  return Promise.all(files.sort().map(async file => [
    path.relative(resources, file), createHash('sha256').update(await fs.readFile(file)).digest('hex'),
  ]))
}

test('独立发行可重试口令，Windows 本机记住解锁，新用户取消后发行文件不变', async () => {
  test.setTimeout(120_000)
  // 与导出器的目标路径一致，消除 Windows 短路径和 macOS /var 别名。
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-standalone-e2e-')))
  try {
    const projectDir = path.join(tmp, 'project')
    await run(process.execPath, [path.resolve('scripts/make-sample-project.cjs'), projectDir])
    const outputDir = path.join(tmp, 'game')
    const executablePath = await exportStandaloneForGuiTest(projectDir, outputDir, 'release-test-password')
    const original = await releaseDigests(executablePath)
    const env = { ...process.env }
    delete env.VISUNOVIA_GAME_PASSPHRASE
    const launch = (profile: string) => electron.launch({
      executablePath, args: [`--user-data-dir=${path.join(tmp, profile)}`], env,
    })
    const app = await launch('user-data')
    try {
      const prompt = await app.firstWindow()
      await prompt.locator('#password').fill('incorrect-password')
      const [retry] = await Promise.all([
        app.waitForEvent('window'),
        clickPromptButton(prompt, '打开游戏'),
      ])
      await expect(retry.locator('label')).toContainText('请检查口令')
      await retry.locator('#password').fill('release-test-password')
      const [player] = await Promise.all([
        app.waitForEvent('window'),
        clickPromptButton(retry, '打开游戏'),
      ])
      await expect(player.getByTestId('game-title')).toHaveText('放学后的方程式')
    } finally {
      await app.close()
    }

    // Windows 使用 DPAPI。其他平台的 CI 可能没有可用的系统凭据存储。
    if (process.platform === 'win32') {
      const reopened = await launch('user-data')
      try {
        const first = await reopened.firstWindow()
        await expect(first.getByTestId('game-title')).toHaveText('放学后的方程式')
      } finally {
        await reopened.close()
      }
    }

    const fresh = await launch('other-user-data')
    let closed = false
    fresh.once('close', () => { closed = true })
    try {
      const prompt = await fresh.firstWindow()
      await expect(prompt.locator('#password')).toBeVisible()
      await Promise.all([
        fresh.waitForEvent('close', { timeout: 15_000 }),
        clickPromptButton(prompt, '取消'),
      ])
    } finally {
      if (!closed) await fresh.close()
    }
    expect(await releaseDigests(executablePath)).toEqual(original)
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
