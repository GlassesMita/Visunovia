import { _electron as electron, expect, test, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const { packProject } = require(path.resolve('apps/player-desktop/lib/vnpkg.cjs'))
const { openSource } = require(path.resolve('apps/player-desktop/lib/source.cjs'))

test.skip(({ browserName }) => browserName !== 'chromium', '用例自行启动 Electron')
test.setTimeout(90_000)

async function request<T>(page: Page, method: 'GET' | 'POST' | 'PUT', url: string, data?: unknown): Promise<T> {
  const response = await page.evaluate(
    (payload) => window.visunoviaDesktop!.request(payload),
    { method, url, data },
  )
  expect(response.status, JSON.stringify(response.data)).toBe(200)
  return (response.data as { data: T }).data
}

test('新工程的蓝图、剧本和两种播放器读取同一份 LOR 场景配置', async ({}, testInfo) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-new-workspace-'))
  const userData = path.join(root, 'user-data')
  const projectName = 'LOR Workspace'
  const project = path.join(root, projectName)
  const startFile = path.join(project, 'Scripts', 'Main', 'start.lor')
  const sidecar = path.join(project, 'Settings', 'Editor', 'start.scenegraph.json')
  const packagePath = path.join(root, 'workspace.vnpkg')
  const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
  const args = executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]

  await fs.mkdir(userData)
  await fs.writeFile(path.join(userData, 'editor-settings.json'), JSON.stringify({ Language: 'zh-CN' }))
  const app = await electron.launch({
    executablePath,
    args: [...args, `--user-data-dir=${userData}`],
    env: { ...process.env, VISUNOVIA_BACKEND_PORT: String(32920 + testInfo.parallelIndex) },
  })

  try {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    }, root)
    const welcome = await app.firstWindow()
    await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 20_000 })
    const editorWindow = app.waitForEvent('window', {
      predicate: async (window) => {
        if (window.url().startsWith('devtools:')) return false
        return window.locator('.app-layout').waitFor({ timeout: 20_000 }).then(() => true, () => false)
      },
    })
    await welcome.locator('.wm-btn-primary').click()
    const editor = await editorWindow
    const form = editor.locator('.npm-overlay')
    if (!await form.isVisible()) await editor.locator('.app-toolbar button[title="新建项目"]').click()
    await form.locator('#npm-project-name').fill(projectName)
    await form.locator('.npm-browse-btn').click()
    await expect(form.locator('.npm-path-input')).toHaveValue(root)
    await form.locator('.npm-btn-create').click()
    await expect(form).toBeHidden()
    await expect(editor.locator('.scene-quick-open .native-free-select__value')).toContainText('start')
    await expect(editor.locator('.baklava-node:not(.--palette, .fade-leave-active)')).toHaveCount(2)
    await expect(editor.locator('.scene-loading-overlay')).toBeHidden()

    const initialStart = JSON.parse(await fs.readFile(startFile, 'utf8'))
    expect(initialStart.sceneGraphAuthority).toBe('lor')
    expect(initialStart.nodes).toHaveLength(2)
    await expect(fs.stat(sidecar)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(path.join(project, 'Locales', 'Engine'))).rejects.toMatchObject({ code: 'ENOENT' })
    const projectFile = await fs.readFile(path.join(project, 'Project.tlor'), 'utf8')
    expect(projectFile).toContain('<entryScene>start</entryScene>')
    expect(projectFile).not.toContain('<scenes>')
    await request(editor, 'POST', '/FileBrowser/create-folder', {
      parentPath: path.join(project, 'Locales'),
      folderName: 'Engine',
    })
    expect((await fs.stat(path.join(project, 'Locales', 'Engine'))).isDirectory()).toBe(true)

    const background = 'Assets/Backgrounds/workspace-test.png'
    await fs.writeFile(path.join(project, background), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4S8AAAAASUVORK5CYII=',
      'base64',
    ))
    const sceneConfig = { background, bgm: { path: '', volume: 67, loop: false } }
    // 蓝图原点会随场景配置持久化（P1-3），用于跨会话还原画布位置。
    const expectSceneConfig = (saved: { sceneConfig: Record<string, unknown> }) => {
      expect(typeof saved.sceneConfig.blueprintOriginY).toBe('number')
      const rest = { ...saved.sceneConfig }
      delete rest.blueprintOriginY
      expect(rest).toEqual(sceneConfig)
    }
    const startGraph = await request<Record<string, unknown>>(editor, 'GET', '/scenegraphs/start')
    await request(editor, 'PUT', '/scenegraphs/start', { ...startGraph, sceneConfig })

    // 新建第二个场景，再走正常的蓝图场景切换和保存。
    const scriptTab = editor.locator('.center-tab[data-workspace="script"]')
    await scriptTab.click()
    const script = editor.getByTestId('script-panel')
    await expect(script.locator('.script-current')).toHaveText('start.lor')
    await script.getByTitle('新建剧本', { exact: true }).click()
    await expect(script.locator('.script-current')).toHaveText('新剧本1.lor', { timeout: 20_000 })
    await editor.locator('.center-tabs').getByRole('button', { name: '蓝图', exact: true }).click()
    const sceneSelect = editor.locator('.scene-quick-open .native-free-select__value')
    await sceneSelect.click()
    await editor.getByRole('option', { name: 'start', exact: true }).click()
    await expect(sceneSelect).toContainText('start')
    await expect(editor.locator('.baklava-node:not(.--palette, .fade-leave-active)')).toHaveCount(2)
    await expect(editor.locator('.scene-loading-overlay')).toBeHidden()

    await editor.locator('.hierarchy-panel .node-item.EndNode').click()
    const endAction = editor.locator('.inspector-panel select').filter({
      has: editor.getByRole('option', { name: '返回主菜单', exact: true }),
    })
    await endAction.selectOption('return_to_menu')
    await expect(endAction).toHaveValue('return_to_menu')
    await editor.locator('.app-toolbar button[title="保存"]').click()
    await expect.poll(async () => {
      const graph = JSON.parse(await fs.readFile(startFile, 'utf8'))
      return graph.nodes.find((node: { type: string }) => node.type === 'EndNode')?.data.eventType
    }).toBe('return_to_menu')
    const blueprintSaved = JSON.parse(await fs.readFile(startFile, 'utf8'))
    expectSceneConfig(blueprintSaved)
    await expect(fs.stat(sidecar)).rejects.toMatchObject({ code: 'ENOENT' })

    await scriptTab.click()
    await expect(script.locator('.script-current')).toHaveText('start.lor')
    await script.locator('.script-editor-host .view-lines').click({ position: { x: 30, y: 12 } })
    await editor.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
    const text = 'Narrator: 场景配置回归检查。\nend\n'
    await editor.keyboard.insertText(text)
    await script.getByRole('button', { name: '保存', exact: true }).click()
    await expect(script.locator('.script-dirty')).toHaveCount(0)
    const scriptSaved = JSON.parse(await fs.readFile(startFile, 'utf8'))
    expect(scriptSaved.vns.source).toBe(text)
    expectSceneConfig(scriptSaved)
    await expect(fs.stat(sidecar)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(startFile + '.prev')).resolves.toBeDefined()
    const projectPanel = editor.locator('.dock-bottom .project-panel')
    await projectPanel.getByTitle('刷新资源列表').click()
    const search = projectPanel.getByRole('searchbox', { name: '搜索项目文件' })
    await search.fill('start.lor.prev')
    const recovery = projectPanel.locator('.asset-card').filter({ hasText: 'start.lor.prev' })
    const recoveryToggle = projectPanel.getByRole('button', { name: '显示恢复副本' })
    await expect(recoveryToggle).toHaveAttribute('aria-pressed', 'false')
    await expect(recovery).toHaveCount(0)
    await recoveryToggle.click()
    await expect(recovery).toBeVisible()
    await recoveryToggle.click()
    await expect(recovery).toHaveCount(0)

    const packed = await packProject({ projectDir: project, outputPath: packagePath })
    const editorScenes = await request<Array<{ id: string }>>(editor, 'GET', '/project/scenes')
    expect(editorScenes.map(({ id }) => id)).toEqual(expect.arrayContaining(['start', '新剧本1']))
    expect(packed.manifest.scenes).toEqual(editorScenes.map(({ id }) => id))
    expect(packed.manifest.entryScene).toBe('start')
    const directoryPlayer = await openSource({ projectPath: project })
    const packagedPlayer = await openSource({ packagePath })
    try {
      const [fromFolder, fromPackage] = await Promise.all([
        directoryPlayer.readScene('start'),
        packagedPlayer.readScene('start'),
      ])
      expectSceneConfig(fromFolder)
      expect(fromPackage.sceneConfig).toEqual(fromFolder.sceneConfig)
      // 蓝图坐标只供编辑器布局使用，发行包应移除它并保留其他节点字段。
      const runtimeNodes = fromFolder.nodes.map(({ position, ...node }: Record<string, unknown>) => {
        expect(position).toEqual({ x: expect.any(Number), y: expect.any(Number) })
        return node
      })
      expect(fromPackage.nodes).toEqual(runtimeNodes)
      expect(fromPackage.nodes).toContainEqual(expect.objectContaining({
        data: expect.objectContaining({ text: '场景配置回归检查。' }),
      }))
    } finally {
      await directoryPlayer.close()
      await packagedPlayer.close()
    }
  } finally {
    await app.close()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
