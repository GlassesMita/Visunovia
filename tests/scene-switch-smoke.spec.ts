import { test as base, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'

const SCENE_IDS = ['start', 'chapter-a', 'chapter-b']
const ASSET_SCENE = 'z-asset-drop'

function silentWave() {
  const dataLength = 800
  const file = Buffer.alloc(44 + dataLength)
  file.write('RIFF', 0)
  file.writeUInt32LE(file.length - 8, 4)
  file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(1, 22)
  file.writeUInt32LE(8000, 24)
  file.writeUInt32LE(16000, 28)
  file.writeUInt16LE(2, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36)
  file.writeUInt32LE(dataLength, 40)
  return file
}

const test = base.extend<{ workspace: { editor: Page; project: string } }>({
  workspace: async ({}, use, testInfo) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-scene-switch-'))
    try {
      const userData = path.join(root, 'user-data')
      const project = path.join(root, 'Scene Fixture')
      const projectFile = path.join(project, 'Project.tlor')
      const scripts = path.join(project, 'Scripts', 'Main')
      await fs.mkdir(scripts, { recursive: true })
      await fs.mkdir(path.join(project, 'Assets', 'Characters'), { recursive: true })
      const media = path.join(project, 'Assets', 'Media')
      await fs.mkdir(media)
      await fs.mkdir(userData)
      const scenes = [...SCENE_IDS, ASSET_SCENE].map((id) => `<scene id="${id}" />`).join('')
      await fs.writeFile(projectFile, `<project><metadata><title>Scene Fixture</title><version>1.0</version></metadata><scenes>${scenes}</scenes></project>`)
      await Promise.all(SCENE_IDS.map((id) => fs.writeFile(path.join(scripts, `${id}.lor`), JSON.stringify({
        id,
        nodes: [
          { id: `${id}-start`, type: 'StartNode', position: { x: 0, y: id === 'start' ? -32 : 0 }, data: {} },
          {
            id: `${id}-line`,
            type: 'DialogueNode',
            position: { x: 260, y: id === 'start' ? 112 : 0 },
            data: { speakerSlot: 'all', text: `${id} 蓝图台词`, textKey: `${id}.opening` },
          },
          { id: `${id}-end`, type: 'EndNode', position: { x: 520, y: id === 'start' ? -8 : 0 }, data: { eventType: 'end_game' } },
        ],
        connections: [['start', 'line'], ['line', 'end']].map(([from, to]) => ({
          id: `${id}-${from}-${to}`,
          from: { nodeId: `${id}-${from}`, port: 'execOut' },
          to: { nodeId: `${id}-${to}`, port: 'execIn' },
        })),
      }))))
      await Promise.all([
        fs.writeFile(path.join(scripts, ASSET_SCENE + '.lor'), JSON.stringify({
          id: ASSET_SCENE,
          nodes: [
            { id: 'asset-start', type: 'StartNode', position: { x: 5, y: -110 }, data: {} },
            { id: 'asset-image', type: 'EventNode', position: { x: 250, y: -110 }, data: { subType: 'changeBackground' } },
            { id: 'asset-audio', type: 'EventNode', position: { x: 500, y: -110 }, data: { subType: 'playBgm', loop: true } },
            { id: 'asset-pause', type: 'DialogueNode', position: { x: 250, y: 60 }, data: { speakerSlot: 'all', text: '资源预览检查' } },
            { id: 'asset-end', type: 'EndNode', position: { x: 500, y: 60 }, data: { eventType: 'end_game' } },
          ],
          connections: [['start', 'image'], ['image', 'audio'], ['audio', 'pause'], ['pause', 'end']].map(([from, to]) => ({
            id: `asset-${from}-${to}`,
            from: { nodeId: 'asset-' + from, port: 'execOut' },
            to: { nodeId: 'asset-' + to, port: 'execIn' },
          })),
        })),
        fs.writeFile(path.join(media, 'forest.png'), Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4S8AAAAASUVORK5CYII=',
          'base64',
        )),
        fs.writeFile(path.join(media, 'ambience.wav'), silentWave()),
        fs.writeFile(path.join(userData, 'editor-settings.json'), JSON.stringify({ Language: 'zh-CN' })),
      ])

      const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
      const args = executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]
      const app = await electron.launch({
        executablePath,
        args: [...args, `--user-data-dir=${userData}`],
        env: { ...process.env, VISUNOVIA_BACKEND_PORT: String(32610 + testInfo.parallelIndex) },
      })
      try {
        const welcome = await app.firstWindow()
        await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 15_000 })
        await welcome.evaluate((projectPath) => window.visunoviaDesktop.openProjectFromWelcome(projectPath), project)
        const projectWindow = () => app.windows().find((window) => {
          const url = window.url()
          return URL.canParse(url) && new URL(url).searchParams.get('project') === project
        })
        await expect.poll(() => projectWindow()?.url(), { timeout: 20_000 }).toBeDefined()
        const editor = projectWindow()!
        await expect(blueprintNodes(editor)).toHaveCount(3, { timeout: 20_000 })
        await expect(editor.locator('.baklava-connection')).toHaveCount(2)
        await expect(selectedScene(editor)).toHaveText(/^(start|chapter-a|chapter-b)$/)
        await use({ editor, project })
      } finally {
        await app.close()
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  },
})

