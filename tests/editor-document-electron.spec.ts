import { test, expect, _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

function scene(id: string) {
  const nodes = ['Start', 'Dialogue', 'End'].map((type, i) => ({
    id: id + i, type: type + 'Node', position: { x: 65 + 315 * i, y: 67 },
    data: [{}, { text: 'Before-' + id, speakerSlot: '1', speakerCharacterId: 'Ada' }, { eventType: 'end_game' }][i],
  }))
  const connections = nodes.slice(1).map((node, i) => ({
    id: 'edge' + i, from: { nodeId: nodes[i].id, port: 'execOut' }, to: { nodeId: node.id, port: 'execIn' },
  }))
  return JSON.stringify({ id, nodes, connections })
}

test('new scene, save and quick switch protect unnamed drafts and the original file', async ({}, info) => {
  test.setTimeout(60_000)
  const project = info.outputPath('project')
  const profile = info.outputPath('profile')
  const scripts = path.join(project, 'Scripts', 'Main')
  const source = path.join(scripts, 'start.lor')
  const draft = path.join(scripts, 'draft.lor')
  for (const dir of [profile, scripts, path.join(project, 'Assets', 'Characters')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(profile, 'editor-settings.json'), JSON.stringify({ Language: 'zh-CN', AutoSaveInterval: 0 }))
  fs.writeFileSync(path.join(project, 'Project.tlor'), '<project><metadata><title>Drafts</title></metadata><entryScene>start</entryScene></project>')
  for (const id of ['start', 'second']) fs.writeFileSync(path.join(scripts, id + '.lor'), scene(id))
  const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
  const env = { ...process.env, VISUNOVIA_BACKEND_PORT: String(34820 + info.parallelIndex) }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({
    executablePath, env,
    args: [...(executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]), '--user-data-dir=' + profile],
  })
  try {
    const welcome = await app.firstWindow()
    await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 15_000 })
    const opened = app.waitForEvent('window')
    await welcome.evaluate(dir => (window as any).visunoviaDesktop.openProjectFromWelcome(dir), project)
    const page = await opened
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('dialog', dialog => dialog.accept().catch(() => {}))
    const menu = async (item: string) => {
      await page.locator('[data-menu-key=file]').click()
      await page.locator('[data-item-key=' + item + ']').click()
    }
    const nodes = page.locator('.hierarchy-panel .node-item')
    const dialog = page.locator('.save-as-dialog')
    const cancel = async () => {
      await expect(dialog).toBeVisible()
      await dialog.locator('[aria-label="关闭"]').click()
      await expect(dialog).toBeHidden()
    }
    const primary = process.platform === 'darwin' ? 'Meta+' : 'Control+'
    await expect(nodes).toHaveCount(3, { timeout: 15_000 })
    await page.locator('.hierarchy-panel .DialogueNode').click()
    await page.keyboard.press(primary + 'c')
    await menu('new')
    await expect(nodes).toHaveCount(1)
    await expect(nodes).toHaveClass(/StartNode/)
    await menu('save')
    await cancel()
    await page.locator('.app-toolbar button[title="保存"]').click()
    await cancel()
    await page.keyboard.press(primary + 'v')
    await expect(nodes).toHaveCount(2)
    await expect(page.locator('.menu-title')).toContainText('*')
    await page.locator('.scene-quick-open .native-free-select__value').click()
    await page.getByRole('option', { name: 'second', exact: true }).click()
    await cancel()
    await expect(nodes).toHaveCount(2)
    await expect(page.locator('.menu-title')).toContainText('*')
    expect(fs.readFileSync(source, 'utf8')).toBe(scene('start'))
    await page.keyboard.press(primary + 's')
    await dialog.locator('#save-as-name').fill('draft')
    await dialog.locator('[type=submit]').click()
    await expect(dialog).toBeHidden()
    const saved = JSON.parse(fs.readFileSync(draft, 'utf8'))
    expect(saved.nodes).toHaveLength(2)
    expect(saved.nodes.find((node: any) => node.type === 'DialogueNode').data)
      .toMatchObject({ text: 'Before-start', speakerCharacterId: 'Ada' })
    await page.keyboard.press(primary + 'n')
    await expect(nodes).toHaveCount(1)
    await expect(nodes).toHaveClass(/StartNode/)
    await page.keyboard.press(primary + 'z')
    await expect(nodes).toHaveCount(1)
    expect(fs.readFileSync(source, 'utf8')).toBe(scene('start'))
    expect(errors).toEqual([])
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {})
    await app.close().catch(() => {})
  }
})
