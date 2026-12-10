const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { existsSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { chromium } = require('playwright')
const ts = require('../Visunovia.Player/node_modules/typescript')
const { createPlayerServer } = require('../apps/player-desktop/lib/contentServer.cjs')

test('Player interface uses scoped styles and an opaque, bounded script worker', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-interface-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { default: sandboxPlugin } = await import('../Visunovia.Shared/playerInterfaceSandboxPlugin.mjs')
  let sandbox
  sandboxPlugin().generateBundle.call({ emitFile(asset) { sandbox = asset } })
  const runtime = await fs.readFile(path.join(__dirname, '../Visunovia.Shared/playerInterfaceRuntime.ts'), 'utf8')
  const moduleCode = ts.transpileModule(runtime, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020 },
  }).outputText
  await Promise.all([
    fs.writeFile(path.join(root, sandbox.fileName), sandbox.source),
    fs.writeFile(path.join(root, 'index.html'), '<!doctype html><script type="module" src="/interface-runtime.js"></script><main></main>'),
    fs.writeFile(path.join(root, 'interface-runtime.js'), `${moduleCode}\nObject.assign(window, { mountPlayerInterfaceStyles, createPlayerInterfaceScript, createLegacyPlayerThemeScript })`),
  ])

  const source = { kind: 'project', savesDir: path.join(root, 'saves') }
  const server = await createPlayerServer({ staticRoot: root, source })
  t.after(() => server.close())
  const browser = await chromium.launch(existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' })
  t.after(() => browser.close())

  const page = await browser.newPage()
  const requests = []
  page.on('request', (request) => requests.push(new URL(request.url()).pathname))
  const parent = await page.goto(server.url)
  assert.match(parent.headers()['content-security-policy'], /frame-src [^;]+\/player-interface-sandbox\.html/)
  const sandboxResponse = await page.request.get(new URL(sandbox.fileName, server.url).href)
  assert.equal(sandboxResponse.headers()['x-frame-options'], 'SAMEORIGIN')
  assert.match(sandboxResponse.headers()['content-security-policy'], /sandbox allow-scripts/)
  assert.match(await sandboxResponse.text(), /connect-src 'none'/)
  await page.waitForFunction(() => typeof window.createPlayerInterfaceScript === 'function')

  const cssResult = await page.evaluate(() => {
    const wrapper = document.querySelector('main')
    const shadow = wrapper.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<div><p data-vn-element="dialogue">Dialogue</p></div><p data-vn-element="dialogue">Outside</p>'
    const outside = shadow.lastElementChild
    const root = shadow.firstElementChild
    const target = root.firstElementChild
    const previousColor = getComputedStyle(outside).color
    const css = `
      @import '/import.css';
      @font-face { font-family: OptionalFont; src: url('/font.woff2'); }
      :scope { --vn-ui-color: rgb(12, 34, 56); }
      @supports (display: grid) {
        [data-vn-element="dialogue"] { color: var(--vn-ui-color); }
      }
      [data-vn-element="dialogue"] {
        background-image: url('/background.png');
        border-image-source: image-set('/border.png' 1x);
        list-style-image: u\\72l('/list.png');
        --vn-ui-image: url('/variable.png');
      }
    `
    const handle = window.mountPlayerInterfaceStyles(root, css)
    const scopedColor = getComputedStyle(target).color
    const outsideColor = getComputedStyle(outside).color
    const background = getComputedStyle(target).backgroundImage
    handle.dispose()
    return { ...handle, dispose: undefined, scopedColor, outsideColor, previousColor, background, restored: getComputedStyle(target).color }
  })
  assert.equal(cssResult.supported, true)
  assert.equal(cssResult.scopedColor, 'rgb(12, 34, 56)')
  assert.equal(cssResult.outsideColor, cssResult.previousColor)
  assert.equal(cssResult.background, 'none')
  assert.equal(cssResult.restored, cssResult.previousColor)
  assert.ok(cssResult.rejected >= 5)

  const scriptResult = await page.evaluate(() => new Promise((resolve) => {
    const handle = window.createPlayerInterfaceScript(`
      if (state.screen === 'stage' && typeof document === 'undefined' && typeof process === 'undefined'
        && typeof fetch === 'undefined' && typeof Worker === 'undefined' && typeof indexedDB === 'undefined'
        && typeof visunovia === 'undefined') {
        visunoviaUI.setClass('stage-ready')
        visunoviaUI.setStyles('dialogue', { opacity: 0.8, unsupported: {} })
      }
    `, (result) => { handle.dispose(); resolve(result) }, (error) => resolve({ error }))
    handle.update({ screen: 'stage', overlay: null })
  }))
  assert.deepEqual(scriptResult, { className: 'stage-ready', styles: [{ id: 'dialogue', styles: { opacity: 0.8 } }] })

  const legacyResult = await page.evaluate(() => new Promise((resolve) => {
    const snapshot = { screen: 'title', overlay: '', title: 'Legacy theme', version: '1.2', booted: true }
    window.createLegacyPlayerThemeScript(`
      if (visunovia.game.screen === 'title' && visunovia.game.booted
        && visunovia.game.manifest.title === 'Legacy theme' && visunovia.game.manifest.version === '1.2'
        && Object.isFrozen(visunovia.game) && Object.isFrozen(visunovia.game.manifest)
        && typeof document === 'undefined' && typeof fetch === 'undefined'
        && typeof process === 'undefined' && typeof visunovia.client.setPrefs === 'undefined') {
        visunoviaUI.setThemeClass('old-class')
        visunovia.setThemeClass('  legacy-night   legacy-contrast  ')
        visunovia.client.startGame()
      }
    `, snapshot, resolve, (error) => resolve({ error }))
  }))
  assert.equal(legacyResult.className, 'legacy-night legacy-contrast')
  assert.equal(legacyResult.action, 'startGame')
  assert.equal(await page.locator('iframe').count(), 0)
  assert.deepEqual(requests.filter((url) => /import\.css|\.woff2|\.png/.test(url)), [])

  const timeout = await page.evaluate(() => new Promise((resolve) => {
    const handle = window.createPlayerInterfaceScript('while (true) {}', () => resolve('unexpected'), resolve)
    handle.update({ screen: 'title' })
  }))
  assert.equal(timeout, 'timeout')
  assert.equal(await page.locator('iframe').count(), 0)
})
