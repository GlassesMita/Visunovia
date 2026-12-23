import { _electron as electron, expect, test } from '@playwright/test'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

const { packProject } = require(path.resolve('apps/player-desktop/lib/vnpkg.cjs'))
const { openSource } = require(path.resolve('apps/player-desktop/lib/source.cjs'))

function silentWav() {
  const sampleRate = 8000
  const dataBytes = 1600
  const wav = Buffer.alloc(44 + dataBytes)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(dataBytes, 40)
  return wav
}

test('generates, previews, and saves a dialogue voice through the editor', async ({}, testInfo) => {
  test.setTimeout(90_000)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-editor-voice-'))
  const project = path.join(root, 'Voice Project')
  const userData = path.join(root, 'user-data')
  const scene = path.join(project, 'Scripts', 'Main', 'start.lor')
  const referenceAudio = path.join(root, '参考音频.wav')
  const line = '今晚一起去看星星吧。'
  const transcript = '很久以前，我们也在这里看过星星。'
  const requests: Array<{ url?: string; method?: string; payload: unknown }> = []
  const wav = silentWav()
  let schemaAvailable = true
  const mock = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/openapi.json') {
      if (!schemaAvailable) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ openapi: '3.1.0', paths: { '/tts': { post: {} } } }))
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    requests.push({ url: request.url, method: request.method, payload })
    if (requests.length === 1) {
      response.writeHead(400, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ message: 'Reference audio rejected' }))
      return
    }
    response.writeHead(200, { 'Content-Type': 'audio/wav' })
    response.end(wav)
  })

  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    await fs.mkdir(userData)
    await fs.mkdir(path.dirname(scene), { recursive: true })
    await fs.mkdir(path.join(project, 'Assets', 'Voices'), { recursive: true })
    await fs.writeFile(referenceAudio, wav)
    await fs.writeFile(path.join(userData, 'editor-settings.json'), JSON.stringify({ Language: 'zh-CN' }))
    await fs.writeFile(path.join(project, 'Project.tlor'), '<project><metadata><title>Voice Project</title></metadata><entryScene>start</entryScene></project>')
    await fs.writeFile(scene, JSON.stringify({
      id: 'start',
      nodes: [
        { id: 'start', type: 'StartNode', position: { x: 10, y: 10 }, data: {} },
        { id: 'line', type: 'DialogueNode', position: { x: 250, y: 10 }, data: { text: line, voiceCount: 0 } },
        { id: 'end', type: 'EndNode', position: { x: 500, y: 10 }, data: { eventType: 'end_game' } },
      ],
      connections: [['start', 'line'], ['line', 'end']].map(([from, to]) => ({
        id: `${from}-${to}`, from: { nodeId: from, port: 'execOut' }, to: { nodeId: to, port: 'execIn' },
      })),
    }))

    mock.listen(0, '127.0.0.1')
    await once(mock, 'listening')
    const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
    const args = executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]
    const env = {
      ...process.env,
      VISUNOVIA_BACKEND_PORT: String(33050 + testInfo.parallelIndex),
      VISUNOVIA_GPT_SOVITS_URL: `http://127.0.0.1:${(mock.address() as AddressInfo).port}`,
    }
    delete env.ELECTRON_RUN_AS_NODE
    app = await electron.launch({ executablePath, args: [...args, `--user-data-dir=${userData}`], env })
    const welcome = await app.firstWindow()
    await expect(welcome.locator('.wm-overlay')).toBeVisible({ timeout: 20_000 })
    await welcome.evaluate((projectPath) => window.visunoviaDesktop!.openProjectFromWelcome(projectPath), project)
    const findEditor = () => app!.windows().find((page) => page.url().includes('?project='))
    await expect.poll(() => Boolean(findEditor()), { timeout: 25_000 }).toBe(true)
    const editor = findEditor()!
    await editor.locator('.hierarchy-panel .node-item.DialogueNode').click()

    const openGenerator = editor.getByRole('button', { name: '生成配音', exact: true })
    const dialog = editor.getByRole('dialog', { name: 'GPT-SoVITS 配音' })
    await openGenerator.click()
    await expect(dialog.getByText('GPT-SoVITS 已就绪。', { exact: true })).toBeVisible()
    await expect(dialog.getByLabel('配音文本', { exact: true })).toHaveValue(line)
    await dialog.getByLabel('参考音频路径', { exact: true }).fill(referenceAudio)
    await dialog.getByLabel('参考音频文本', { exact: true }).fill(transcript)
    await dialog.getByLabel('文本语言', { exact: true }).selectOption('zh')
    await dialog.getByLabel('参考音频语言', { exact: true }).selectOption('zh')
    await expect(dialog.getByLabel('语音槽位', { exact: true })).toHaveValue('1')
    const submit = dialog.getByRole('button', { name: '生成并关联', exact: true })
    await submit.click()
    await expect(dialog.getByRole('alert')).toBeVisible()
    expect(await fs.readdir(path.join(project, 'Assets', 'Voices'))).toEqual([])
    await submit.click()

    const preview = dialog.locator('audio')
    await expect(preview).toBeVisible()
    await expect.poll(() => preview.evaluate((element: HTMLAudioElement) => element.duration)).toBeCloseTo(0.1)
    await dialog.getByRole('button', { name: '完成', exact: true }).click()
    await expect(dialog).toBeHidden()
    await editor.locator('.app-toolbar button[title="保存"]').click()

    const readLine = async () => {
      const graph = JSON.parse(await fs.readFile(scene, 'utf8'))
      return graph.nodes.find((node: { id: string }) => node.id === 'line')!.data
    }
    await expect.poll(async () => (await readLine()).voice1).toMatch(/^generated-[0-9a-f-]+\.wav$/)
    const firstVoice = await readLine()
    expect(Number(firstVoice.voiceCount)).toBe(1)
    expect(firstVoice.text).toBe(line)
    expect(await fs.readFile(path.join(project, 'Assets', 'Voices', firstVoice.voice1))).toEqual(wav)

    schemaAvailable = false
    await openGenerator.click()
    await expect(dialog.getByText('尚未确认 GPT-SoVITS 已就绪。', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '安装或启动 GPT-SoVITS' })).toHaveCount(0)
    await expect(dialog.getByLabel('参考音频路径', { exact: true })).toHaveValue(referenceAudio)
    await expect(dialog.getByLabel('参考音频文本', { exact: true })).toHaveValue(transcript)
    await dialog.getByLabel('语音槽位', { exact: true }).selectOption('1')
    await expect(submit).toBeDisabled()
    await dialog.getByLabel('语音槽位', { exact: true }).selectOption('2')
    await submit.click()
    await dialog.getByRole('button', { name: '完成', exact: true }).click()
    await editor.locator('.app-toolbar button[title="保存"]').click()
    await expect.poll(async () => (await readLine()).voice2).toMatch(/^generated-[0-9a-f-]+\.wav$/)
    const secondVoice = await readLine()
    expect(Number(secondVoice.voiceCount)).toBe(2)
    expect(secondVoice.voice1).toBe(firstVoice.voice1)
    expect(secondVoice.voice2).not.toBe(firstVoice.voice1)
    expect(await fs.readFile(path.join(project, 'Assets', 'Voices', secondVoice.voice2))).toEqual(wav)

    const packagePath = path.join(root, 'voices.vnpkg')
    await packProject({ projectDir: project, outputPath: packagePath })
    const packagedPlayer = await openSource({ packagePath })
    try {
      const packedScene = await packagedPlayer.readScene('start')
      expect(packedScene.nodes.find((node: { id: string }) => node.id === 'line')?.data).toMatchObject({
        voice1: secondVoice.voice1, voice2: secondVoice.voice2,
      })
      expect(await packagedPlayer.readAsset(`Assets/Voices/${secondVoice.voice1}`)).toEqual(wav)
      expect(await packagedPlayer.readAsset(`Assets/Voices/${secondVoice.voice2}`)).toEqual(wav)
    } finally {
      await packagedPlayer.close()
    }

    expect(requests).toHaveLength(3)
    for (const request of requests) {
      expect(request).toMatchObject({
        method: 'POST', url: '/tts', payload: {
          text: line, text_lang: 'zh', ref_audio_path: referenceAudio,
          prompt_text: transcript, prompt_lang: 'zh', media_type: 'wav', streaming_mode: false,
        },
      })
    }

    if (process.platform === 'win32') {
      await app.evaluate(({ shell }) => {
        delete process.env.VISUNOVIA_GPT_SOVITS_URL
        const state = { ready: false, opened: [] as string[] }
        ;(globalThis as any).__voiceServiceTest = state
        const originalFetch = globalThis.fetch
        globalThis.fetch = (input, options) => {
          if (String(input) !== 'http://127.0.0.1:9880/openapi.json') return originalFetch(input, options)
          return Promise.resolve(state.ready
            ? Response.json({ openapi: '3.1.0', paths: { '/tts': { post: {} } } })
            : new Response(null, { status: 503 }))
        }
        shell.openPath = async (filePath) => {
          state.opened.push(filePath)
          return ''
        }
      })
      await openGenerator.click()
      const launch = dialog.getByRole('button', { name: '安装或启动 GPT-SoVITS' })
      await expect(launch).toBeVisible()
      await launch.click()
      await expect(dialog.getByText('启动器已打开。安装和启动进度会显示在终端窗口中。', { exact: true })).toBeVisible()
      const expectedPath = executablePath
        ? path.join(path.dirname(executablePath), 'Start-GPT-SoVITS.cmd')
        : path.resolve('scripts', 'Start-GPT-SoVITS.cmd')
      const opened = await app.evaluate(() => {
        const state = (globalThis as any).__voiceServiceTest
        state.ready = true
        return state.opened as string[]
      })
      expect(opened).toEqual([expectedPath])
      await expect(dialog.getByText('GPT-SoVITS 已就绪。', { exact: true })).toBeVisible({ timeout: 12_000 })
      await expect(launch).toHaveCount(0)
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
    }
  } finally {
    for (const window of app?.windows() || []) {
      await window.evaluate(() => {
        const graph = (globalThis as any).__pinia?._s.get('nodeGraph')
        if (graph) graph.isDirty = false
      }).catch(() => {})
    }
    await app?.close().catch(() => {})
    await new Promise<void>((resolve) => mock.close(() => resolve()))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