test.skip(({ browserName }) => browserName !== 'chromium', '用例自行启动 Electron')
test.setTimeout(60_000)

function selectedScene(editor: Page) {
  return editor.locator('.scene-quick-open .native-free-select__value > span').first()
}

function blueprintNodes(editor: Page) {
  return editor.locator('.baklava-editor .baklava-node:not(.--palette, .fade-leave-active)')
}

async function selectScene(editor: Page, id: string) {
  await editor.locator('.scene-quick-open .native-free-select__value').click()
  await editor.getByRole('option', { name: id, exact: true }).click()
}

async function readLor(project: string, name: string): Promise<{
  id: string
  vns?: { source: string }
  nodes: Array<{ id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> }>
}> {
  return JSON.parse(await fs.readFile(path.join(project, 'Scripts', 'Main', name), 'utf8'))
}

test('打开工程后显示场景', async ({ workspace: { editor } }) => {
  await expect(selectedScene(editor)).toHaveText(/^(start|chapter-a|chapter-b)$/)
})

test('通过工具栏选择指定场景', async ({ workspace: { editor } }) => {
  await selectScene(editor, 'chapter-b')
  await expect(selectedScene(editor)).toHaveText('chapter-b')
})

test('连续切换后显示最后一次选择的场景', async ({ workspace: { editor } }) => {
  for (const id of SCENE_IDS) await selectScene(editor, id)
  await expect(selectedScene(editor)).toHaveText('chapter-b')
})

