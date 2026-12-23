import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

async function startEditor(profile: string, project: string, port: number) {
  const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
  const args = executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]
  const env = { ...process.env, VISUNOVIA_BACKEND_PORT: String(port) }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ executablePath, args: [...args, '--user-data-dir=' + profile], env })
  try {
    const welcome = await app.firstWindow()
    await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 20_000 })
    const opened = app.waitForEvent('window')
    await welcome.evaluate(dir => window.visunoviaDesktop!.openProjectFromWelcome(dir), project)
    const editor = await opened
    await expect(editor.locator('.hierarchy-panel .node-item.DialogueNode')).toBeVisible({ timeout: 20_000 })
    return { app, editor }
  } catch (error) {
    await app.close()
    throw error
  }
}

async function preferences(app: ElectronApplication, editor: Page) {
  const opened = app.waitForEvent('window')
  await editor.locator('[data-menu-key="view"]').click()
  await editor.locator('[data-item-key="preferences"]').click()
  const prefs = await opened
  await prefs.locator('.sidebar-item').nth(1).click()
  return prefs
}

async function savePreferences(prefs: Page) {
  const closed = prefs.waitForEvent('close', { timeout: 10_000 })
  await Promise.all([closed, prefs.locator('.btn-save').click()])
}

async function dragStart(editor: Page) {
  const title = editor.locator('#start0 .visunovia-node-title')
  await expect(title).toHaveCount(1)
  await title.hover()
  const bounds = (await title.boundingBox())!
  await editor.mouse.down()
  await editor.mouse.move(bounds.x + bounds.width / 2 + 85, bounds.y + bounds.height / 2 + 47, { steps: 8 })
  await editor.mouse.up()
}

