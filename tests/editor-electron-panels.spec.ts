import { test, expect, _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 该用例启动真实 Electron，浏览器 project 只是 Playwright 的默认外壳，
// 给足冷启动时间，并让每个 worker 使用独立端口 + 独立 user-data。
test.setTimeout(120_000)
test.skip(({ browserName }) => browserName !== 'chromium', 'Electron 由用例自行启动，无需在其它浏览器 project 重复执行')

/**
 * 面板独立窗口（浏览器式标签页拖出/合并）端到端验证：
 * 1. 停靠标签页上的独立窗口按钮把面板浮出为独立 BrowserWindow
 * 2. 独立窗口渲染对应面板组件、标题与跟随状态
 * 3. 直接关闭独立窗口 → 面板回到停靠槽（不会永久丢失）
 * 4. 「并入主窗口」→ 面板窗口关闭，主窗口对应停靠槽展开并选中
 * 5. System.Toast 经主进程执行
 */
test('panel teardrop window: float console, restore on close, merge back', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-panel-e2e-'))
  const env = {
    ...process.env,
    VISUNOVIA_BACKEND_PORT: String(32630 + (test.info().workerIndex % 20)),
  }
  // 部分 CI/沙箱环境会注入 ELECTRON_RUN_AS_NODE=1，导致 Electron 以纯 Node 启动
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
  const app = await electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]), `--user-data-dir=${userDataDir}`],
    env,
  })

  let editorPage: import('@playwright/test').Page | undefined

  try {
    const welcome = await app.firstWindow()
    await expect(welcome.locator('.wm-overlay, .welcome-page')).toBeVisible({ timeout: 20000 })

    // 打开主编辑器（无工程也应有默认停靠布局）
    const editorPromise = app.waitForEvent('window', { timeout: 20000 })
    await welcome.locator('.wm-btn-primary').first().click()
    const editor = await editorPromise
    editorPage = editor
    await expect(editor.locator('.app-layout')).toBeVisible({ timeout: 30000 })

    const bottomDock = editor.locator('.dock-bottom')
    const projectTab = bottomDock.locator('.dock-tab', { hasText: '项目' })
    const projectPanel = bottomDock.locator('.project-panel')
    const hierarchyDock = editor.locator('.dock-left')
    const inspectorDock = editor.locator('.dock-right')
    await expect(editor.locator('.center-tabs .active')).toHaveText(/蓝图/)
    await expect(bottomDock.locator('.dock-tab-label')).toHaveText(['项目', '控制台'])
    await expect(editor.locator('.center-tabs .dock-tab-label')).toHaveText(['蓝图', '剧本', 'VNScript'])
    await expect(projectTab).toHaveAttribute('aria-pressed', 'true')
    await expect(projectPanel).toBeVisible()
    await expect(hierarchyDock.locator('.project-panel')).toHaveCount(0)
    await expect(hierarchyDock).toBeVisible()
    await expect(inspectorDock).toBeVisible()
    const focusWorkspace = editor.locator('.workspace-focus')
    await focusWorkspace.click()
    await expect(focusWorkspace).toHaveAttribute('aria-pressed', 'true')
    await expect(bottomDock).toBeHidden()
    await expect(inspectorDock).toBeHidden()
    await expect(editor.locator('.baklava-editor-wrapper')).toBeVisible()
    await focusWorkspace.click()
    await expect(projectPanel).toBeVisible()
    await expect(inspectorDock).toBeVisible()

    const bottomToggle = bottomDock.locator('.dock-bottom-toggle')
    await bottomToggle.click()
    await expect(projectPanel).toBeHidden()
    await expect(bottomToggle).toHaveAttribute('aria-expanded', 'false')
    await bottomToggle.click()
    await expect(projectPanel).toBeVisible()

    const consoleTab = bottomDock.locator('.dock-tab', { hasText: '控制台' })
    await consoleTab.click()
    await expect(bottomDock.locator('.console-panel')).toBeVisible()
    await expect(projectPanel).toBeHidden()
    await editor.locator('.app-toolbar').getByRole('button', { name: '项目', exact: true }).click()
    await expect(projectTab).toHaveAttribute('aria-pressed', 'true')
    await expect(projectPanel).toBeVisible()

    const projectWindowPromise = app.waitForEvent('window', { timeout: 15000 })
    await projectTab.locator('.dock-tab-float').click()
    const projectWindow = await projectWindowPromise
    await expect(projectWindow.locator('.project-panel')).toBeVisible()
    await expect(bottomDock.locator('.console-panel')).toBeVisible()
    await projectWindow.getByRole('button', { name: '并入主窗口' }).click()
    await expect.poll(() => projectWindow.isClosed(), { timeout: 5000 }).toBe(true)
    await expect(projectTab).toHaveAttribute('aria-pressed', 'true')
    await expect(projectPanel).toBeVisible()

    // 1) 通过标签页的浮出按钮打开独立窗口
    const firstPanelPromise = app.waitForEvent('window', { timeout: 15000 })
    await consoleTab.hover()
    await consoleTab.locator('.dock-tab-float').click()
    const panelWindow = await firstPanelPromise
    await expect(panelWindow.locator('.panel-window-titlebar')).toBeVisible({ timeout: 15000 })
    await expect(panelWindow.locator('.panel-window-title')).toContainText('控制台')
    await expect(panelWindow.locator('.console-panel')).toBeVisible()
    await expect(panelWindow.locator('.panel-window-status')).toBeVisible()

    // 2) 直接关闭独立窗口 → 面板回到停靠槽
    await panelWindow.close()
    await expect(consoleTab).toBeVisible({ timeout: 10000 })
    await expect(editor.locator('.dock-bottom')).toHaveClass(/expanded/, { timeout: 10000 })

    // 3) 再次浮出，使用「并入主窗口」回到停靠布局
    const secondPanelPromise = app.waitForEvent('window', { timeout: 15000 })
    await consoleTab.hover()
    await consoleTab.locator('.dock-tab-float').click()
    const mergedPanel = await secondPanelPromise
    await expect(mergedPanel.locator('.panel-window-titlebar')).toBeVisible({ timeout: 15000 })
    await mergedPanel.getByRole('button', { name: '并入主窗口' }).click()
    await expect.poll(() => mergedPanel.isClosed(), { timeout: 5000 }).toBe(true)

    await expect(editor.locator('.dock-bottom')).toHaveClass(/expanded/, { timeout: 5000 })
    await expect(editor.locator('.dock-bottom .dock-tab.active')).toHaveText(/控制台/)

    // 4) System.Toast：主进程执行（平台不支持时返回 failed + 说明，两种都算链路通）
    const toastResult = await editor.evaluate(() => window.visunoviaDesktop.systemCommand({
      name: 'Toast',
      args: { title: 'E2E', message: 'panel test', durationMs: 1500 },
    }))
    expect(typeof toastResult.ok).toBe('boolean')
    expect(toastResult.ok === true || typeof toastResult.output === 'string').toBeTruthy()
  } finally {
    // 清理未保存标记，避免 app.close() 时触发 beforeunload 原生确认框
    if (editorPage && !editorPage.isClosed()) {
      await editorPage.evaluate(() => {
        const graph = (window as any).__pinia?._s.get('nodeGraph')
        if (graph) graph.isDirty = false
      }).catch(() => {})
    }
    await app.close().catch(() => {})
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('project browser separates folders from assets and opens a search result', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-project-browser-'))
  const userData = path.join(root, 'user-data')
  const project = path.join(root, 'Project Browser')
  const backgrounds = path.join(project, 'Assets', 'Backgrounds')
  const nested = path.join(backgrounds, '分镜')
  const scenes = path.join(project, 'Scripts', 'Main')
  fs.mkdirSync(nested, { recursive: true })
  fs.mkdirSync(path.join(project, 'Assets', 'Characters'), { recursive: true })
  fs.mkdirSync(scenes, { recursive: true })
  fs.mkdirSync(userData)
  fs.writeFileSync(path.join(userData, 'editor-settings.json'), JSON.stringify({ Language: 'zh-CN' }))
  fs.writeFileSync(path.join(project, 'Project.tlor'), '<project><metadata><title>Project Browser</title></metadata><scenes><scene id="start" /><scene id="station" /></scenes></project>')
  for (const id of ['start', 'station']) {
    fs.writeFileSync(path.join(scenes, id + '.lor'), JSON.stringify({
      id,
      nodes: [
        { id: 'start', type: 'StartNode', position: { x: 10, y: 10 }, data: {} },
        { id: 'line', type: 'DialogueNode', position: { x: 250, y: 10 }, data: { speakerSlot: 'all', text: '场景 ' + id } },
        { id: 'end', type: 'EndNode', position: { x: 500, y: 10 }, data: { eventType: 'end_game' } },
      ],
      connections: [['start', 'line'], ['line', 'end']].map(([from, to]) => ({
        id: from + '-' + to, from: { nodeId: from, port: 'execOut' }, to: { nodeId: to, port: 'execIn' },
      })),
    }))
  }
  fs.writeFileSync(path.join(backgrounds, 'room.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4S8AAAAASUVORK5CYII=',
    'base64',
  ))
  const recoveryFiles = ['station.lor.prev', 'station.lor.backup', 'station.lor.backup.1', 'station.lor.backup-2026-12-09T12-34-56']
  for (const name of recoveryFiles) fs.writeFileSync(path.join(scenes, name), 'recoverable')
  const temporaryScene = '.station.lor.123.1790000000000.tmp'
  fs.writeFileSync(path.join(scenes, temporaryScene), 'temporary')
  fs.writeFileSync(path.join(backgrounds, 'room.png.prev'), 'recoverable')
  fs.writeFileSync(path.join(backgrounds, 'room.backup-notes.txt'), 'normal asset')
  fs.writeFileSync(path.join(backgrounds, 'notes.tmp'), 'normal asset')
  fs.mkdirSync(path.join(backgrounds, '资料.backup'))
  fs.writeFileSync(path.join(nested, 'notes.txt'), '分镜文本')

  const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
  const args = executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]
  const env = { ...process.env, VISUNOVIA_BACKEND_PORT: String(32650 + (test.info().workerIndex % 10)) }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ executablePath, args: [...args, `--user-data-dir=${userData}`], env })
  try {
    const welcome = await app.firstWindow()
    await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 20000 })
    await welcome.evaluate((projectPath) => window.visunoviaDesktop!.openProjectFromWelcome(projectPath), project)
    const findEditor = () => app.windows().find((page) => page.url().includes('?project='))
    await expect.poll(() => Boolean(findEditor()), { timeout: 30000 }).toBe(true)
    const editor = findEditor()!
    const panel = editor.locator('.dock-bottom .project-panel')
    const folders = panel.locator('.project-tree')
    const content = panel.locator('.project-folder-contents')
    await expect(folders.locator('.project-folder-row.active')).toContainText('资产', { timeout: 15000 })
    await folders.getByText('背景', { exact: true }).click()
    await expect(panel.locator('.project-breadcrumb [aria-current]')).toHaveText('背景')
    await expect(folders.getByText('room.png', { exact: true })).toHaveCount(0)
    const room = content.locator('.asset-card').filter({ hasText: 'room.png' })
    await expect(room).toBeVisible()
    await expect.poll(() => room.locator('img').evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    const recoveryToggle = panel.getByRole('button', { name: '显示恢复副本' })
    await expect(recoveryToggle).toHaveAttribute('aria-pressed', 'false')
    await expect(content.getByText('room.png.prev', { exact: true })).toHaveCount(0)
    await expect(content.getByText('room.backup-notes.txt', { exact: true })).toBeVisible()
    await expect(content.getByText('notes.tmp', { exact: true })).toBeVisible()
    await expect(content.getByText('资料.backup', { exact: true })).toBeVisible()

    await panel.locator('.project-view-button[title="列表视图"]').click()
    await expect(content.locator('.project-contents')).toHaveClass(/view-list/)
    await expect(content.getByText('room.png.prev', { exact: true })).toHaveCount(0)
    await recoveryToggle.click()
    await expect(content.getByText('room.png.prev', { exact: true })).toBeVisible()
    await recoveryToggle.click()
    await content.getByText('分镜', { exact: true }).dblclick()
    await expect(panel.locator('.project-breadcrumb [aria-current]')).toHaveText('分镜')
    await content.getByText('notes.txt', { exact: true }).dblclick()
    await expect(editor.getByRole('dialog', { name: 'notes.txt' })).toContainText('分镜文本')
    await editor.getByRole('button', { name: '关闭资产预览' }).click()

    const [chooser] = await Promise.all([
      editor.waitForEvent('filechooser'),
      panel.locator('.project-import-file').click(),
    ])
    await chooser.setFiles({ name: 'outline.txt', mimeType: 'text/plain', buffer: Buffer.from('新分镜') })
    await expect(content.getByText('outline.txt', { exact: true })).toBeVisible()
    expect(fs.readFileSync(path.join(nested, 'outline.txt'), 'utf8')).toBe('新分镜')

    await panel.locator('.project-search input').fill('station.lor')
    await expect(content.locator('.asset-card')).toHaveCount(1)
    await recoveryToggle.click()
    await expect(recoveryToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(content.locator('.asset-card')).toHaveCount(1 + recoveryFiles.length)
    for (const name of recoveryFiles) await expect(content.getByText(name, { exact: true })).toBeVisible()
    await expect(content.getByText(temporaryScene, { exact: true })).toHaveCount(0)
    await recoveryToggle.click()
    await expect(content.locator('.asset-card')).toHaveCount(1)
    expect(fs.readFileSync(path.join(scenes, recoveryFiles[0]), 'utf8')).toBe('recoverable')
    await content.getByText('station.lor', { exact: true }).dblclick()
    await expect(editor.locator('.scene-quick-open .native-free-select__value')).toContainText('station')
    await expect(editor.locator('.baklava-node:not(.--palette, .fade-leave-active)').filter({ hasText: '场景 station' })).toBeVisible()
  } finally {
    await app.close().catch(() => {})
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
