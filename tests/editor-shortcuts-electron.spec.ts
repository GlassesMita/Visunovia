import { expect, test as base, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const primary = process.platform === 'darwin' ? 'Meta' : 'Control'
const redo = process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y'

function scene(id: string) {
  const nodes = ['Start', 'Dialogue', 'End'].map((type, index) => ({
    id: id + index, type: type + 'Node', position: { x: 65 + index * 315, y: 67 },
    data: [{}, { text: 'Before-' + id, speakerSlot: '1', speakerCharacterId: 'Ada' }, { eventType: 'end_game' }][index],
  }))
  const connections = nodes.slice(1).map((node, index) => ({
    id: 'edge' + index,
    from: { nodeId: nodes[index].id, port: 'execOut' },
    to: { nodeId: node.id, port: 'execIn' },
  }))
  return { id, nodes, connections }
}

type Workspace = { app: ElectronApplication; page: Page; file: string }
const test = base.extend<{ workspace: Workspace }>({
  workspace: async ({}, use, info) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-shortcuts-'))
    const profile = path.join(root, 'profile'), project = path.join(root, 'project')
    const scripts = path.join(project, 'Scripts', 'Main')
    let app: ElectronApplication | undefined
    try {
      for (const folder of [profile, scripts, path.join(project, 'Assets', 'Characters')]) {
        await fs.mkdir(folder, { recursive: true })
      }
      await fs.writeFile(path.join(profile, 'editor-settings.json'), JSON.stringify({ Language: 'zh-CN', AutoSaveInterval: 0 }))
      await fs.writeFile(path.join(project, 'Project.tlor'), '<project><metadata><title>Shortcuts</title></metadata><entryScene>start</entryScene></project>')
      for (const id of ['start', 'second']) await fs.writeFile(path.join(scripts, id + '.lor'), JSON.stringify(scene(id)))

      const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
      const args = executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]
      const env = { ...process.env, VISUNOVIA_BACKEND_PORT: String(Number(process.env.VISUNOVIA_TEST_SHORTCUTS_PORT || 33610) + info.parallelIndex) }
      delete env.ELECTRON_RUN_AS_NODE
      app = await electron.launch({ executablePath, args: [...args, '--user-data-dir=' + profile], env })
      await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 })
      const welcome = await app.firstWindow()
      await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 20_000 })
      const ready = app.waitForEvent('window')
      await welcome.evaluate(dir => window.visunoviaDesktop!.openProjectFromWelcome(dir), project)
      const page = await ready
      await expect(page.locator('.hierarchy-panel .node-item')).toHaveCount(3, { timeout: 20_000 })
      await expect(page.locator('.scene-loading-overlay')).toHaveCount(0)
      await use({ app, page, file: path.join(scripts, 'start.lor') })
    } finally {
      await app?.close()
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
    }
  },
})
test.setTimeout(90_000)
test.skip(({ browserName }) => browserName !== 'chromium', 'Electron 用例只运行一次')

async function graph(page: Page) {
  return page.evaluate(() => {
    const g = (window as any).__baklavaViewModel.displayedGraph
    return {
      nodes: g.nodes.map((n: any) => n.id),
      lines: g.nodes.filter((n: any) => n.type === 'DialogueNode')
        .map((n: any) => [n.inputs.text.value, n.inputs.speakerCharacterId.value]),
      edges: g.connections.map((c: any) => [c.from.nodeId, c.to.nodeId]),
      selected: g.selectedNodes.map((n: any) => n.id),
    }
  })
}

async function focusGraph(page: Page) {
  await page.evaluate(() => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    window.getSelection()?.removeAllRanges()
  })
}

const dialogue = (page: Page) => page.locator('.hierarchy-panel .node-item.DialogueNode')
const textbox = (page: Page) => page.locator('.inspector-panel').getByRole('textbox', { name: '文本', exact: true })

test('偏好设置使用独立窗口，保留蓝图、未保存文本与撤销历史，检查器内可保存', async ({ workspace }) => {
  const { page, app, file } = workspace
  const read = async () => JSON.parse(await fs.readFile(file, 'utf8')).nodes
  const route = page.url()
  await dialogue(page).click()
  await textbox(page).fill('Not saved yet')
  await focusGraph(page)
  const opening = app.waitForEvent('window')
  await page.keyboard.press(primary + '+,')
  const settings = await opening
  await expect(settings.locator('.preferences-root')).toBeVisible()
  await expect(page.locator('.app-layout')).toBeVisible()
  expect(page.url()).toBe(route)
  await settings.close()
  await page.bringToFront()
  expect((await read())[1].data.text).toBe('Before-start')
  expect((await graph(page)).lines).toEqual([['Not saved yet', 'Ada']])
  await page.keyboard.press(primary + '+z')
  await expect.poll(async () => (await graph(page)).lines).toEqual([['Before-start', 'Ada']])
  await page.keyboard.press(redo)
  await expect.poll(async () => (await graph(page)).lines).toEqual([['Not saved yet', 'Ada']])
  await dialogue(page).click()
  await textbox(page).fill('Saved in inspector')
  await textbox(page).press(primary + '+s')
  await expect.poll(async () => (await read()).find((node: any) => node.id === 'start1')?.data.text).toBe('Saved in inspector')
  expect((await read()).map((node: any) => node.id)).toEqual(['start0', 'start1', 'start2'])
})

