import { test, expect, _electron as electron } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// VNScript 面板端到端：真实 Electron + 真实 .NET 宿主。
// 覆盖 列表 → 编译 → 原生确认 → 检查器 → 编译诊断 的完整回路。
// 没有 .NET 的环境跳过（单元层已覆盖逻辑）。
test.setTimeout(240_000)
test.skip(({ browserName }) => browserName !== 'chromium', 'Electron 由用例自行启动')

const hasDotnet = spawnSync('dotnet', ['--version'], { encoding: 'utf8' }).status === 0
const repoRoot = path.resolve(__dirname, '..')
const sampleSource = path.join(repoRoot, 'apps', 'script-host', 'samples', 'WeatherScripts', 'Weather.cs')

test('VNScript panel: compile, inspect, and surface diagnostics', async () => {
  test.skip(!hasDotnet, '需要 .NET SDK')
  test.skip(!fs.existsSync(sampleSource), '缺少示例脚本 Weather.cs')

  const testRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'visunovia-vnscript-e2e-'))
  const userData = path.join(testRoot, 'user-data')
  const projectRoot = path.join(testRoot, 'VNScript Demo')
  const projectFile = path.join(projectRoot, 'Project.tlor')
  const scriptFile = path.join(projectRoot, 'VNScripts', 'Weather.vnscript')

  await fs.promises.mkdir(userData, { recursive: true })
  await fs.promises.mkdir(path.join(projectRoot, 'VNScripts'), { recursive: true })
  await fs.promises.mkdir(path.join(projectRoot, 'Scripts', 'Main'), { recursive: true })
  await fs.promises.mkdir(path.join(projectRoot, 'Assets', 'Characters'), { recursive: true })
  await fs.promises.writeFile(
    projectFile,
    '<?xml version="1.0"?><project><metadata><title>VNScript Demo</title></metadata><scenes><scene id="start" /></scenes></project>',
    'utf8',
  )
  await fs.promises.writeFile(path.join(projectRoot, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', dialogues: [] }), 'utf8')
  await fs.promises.copyFile(sampleSource, scriptFile)
  await fs.promises.writeFile(
    path.join(userData, 'editor-settings.json'),
    JSON.stringify({
      LastProjectPath: projectFile,
      RecentProjects: [{ name: 'VNScript Demo', path: projectFile, lastOpened: new Date().toISOString() }],
    }),
    'utf8',
  )

  // 端口按 worker + 进程号错开：并行跑多个 spec 时同一 workerIndex 会撞端口
  const env = { ...process.env, VISUNOVIA_BACKEND_PORT: String(32660 + (test.info().workerIndex % 20) + (process.pid % 300) * 20) }
  delete env.ELECTRON_RUN_AS_NODE

  const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
  const app = await electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]), `--user-data-dir=${userData}`],
    env,
  })
  // 关窗时若还有 beforeunload 确认框，统一接受（渲染器层的框，不影响主进程原生框）
  app.on('window', (page) => page.on('dialog', (dialog) => dialog.accept().catch(() => {})))

  // 阶段时间戳：超时报告里能看出卡在哪一步（Playwright 对 app.close() 不给 call log）
  const launchedAt = Date.now()
  const mark = (label: string) => console.log(`[vnscript-e2e ${((Date.now() - launchedAt) / 1000).toFixed(1)}s] ${label}`)

  try {
    mark('launched')
    const welcome = await app.firstWindow()
    await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 20000 })
    mark('welcome')

    await welcome.evaluate((projectPath) => window.visunoviaDesktop!.openProjectFromWelcome(projectPath), projectRoot)
    const editorWindow = () => app.windows().find((page) => {
      const url = page.url()
      return URL.canParse(url) && new URL(url).searchParams.get('project') === projectRoot
    })
    await expect.poll(() => editorWindow()?.url(), { timeout: 20000 }).toBeDefined()
    const editor = editorWindow()!
    await expect(editor.locator('.app-layout')).toBeVisible({ timeout: 30000 })
    mark('editor')

    const projectError = editor.locator('.project-open-error')
    if (await projectError.isVisible({ timeout: 500 })) {
      throw new Error(`工程打开失败：${await projectError.innerText()}`)
    }

    // 工程加载是异步的：等后端能列出脚本再点面板，避免面板在空工程状态下定格
    await expect.poll(async () => editor.evaluate(async () => (
      await window.visunoviaDesktop!.request({ method: 'GET', url: '/vnscript/scripts' })
    ).status), { timeout: 60000, intervals: [500] }).toBe(200)
    mark('backend-ready')

    // 顶部文档标签依次是蓝图、剧本和 VNScript
    const centerTabs = editor.locator('.center-tabs .center-tab')
    await expect(centerTabs.filter({ hasText: '蓝图' })).toBeVisible({ timeout: 20000 })
    // 停靠栏有过渡动画，click 的稳定性检查会空等；直接派发 DOM 事件更确定
    await centerTabs.filter({ hasText: 'VNScript' }).dispatchEvent('click')
    const panel = editor.locator('.vnscript-panel')
    await expect(panel).toBeVisible({ timeout: 20000 })
    await expect(panel.locator('.vnscript-editor .monaco-editor')).toBeVisible({ timeout: 20000 })
    mark('panel+monaco')

    // 列表来自磁盘：Weather.vnscript
    const item = panel.locator('.vnscript-item', { hasText: 'Weather' })
    await expect(item).toBeVisible({ timeout: 30000 })

    // 编译只生成产物。先模拟取消原生授权，再允许加载示例程序集。
    const compileButton = panel.getByRole('button', { name: '编译', exact: true })
    await compileButton.click()
    await expect(panel.locator('.vnscript-status')).toContainText('编译通过', { timeout: 60000 })
    mark('compiled')

    // 检查器：字段来自刚编译出的程序集
    await panel.locator('.vnscript-toolbar .tab', { hasText: '检查器' }).click()
    await expect(panel.locator('.vnscript-placeholder')).toContainText('请先启用脚本执行')
    await app.evaluate(({ dialog }) => {
      let prompted = 0
      const showMessageBox = dialog.showMessageBox.bind(dialog)
      dialog.showMessageBox = (window, options) => options.title === '允许执行 VNScript？'
        ? Promise.resolve({ response: prompted++, checkboxChecked: false })
        : showMessageBox(window, options)
    })
    const authorizeButton = panel.getByRole('button', { name: '启用脚本执行' })
    await authorizeButton.click()
    await expect(authorizeButton).toBeEnabled()
    await expect(panel.locator('.vnscript-placeholder')).toContainText('请先启用脚本执行')
    await authorizeButton.click()
    await expect(panel.locator('.vnscript-inspector')).toBeVisible({ timeout: 20000 })
    await expect(panel.locator('.vnscript-inspector')).toContainText('Chance', { timeout: 20000 })
    mark('inspector')

    // 故意写错源码再编译：诊断要能出来，且不把编辑器搞崩
    await fs.promises.writeFile(
      scriptFile,
      'using Visunovia;\n\n[Script("weather")]\npublic class Weather\n{\n    public void Awake()\n    {\n        int broken = "不是数字";\n    }\n}\n',
      'utf8',
    )
    await panel.locator('.vnscript-toolbar .tab', { hasText: '代码' }).click()
    await compileButton.click()
    await expect(panel.locator('.vnscript-diagnostics li.error').first()).toBeVisible({ timeout: 60000 })
    await expect(panel.locator('.vnscript-diagnostics li.error').first()).toContainText('CS')
    await expect(panel.getByRole('button', { name: '启用脚本执行' })).toBeVisible()
    mark('diagnostics')

    // 改回正确源码：诊断清空、重新编译通过
    await fs.promises.copyFile(sampleSource, scriptFile)
    await compileButton.click()
    await expect(panel.locator('.vnscript-status')).toContainText('编译通过', { timeout: 60000 })
    mark('compiled')
    await expect(panel.locator('.vnscript-diagnostics li.error')).toHaveCount(0)
    mark('restored')

    // 在 Monaco 里敲一行 → Ctrl+S：保存到磁盘并自动编译
    // macOS 的 cursorBottom 绑定是 Cmd+Down，不是 Ctrl+End（后者在 mac 上不移动光标，
    // 会让插入点停在文首，格式化后视口回到顶部，断言看不到文末内容）。
    const cursorBottom = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End'
    await panel.locator('.vnscript-editor .view-lines').click({ position: { x: 40, y: 30 } })
    await editor.keyboard.press(cursorBottom)
    await editor.keyboard.insertText('\n// panel-save\npublic static class MenuFormatCheck{public static int Value=7;}')
    await expect(panel.locator('.dirty')).toBeVisible({ timeout: 10000 })
    await editor.locator('.menu-item').filter({ hasText: '编辑' }).click()
    await editor.getByText('格式化文档', { exact: true }).click()
    await expect(panel.locator('.vnscript-status')).toContainText(/已格式化代码|代码格式已符合规范/)
    // 菜单可能仍保留遮罩，先关闭再用工具栏按钮保存；保存后从磁盘断言格式化结果，
    // 不依赖 Monaco 只渲染视口内行的可见文本。
    await editor.keyboard.press('Escape')
    await panel.getByRole('button', { name: '保存并编译', exact: true }).click()
    await expect(panel.locator('.dirty')).toHaveCount(0, { timeout: 30000 })
    mark('saved')
    await expect(panel.locator('.vnscript-status')).toContainText('编译通过', { timeout: 60000 })
    mark('compiled')
    const saved = await fs.promises.readFile(scriptFile, 'utf8')
    expect(saved).toContain('// panel-save')
    expect(saved).toContain('Value = 7;')

    // 切回蓝图：节点图还在（用 v-show 保持挂载，不重建 Baklava 实例）
    await centerTabs.filter({ hasText: '蓝图' }).dispatchEvent('click')
    await expect(editor.locator('.baklava-editor-wrapper')).toBeVisible({ timeout: 20000 })
    await expect(panel).toBeHidden()
    mark('back-to-graph')
  } finally {
    mark('closing')
    // 用 app.exit() 而不是 app.close()：工程一打开，空场景会自动补 Start 节点并标脏，
    // 优雅关闭会走 beforeunload → will-prevent-unload → 主进程弹「未保存的修改」原生确认框。
    // 原生框不归 page.on('dialog') 管，没人点就永远不返回。app.exit() 跳过 beforeunload；
    // 宿主进程靠 stdin EOF 自行退出，不会留下 dotnet 僵尸。
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 300))
    mark('closed')
    await fs.promises.rm(testRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {})
  }
})

