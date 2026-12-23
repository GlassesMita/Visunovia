import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// 场景：生成样例项目 → 打包为 .vnpkg → 启动（打包后的）Player 加载加密包 →
// 全流程验证：标题、本地化对话、角色名、自定义主题 CSS、Assembly、分支、选项、
// 标签跳转、等待输入、自定义脚本、场景跳转、存档/读档、历史、剧终画面。

const repoRoot = path.resolve(__dirname, '..')

let testRoot: string
let packagePath: string
let app: ElectronApplication | null = null

async function launchPlayer(args: string[]): Promise<{ app: ElectronApplication; window: Page }> {
  const packedPlayer = process.env.VISUNOVIA_PACKED_PLAYER
  const entry = process.env.VISUNOVIA_PLAYER_ENTRY || path.join(repoRoot, 'apps', 'player-desktop', 'main.cjs')
  const launched = packedPlayer
    ? await electron.launch({ executablePath: packedPlayer, args })
    : await electron.launch({ args: [entry, ...args] })
  const window = await launched.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app: launched, window }
}

test.beforeAll(async () => {
  testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-player-e2e-'))
  const projectDir = path.join(testRoot, 'sample-project')
  packagePath = path.join(testRoot, 'sample.vnpkg')
  const make = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'make-sample-project.cjs'), projectDir], { cwd: repoRoot, encoding: 'utf8' })
  if (make.status !== 0) throw new Error(`样例项目生成失败: ${make.stderr}`)
  await fs.writeFile(path.join(projectDir, 'Locales', 'en-US.po'), [
    'msgid "scene.start.d1"',
    'msgstr "Good morning, Ayase."',
    '',
    'msgid "character.绫濑.name"',
    'msgstr "Ayase"',
    '',
  ].join('\n'))
  const scenePath = path.join(projectDir, 'Scripts', 'Main', 'start.lor')
  const scene = JSON.parse(await fs.readFile(scenePath, 'utf8'))
  const opening = scene.nodes.find((node: { id: string }) => node.id === 'd1')
  opening.data.voiceCount = '1'
  opening.data.voice1 = 'Assets/Voices/greeting.wav'
  function insertAfter(previous: string, node: { id: string; type: string; data: Record<string, unknown> }) {
    const branch = scene.connections.find((edge: { from: { nodeId: string } }) => edge.from.nodeId === previous)
    scene.nodes.push({ ...node, position: { x: 0, y: 0 } })
    scene.connections.push({ id: `after-${node.id}`, from: { nodeId: node.id, port: 'execOut' }, to: branch.to })
    branch.to = { nodeId: node.id, port: 'execIn' }
  }
  const emoji = path.join(projectDir, 'Assets', 'Emoji')
  await fs.mkdir(emoji, { recursive: true })
  await fs.copyFile(path.join(projectDir, 'Assets', 'Characters', 'ayase', 'normal.png'), path.join(emoji, 'mark.png'))
  await fs.writeFile(path.join(emoji, 'Manifest.resona'), JSON.stringify({
    expressions: [{ id: 'mark', layers: [{ image: 'Assets/Emoji/mark.png', opacity: 65, rotation: 15 }] }],
  }))
  insertAfter('ctrl', {
    id: 'emotion', type: 'CharacterControlNode', data: { characterControlsJson: JSON.stringify([
      { slot: '1', mode: 'expression', expressionPreset: 'mark', expressionDuration: 2 },
    ]) },
  })
  insertAfter('d1', {
    id: 'move-ayase', type: 'EventNode', data: {
      subType: 'animateCharacter',
      tracksJson: JSON.stringify([{ characterId: '绫濑', steps: [{ x: 10, durationMs: 40 }, { x: 36, durationMs: 40 }] }]),
    },
  })
  insertAfter('d_yes', {
    id: 'unlock-art', type: 'LogicNode',
    data: { subType: 'setPersistent', varName: 'gallery_unlocked', operation: 'set', value: 'true' },
  })
  await fs.mkdir(path.join(projectDir, 'Assets', 'Voices'), { recursive: true })
  await fs.copyFile(path.join(projectDir, 'Assets', 'Sfx', 'bell.wav'), path.join(projectDir, 'Assets', 'Voices', 'greeting.wav'))
  await fs.mkdir(path.join(projectDir, 'Locales', 'en-US', 'Assets', 'Backgrounds'), { recursive: true })
  await fs.copyFile(
    path.join(projectDir, 'Assets', 'Backgrounds', 'sunset.png'),
    path.join(projectDir, 'Locales', 'en-US', 'Assets', 'Backgrounds', 'classroom.png'),
  )
  const playerSettings = path.join(projectDir, 'Settings', 'Player')
  await fs.mkdir(playerSettings, { recursive: true })
  await fs.writeFile(path.join(playerSettings, 'gallery.json'), JSON.stringify([
    { id: 'classroom', title: '教室', image: 'Assets/Backgrounds/classroom.png' },
    { id: 'sunset', title: '夕阳', image: 'Assets/Backgrounds/sunset.png', unlockKey: 'gallery_unlocked' },
  ]))
  await fs.writeFile(scenePath, JSON.stringify(scene))
  const themeDirectory = path.join(projectDir, 'UI', 'Theme')
  await fs.appendFile(path.join(themeDirectory, 'theme.css'), `
.vn-stage.legacy-night .vn-dialogue-window {
  outline-color: rgb(29, 71, 116);
}
`)
  await fs.writeFile(path.join(themeDirectory, 'dialogue.js'), `
if (typeof document === 'undefined' && typeof fetch === 'undefined') {
  visunoviaUI.setThemeClass('legacy-night')
}
`)
  const pack = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'pack-project.cjs'), projectDir, '-o', packagePath], { cwd: repoRoot, encoding: 'utf8' })
  if (pack.status !== 0) throw new Error(`打包失败: ${pack.stderr}`)
})