test('浮出层级后 Delete 只删除新选区，撤销后不再引用旧节点', async ({ workspace }) => {
  const { page, app } = workspace
  await dialogue(page).click()
  await page.locator('[data-menu-key=view]').click()
  const floating = app.waitForEvent('window')
  await page.locator('[data-item-key=floatHierarchy]').click()
  const panel = await floating
  await panel.locator('.hierarchy-panel .node-item.EndNode').click()
  await expect.poll(async () => (await graph(page)).selected).toEqual(['start2'])
  await page.bringToFront()
  await focusGraph(page)
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await graph(page)).nodes).toEqual(['start0', 'start1'])
  expect((await graph(page)).edges).toEqual([['start0', 'start1']])
  await page.keyboard.press(primary + '+z')
  await expect.poll(async () => (await graph(page)).nodes).toHaveLength(3)
  expect((await graph(page)).selected).toEqual([])
  await page.keyboard.press('Delete')
  expect((await graph(page)).nodes).toHaveLength(3)
  await panel.close()
})

test('独立检查器保存前发送待处理的属性，改台词保留角色，换槽位解除绑定', async ({ workspace }) => {
  const { page, app, file } = workspace
  const read = async () => JSON.parse(await fs.readFile(file, 'utf8')).nodes.find((node: any) => node.id === 'start1').data
  await dialogue(page).click()
  await page.locator('[data-menu-key=view]').click()
  const floating = app.waitForEvent('window')
  await page.locator('[data-item-key=floatInspector]').click()
  const panel = await floating
  await textbox(panel).fill('Saved in detached inspector')
  await textbox(panel).press(primary + '+s')
  await expect.poll(read).toMatchObject({ text: 'Saved in detached inspector', speakerCharacterId: 'Ada' })
  const slot = panel.locator('.inspector-panel .prop-select').filter({ has: panel.locator('option[value="all"]') })
  await slot.selectOption('2')
  await slot.press(primary + '+s')
  await expect.poll(read).toMatchObject({ speakerSlot: '2' })
  expect(await read()).not.toHaveProperty('speakerCharacterId')
  expect((await graph(page)).lines).toEqual([['Saved in detached inspector', undefined]])
  await panel.close()
})

test('先处理下拉框和菜单，Esc 同步取消选区，额外修饰键、输入法与重复按键不改图', async ({ workspace }) => {
  const { page, file } = workspace
  await dialogue(page).click()
  await textbox(page).fill('Still dirty')
  await page.locator('.scene-quick-open .native-free-select__value').click()
  const dropdown = page.locator('.scene-quick-open [role=option]')
  await expect(dropdown).toHaveCount(2)
  await page.locator('.scene-quick-open [role=listbox]').dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  await expect(dropdown).toHaveCount(2)
  await page.keyboard.press('Delete')
  await page.keyboard.press('Escape')
  await expect(dropdown).toHaveCount(0)
  await page.keyboard.press('Backspace')
  expect((await graph(page)).selected).toEqual(['start1'])
  await page.locator('[data-menu-key=file]').click()
  await page.keyboard.press(primary + '+d')
  await page.keyboard.press('Escape')
  await expect(page.locator('.menu-dropdown')).toHaveCount(0)
  await focusGraph(page)
  const before = await graph(page)
  expect(before.nodes).toHaveLength(3)
  for (const key of [primary + '+Shift+d', primary + '+Alt+s', 'Alt+Backspace']) {
    await page.keyboard.press(key)
    expect(await graph(page), key).toEqual(before)
  }
  const ignored = await page.evaluate(() => [
    { key: 'Backspace', isComposing: true }, { key: 'Delete', repeat: true },
    { key: 'Escape', isComposing: true }, { key: 'f', ctrlKey: true }, { key: 'f', metaKey: true },
  ].map(options => window.dispatchEvent(new KeyboardEvent('keydown', { ...options, cancelable: true }))))
  expect(ignored).toEqual([true, true, true, true, true])
  expect(await graph(page)).toEqual(before)
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await graph(page)).selected).toEqual([])
  await page.keyboard.press('Delete')
  expect((await graph(page)).nodes).toHaveLength(3)
  expect(JSON.parse(await fs.readFile(file, 'utf8')).nodes[1].data.text).toBe('Before-start')
  const positions = () => page.evaluate(() => (window as any).__baklavaViewModel.displayedGraph.nodes.map((node: any) => node.position.x))
  const initial = await positions()
  await page.keyboard.press(primary + '+Shift+l')
  await expect.poll(positions).not.toEqual(initial)
  const fullscreen = () => page.evaluate(() => Boolean(document.fullscreenElement))
  await page.keyboard.press('F11')
  await expect.poll(fullscreen).toBe(true)
  await page.keyboard.press('F11')
  await expect.poll(fullscreen).toBe(false)
  await page.keyboard.press(primary + '+o')
  const manager = page.locator('.scene-manager')
  await expect(manager).toBeVisible()
  await manager.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(manager).toHaveCount(0)
  await focusGraph(page)
  await page.keyboard.press(primary + '+Shift+s')
  await expect(page.locator('.save-as-dialog')).toBeVisible()
})

