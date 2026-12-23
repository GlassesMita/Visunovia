import { test as base, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const primary = process.platform === 'darwin' ? 'Meta+' : 'Control+'
const startFile = (root: string) => path.join(root, 'Scripts', 'Main', 'start.lor')
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'))
const test = base.extend<{ workspace: { app: ElectronApplication; page: Page; root: string } }>({
  workspace: async ({}, use, info) => {
    const root = info.outputPath('project')
    const profile = info.outputPath('profile')
    const scripts = path.dirname(startFile(root))
    for (const directory of [profile, scripts, path.join(root, 'Assets', 'Characters'), path.join(root, 'VNScripts')]) {
      fs.mkdirSync(directory, { recursive: true })
    }
    fs.writeFileSync(path.join(profile, 'editor-settings.json'), JSON.stringify({ Language: 'zh-CN', AutoSaveInterval: 0 }))
    fs.writeFileSync(path.join(root, 'Project.tlor'), '<project><metadata><title>Workspace</title></metadata><entryScene>start</entryScene></project>')
    fs.copyFileSync(path.resolve('apps/script-host/samples/WeatherScripts/Weather.cs'), path.join(root, 'VNScripts', 'Weather.vnscript'))
    for (const id of ['start', 'second']) {
      const nodes = ['Start', 'Dialogue', 'End'].map((type, i) => ({
        id: id + i, type: type + 'Node', position: { x: 65 + i * 315, y: 67 },
        data: [{}, { text: 'Before-' + id }, id === 'start' ? { eventType: 'jump_to_scene', sceneId: 'second' } : { eventType: 'end_game' }][i],
      }))
      const connections = nodes.slice(1).map((node, i) => ({
        id: 'edge' + i, from: { nodeId: nodes[i].id, port: 'execOut' }, to: { nodeId: node.id, port: 'execIn' },
      }))
      fs.writeFileSync(path.join(scripts, id + '.lor'), JSON.stringify({ id, nodes, connections }))
    }
    const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
    const env: NodeJS.ProcessEnv = { ...process.env, VISUNOVIA_BACKEND_PORT: String(34870 + info.parallelIndex) }
    delete env.ELECTRON_RUN_AS_NODE
    const app = await electron.launch({
      executablePath, env,
      args: [...(executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]), '--user-data-dir=' + profile],
    })
    try {
      const welcome = await app.firstWindow()
      await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 20_000 })
      const opened = app.waitForEvent('window')
      await welcome.evaluate(dir => window.visunoviaDesktop!.openProjectFromWelcome(dir), root)
      const page = await opened
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await expect(page.locator('.hierarchy-panel .node-item')).toHaveCount(3, { timeout: 20_000 })
      await expect(page.locator('.scene-loading-overlay')).toHaveCount(0)
      await use({ app, page, root })
      expect(errors).toEqual([])
    } finally {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {})
      await app.close().catch(() => {})
    }
  },
})
test.setTimeout(100_000)
test.skip(({ browserName }) => browserName !== 'chromium', 'Electron 由用例自行启动')

async function menu(page: Page, group: string, item: string) {
  await page.locator('[data-menu-key=' + group + '] .menu-label').click()
  await page.locator('[data-item-key=' + item + ']').click()
}