test.afterEach(async () => {
  if (app) await app.close().catch(() => {})
  app = null
})

test.afterAll(async () => {
  await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {})
})

async function chooseChinese(window: Page): Promise<void> {
  await window.getByTestId('title-settings').click()
  await window.getByTestId('player-language').selectOption('zh-CN')
  await expect(window.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await window.getByTestId('prefs-screen').locator('.vn-close').click()
}

test('Player 加载加密包并完整可玩（标题→对话→分支→选项→场景跳转→存读档→剧终）', async () => {
  test.setTimeout(120000)
  const launched = await launchPlayer([packagePath, '--fast', `--user-data-dir=${path.join(testRoot, 'user-data')}`])
  app = launched.app
  const window = launched.window

  // 标题画面：清单元数据
  await expect(window.getByTestId('title-screen')).toBeVisible({ timeout: 15000 })
  await expect(window.getByTestId('game-title')).toHaveText('放学后的方程式')
  await expect(window.locator('.vn-root')).toHaveClass(/\blegacy-night\b/)
  await chooseChinese(window)

  // 自定义主题 CSS（UI/Theme/theme.css 把强调色变量改为 #2e6e4e）
  const accent = await window.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--vn-accent').trim())
  expect(accent).toBe('#2e6e4e')

  // 开始游戏；程序集（Assemblies/greeting）在渲染进程注册了钩子
  await window.getByTestId('start-button').click()
  await expect(window.getByTestId('dialogue-window')).toBeVisible({ timeout: 10000 })
  await expect(window.getByTestId('dialogue-window')).toHaveCSS('outline-color', 'rgb(29, 71, 116)')
  // 第一句对话来自 textKey 本地化（zh-CN.po），speaker 来自角色槽
  await expect(window.getByTestId('dialogue-text')).toHaveText('早安，绫濑同学。（本地化）')
  const expression = window.locator('.vn-expression img')
  await expect(expression).toHaveCSS('opacity', '0.65')
  await expect.poll(() => expression.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  // 对话框外壳在场景载入前已可见，第一句出现时 onSceneStart 才保证已执行。
  const assemblyScenes = await window.evaluate(() => (window as any).__visunoviaAssembly?.scenes ?? [])
  expect(assemblyScenes).toContain('start')
  await expect(window.locator('.vn-namebox')).toHaveText('绫濑')

  // --fast 模式下单击即推进一句
  await window.locator('.vn-dialogue-text').click()
  await expect(window.getByTestId('dialogue-text')).toHaveText('今天放学后，有空吗？')

  // 逻辑变量 + 分支（trust=1 → true 路径）
  await window.locator('.vn-dialogue-text').click()
  await expect(window.getByTestId('dialogue-text')).toHaveText('她轻轻点了点头。')

  // 选项出现
  await window.locator('.vn-dialogue-text').click()
  await expect(window.getByTestId('choices')).toBeVisible()
  await expect(window.getByTestId('choice-button')).toHaveCount(2)

  // 在选项处存档
  await window.locator('.vn-quick-button', { hasText: '存档' }).click()
  await expect(window.getByTestId('saveload-screen')).toBeVisible()
  await window.getByTestId('save-slot').first().getByRole('button', { name: '保存' }).click()
  await expect(window.getByTestId('save-slot').first().locator('.vn-slot-name')).not.toContainText('空槽位')
  const save = await window.evaluate(async () => {
    const response = await fetch('/api/player/saves/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: '1' }),
    })
    return (await response.json()).data
  })
  expect(save.snapshot.media.bgm).toMatchObject({ path: 'Assets/Musics/theme.wav', loop: true, volume: 0.5 })
  await window.locator('.vn-close').click()
  await expect(window.getByTestId('choices')).toBeVisible()

  // 历史记录（此时已积累若干对话）
  await window.locator('.vn-quick-button', { hasText: '历史' }).click()
  await expect(window.getByTestId('history-screen')).toBeVisible()
  // 历史按新→旧排序，最早一条是本地化的第一句
  await expect(window.getByTestId('history-entry').last()).toContainText('早安，绫濑同学。（本地化）')
  await window.locator('.vn-close').click()

  // 选择第二项 → 便利店路径
  await window.getByTestId('choice-button').nth(1).click()
  await expect(window.getByTestId('dialogue-text')).toHaveText('两个人去了便利店。')

  // 标签跳转后到等待输入节点
  await window.locator('.vn-dialogue-text').click()
  await expect(window.locator('.vn-input-prompt')).toBeVisible()
  await window.locator('.vn-input-prompt .vn-button').click()

  // 自定义事件脚本（.actelia）之后的一句
  await expect(window.getByTestId('dialogue-text')).toHaveText('那……走吧。')
  await window.locator('.vn-dialogue-text').click()

  // EndNode jump_to_scene → 第二场景
  await expect(window.getByTestId('dialogue-text')).toHaveText('夕阳把教室染成了橙色。', { timeout: 10000 })
  await window.locator('.vn-dialogue-text').click()

  // end_game → 剧终
  await expect(window.getByTestId('end-screen')).toBeVisible({ timeout: 10000 })

  // 读档：回到选项处的存档点
  await window.getByTestId('end-to-title').click()
  await window.locator('.vn-menu-button', { hasText: '读取进度' }).click()
  await expect(window.getByTestId('saveload-screen')).toBeVisible()
  await window.getByTestId('save-slot').first().getByRole('button', { name: '读取' }).click()
  await expect(window.getByTestId('dialogue-window')).toBeVisible({ timeout: 10000 })
  await expect(window.getByTestId('choices')).toBeVisible({ timeout: 10000 })
})

test('Player 保留旧主题标记、样式和声明式操作', async () => {
  const projectDir = path.join(testRoot, 'legacy-markup')
  const themedPackage = path.join(testRoot, 'legacy-markup.vnpkg')
  const make = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'make-sample-project.cjs'), projectDir], { cwd: repoRoot, encoding: 'utf8' })
  if (make.status !== 0) throw new Error(`样例项目生成失败: ${make.stderr}`)
  const themeDirectory = path.join(projectDir, 'UI', 'Theme')
  await fs.writeFile(path.join(themeDirectory, 'index.html'), `
<section>
  <h1 style="color: rgb(29, 71, 116)">旧主题标题</h1>
  <button type="button" data-vn-action="startGame">开始</button>
  <button type="button" onclick="visunovia.client.openOverlay('prefs')">打开设置</button>
  <button type="button" onclick="this.textContent = '已修改'">装饰按钮</button>
</section>
`)
  await fs.writeFile(path.join(themeDirectory, 'dialogue.js'), `
if (!visunovia.game.booted && visunovia.game.screen === 'boot') visunovia.client.startGame()
`)
  const pack = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'pack-project.cjs'), projectDir, '-o', themedPackage], { cwd: repoRoot, encoding: 'utf8' })
  if (pack.status !== 0) throw new Error(`打包失败: ${pack.stderr}`)

  const launched = await launchPlayer([themedPackage, '--fast', `--user-data-dir=${path.join(testRoot, 'legacy-markup-state')}`])
  app = launched.app
  const window = launched.window
  const player = window.locator('.vn-root')
  const theme = window.locator('.vn-custom-theme')
  await expect(player).toHaveAttribute('data-vn-screen', 'stage')
  await expect(window.getByTestId('dialogue-window')).toBeVisible()
  await window.keyboard.press('Escape')
  await window.getByTestId('gamemenu').locator('.vn-menu-button').filter({ hasText: /回到标题|回到標題|Return to title|タイトルに戻る/iu }).click()
  await expect(player).toHaveAttribute('data-vn-screen', 'title')
  await expect(theme.getByRole('heading', { name: '旧主题标题' })).toHaveCSS('color', 'rgb(29, 71, 116)')
  // Playwright 独立请求不携带 Electron 会话。用真实页面请求验证文件访问边界。
  const anonymous = await window.request.get(new URL('/api/player/theme', window.url()).href)
  expect(anonymous.status()).toBe(403)
  const { statuses, themeData } = await window.evaluate(async () => {
    const asset = (name: string) => fetch(`/api/player/asset/UI/Theme/${name}`)
    const [script, markup, css, data] = await Promise.all([
      asset('dialogue.js'), asset('index.html'), asset('theme.css'), fetch('/api/player/theme'),
    ])
    return {
      statuses: { script: script.status, markup: markup.status, css: css.status, theme: data.status },
      themeData: await data.json(),
    }
  })
  expect(statuses).toEqual({ script: 404, markup: 404, css: 200, theme: 200 })
  expect(themeData).toMatchObject({
    data: {
      js: expect.stringContaining('visunovia.client.startGame()'),
      html: expect.stringContaining('旧主题标题'),
      css: expect.stringContaining('#2e6e4e'),
    },
  })
  const preferences = theme.getByRole('button', { name: '打开设置' })
  await expect(preferences).toHaveAttribute('data-vn-action', 'prefs')
  expect(await preferences.getAttribute('onclick')).toBeNull()
  await preferences.click()
  await window.getByTestId('prefs-screen').locator('.vn-close').click()
  const decoration = theme.getByRole('button', { name: '装饰按钮' })
  expect(await decoration.getAttribute('onclick')).toBeNull()
  await decoration.click()
  await expect(decoration).toHaveText('装饰按钮')
  await theme.getByRole('button', { name: '开始' }).click()
  await expect(player).toHaveAttribute('data-vn-screen', 'stage')
  await expect(window.getByTestId('dialogue-window')).toBeVisible()
})