test('模拟 macOS 键盘时显示 Cmd，组合键严格区分 Control，支持重做和向前删除', async ({ workspace }) => {
  const { page } = workspace
  await page.evaluate(() => { Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }) })
  await page.locator('[data-menu-key=file]').click()
  await expect(page.locator('[data-item-key=save] .shortcut')).toHaveText('Cmd+S')
  await page.keyboard.press('Escape')
  await page.locator('[data-menu-key=edit]').click()
  await expect(page.locator('[data-item-key=redo] .shortcut')).toHaveText('Cmd+Shift+Z')
  await page.keyboard.press('Escape')
  await focusGraph(page)
  const send = (options: KeyboardEventInit) => page.evaluate(
    init => window.dispatchEvent(new KeyboardEvent('keydown', { cancelable: true, ...init })), options,
  )
  expect(await send({ key: 'a', ctrlKey: true })).toBe(true)
  expect(await send({ key: 'a', ctrlKey: true, metaKey: true })).toBe(true)
  expect(await send({ key: 'a', metaKey: true })).toBe(false)
  expect((await graph(page)).selected).toHaveLength(3)
  expect(await send({ key: 'Delete' })).toBe(false)
  await expect.poll(async () => (await graph(page)).nodes).toHaveLength(0)
  expect(await send({ key: 'z', metaKey: true })).toBe(false)
  await expect.poll(async () => (await graph(page)).nodes).toHaveLength(3)
  expect(await send({ key: 'Z', metaKey: true, shiftKey: true })).toBe(false)
  await expect.poll(async () => (await graph(page)).nodes).toHaveLength(0)
})

test('粘贴、重做、批量复制和剪切保留文本、角色与内部连线，每次只生成一个撤销点', async ({ workspace }) => {
  const { page } = workspace
  const press = (key: string) => page.keyboard.press(primary + '+' + key)
  const line = ['Before-start', 'Ada']
  await dialogue(page).click()
  await focusGraph(page)
  await press('c')
  await press('v')
  await expect.poll(async () => (await graph(page)).lines).toEqual([line, line])
  await press('z')
  await expect.poll(async () => (await graph(page)).lines).toEqual([line])
  await page.keyboard.press(redo)
  await expect.poll(async () => (await graph(page)).lines).toEqual([line, line])
  await press('z')

  for (const action of ['paste', 'duplicate']) {
    await press('a')
    if (action === 'paste') { await press('c'); await press('v') }
    else await press('d')
    await expect.poll(async () => (await graph(page)).edges).toHaveLength(4)
    const copies = await graph(page)
    expect(copies.nodes).toHaveLength(6)
    expect(copies.lines).toEqual([line, line])
    const [, , , start, speech, end] = copies.nodes
    expect(copies.edges).toContainEqual([start, speech])
    expect(copies.edges).toContainEqual([speech, end])
    await press('z')
    await expect.poll(async () => (await graph(page)).nodes).toHaveLength(3)
    await page.keyboard.press(redo)
    expect((await graph(page)).edges).toEqual(copies.edges)
    await press('z')
  }
  await page.keyboard.press('Escape')
  await press('a')
  await press('x')
  await expect.poll(async () => (await graph(page)).nodes).toEqual([])
  await press('z')
  await expect.poll(async () => (await graph(page)).nodes).toHaveLength(3)
  expect((await graph(page)).edges).toHaveLength(2)
})