test('剧本浮出与并回均可取消，取消保留撤销栈，保存和放弃都以明确选择为准', async ({ workspace }) => {
  const { app, page, root } = workspace
  await page.locator('.center-tab[data-workspace="script"]').click()
  const panel = page.getByTestId('script-panel')
  const lang = panel.getByTestId('script-language-mode')
  await panel.getByTitle('新建剧本', { exact: true }).click()
  await expect(panel.locator('.script-current-name')).toContainText('新剧本1.lor')
  await lang.click()
  await panel.getByRole('menuitemradio', { name: '简体中文' }).click()
  await expect(panel.locator('.script-dirty')).toBeVisible()
  await menu(page, 'view', 'floatScript')
  await page.locator('dialog.script-transfer').getByText('取消').click()
  await expect(lang).toContainText('简体中文')
  await menu(page, 'edit', 'undo')
  await expect(lang).toContainText('English')
  await menu(page, 'edit', 'redo')
  await expect(lang).toContainText('简体中文')
  await menu(page, 'view', 'floatScript')
  const floating = app.waitForEvent('window')
  await page.locator('dialog.script-transfer').getByText('全部保存').click()
  const child = await floating
  const detached = child.getByTestId('script-panel')
  await detached.locator('.script-list-name', { hasText: '新剧本1.lor' }).click()
  const detachedLang = detached.getByTestId('script-language-mode')
  await expect(detachedLang).toContainText('简体中文')
  const scene = path.join(path.dirname(startFile(root)), '新剧本1.lor')
  const saved = fs.readFileSync(scene, 'utf8')
  expect(read(scene).vns.source).toContain('#lang zh-CN')
  await detachedLang.click()
  await detached.getByRole('menuitemradio', { name: 'English' }).click()
  await expect(detached.locator('.script-dirty')).toBeVisible()
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = () => {
      ;(globalThis as any).cancelledScriptClose = true
      return 0
    }
  })
  const parent = await app.browserWindow(page)
  await parent.evaluate(win => win.close())
  await expect.poll(() => app.evaluate(() => (globalThis as any).cancelledScriptClose)).toBe(true)
  expect(page.isClosed()).toBe(false)
  await expect(detachedLang).toContainText('English')
  await expect(detached.locator('.script-dirty')).toBeVisible()
  expect(fs.readFileSync(scene, 'utf8')).toBe(saved)
  await child.locator('.panel-window-dock-back').click()
  await child.locator('dialog.script-transfer').getByText('取消').click()
  await expect(detached.locator('.script-dirty')).toBeVisible()
  await child.locator('.panel-window-dock-back').click()
  await child.locator('dialog.script-transfer').getByText('放弃修改').click()
  await expect(panel).toBeVisible()
  await panel.locator('.script-list-name', { hasText: '新剧本1.lor' }).click()
  await expect(lang).toContainText('简体中文')
  expect(fs.readFileSync(scene, 'utf8')).toBe(saved)
})

test('VNScript 浮出前可取消，保存快捷键严格检查修饰键', async ({ workspace }) => {
  const { page, root } = workspace
  const file = path.join(root, 'VNScripts', 'Weather.vnscript')
  await page.locator('.center-tab[data-workspace="vnscript"]').click()
  const panel = page.locator('.vnscript-panel')
  await expect(panel.locator('.vnscript-item', { hasText: 'Weather' })).toBeVisible({ timeout: 30_000 })
  await expect(panel.locator('.vnscript-editor .view-lines')).toContainText('using')
  const focus = () => panel.locator('.vnscript-editor').click({ position: { x: 120, y: 30 } })
  await focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
  await page.keyboard.insertText('\n// workspace-transfer')
  await expect(panel.locator('.dirty')).toBeVisible()
  await page.keyboard.press(primary + 'Alt+s')
  await menu(page, 'view', 'floatVnscript')
  await page.locator('dialog.script-transfer').getByText('取消').click()
  await expect(panel.locator('.dirty')).toBeVisible()
  expect(fs.readFileSync(file, 'utf8')).not.toContain('// workspace-transfer')
  await focus()
  await page.keyboard.press(primary + 's')
  await expect.poll(() => fs.readFileSync(file, 'utf8')).toContain('// workspace-transfer')
  await expect(panel.locator('.dirty')).toHaveCount(0)
})

test('场景管理在重命名前保存打开的跳转来源，重载后再次保存不会恢复旧目标', async ({ workspace }) => {
  const { page, root } = workspace
  const source = startFile(root)
  const dialogue = page.locator('.hierarchy-panel .DialogueNode')
  const text = page.locator('.inspector-panel').getByRole('textbox', { name: '文本', exact: true })
  await dialogue.click()
  await text.fill('Edited before rename')
  await menu(page, 'file', 'sceneManager')
  await page.locator('.scene-item', { hasText: 'second' }).getByText('重命名').click()
  await expect(page.locator('.scene-manager')).toContainText('引用：start')
  await page.locator('.rename-input').fill('ep2')
  await page.locator('.rename-input').press('Enter')
  await expect(page.locator('.scene-item', { hasText: 'ep2' })).toBeVisible()
  await expect(page.locator('.scene-loading-overlay')).toHaveCount(0)
  await page.locator('.scene-header button').click()
  const node = (id: string) => read(source).nodes.find((entry: { id: string }) => entry.id === id).data
  expect(node('start1').text).toBe('Edited before rename')
  expect(node('start2').sceneId).toBe('ep2')
  await dialogue.click()
  await text.fill('Edited after rename')
  await page.keyboard.press(primary + 's')
  await expect.poll(() => node('start1').text).toBe('Edited after rename')
  expect(node('start2').sceneId).toBe('ep2')
  expect(fs.existsSync(path.join(path.dirname(source), 'second.lor'))).toBe(false)
})

