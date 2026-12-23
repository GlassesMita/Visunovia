import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const { compileVns } = require(path.resolve('Visunovia.Editor/src/script/vnsCompile.mjs'))

function scene(id: string, steps: Array<[string, Record<string, unknown>]>) {
  const nodes = steps.map(([type, data], index) => ({
    id: id + index, type, data, position: { x: index * 270, y: 0 },
  }))
  return {
    id, nodes,
    connections: nodes.slice(1).map((node, index) => ({
      id: id + '-edge-' + index,
      from: { nodeId: nodes[index].id, port: 'execOut' },
      to: { nodeId: node.id, port: 'execIn' },
    })),
  }
}

test('动态说话人经蓝图保存和重开后仍跟随角色，换场清空立绘，手动选槽解除绑定', async ({}, testInfo) => {
  test.setTimeout(90_000)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-editor-playback-'))
  const userData = path.join(root, 'profile')
  const project = path.join(root, 'project')
  const scripts = path.join(project, 'Scripts', 'Main')
  const start = path.join(scripts, 'start.lor')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    await fs.mkdir(userData)
    await fs.mkdir(scripts, { recursive: true })
    await fs.mkdir(path.join(project, 'Assets', 'Characters'), { recursive: true })
    await fs.writeFile(path.join(project, 'Assets', 'Characters', 'alice.png'), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4S8AAAAASUVORK5CYII=', 'base64',
    ))
    await fs.writeFile(path.join(userData, 'editor-settings.json'), JSON.stringify({ Language: 'zh-CN' }))
    await fs.writeFile(path.join(project, 'Project.tlor'), '<project><metadata><title>Playback</title></metadata><entryScene>start</entryScene></project>')
    const compiled = compileVns('show Alice left\nAlice: Before\nend')
    const line = compiled.graph.nodes.find((node: { type: string }) => node.type === 'DialogueNode').data
    expect(line).toMatchObject({ speakerSlot: '1', speakerCharacterId: 'Alice' })
    // 实际登场顺序与编译时不同。错误的离场名能检测到预览只更新立绘、没有同步运行时的情况。
    await fs.writeFile(start, JSON.stringify(scene('start', [
      ['StartNode', {}],
      ['CharacterControlNode', { characterControlsJson: JSON.stringify([
        { slot: '1', mode: 'show', character: 'Bob' },
        { slot: '4', mode: 'show', character: 'Alice', sprite: 'alice.png', position: 'left' },
      ]) }],
      ['CharacterControlNode', { characterControlsJson: JSON.stringify([
        { slot: '4', mode: 'move', position: 'left', toPosition: 'right', sfx: 'step.wav' },
        { slot: '4', mode: 'expression', expressionIcon: 'Assets/Characters/alice.png', expressionDuration: 5 },
      ]) }],
      ['DialogueNode', { speakerCharacterId: line.speakerCharacterId, ...line, unmanagedCharacter: 'Offstage' }],
      ['CharacterControlNode', { characterControlsJson: JSON.stringify([
        { slot: '4', mode: 'exitRight', duration: 0.5 },
      ]) }],
      ['DialogueNode', { speakerSlot: '4', text: 'Exited' }],
      ['EndNode', { eventType: 'jump_to_scene', sceneId: 'second' }],
    ])))
    await fs.writeFile(path.join(scripts, 'second.lor'), JSON.stringify(scene('second', [
      ['StartNode', {}], ['DialogueNode', { speakerSlot: '4', text: 'Next' }], ['EndNode', { eventType: 'end_game' }],
    ])))
    const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
    const args = executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]
    const env = { ...process.env, VISUNOVIA_BACKEND_PORT: String(33170 + testInfo.parallelIndex) }
    delete env.ELECTRON_RUN_AS_NODE
    app = await electron.launch({ executablePath, args: [...args, `--user-data-dir=${userData}`], env })
    const welcome = await app.firstWindow()
    await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 20_000 })
    await welcome.evaluate((dir) => window.visunoviaDesktop!.openProjectFromWelcome(dir), project)
    const findEditor = () => app!.windows().find(page => page.url().includes('?project='))
    await expect.poll(() => Boolean(findEditor()), { timeout: 25_000 }).toBe(true)
    const editor = findEditor()!
    const selectDialogue = async () => {
      const item = editor.locator('.hierarchy-panel .node-item.DialogueNode').first()
      await expect(item).toBeVisible()
      if (!await item.evaluate(node => node.classList.contains('selected'))) await item.click()
      await expect(editor.locator('.inspector-panel .dialogue-preview-speaker')).toHaveText('Alice')
    }
    const save = editor.locator('.app-toolbar button[title="保存"]')
    const readNode = async (type: string) => JSON.parse(await fs.readFile(start, 'utf8')).nodes
      .find((node: { type: string }) => node.type === type)
    const readLine = async () => (await readNode('DialogueNode')).data
    const originalBinding = { text: 'Before', speakerCharacterId: 'Alice', speakerSlot: '1' }
    await test.step('只修改结束节点，保存时保留未编辑对白的角色绑定', async () => {
      await editor.locator('.hierarchy-panel .node-item.EndNode').click()
      const eventType = editor.locator('.inspector-panel select').filter({ has: editor.locator('option[value="jump_to_scene"]') })
      for (const value of ['end_game', 'jump_to_scene']) {
        await eventType.selectOption(value)
        await save.click()
        await expect.poll(async () => (await readNode('EndNode')).data.eventType).toBe(value)
        expect(await readLine()).toMatchObject(originalBinding)
      }
    })
    await test.step('只拖动起点，等待定时自动保存，确认角色绑定未丢失', async () => {
      const original = await readNode('StartNode')
      const title = editor.locator('#start0 .visunovia-node-title')
      await expect(title).toHaveCount(1)
      await title.hover()
      const bounds = (await title.boundingBox())!
      await editor.mouse.down()
      await editor.mouse.move(bounds.x + bounds.width / 2 + 40, bounds.y + bounds.height / 2 + 55, { steps: 8 })
      await editor.mouse.up()
      // 走首选项窗口使用的消息和真实定时器，等待磁盘上坐标变化，不点保存按钮。
      await editor.evaluate(() => window.postMessage({
        type: 'visunovia:settings-saved', settings: { autoSave: true, autoSaveInterval: 10 },
      }, window.location.origin))
      await expect.poll(async () => (await readNode('StartNode')).position, { timeout: 20_000 }).not.toEqual(original.position)
      expect(await readLine()).toMatchObject(originalBinding)
    })
    await selectDialogue()
    await editor.locator('.inspector-panel').getByRole('textbox', { name: '文本', exact: true }).fill('After')
    await save.click()
    await expect.poll(readLine).toMatchObject({ text: 'After', speakerCharacterId: 'Alice', speakerSlot: '1' })

    // 通过场景选择器重新读盘。导入成功后页面会清除 URL 中的项目路径。
    const sceneSelector = editor.locator('.scene-quick-open .native-free-select__value')
    for (const id of ['second', 'start']) {
      await sceneSelector.click()
      await editor.getByRole('option', { name: id, exact: true }).click()
      await expect(sceneSelector).toContainText(id)
      await expect(editor.locator('.hierarchy-panel .node-item.CharacterControlNode')).toHaveCount(id === 'start' ? 3 : 0)
    }
    await selectDialogue()
    await editor.evaluate(() => {
      const original = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function () {
        if (!this.src.endsWith('/step.wav')) return original.call(this)
        document.body.dataset.steps = String(Number(document.body.dataset.steps || 0) + 1)
        return Promise.resolve()
      }
    })
    await editor.locator('.toolbar-preview').click()
    const preview = editor.locator('.preview-stage')
    await expect(preview.locator('.preview-text')).toHaveText('After')
    await expect(preview.locator('.preview-speaker')).toHaveText('Alice')
    await expect(preview.locator('.preview-character-right[alt="Alice"]')).toHaveAttribute('src', /alice\.png$/)
    await expect(editor.locator('body')).toHaveAttribute('data-steps', '1')
    await expect(preview.locator('.preview-expression-icon')).toHaveAttribute('src', /alice\.png$/)
    await preview.locator('.preview-dialogue').click()
    await expect(preview.locator('.preview-text')).toHaveText('Exited')
    await expect(preview.locator('.preview-character')).toHaveCount(0)
    await expect(preview.locator('.preview-speaker')).toHaveCount(0)
    await expect(preview.locator('.preview-expression-icon')).toHaveCount(0)
    await preview.locator('.preview-dialogue').click()
    await expect(preview.locator('.preview-text')).toHaveText('Next')
    await expect(preview.locator('.preview-character')).toHaveCount(0)
    await expect(preview.locator('.preview-speaker')).toHaveCount(0)
    await editor.locator('.preview-popup-close').click()
    await editor.locator('.inspector-panel select.prop-select:visible').selectOption('4')
    await expect(editor.locator('.inspector-panel .dialogue-preview-speaker')).toHaveText('角色 4')
    await save.click()
    await expect.poll(async () => (await readLine()).speakerSlot).toBe('4')
    expect((await readLine()).speakerCharacterId).toBeUndefined()
  } finally {
    await app?.close()
    await fs.rm(root, { recursive: true, force: true })
  }
})