test('Player 回退后可继续，以已读状态跳过，并在当前台词切换语言和重播语音', async () => {
  test.setTimeout(60000)
  const launched = await launchPlayer([packagePath, '--fast', `--user-data-dir=${path.join(testRoot, 'rollback-state')}`])
  app = launched.app
  const window = launched.window
  await chooseChinese(window)
  await window.getByTestId('title-gallery').click()
  const gallery = window.getByTestId('gallery-screen')
  await expect(gallery.getByRole('button', { name: '尚未解锁' })).toBeDisabled()
  await gallery.getByRole('button', { name: '教室' }).click()
  await expect(gallery.locator('figure img')).toHaveAttribute('alt', '教室')
  await gallery.locator('.vn-close').click()
  await gallery.locator('.vn-close').click()
  await window.getByTestId('start-button').click()

  const text = window.getByTestId('dialogue-text')
  const skip = window.getByTestId('skip-button')
  const first = '早安，绫濑同学。（本地化）'
  const second = '今天放学后，有空吗？'
  const third = '她轻轻点了点头。'
  await expect(text).toHaveText(first)
  await skip.click()
  await expect(skip).toHaveAttribute('aria-pressed', 'false')
  await expect(text).toHaveText(first)

  await text.click()
  await expect(text).toHaveText(second)
  await expect(window.locator('.vn-character')).toHaveCSS('translate', /^36px(?: 0px)?$/)
  await window.getByTestId('rollback-button').click()
  await expect(text).toHaveText(first)
  await expect(window.locator('.vn-character')).toHaveCSS('translate', 'none')
  await skip.click()
  await expect(text).toHaveText(second)
  await expect(skip).toHaveAttribute('aria-pressed', 'false')

  await text.click()
  await expect(text).toHaveText(third)
  await text.click()
  await expect(window.getByTestId('choices')).toBeVisible()
  await window.keyboard.press('PageUp')
  await expect(window.getByTestId('choices')).toBeHidden()
  await expect(text).toHaveText(third)
  await window.keyboard.press('PageUp')
  await expect(text).toHaveText(second)
  await window.keyboard.press('PageUp')
  await expect(text).toHaveText(first)

  await window.keyboard.press('Escape')
  await window.getByTestId('gamemenu').getByRole('button', { name: '画廊' }).click()
  await expect(gallery.getByRole('button', { name: '夕阳' })).toBeEnabled()
  await gallery.locator('.vn-close').click()

  await window.locator('.vn-quick-button', { hasText: '设置' }).click()
  await window.getByTestId('player-language').selectOption('en-US')
  await expect(window.locator('html')).toHaveAttribute('lang', 'en-US')
  await expect(window.getByTestId('prefs-screen').getByRole('heading')).toHaveText('Settings')
  await window.getByTestId('prefs-screen').getByRole('button', { name: 'Back' }).click()
  await expect(text).toHaveText('Good morning, Ayase.')
  await expect(window.locator('.vn-namebox')).toHaveText('Ayase')
  await expect(window.locator('.vn-background')).toHaveAttribute('style', /classroom\.png\?lang=en-US/)

  await window.getByRole('button', { name: 'History', exact: true }).click()
  await expect(window.getByTestId('history-entry')).toHaveCount(1)
  await expect(window.getByTestId('history-entry')).toContainText('Good morning, Ayase.')
  await window.evaluate(() => {
    const nativePlay = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      if (this.src.includes('Assets/Voices/greeting.wav')) {
        HTMLMediaElement.prototype.play = nativePlay
        const playback = nativePlay.call(this)
        void playback.then(
          () => { document.documentElement.dataset.voiceReplay = 'playing' },
          (error: Error) => { document.documentElement.dataset.voiceReplay = error.message },
        )
        return playback
      }
      return nativePlay.call(this)
    }
  })
  await window.getByTestId('replay-voice').click()
  await expect(window.locator('html')).toHaveAttribute('data-voice-replay', 'playing')
})
