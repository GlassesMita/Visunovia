'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { crc32 } = require('node:zlib')
const { fileAt } = require('../apps/player-desktop/lib/nativeProject.cjs')
const { readNativeTheme } = require('../apps/player-desktop/lib/nativeTheme.cjs')

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

// Minimal sfnt directory, sufficient for static inspection. DirectWrite
// validates the actual font when loading the collection in the native player.
function font(otf = false) {
  const data = Buffer.alloc(32)
  data.writeUInt32BE(otf ? 0x4f54544f : 0x00010000)
  data.writeUInt16BE(1, 4)
  data.write('head', 12)
  data.writeUInt32BE(28, 20)
  data.writeUInt32BE(4, 24)
  return data
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-theme-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  function put(relative, bytes) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
  }
  return {
    root, put,
    css: value => put('UI/Theme/theme.css', value),
    async read() {
      const warnings = []
      return { ...await readNativeTheme(root, fileAt, warnings), warnings }
    },
  }
}

test('empty, web-only and unsupported themes leave the native defaults intact', async t => {
  const f = fixture(t)
  assert.deepEqual(await f.read(), { theme: undefined, entries: [], warnings: [] })
  f.css('.custom { transform: scale(2) }')
  assert.match((await f.read()).warnings.join(), /默认主题/)
  f.put('UI/index.html', '<script>throw new Error()</script>')
  f.put('UI/Theme/dialogue.js', 'throw new Error()')
  f.css(':root { --vn-unknown: red; --vn-stage-dialogue-bg: url(example.js); }')
  const { theme, entries, warnings } = await f.read()
  assert.equal(theme, undefined)
  assert.deepEqual(entries, [])
  assert.match(warnings.join(), /UI/)
})

test('stage tokens, dialogue aliases and older accent colors share the web player precedence', async t => {
  const f = fixture(t)
  f.css([
    ':root { --vn-accent: #123; --vn-accent-hover: #4567; --vn-stage-bg: transparent;',
    '--vn-stage-text: #888; --vn-stage-dialogue-accent: #caf; --vn-stage-dialogue-radius: 7px;',
    '--vn-stage-font: "中文字体", Microsoft YaHei UI, sans-serif; --vn-stage-font-size: 15px;',
    '--tone: 255 0 50%; --vn-dialogue-text: rgb(var(--tone) / 50%);',
    '--vn-dialogue-background: var(--missing, rgba(20,14,14,.92));',
    '--vn-dialogue-accent: var(--custom, var(--missing)); --custom: #AB12CDEF;',
    '--vn-dialogue-radius: 0; --vn-dialogue-opacity: 75% }',
    '/* :root { --vn-stage-text: white; } */',
    '.hover { --vn-stage-font-size: 50px; }',
    '@media (width: 600px) { :root { --vn-dialogue-opacity: 0; } }',
  ].join('\n'))
  assert.deepEqual(await f.read(), {
    theme: {
      colors: { background: '#00000000', text: '#ff008080', 'dialogue-bg': '#140e0eeb',
        'dialogue-accent': '#ab12cdef', 'choice-hover': '#44556677' },
      radius: 0, opacity: 0.75, fontSize: 15, families: ['中文字体', 'Microsoft YaHei UI'],
    },
    warnings: [], entries: [],
  })
  f.css(':root { --vn-accent: #abc; --vn-accent-hover: #121e31; }')
  assert.deepEqual((await f.read()).theme.colors, { 'dialogue-accent': '#aabbccff', 'choice-hover': '#121e31ff' })
})

