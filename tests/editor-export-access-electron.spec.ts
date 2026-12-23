import { expect, test, _electron as electron } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('桌面导出默认免认证，可取消或确认离线解锁', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const packedPlayer = process.env.VISUNOVIA_PACKED_PLAYER
  test.skip(!packedPlayer, '需要当前平台的已打包 Player 模板')
  const template = path.resolve(path.dirname(packedPlayer!), process.platform === 'darwin' ? '../..' : '.')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-editor-export-'))
  const project = path.join(root, 'Project')
  const output = path.join(root, 'Release')
  const userData = path.join(root, 'user-data')
  await fs.mkdir(path.join(project, 'Scripts', 'Main'), { recursive: true })
  await fs.mkdir(path.join(project, 'Assets', 'Characters'), { recursive: true })
  await fs.writeFile(path.join(project, 'Project.tlor'), '<project><metadata><title>Offline Test</title></metadata><entryScene>start</entryScene></project>')
  await fs.writeFile(path.join(project, 'Scripts', 'Main', 'start.lor'), '{"id":"start","nodes":[],"connections":[]}')

  const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
  const app = await electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]), `--user-data-dir=${userData}`],
    env: { ...process.env, VISUNOVIA_BACKEND_PORT: String(32980 + testInfo.parallelIndex), VISUNOVIA_PLAYER_TEMPLATE: template },
  })
  try {
    // 只替换系统路径选择器和文件管理器，保留真实的项目导出 IPC、模态框和打包流程。
    await app.evaluate(({ dialog, shell }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      shell.showItemInFolder = () => {}
    }, output)
    const welcome = await app.firstWindow()
    await expect(welcome.locator('.wm-overlay')).toBeVisible()
    const editorReady = app.waitForEvent('window')
    await welcome.evaluate((folder) => window.visunoviaDesktop!.openProjectFromWelcome(folder), project)
    const editor = await editorReady
    await expect(editor.locator('.app-layout')).toBeVisible()
    await expect.poll(() => editor.evaluate(async () => {
      const response = await window.visunoviaDesktop!.request<{ data: { projectPath: string } | null }>({
        method: 'GET', url: '/project/currentProject',
      })
      return response.data.data?.projectPath
    })).toBe(project)

    const startExport = async () => {
      const opened = app.waitForEvent('window', { timeout: 15_000 })
      const result = editor.evaluate(() => window.visunoviaDesktop!.exportGame!('desktop'))
      const modal = await opened
      await expect(modal.locator('#offline-unlock')).not.toBeChecked()
      await expect(modal.locator('#password')).toBeDisabled()
      await expect(modal.locator('#confirm-password')).toBeDisabled()
      return { modal, result }
    }
    const canceled = await startExport()
    await canceled.modal.locator('#offline-unlock').check()
    await canceled.modal.locator('#password').fill('first')
    const confirm = canceled.modal.locator('#confirm-password')
    await confirm.fill('different')
    await canceled.modal.getByRole('button', { name: '导出游戏' }).click()
    await expect(confirm).toHaveJSProperty('validationMessage', '两次输入的认证字符串不一致，请重新输入。')
    await canceled.modal.locator('#cancel').click()
    expect(await canceled.result).toBeNull()
    await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })

    const locked = await startExport()
    const passphrase = ' offline test phrase '
    await locked.modal.locator('#offline-unlock').check()
    await locked.modal.locator('#password').fill(passphrase)
    await locked.modal.locator('#confirm-password').fill(passphrase)
    await locked.modal.getByRole('button', { name: '导出游戏' }).click()
    expect(await locked.result).toEqual({ outputDir: output })
    const resources = process.platform === 'darwin'
      ? path.join(output, (await fs.readdir(output)).find(name => name.endsWith('.app'))!, 'Contents', 'Resources')
      : path.join(output, 'resources')
    const entry = path.join('apps', 'player-desktop', 'lib', 'release.json')
    const config = require('@electron/asar').extractFile(path.join(resources, 'app.asar'), entry).toString('utf8')
    expect(JSON.parse(config).offlineUnlock).toMatchObject({ version: 1, data: expect.any(String) })
    expect(config).not.toContain(passphrase.trim())
  } finally {
    await app.close()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