test('剧本语言模式随文件切换，中文声明可撤销和保存', async ({ workspace: { editor, project } }) => {
  await editor.locator('.center-tab[data-workspace="script"]').click()
  const script = editor.getByTestId('script-panel')
  const language = script.getByTestId('script-language-mode')
  const documentLines = script.locator('.script-editor-host .view-lines')
  const create = script.getByTitle('新建剧本', { exact: true })
  const save = script.getByRole('button', { name: '保存', exact: true })
  const firstName = '新剧本1.lor'

  await create.click()
  await expect(script.locator('.script-current')).toHaveText(firstName)
  await expect(language).toHaveText('English')
  const original = await readLor(project, firstName)
  expect(original.vns?.source).toContain('Narrator:')
  expect(original.vns?.source).not.toMatch(/^#lang\s/m)
  await expect(fs.stat(path.join(project, 'Assets', 'Scripts', '新剧本1.vns'))).rejects.toMatchObject({ code: 'ENOENT' })

  await language.click()
  const englishMode = script.getByRole('menuitemradio', { name: 'English' })
  await expect(englishMode).toHaveAttribute('aria-checked', 'true')
  await expect(englishMode).toBeFocused()
  await editor.keyboard.press('Escape')
  await expect(englishMode).toBeHidden()
  await expect(language).toBeFocused()
  await language.click()
  await script.getByRole('menuitemradio', { name: '简体中文' }).click()
  await expect(language).toHaveText('简体中文')
  await expect(script.locator('.script-dirty')).toBeVisible()
  expect((await readLor(project, firstName)).vns?.source).toBe(original.vns?.source)

  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await documentLines.click({ position: { x: 30, y: 12 } })
  await editor.keyboard.press(`${modifier}+z`)
  await expect(language).toHaveText('English')
  await expect(script.locator('.script-dirty')).toHaveCount(0)
  await editor.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y')
  await expect(language).toHaveText('简体中文')
  await save.click()
  await expect(script.locator('.script-dirty')).toHaveCount(0)
  expect((await readLor(project, firstName)).vns?.source).toBe('#lang zh-CN\n' + original.vns?.source)

  await create.click()
  await expect(script.locator('.script-current')).toHaveText('新剧本2.lor')
  await expect(language).toHaveText('English')
  await script.getByRole('button', { name: firstName, exact: true }).click()
  await expect(language).toHaveText('简体中文')
  await language.click()
  await script.getByRole('menuitemradio', { name: 'English' }).click()
  await expect(language).toHaveText('English')
  await save.click()
  await expect(script.locator('.script-dirty')).toHaveCount(0)
  expect((await readLor(project, firstName)).vns?.source).toBe(original.vns?.source)

  await documentLines.click({ position: { x: 30, y: 12 } })
  await editor.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home')
  await editor.keyboard.insertText('#lang zh-CN\n')
  await expect(language).toHaveText('简体中文')
  await save.click()
  await expect(script.locator('.script-dirty')).toHaveCount(0)
  expect((await readLor(project, firstName)).vns?.source).toBe('#lang zh-CN\n' + original.vns?.source)
})

test('剧本和蓝图共享 LOR，格式化文档会整理原场景的节点', async ({ workspace: { editor, project } }) => {
  const sourceText = 'start 蓝图台词'
  const textKey = 'start.opening'
  const sceneName = 'start.lor'
  const original = await readLor(project, sceneName)
  expect(original.vns?.source).toBeUndefined()

  await selectScene(editor, 'start')
  await expect(blueprintNodes(editor).filter({ hasText: sourceText })).toBeVisible({ timeout: 20_000 })
  await expect(editor.locator('.baklava-connection')).toHaveCount(2)
  const scriptTab = editor.locator('.center-tab[data-workspace="script"]')
  await scriptTab.click()

  const script = editor.getByTestId('script-panel')
  const documentLines = script.locator('.script-editor-host .view-lines')
  const editMenu = editor.locator('.menu-item').filter({ hasText: '编辑' })
  const fileMenu = editor.locator('.menu-item').filter({ hasText: '文件' })
  const saveAction = editor.locator('.menu-dropdown-item').filter({ has: editor.getByText('保存', { exact: true }) })
  await expect(script).toBeVisible()
  await expect(script.locator('.script-current')).toHaveText(sceneName)
  await expect(documentLines).toContainText(sourceText)
  await expect(documentLines).toContainText(textKey)
  await script.getByRole('button', { name: '试跑', exact: true }).click()
  await expect(script.locator('.script-transcript li.dialogue')).toHaveText(sourceText)

  // 编译生成的剧本已经缩进正确，格式化仍会整理同一个 LOR 的蓝图坐标。
  await editMenu.click()
  await editor.getByText('格式化文档', { exact: true }).click()
  await fileMenu.click()
  await saveAction.click()
  await expect(script.locator('.script-dirty')).toHaveCount(0)
  const laidOut = await readLor(project, sceneName)
  const generated = laidOut.vns?.source ?? ''
  expect(generated).toContain(sourceText)
  expect(generated).toContain(textKey)
  expect(generated).not.toMatch(/^#lang\s/m)
  expect(generated).toMatch(/^end$/m)
  const arrangedLine = laidOut.nodes.find(node => node.data.textKey === textKey)
  expect(arrangedLine?.id).toBe('start-line')
  expect(arrangedLine?.position).not.toEqual(original.nodes.find(node => node.id === 'start-line')?.position)
  await expect(fs.stat(path.join(project, 'Assets', 'Scripts', 'start.vns'))).rejects.toMatchObject({ code: 'ENOENT' })

  async function replaceSource(text: string) {
    await documentLines.click({ position: { x: 30, y: 12 } })
    await editor.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
    await editor.keyboard.insertText(text)
  }

  const chinese = '旁白: 中文模式试跑。\n结束游戏\n'
  await replaceSource(chinese)
  await script.locator('.script-status-toggle').click()
  await expect(script.locator('.script-issues li.error').first()).toContainText('chinese-syntax-requires-language')
  await replaceSource('#lang zh-CN\n' + chinese)
  await script.getByRole('button', { name: '试跑', exact: true }).click()
  await expect(script.locator('.script-transcript li.dialogue')).toHaveText('中文模式试跑。')

  const dialogue = '改写同一个场景后立即预览。'
  const update = generated.replace(sourceText, dialogue)
  const unformatted = update.replace(/^end$/m, 'if 1 == 1\nNarrator: 格式化测试\nendif\nend')
  const updatedScript = unformatted.replace('\nNarrator: 格式化测试', '\n  Narrator: 格式化测试')
  await replaceSource(unformatted)
  await expect(script.locator('.script-dirty')).toBeVisible()
  const graphTab = editor.locator('.center-tab').filter({ hasText: '蓝图' })
  await graphTab.click()
  await editMenu.click()
  await expect(editor.getByText('格式化文档', { exact: true })).toHaveCount(0)
  await editMenu.click()
  await scriptTab.click()
  await expect(script.locator('.script-dirty')).toBeVisible()
  await editMenu.click()
  await editor.getByText('格式化文档', { exact: true }).click()
  await fileMenu.click()
  await saveAction.click()
  await expect(script.locator('.script-dirty')).toHaveCount(0)
  const graph = await readLor(project, sceneName)
  expect(graph.vns?.source).toBe(updatedScript)
  expect(graph.id).toBe('start')
  expect(graph.nodes).toContainEqual(expect.objectContaining({
    id: 'start-line',
    type: 'DialogueNode',
    data: expect.objectContaining({ text: dialogue, textKey }),
  }))

  await graphTab.click()
  await expect(selectedScene(editor)).toHaveText('start')
  await expect(blueprintNodes(editor).filter({ hasText: dialogue })).toBeVisible()
  await editor.locator('.toolbar-preview').click()
  await expect(editor.locator('.preview-popup-dialog .preview-text')).toContainText(dialogue)
  await editor.getByRole('button', { name: '关闭预览' }).click()
})

test('项目图片和音频可拖入蓝图和检查器并在预览中使用', async ({ workspace: { editor, project } }) => {
  await selectScene(editor, ASSET_SCENE)
  await expect(selectedScene(editor)).toHaveText(ASSET_SCENE)
  await expect(blueprintNodes(editor)).toHaveCount(5)
  await expect(editor.locator('.scene-loading-overlay')).toBeHidden()
  const projectPanel = editor.locator('.dock-bottom .project-panel')
  await projectPanel.locator('.project-tree').getByText('Media', { exact: true }).click()
  const image = projectPanel.locator('.asset-card').filter({ hasText: 'forest.png' })
  const audio = projectPanel.locator('.asset-card').filter({ hasText: 'ambience.wav' })
  await expect(image).toHaveAttribute('draggable', 'true')
  await expect(audio).toHaveAttribute('draggable', 'true')

  const imageNode = editor.locator('.baklava-node#asset-image:not(.fade-leave-active)')
  const audioNode = editor.locator('.baklava-node#asset-audio:not(.fade-leave-active)')
  const imageTitle = imageNode.locator('.visunovia-node-title .__title-text')
  const imageInput = editor.locator('.inspector-panel [data-resource-field="imagePath"] input')
  await imageTitle.click()
  await expect(imageInput).toHaveValue('')
  await image.dragTo(imageTitle)
  await expect(imageInput).toHaveValue('Assets/Media/forest.png')

  await audioNode.locator('.visunovia-node-title .__title-text').click()
  const audioField = editor.locator('.inspector-panel [data-resource-field="bgmPath"]')
  const audioInput = audioField.locator('input')
  await expect(audioInput).toHaveValue('')
  await image.dragTo(audioField)
  await expect(audioInput).toHaveValue('')
  await audio.dragTo(audioField)
  await expect(audioInput).toHaveValue('Assets/Media/ambience.wav')

  await editor.locator('.app-toolbar button[title="保存"]').click()
  const graphPath = path.join(project, 'Settings', 'Editor', ASSET_SCENE + '.scenegraph.json')
  await expect.poll(async () => {
    try {
      const graph = JSON.parse(await fs.readFile(graphPath, 'utf8'))
      return graph.nodes.filter((node: { id: string }) => ['asset-image', 'asset-audio'].includes(node.id))
        .map((node: { data: { imagePath?: string; bgmPath?: string } }) => node.data.imagePath || node.data.bgmPath)
    } catch {
      return []
    }
  }).toEqual(['Assets/Media/forest.png', 'Assets/Media/ambience.wav'])

  await editor.locator('.toolbar-preview').click()
  const preview = editor.locator('.preview-popup-dialog')
  await expect(preview.locator('.preview-text')).toContainText('资源预览检查')
  await expect.poll(() => preview.locator('img.preview-background').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  const bgm = preview.locator('audio')
  await expect(bgm).toHaveAttribute('src', /Assets\/Media\/ambience\.wav/)
  await expect.poll(() => bgm.evaluate(node => (node as HTMLAudioElement).readyState)).toBeGreaterThan(0)
  await editor.getByRole('button', { name: '关闭预览' }).click()
})