test('only referenced fonts and supported local or embedded PNG skins become package entries', async t => {
  const f = fixture(t)
  f.put('UI/Fonts/样例.ttf', font())
  f.put('UI/Fonts/unused.otf', font(true))
  f.put('UI/Theme/menu bar.png', png)
  const inline = 'data:image/png;base64,' + png.toString('base64')
  f.css([
    "@font-face { font-family: 'Other'; src: url('Fonts/unused.otf') }",
    "@font-face { font-family: 'Demo'; src: url('Fonts/样例.ttf') format('truetype'); }",
    ":root { --vn-stage-font: 'Demo', Other;",
    '--vn-stage-skin-dialogue: url(' + inline + ');',
    '--vn-stage-skin-logo: url("' + inline + '");',
    '--vn-stage-skin-menu-bar: url("UI/Theme/menu%20bar.png");',
    '--vn-stage-skin-unsupported: url(' + inline + '); }',
  ].join('\n'))
  const { theme, entries, warnings } = await f.read()
  assert.deepEqual(warnings, [])
  assert.deepEqual(theme, {
    families: ['Demo', 'Other'], fontFile: 'Theme/font.ttf',
    skins: { dialogue: 'Theme/dialogue.png', 'menu-bar': 'Theme/menu-bar.png', logo: 'Theme/logo.png' },
  })
  assert.deepEqual(entries, [{ relative: theme.fontFile, data: font() },
    ...Object.values(theme.skins).map(relative => ({ relative, data: png }))])
  f.css("@font-face { font-family: Other; src: url('Fonts/unused.otf') } :root { --vn-stage-font: Other; }")
  assert.deepEqual((await f.read()).entries, [{ relative: 'Theme/font.otf', data: font(true) }])
  f.css(':root { --vn-stage-font: Other }')
  assert.deepEqual((await f.read()).entries, [])
})

test('the stage, quick menu and history skins are packaged as 32 separate validated PNG entries', async t => {
  const f = fixture(t)
  const names = [
    'dialogue', 'vignette', 'name-tag', 'attribute-tag', 'deco', 'deco-left', 'attr-deco-left', 'location',
    'end-icon', 'menu-bar', 'menu-deco', 'btn-hide', 'popup-panel', 'popup-btn', 'popup-hover', 'logo',
    ...['skip', 'auto', 'log', 'settings', 'menu'].flatMap(id => ['btn-' + id, 'btn-' + id + '-on']),
    ...['frame', 'paper', 'title', 'chain', 'btn', 'portrait'].map(id => 'log-' + id),
  ]
  f.put('UI/Theme/icons/portrait.png', png)
  f.css([
    ':root { --icon: url(data:image/png;base64,' + png.toString('base64') + ');',
    ...names.map(id => '--vn-stage-skin-' + id + ': var(--icon);'),
    '--vn-stage-skin-log-portrait: url(Theme/icons/portrait.png);',
    '--vn-stage-skin-unknown: var(--icon); }',
  ].join('\n'))
  const { theme, entries, warnings } = await f.read()
  assert.deepEqual(warnings, [])
  assert.equal(entries.length, 32)
  assert.deepEqual(theme.skins, Object.fromEntries(names.map(id => [id, 'Theme/' + id + '.png'])))
  assert.deepEqual(entries.map(entry => entry.relative).sort(), Object.values(theme.skins).sort())
  for (const entry of entries) assert.deepEqual(entry.data, png)
})

test('the extended menu requires all three valid skins and still warns about visible gallery buttons', async t => {
  const f = fixture(t)
  const layout = visible => f.put('UI/Theme/layout.json', JSON.stringify({ buttons: {
    settings: { label: '偏好设置' }, about: { label: '关于项目' }, gallery: { visible },
  } }))
  const keys = ['dialogue', 'vignette', 'btn-log']
  f.css(':root { ' + keys.map(key => '--vn-stage-skin-' + key + ': url(' + key + '.png);').join(' ') + ' }')
  layout(false)
  for (const key of keys) f.put('UI/' + key + '.png', png)
  assert.deepEqual((await f.read()).warnings, [])
  layout(true)
  assert.deepEqual((await f.read()).warnings, ['原生标题菜单暂不显示画廊按钮。'])
  layout(false)
  for (const key of keys) {
    f.put('UI/' + key + '.png', 'invalid')
    const { theme, warnings } = await f.read()
    assert(!Object.hasOwn(theme.skins, key))
    assert(warnings.some(message => message.includes(key)))
    assert(warnings.some(message => /设置、画廊和关于/.test(message)))
    f.put('UI/' + key + '.png', png)
  }
})

