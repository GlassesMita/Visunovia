import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const repo = path.resolve(__dirname, '..')
const { exportWeb } = require('../apps/player-desktop/lib/exportWeb.cjs')
const { contentTypeFor } = require('../apps/player-desktop/lib/source.cjs')

test('static browser distribution plays from a subfolder and persists saves', async ({ page }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-web-e2e-'))
  const projectDir = path.join(root, 'project')
  const outputDir = path.join(root, 'release')
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/game/')) { response.writeHead(404).end(); return }
    const relative = decodeURIComponent(url.pathname.slice('/game/'.length)) || 'index.html'
    try {
      const file = path.join(outputDir, relative)
      const content = await fs.readFile(file)
      response.writeHead(200, { 'Content-Type': contentTypeFor(relative) }).end(content)
    } catch {
      response.writeHead(404).end()
    }
  })
  try {
    execFileSync(process.execPath, [path.join(repo, 'scripts/make-sample-project.cjs'), projectDir])
    const sceneFile = path.join(projectDir, 'Scripts', 'Main', 'start.lor')
    const graph = JSON.parse(await fs.readFile(sceneFile, 'utf8'))
    const sprite = 'Assets/Characters/ayase/normal.png'
    function addControls(after: string, controls: object[]) {
      const id = 'effect-' + after
      const edge = graph.connections.find((entry: any) => entry.from.nodeId === after)
      graph.nodes.push({ id, type: 'CharacterControlNode', data: { characterControlsJson: JSON.stringify(controls) } })
      graph.connections.push({ id: 'out-' + id, from: { nodeId: id, port: 'execOut' }, to: edge.to })
      edge.to = { nodeId: id, port: 'execIn' }
    }
    addControls('ctrl', [
      { slot: '1', mode: 'rotate180', duration: 2 },
      { slot: '1', mode: 'expression', expressionBalloon: sprite, expressionIcon: sprite, expressionDuration: 2 },
    ])
    addControls('d1', [{ slot: '1', mode: 'exitRight', duration: 0.8 }])
    await fs.writeFile(sceneFile, JSON.stringify(graph))
    const themeDirectory = path.join(projectDir, 'UI', 'Theme')
    await fs.writeFile(path.join(themeDirectory, 'dialogue.js'), `
if (typeof document === 'undefined') visunovia.setThemeClass('legacy-web')
`)
    await fs.writeFile(path.join(themeDirectory, 'index.html'), '<!-- legacy template placeholder -->')
    await exportWeb({ projectDir, outputDir, rendererDir: process.env.VISUNOVIA_TEST_WEB_RENDERER })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const url = `http://127.0.0.1:${port}/game/?fast=1`
    await page.goto(url)
    await expect(page.getByTestId('game-title')).toHaveText('放学后的方程式')
    await expect(page.locator('.vn-root')).toHaveClass(/\blegacy-web\b/)
    const themeAsset = (name: string) => page.request.get(new URL(`web-project/content/UI/Theme/${name}`, url).href)
    const [scriptAsset, markupAsset, cssAsset, releaseData] = await Promise.all([
      themeAsset('dialogue.js'),
      themeAsset('index.html'),
      themeAsset('theme.css'),
      page.request.get(new URL('web-project/data.json', url).href),
    ])
    expect(scriptAsset.status()).toBe(404)
    expect(markupAsset.status()).toBe(404)
    expect(cssAsset.ok()).toBe(true)
    expect(await releaseData.json()).toMatchObject({
      manifest: {
        theme: {
          js: expect.stringContaining('legacy-web'),
          html: '<!-- legacy template placeholder -->',
          css: expect.stringContaining('#2e6e4e'),
        },
      },
    })
    await page.getByTestId('title-settings').click()
    await page.getByTestId('player-language').selectOption('zh-CN')
    await page.getByTestId('prefs-screen').locator('.vn-close').click()
    await page.getByTestId('start-button').click()
    await expect(page.getByTestId('dialogue-text')).toHaveText('早安，绫濑同学。（本地化）')
    await expect(page.locator('.vn-character')).toHaveCSS('animation-name', 'vn-rotate180')
    await expect(page.locator('.vn-expression img')).toHaveCount(2)
    await page.locator('.vn-dialogue-text').click()
    await expect(page.locator('.vn-character')).toHaveCSS('animation-name', 'vn-exitright')
    await expect(page.locator('.vn-expression')).toHaveCount(0)
    await expect(page.locator('.vn-character')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('visunovia:game:')).length)).toBe(1)
    await page.reload()
    await page.getByTestId('title-load').click()
    await expect(page.getByTestId('save-slot-auto')).toBeVisible()
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await fs.rm(root, { recursive: true, force: true })
  }
})