test('桌面偏好持久化、画布和预览、表情保存与自动保存关闭保护', async ({}, testInfo) => {
  test.setTimeout(145_000)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-editor-preferences-'))
  const profile = path.join(root, 'profile')
  const settingsFile = path.join(profile, 'editor-settings.json')
  const project = path.join(root, 'project')
  const scripts = path.join(project, 'Scripts', 'Main')
  const sceneFile = path.join(scripts, 'start.lor')
  const manifest = path.join(project, 'Assets', 'Emoji', 'Manifest.resona')
  const port = 33840 + testInfo.parallelIndex
  let active: ElectronApplication | undefined
  try {
    await fs.mkdir(profile)
    await fs.mkdir(scripts, { recursive: true })
    await fs.mkdir(path.dirname(manifest), { recursive: true })
    await fs.writeFile(settingsFile, JSON.stringify({ Language: 'zh-CN', AutoSaveInterval: 10 }))
    await fs.writeFile(path.join(project, 'Project.tlor'), '<project><metadata><title>Preferences</title></metadata><entryScene>start</entryScene></project>')
    const nodes = ['StartNode', 'DialogueNode', 'EndNode'].map((type, index) => ({
      id: 'start' + index, type, position: { x: 65 + index * 315, y: 67 },
      data: [{}, { text: 'Before', speakerSlot: '1' }, { eventType: 'end_game' }][index],
    }))
    const connections = nodes.slice(1).map((node, index) => ({
      id: 'edge' + index, from: { nodeId: nodes[index].id, port: 'execOut' }, to: { nodeId: node.id, port: 'execIn' },
    }))
    await fs.writeFile(sceneFile, JSON.stringify({ id: 'start', nodes, connections }))
    const original = await fs.readFile(sceneFile, 'utf8')
    const first = await startEditor(profile, project, port)
    active = first.app
    await test.step('从界面关闭自动保存并设置画布、预览与网络，主窗口立即应用', async () => {
      const prefs = await preferences(first.app, first.editor)
      const panel = prefs.locator('.category-panel').nth(1)
      const toggles = panel.locator('input[type=checkbox]')
      await expect(toggles.nth(0)).toBeChecked()
      await toggles.nth(0).evaluate(el => (el as HTMLInputElement).click())
      await toggles.nth(1).evaluate(el => (el as HTMLInputElement).click())
      await panel.locator('input[min="10"][max="50"]').fill('50')
      await panel.locator('input[min="100"]').fill('350')
      await panel.locator('select').selectOption('1.5')
      await prefs.locator('.sidebar-item').nth(2).click()
      await prefs.locator('.category-panel').nth(2).locator('input[type=checkbox]').evaluate(el => (el as HTMLInputElement).click())
      await prefs.locator('.sidebar-item').nth(3).click()
      const network = prefs.locator('.category-panel').nth(3)
      await expect(network.locator('input[type=text]')).toBeDisabled()
      await network.locator('input[type=number]').fill('45000')
      await savePreferences(prefs)
      expect(JSON.parse(await fs.readFile(settingsFile, 'utf8'))).toMatchObject({
        autoSave: false, AutoSaveInterval: 0, showGrid: false, snapToGrid: true,
        gridSize: 50, defaultNodeSize: 350, defaultZoom: '1.5', fullscreenPreview: true, requestTimeout: 45000,
      })
      await expect(first.editor.locator('.baklava-editor .background')).toHaveCSS('background-image', 'none')
      await expect.poll(() => first.editor.evaluate(() => (window as any).__baklavaViewModel.displayedGraph.scaling)).toBe(1.5)
    })
    await active.close()
    active = undefined

    const { app, editor } = await startEditor(profile, project, port)
    active = app
    const errors: string[] = []
    editor.on('pageerror', error => errors.push(error.message))
    const positions = () => editor.evaluate(() => (window as any).__baklavaViewModel.displayedGraph.nodes
      .map((node: any) => [node.position.x, node.position.y]) as number[][])
    await test.step('同一配置重启，按设置缩放、对齐、拖动和切换网格', async () => {
      await expect.poll(() => editor.evaluate(() => {
        const view = (window as any).__baklavaViewModel
        const { gridSize, gridDivision } = view.settings.background
        return [view.displayedGraph.scaling, view.settings.nodes.defaultWidth, gridSize / gridDivision]
      })).toEqual([1.5, 350, 50])
      await expect(editor.locator('.baklava-editor .background')).toHaveCSS('background-image', 'none')
      await editor.locator('.toolbar-view .toolbar-button').first().click()
      await expect.poll(async () => (await positions()).flat().every(n => n % 50 === 0)).toBe(true)
      const aligned = (await positions())[0]
      await dragStart(editor)
      await expect.poll(async () => (await positions())[0]).not.toEqual(aligned)
      expect((await positions())[0].every(n => n % 50 === 0)).toBe(true)
      const prefs = await preferences(app, editor)
      const toggles = prefs.locator('.category-panel').nth(1).locator('input[type=checkbox]')
      for (const index of [1, 2]) await toggles.nth(index).evaluate(el => (el as HTMLInputElement).click())
      await savePreferences(prefs)
      await expect(editor.locator('.baklava-editor .background')).not.toHaveCSS('background-image', 'none')
      await dragStart(editor)
      await expect.poll(async () => (await positions())[0].some(n => n % 50 !== 0)).toBe(true)
    })

    await test.step('预览按钮按偏好直接进入全屏舞台', async () => {
      await editor.locator('.toolbar-preview').click()
      await expect.poll(() => editor.evaluate(() => document.fullscreenElement?.classList.contains('preview-stage'))).toBe(true)
      await editor.evaluate(() => document.exitFullscreen())
      await editor.locator('.preview-popup-close').click()
    })

    await test.step('改表情 ID 后继续编辑并保存，删除最后一项也可写盘', async () => {
      const readExpressions = async () => JSON.parse(await fs.readFile(manifest, 'utf8')).expressions
      await editor.locator('.toolbar-project [title="表情管理器"]').click()
      const modal = editor.locator('.expression-manager')
      const save = modal.locator('.save-expressions')
      await expect(save).toBeEnabled()
      await modal.locator('.sidebar-actions .primary-button').click()
      const fields = modal.locator('.expression-toolbar input')
      await fields.nth(0).fill('blink')
      await fields.nth(1).fill('眨眼')
      await expect(fields.nth(0)).toHaveValue('blink')
      await save.click()
      await expect(save).toBeEnabled()
      expect(await readExpressions()).toMatchObject([{ id: 'blink', name: '眨眼' }])
      await modal.locator('.expression-toolbar .danger-button').click()
      await expect(modal.locator('.expression-workspace')).toHaveCount(0)
      await save.click()
      await expect(save).toBeEnabled()
      expect(await readExpressions()).toEqual([])
      await modal.locator('.sidebar-actions button').last().click()
      await expect(save).toBeEnabled()
      await expect(modal.locator('.expression-list-item')).toHaveCount(0)
      await modal.locator('.expression-manager-header .icon-button').click()
    })

    await test.step('关闭自动保存后，定时、隐藏、取消关闭均不写盘，显式保存才写盘', async () => {
      await editor.locator('.hierarchy-panel .node-item.DialogueNode').click()
      const text = editor.locator('.inspector-panel').getByRole('textbox', { name: '文本', exact: true })
      await text.fill('Updated')
      await text.blur()
      const windowHandle = await app.browserWindow(editor)
      await windowHandle.evaluate(win => win.hide())
      await expect.poll(() => windowHandle.evaluate(win => win.isVisible())).toBe(false)
      // 有些 Electron / Playwright 组合保持页面可见。此时补发真实代码监听的 DOM 事件。
      await editor.evaluate(() => {
        if (document.visibilityState === 'hidden') return
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
        try {
          document.dispatchEvent(new Event('visibilitychange'))
        } finally {
          Reflect.deleteProperty(document, 'visibilityState')
        }
      })
      await editor.waitForTimeout(500)
      expect(await fs.readFile(sceneFile, 'utf8')).toBe(original)
      await windowHandle.evaluate(win => win.show())
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => {
          ;(globalThis as any).__cancelledClose = true
          return 0
        }
      })
      await windowHandle.evaluate(win => win.close())
      await expect.poll(() => app.evaluate(() => (globalThis as any).__cancelledClose)).toBe(true)
      await expect(text).toHaveValue('Updated')
      await editor.waitForTimeout(500)
      expect(await fs.readFile(sceneFile, 'utf8')).toBe(original)
      // 超过旧实现的固定 30 秒周期，保持窗口可见且不切焦点。
      await editor.waitForTimeout(31_500)
      expect(await fs.readFile(sceneFile, 'utf8')).toBe(original)
      await editor.locator('.app-toolbar button[title="保存"]').click()
      await expect.poll(async () => JSON.parse(await fs.readFile(sceneFile, 'utf8')).nodes
        .find((node: { type: string }) => node.type === 'DialogueNode').data.text).toBe('Updated')
    })
    expect(errors).toEqual([])
  } finally {
    if (active) {
      await active.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }).catch(() => {})
      await active.close()
    }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
})