test('quick menu and history images share the stage pixel budget', async t => {
  const f = fixture(t)
  const full = Buffer.from(png)
  full.writeUInt32BE(4096, 16)
  full.writeUInt32BE(4096, 20)
  full.writeUInt32BE(crc32(full.subarray(12, 29)), 29)
  f.put('UI/full.png', full)
  f.put('UI/tiny.png', png)
  f.css(':root { --vn-stage-skin-dialogue: url(full.png); --vn-stage-skin-btn-skip-on: url(full.png); --vn-stage-skin-log-paper: url(tiny.png); }')
  const { entries, warnings } = await f.read()
  assert.equal(entries.length, 2)
  assert.match(warnings.join(), /超限.*log-paper/)
})

test('remote URLs, traversal, invalid assets, excessive dimensions and cyclic variables cannot create entries', async t => {
  const f = fixture(t)
  f.put('outside.png', png)
  f.put('UI/elsewhere.ttf', font())
  f.put('UI/Fonts/invalid.ttf', 'not a font')
  const large = Buffer.from(png)
  large.writeUInt32BE(9000, 16)
  large.writeUInt32BE(crc32(large.subarray(12, 29)), 29)
  f.put('UI/large.png', large)
  const corrupt = Buffer.from(png)
  corrupt[44] ^= 1
  f.put('UI/corrupt.png', corrupt)
  f.css([
    '@font-face { font-family: A; src: url(elsewhere.ttf) }',
    '@font-face { font-family: B; src: url(Fonts/invalid.ttf) }',
    ':root { --vn-stage-font: A, B; --a: var(--b); --b: var(--a); --vn-stage-text: var(--a);',
    '--vn-stage-skin-dialogue: url(https://example.invalid/remote.png);',
    '--vn-stage-skin-logo: url(%2e%2e/outside.png); --vn-stage-skin-name-tag: url(../outside.png);',
    '--vn-stage-skin-location: url(data:text/html;base64,PHNjcmlwdD4=);',
    '--vn-stage-skin-end-icon: url(large.png); --vn-stage-skin-menu-bar: url(corrupt.png) }',
  ].join('\n'))
  const { theme, entries, warnings } = await f.read()
  assert.deepEqual(theme, { families: ['A', 'B'] })
  assert.deepEqual(entries, [])
  assert.equal(warnings.length, 8)
})

test('theme paths cannot cross a directory link', async t => {
  const f = fixture(t)
  f.css(':root { --vn-stage-skin-logo: url(Skins/logo.png) }')
  f.put('secret/logo.png', png)
  fs.symlinkSync(path.join(f.root, 'secret'), path.join(f.root, 'UI/Skins'), 'junction')
  await assert.rejects(f.read(), /链接/)
})

test('oversized files are skipped independently', async t => {
  const f = fixture(t)
  const big = (name, size) => {
    f.put(name, '')
    fs.truncateSync(path.join(f.root, name), size * 1024 * 1024 + 1)
  }
  big('UI/Theme/layout.json', 1)
  big('UI/Theme/theme.css', 8)
  assert.equal((await f.read()).warnings.filter(s => s.includes('过大')).length, 2)
  f.css('@font-face { font-family: Demo; src: url(Fonts/demo.ttf) } :root { --vn-stage-font: Demo; --vn-stage-skin-logo: url(big.png) }')
  big('UI/Fonts/demo.ttf', 64)
  big('UI/big.png', 8)
  const { entries, warnings } = await f.read()
  assert.deepEqual(entries, [])
  assert.equal(warnings.filter(s => s.includes('过大')).length, 3)
})