test('取消未命名图的另存为后，管理器的开场、新建、删除、重命名全部保留画布', async ({ workspace }) => {
  const { page, root } = workspace
  const scripts = path.dirname(startFile(root))
  const original = fs.readFileSync(startFile(root), 'utf8')
  const nodes = page.locator('.hierarchy-panel .node-item')
  page.on('dialog', dialog => dialog.accept())
  await page.locator('.hierarchy-panel .DialogueNode').click()
  await page.keyboard.press(primary + 'c')
  await menu(page, 'file', 'new')
  await expect(nodes).toHaveCount(1)
  await page.keyboard.press(primary + 'v')
  await expect(nodes).toHaveCount(2)
  for (const action of ['open', 'create', 'delete', 'rename']) {
    await menu(page, 'file', 'sceneManager')
    const second = page.locator('.scene-item', { hasText: 'second' })
    await expect(second).toBeVisible()
    if (action === 'open') await second.locator('.scene-open').click()
    if (action === 'create') {
      await page.locator('.scene-create-row input').fill('extra')
      await page.locator('.scene-create-row button').click()
    }
    if (action === 'delete') await second.getByText('删除', { exact: true }).click()
    if (action === 'rename') {
      await second.getByText('重命名', { exact: true }).click()
      await page.locator('.rename-input').fill('third')
      await page.locator('.scene-item .primary').click()
    }
    const dialog = page.locator('.save-as-dialog')
    await expect(dialog).toBeVisible()
    await dialog.locator('[aria-label="关闭"]').click()
    await expect(dialog).toBeHidden()
    await expect(nodes).toHaveCount(2)
    await expect(page.locator('.menu-title')).toContainText('*')
    expect(fs.readdirSync(scripts).filter(name => name.endsWith('.lor')).sort()).toEqual(['second.lor', 'start.lor'])
    expect(fs.readFileSync(startFile(root), 'utf8')).toBe(original)
  }
})

test('保存冲突时管理器保留当前图、磁盘外部修改和原目标名', async ({ workspace }) => {
  const { page, root } = workspace
  const source = startFile(root)
  await page.locator('.hierarchy-panel .DialogueNode').click()
  const text = page.locator('.inspector-panel').getByRole('textbox', { name: '文本', exact: true })
  await text.fill('Unsaved in graph')
  const external = fs.readFileSync(source, 'utf8').replace('Before-start', 'External edit')
  fs.writeFileSync(source, external)
  await menu(page, 'file', 'sceneManager')
  await page.locator('.scene-item', { hasText: 'second' }).getByText('重命名').click()
  await page.locator('.rename-input').fill('ep2')
  await page.locator('.scene-item .primary').click()
  await expect(page.locator('.scene-error')).toContainText('重新加载')
  await page.locator('.scene-header button').click()
  await expect(text).toHaveValue('Unsaved in graph')
  expect(fs.readFileSync(source, 'utf8')).toBe(external)
  expect(fs.existsSync(path.join(path.dirname(source), 'second.lor'))).toBe(true)
})

test('资源浏览器创建可列出的场景和可读的 Resona 配置', async ({ workspace }) => {
  const { page, root, app } = workspace
  const opened = app.waitForEvent('window')
  await menu(page, 'view', 'fileBrowser')
  const browser = await opened
  await expect(browser.locator('.asset-item', { hasText: 'Characters' })).toBeVisible()
  const create = async (label: string) => {
    await browser.locator('.asset-pane').click({ button: 'right' })
    await browser.getByText(label, { exact: true }).click()
    await browser.locator('.create-dialog [type=submit]').click()
    await expect(browser.locator('.create-dialog')).toHaveCount(0)
  }
  await create('新建 Resona 配置')
  expect(read(path.join(root, 'Assets', 'NewConfig.resona'))).toEqual({})
  await create('新建场景脚本')
  await expect(browser.locator('.asset-item', { hasText: 'NewScene.lor' })).toBeVisible()
  expect(read(path.join(path.dirname(startFile(root)), 'NewScene.lor')).nodes[0].type).toBe('StartNode')
  expect(fs.existsSync(path.join(root, 'Assets', 'NewScene.lor'))).toBe(false)
  await browser.close()
  await page.locator('.scene-quick-open .native-free-select__value').click()
  await expect(page.getByRole('option', { name: 'NewScene', exact: true })).toBeVisible()
})
