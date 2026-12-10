import { test, expect, _electron as electron } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// 回归：菜单项必须真的执行。
//
// 之前 File → Open / Save As 调用 window.prompt（Electron 直接抛错），
// Preferences / About / Stage 依赖 window.open('visunovia://...')，而
// 自定义协议的 URL.origin 是 "null"，被误判为外链后静默 deny。
test('menu bar actions execute and Editor/ extensions contribute commands', async () => {
  const testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-menu-'))
  const userData = path.join(testRoot, 'user-data')
  const projectRoot = path.join(testRoot, 'Menu Project')
  await fs.mkdir(userData, { recursive: true })
  await fs.mkdir(path.join(projectRoot, 'Scripts', 'Main'), { recursive: true })
  await fs.mkdir(path.join(projectRoot, 'Assets', 'Characters'), { recursive: true })
  await fs.mkdir(path.join(projectRoot, 'Editor'), { recursive: true })
  const themeDirectory = path.join(projectRoot, 'UI', 'Theme')
  await fs.mkdir(themeDirectory, { recursive: true })
  await fs.writeFile(path.join(projectRoot, 'Project.tlor'), '<?xml version="1.0"?><project><metadata><title>Menu Project</title></metadata><scenes><scene id="start" /></scenes></project>', 'utf8')
  await fs.writeFile(path.join(projectRoot, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes: [], connections: [] }), 'utf8')
  await fs.writeFile(path.join(themeDirectory, 'dialogue.js'), `
if (typeof document === 'undefined' && visunovia.game.screen === 'stage') {
  visunovia.setThemeClass('legacy-preview')
}
`)
  await fs.writeFile(
    path.join(projectRoot, 'Editor', 'hello.js'),
    "api.registerCommand('local.hello.run', function () { return 'extension-ok' })\n",
    'utf8',
  )

  const packedEditor = process.env.VISUNOVIA_PACKED_EDITOR
  const app = await electron.launch(packedEditor
    ? { executablePath: packedEditor, args: [`--user-data-dir=${userData}`], env: { ...process.env, VISUNOVIA_BACKEND_PORT: '32526' } }
    : { args: [path.resolve('apps/editor-desktop/main.cjs'), `--user-data-dir=${userData}`], env: { ...process.env, VISUNOVIA_BACKEND_PORT: '32526' } })

  try {
    const welcomeWindow = await app.firstWindow()
    await expect(welcomeWindow.locator('.wm-overlay')).toBeVisible()
    const editorWindowPromise = app.waitForEvent('window', { timeout: 15000 })
    await welcomeWindow.evaluate((projectPath) => window.visunoviaDesktop.openProjectFromWelcome(projectPath), projectRoot)
    const window = await editorWindowPromise
    await expect(window.locator('.app-layout')).toBeVisible({ timeout: 20000 })
    await window.waitForTimeout(2000)

    const openMenu = async (label: string) => {
      await window.locator('.menu-item', { hasText: label }).first().click()
    }

    await openMenu('文件')
    await window.locator('.menu-dropdown-item', { hasText: '打开' }).first().click()
    await expect(window.locator('.scene-manager')).toBeVisible()
    await window.locator('.scene-manager .icon-button').first().click()

    await openMenu('文件')
    await window.locator('.menu-dropdown-item', { hasText: '另存为' }).first().click()
    await expect(window.locator('.save-as-dialog')).toBeVisible()
    await window.locator('#save-as-name').fill('scene_copy')
    await window.locator('.save-as-dialog button[type=submit]').click()
    await expect(window.locator('.save-as-dialog')).toHaveCount(0, { timeout: 10000 })
    const savedScene = await fs.readFile(path.join(projectRoot, 'Scripts', 'Main', 'scene_copy.lor'), 'utf8')
    expect(JSON.parse(savedScene).id).toBe('scene_copy')

    await openMenu('文件')
    await window.locator('.menu-dropdown-item', { hasText: '插件管理器' }).first().click()
    await expect(window.locator('.editor-extensions')).toBeVisible()
    const extensionItem = window.locator('.extension-item', { hasText: 'hello' }).first()
    await expect(extensionItem).toHaveCount(1)
    await extensionItem.locator('button.primary').click()
    await expect(extensionItem).toHaveClass(/active/)
    await window.locator('.plugin-header .icon-button').click()

    await openMenu('扩展')
    await window.locator('.menu-dropdown-item', { hasText: 'Hello' }).first().click()
    await expect(window.locator('.menu-action-notice')).toContainText('extension-ok')

    const expectPopup = async (menu: string, item: string, selector: string) => {
      const popupPromise = app.waitForEvent('window', { timeout: 10000 })
      await openMenu(menu)
      await window.locator('.menu-dropdown-item', { hasText: item }).first().click()
      const popup = await popupPromise
      await popup.waitForLoadState('domcontentloaded').catch(() => {})
      await expect(popup.locator(selector)).toBeVisible({ timeout: 10000 })
      await popup.close()
    }

    await expectPopup('视图', '偏好设置', '.preferences-root')
    await expectPopup('帮助', '关于', '.about-root')
    await expectPopup('视图', '舞台主题编辑器', '.stage-canvas.legacy-preview')
  } finally {
    await app.close()
    await fs.rm(testRoot, { recursive: true, force: true })
  }
})