test('CSS scene rules resolve container units, anchors, type, state and parent percentages', async t => {
  const f = fixture(t)
  f.css(`
    :root { --vn-native-script: enabled; --c: #bac; }
    .vn-stage { --u: min(calc(100cqw / 3000), calc(100cqh / 1350)); }
    .vn-character[data-speaking="dimmed"] { filter: brightness(33%) drop-shadow(0 0 10px #000); }
    .vn-pos-left { left: calc(50% - 500 * var(--u)); transform: translateX(-50%); }
    .vn-character { height: 92%; }
    .vn-character-layer { left: 50%; top: 50%; width: calc(2400 * var(--u)); height: calc(1350 * var(--u));
      transform: translate(-50%, -50%); }
    .vn-location::before { left: 50%; transform: translate(-50%, -50%) rotate(-90deg); }
    .vn-location, .vn-scene-title { width: 260px; height: 70px; transform-origin: 50% 10px;
      transform: rotate(-5deg); color: var(--c); font-weight: 700; }
    .vn-dialogue-text { width: min(80vw, 850px); color: #123456 !important; font-size: clamp(12px, 1.5vw, 24px);
      bottom: calc(115 * var(--u)); letter-spacing: -.04em; line-height: 142%; opacity: 85%; }
    .vn-dialogue-text { color: #f00; }
    .vn-dialogue-text:not([data-typing="true"]):not(:empty)::after { width: calc(36 * var(--u)); }
    .vn-history-screen .vn-history-entry { min-height: 92px; font-size: clamp(16px, 1.35vw, 22px); }
    .vn-quick-menu { gap: max(2px, 0.5vw); right: 48px; }
    .vn-quick-button { width: 54px; height: 55px; }
  `)
  const { theme, entries, warnings } = await f.read()
  assert.deepEqual(entries, [])
  assert.deepEqual(warnings, [])
  assert.equal(theme.scriptBridge, true)
  assert.deepEqual(theme.colors, { 'location-color': '#bbaaccff', text: '#123456ff' })
  assert.deepEqual(theme.styles, {
    stage: { left: 640, top: 360, width: 1024, height: 576, dx: -.5, dy: -.5 },
    actor: { height: 529.92 }, left: { left: 298.66667, dx: -.5 }, dimmed: { brightness: .33 },
    location: { width: 260, height: 70, originX: 130, originY: 10, angle: -5, bold: true },
    hanger: { left: 130, dx: -.5, dy: -.5, angle: -90 },
    line: { width: 850, bottom: 49.06667, font: 19.2, tracking: -.04, leading: 1.42, opacity: .85 },
    advance: { width: 15.36 }, entry: { height: 92, font: 17.28 },
    menu: { gap: 6.4, right: 48 }, badge: { width: 54, height: 55 },
  })
})

test('unsafe, unknown or out-of-range CSS does not become native instructions', async t => {
  const f = fixture(t)
  f.css(`
    :root { --vn-native-script: true; --cycle: var(--cycle); }
    :is(.fake,.vn-location,.vn-stage) { --vn-native-script: enabled; top: 80px; }
    @media (min-width: 200px) { .vn-location { width: 120px } }
    .vn-dialogue-text { width: calc(100px / 0); color: expression(foo()); top: calc(1px + 2);
      bottom: var(--cycle); height: 10000000000px; font-size: 0; letter-spacing: 0.6turn; }
    .vn-location { left: calc(2px * 3px); top: url(file:///C:/any); transform: rotate(45deg) skew(10deg);
      height: ${'calc('.repeat(64)}1px${')'.repeat(64)}; background-image: url(https://invalid.example); }
    .vn-quick-menu { gap: -5px; opacity: 10; }
    .vn-character[data-speaking="dimmed"] { filter: brightness(5000%); }
  `)
  const { theme, entries } = await f.read()
  assert.equal(theme, undefined)
  assert.deepEqual(entries, [])
})

test('layout uses the Core normalizer, independently of CSS', async t => {
  const f = fixture(t)
  const layout = { title: { heading: '  标题 ', script: 'ignored' }, palette: { background: '#aabbcc' },
    buttons: { start: { visible: false }, quit: { label: '离开' } }, unknown: 'ignored' }
  f.put('UI/Theme/layout.json', '\uFEFF' + JSON.stringify(layout))
  const { normalizePlayerUiLayout } = await import('../Visunovia.Core/src/theme.mjs')
  assert.deepEqual(await f.read(), { theme: { layout: normalizePlayerUiLayout(layout) }, entries: [], warnings: [] })
  f.put('UI/Theme/layout.json', JSON.stringify({ buttons: { gallery: { visible: true } } }))
  assert.match((await f.read()).warnings.join(), /画廊/)
  f.put('UI/Theme/layout.json', '{bad')
  f.css(':root { --vn-stage-dialogue-opacity: .65; }')
  const { theme, warnings } = await f.read()
  assert.deepEqual(theme, { opacity: 0.65 })
  assert.match(warnings.join(), /layout.json/)
})
