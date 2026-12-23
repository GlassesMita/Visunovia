'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { exportNative, hasSdl3 } = require('../apps/player-desktop/lib/exportNative.cjs')
const { writeNativePackage } = require('../apps/player-desktop/lib/nativePackage.cjs')

const templateDir = path.resolve(__dirname, '../build/native-player-poc/template')
const available = process.platform === 'win32' && fs.existsSync(path.join(templateDir, 'Visunovia.Native.exe'))

test('VNPN/4 checks the signature at open and unused asset chunks only when accessed',
  { skip: !available, timeout: 120000 }, async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'Visunovia-AssetRead-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
    const projectDir = path.join(tmp, 'project')
    execFileSync(process.execPath, [path.resolve(__dirname, '../scripts/make-sample-project.cjs'), projectDir], { windowsHide: true })
    const first = await exportNative({ projectDir, templateDir, outputDir: path.join(tmp, 'first') })
    const loose = await exportNative({ projectDir, templateDir, outputDir: path.join(tmp, 'loose'), loose: true })

    function run(exe, label, mode = '--benchmark', packagePath) {
      const out = path.join(tmp, label)
      const env = { ...process.env, VISUNOVIA_NATIVE_TEST: out, VISUNOVIA_RENDERER: 'win32' }
      delete env.VISUNOVIA_GAME_PASSPHRASE
      const args = [mode, 'sample', out]
      if (packagePath) args.push(packagePath)
      const result = spawnSync(exe, args, { env, cwd: path.dirname(exe), windowsHide: true, timeout: 60000 })
      assert.ifError(result.error)
      const log = fs.readFileSync(path.join(out, 'run.log'), 'utf8')
      const report = path.join(out, 'bench.json')
      assert.equal(fs.existsSync(report), mode === '--benchmark' && result.status === 0)
      return { status: result.status, log, report }
    }

    const control = run(first.executablePath, 'control')
    assert.equal(control.status, 0, control.log.slice(-600))
    const original = JSON.parse(fs.readFileSync(control.report, 'utf8'))
    const unbound = run(loose.executablePath, 'unbound', '--test', path.join(first.outputDir, 'game.vnpkg'))
    assert.equal(unbound.status, 1)
    assert.match(unbound.log, /一起发行的原生播放器/)

    // Author a second fixture with a known last entry, independent of directory enumeration order.
    const dir = path.join(tmp, 'paired')
    fs.mkdirSync(dir)
    const executable = path.join(dir, 'Visunovia.Native.exe')
    fs.copyFileSync(loose.executablePath, executable)
    const folder = path.join(loose.outputDir, 'game')
    const entries = fs.readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter(file => file.isFile()).map(file => {
        const source = path.join(file.parentPath, file.name)
        return { relative: path.relative(folder, source).split(path.sep).join('/'), source }
      })
    const extra = Buffer.alloc(2 * 256 * 1024 + 97, 42)
    extra[256 * 1024] = 37
    extra[extra.length - 1] = 19
    entries.push({ relative: 'Assets/Backgrounds/unused.png', data: extra })
    const { saveId } = JSON.parse(fs.readFileSync(path.join(loose.outputDir, 'native.json'), 'utf8'))
    const file = path.join(dir, 'game.vnpkg')
    await writeNativePackage(file, { executable, entries, saveId, scripted: false, passphrase: null })
    const full = run(executable, 'complete')
    assert.equal(full.status, 0, full.log.slice(-600))
    const measured = JSON.parse(fs.readFileSync(full.report, 'utf8'))
    assert.equal(measured.entries, original.entries + 1)
    assert.equal(measured.bytes, original.bytes + extra.length)
    assert.equal(measured.blocks, original.blocks + 3)
    assert.equal(measured.seekBlocks, 1)
    assert.equal(measured.seekBytes, 97)
    const mismatch = run(first.executablePath, 'wrong-pair', '--test', file)
    assert.equal(mismatch.status, 1)
    assert.match(mismatch.log, /签名|不匹配|索引已损坏/)

    const bytes = fs.readFileSync(file)
    const signatureStart = bytes.length - 4 - 64
    const indexStart = signatureStart - 16 - bytes.readUInt32LE(bytes.length - 4)
    assert(indexStart >= 32 + extra.length)
    // All copies use this test's newly exported data. A broken signed field must
    // be rejected even in normal playback, before opening a single game asset.
    for (const [label, offset] of [
      ['header', 8], ['index', indexStart], ['index-tag', signatureStart - 1], ['signature', signatureStart],
    ]) {
      const broken = Buffer.from(bytes)
      broken[offset] ^= 1
      const badFile = path.join(tmp, label + '.vnpkg')
      fs.writeFileSync(badFile, broken)
      const rejected = run(executable, label, '--test', badFile)
      assert.equal(rejected.status, 1, label)
      assert.match(rejected.log, /签名/)
      assert.doesNotMatch(rejected.log, /NativeAOT package opened/)
    }
    const obsolete = Buffer.from(bytes)
    obsolete.writeUInt32LE(3, 4)
    const obsoleteFile = path.join(tmp, 'obsolete.vnpkg')
    fs.writeFileSync(obsoleteFile, obsolete)
    for (const [label, player] of [['paired', executable], ['unbound', loose.executablePath]]) {
      const rejected = run(player, 'obsolete-' + label, '--test', obsoleteFile)
      assert.equal(rejected.status, 1)
      assert.match(rejected.log, /版本|VNPN|发行/)
      assert.doesNotMatch(rejected.log, /NativeAOT package opened/)
    }
    const password = await exportNative({ projectDir, templateDir,
      outputDir: path.join(tmp, 'password'), passphrase: 'fixture-password' })
    const legacy = run(executable, 'password-pair', '--test', path.join(password.outputDir, 'game.vnpkg'))
    assert.equal(legacy.status, 1)
    assert.match(legacy.log, /签名|不匹配/)

    // Damage the final byte of the unused image without touching the signed index.
    bytes[indexStart - 1] ^= 1
    fs.writeFileSync(file, bytes)
    const playback = run(executable, 'play', '--test')
    assert.equal(playback.status, 0, playback.log.slice(-800))
    assert.match(playback.log, /VNPN\/4 NativeAOT package opened/)
    assert.match(playback.log, /PASS sample routes=2 /)
    const damaged = run(executable, 'damaged')
    assert.equal(damaged.status, 1)
    assert.match(damaged.log, /分片/)

    // A paired player must not fall back to loose content if the adjacent package is missing.
    const missingExe = path.join(loose.outputDir, 'Paired.exe')
    fs.copyFileSync(executable, missingExe)
    const missing = run(missingExe, 'missing')
    assert.equal(missing.status, 1)
    assert.match(missing.log, /配套的 game\.vnpkg/)
  })

test('Win32 pauses a delay for the save menu and returns directly to the title on both routes', { skip: !available }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'Visunovia-Menu-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
  const projectDir = path.join(tmp, 'project')
  execFileSync(process.execPath, [path.resolve(__dirname, '../scripts/make-sample-project.cjs'), projectDir], { windowsHide: true })
  const file = path.join(projectDir, 'Scripts/Main/second.lor')
  const graph = JSON.parse(fs.readFileSync(file))
  graph.nodes.find(n => n.id === 'end2').data.eventType = 'return_to_menu'
  graph.nodes.push({ id: 'pause', type: 'LogicNode', data: { subType: 'delay', duration: 2 } })
  graph.connections.find(edge => edge.to.nodeId === 'end2').to.nodeId = 'pause'
  graph.connections.push({ from: { nodeId: 'pause', port: 'execOut' }, to: { nodeId: 'end2', port: 'execIn' } })
  fs.writeFileSync(file, JSON.stringify(graph))
  const outputDir = path.join(tmp, 'player'), out = path.join(tmp, 'out')
  const game = await exportNative({ projectDir, templateDir, outputDir, loose: true })
  const result = spawnSync(game.executablePath, ['--test', 'sample', out], {
    env: { ...process.env, VISUNOVIA_RENDERER: 'win32' }, cwd: outputDir, windowsHide: true, timeout: 60000,
  })
  assert.ifError(result.error)
  const log = fs.readFileSync(path.join(out, 'run.log'), 'utf8')
  assert.equal(result.status, 0, log.slice(-1200))
  assert.equal(log.match(/Step second\/pause /g)?.length, 2)
  assert.equal(log.match(/Returned directly to title/g)?.length, 2)
  assert.match(log, /PASS sample routes=2 /)
})

// The native --test runner uses a real hidden HWND and clicks the start button.
// A right-aligned menu catches regressions to the old hardcoded click position.
test('NativeAOT renders the layout, theme and class through the selected presenter', { skip: !available }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'Visunovia-Presentation-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
  const projectDir = path.join(tmp, 'project')
  execFileSync(process.execPath, [path.resolve(__dirname, '../scripts/make-sample-project.cjs'), projectDir], { windowsHide: true })
  const theme = path.join(projectDir, 'UI/Theme')
  fs.writeFileSync(path.join(theme, 'layout.json'), JSON.stringify({
    title: { heading: '夜航', subtitle: '港口手记', align: 'right', position: 'bottom' },
    buttons: { start: { label: '启程' }, load: { visible: false }, quit: { label: '离开' } },
    palette: { accent: '#27bdac', background: '#202634' },
    ending: { heading: '靠岸', showQuit: false },
  }))
  fs.writeFileSync(path.join(theme, 'theme.css'), ':root { --vn-stage-dialogue-bg: #211a38; --vn-stage-choice-hover: #345abc }')
  const sdl3 = await hasSdl3(templateDir)
  const outputDir = path.join(tmp, 'player')
  const result = await exportNative({ projectDir, outputDir, templateDir, sdl3, passphrase: 'test-only' })
  assert(result.themed && result.runtime === 'none')
  assert(!fs.existsSync(path.join(outputDir, 'game')))
  function run(dir, label, windowClass, renderer, driver) {
    const out = path.join(tmp, label)
    const env = { ...process.env, VISUNOVIA_RENDERER: renderer, SDL_RENDER_DRIVER: driver,
      VISUNOVIA_GAME_PASSPHRASE: 'test-only' }
    const p = spawnSync(path.join(dir, 'Visunovia.Native.exe'), ['--test', 'sample', out],
      { env, cwd: dir, windowsHide: true, timeout: 60000 })
    const log = fs.readFileSync(path.join(out, 'run.log'), 'utf8')
    assert.equal(p.status, 0, p.error?.message || log.slice(-900))
    assert(log.includes('Window class=' + windowClass + '\r\n') || log.includes('Window class=' + windowClass + '\n'))
    assert.match(log, /Theme colors=2 skins=0 layout=True/)
    assert.match(log, /PASS sample routes=2 .* AOT=0 /)
    function check(file, x, y, rgb) {
      const frame = fs.readFileSync(path.join(out, file + '.bmp'))
      const w = frame.readInt32LE(18)
      const h = -frame.readInt32LE(22)
      assert.equal(w, 1280)
      assert.equal(h, 720)
      assert.equal(frame.readUInt32LE(54 + (w * y + x) * 4) & 0xffffff, rgb, label + ' ' + file)
    }
    check('title', 790, 578, 0x27bdac)
    check('opening', 91, 580, 0x211a38)
    check('choices', 360, 333, 0x345abc)
    return log
  }
  assert.doesNotMatch(run(outputDir, 'win32', 'VisunoviaWndClass', 'win32', 'software'), /SDL3 presented/)
  if (sdl3) {
    assert.match(run(outputDir, 'software', 'VisunoviaWndClass', 'sdl3', 'software'), /SDL3 presented renderer=software/)
    assert.match(run(outputDir, 'fallback', 'VisunoviaWndClass', 'sdl3', 'invalid-driver'), /SDL3 fallback:/)
    fs.appendFileSync(path.join(outputDir, 'SDL3.dll'), 'changed-fixture')
    const mismatched = run(outputDir, 'mismatch', 'VisunoviaWndClass', 'sdl3', 'software')
    assert.match(mismatched, /SDL3 fallback: .*构建版本不匹配 SDL3\.dll/)
    assert.doesNotMatch(mismatched, /SDL3 presented/)
  }
  const custom = path.join(tmp, 'custom')
  await exportNative({ projectDir, templateDir, outputDir: custom, windowClass: 'Studio.夜航', loose: true })
  assert.doesNotMatch(run(custom, 'loose', 'Studio.夜航', 'win32', 'software'), /SDL3 presented/)
})

test('player only starts a matching script host after authorization and applies AOT theme state', { skip: !available }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'Visunovia-Host-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
  const projectDir = path.join(tmp, 'project'), outputDir = path.join(tmp, 'player')
  execFileSync(process.execPath, [path.resolve(__dirname, '../scripts/make-sample-project.cjs'), projectDir], { windowsHide: true })
  require('../apps/native-player-prototype/prepare-script.cjs')(projectDir)
  fs.writeFileSync(path.join(projectDir, 'UI/Theme/theme.css'),
    ':root { --vn-native-script: enabled; --vn-dialogue-accent: #8642b3; }')
  const source = path.join(projectDir, 'VNScripts/Weather.vnscript')
  const script = fs.readFileSync(source, 'utf8').replace('public void OnEvent() =>', `public void OnEvent() {
    System.Console.WriteLine("script diagnostic");
    Game.SetVariable("lastAction", Game.GetVariable<string>("ui.action"));
    Game.SetVariable("ui.dialogue-accent", "#2aded8");
  `).replace('"Weather");', '"Weather"); }')
  fs.writeFileSync(source, script)
  // A publisher cannot silently switch to a dynamic host to make an unsafe script build.
  await assert.rejects(exportNative({ projectDir, outputDir, templateDir, passphrase: 'test-only' }), /VNCS001/)
  assert(!fs.existsSync(outputDir))
  fs.writeFileSync(source, script.replace('System.Console.WriteLine', 'Visunovia.Debug.Log'))
  const game = await exportNative({ projectDir, outputDir, templateDir, passphrase: 'test-only' })
  function run(name, approved) {
    const out = path.join(tmp, name)
    const proc = spawnSync(game.executablePath, ['--test', 'scripted', out], {
      env: { ...process.env, VISUNOVIA_GAME_PASSPHRASE: 'test-only', VISUNOVIA_NATIVE_TEST: approved ? out : '' },
      cwd: outputDir, windowsHide: true, timeout: 60000,
    })
    assert.ifError(proc.error)
    return { status: proc.status, log: fs.readFileSync(path.join(out, 'run.log'), 'utf8') }
  }
  const denied = run('denied', false)
  assert.equal(denied.status, 1)
  assert.match(denied.log, /Missing test-runner approval/)
  assert.doesNotMatch(denied.log, /Non-IL NativeAOT/)
  const valid = run('approved', true)
  assert.equal(valid.status, 0, valid.log.slice(-800))
  assert.match(valid.log, /PASS scripted routes=2 .*AOT=2/)
  // The choice slot was just restored. With the bridge enabled the current
  // action is the empty string, whereas an absent variable yields null.
  const read = name => fs.readFileSync(path.join(tmp, 'approved', name))
  const { variables } = JSON.parse(read('slot-1.json').toString('utf8'))
  assert.equal(variables.lastAction, '')
  assert.equal(Object.hasOwn(variables, 'ui.action'), false)
  assert.equal(variables['ui.dialogue-accent'], '#2aded8')
  // Sample the opaque bar beside the name, independent of font rendering.
  const accent = frame => read(frame + '.bmp').readUInt32LE(54 + (544 * 1280 + 116) * 4) & 0xffffff
  assert.equal(accent('opening'), 0x8642b3)
  assert.equal(accent('script-1'), 0x2aded8)
  assert.equal(accent('script-2'), 0x2aded8)
  fs.appendFileSync(path.join(outputDir, 'Script.Host/VNScriptHost.exe'), 'changed-fixture')
  const changed = run('changed', true)
  assert.equal(changed.status, 1)
  assert.match(changed.log, /构建版本不匹配 VNScriptHost\.exe/)
  assert.doesNotMatch(changed.log, /Non-IL NativeAOT|AOT invoke/)
})

// Solid swatches let us assert the clip's position and rotation without
// shipping an author's artwork or font in the test suite.
test('framed theme anchors the location clip and hides both layers when the location is cleared', { skip: !available }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'Visunovia-Hud-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
  const projectDir = path.join(tmp, 'project')
  execFileSync(process.execPath, [path.resolve(__dirname, '../scripts/make-sample-project.cjs'), projectDir], { windowsHide: true })
  const outputDir = path.join(tmp, 'player'), out = path.join(tmp, 'out')
  const graphFile = path.join(projectDir, 'Scripts/Main/start.lor')
  const graph = JSON.parse(fs.readFileSync(graphFile))
  Object.assign(graph.nodes.find(n => n.id === 'd1').data, { voiceCount: 1, voice1: 'Assets/Sfx/bell.wav' })
  for (const [target, mapName] of [['d1', '车厢'], ['d2', '']]) {
    const link = graph.connections.find(c => c.to.nodeId === target)
    const nodeId = 'map-' + target
    graph.nodes.push({ id: nodeId, type: 'EventNode', data: { subType: 'setLocation', mapName } })
    link.to.nodeId = nodeId
    graph.connections.push({ from: { nodeId, port: 'execOut' }, to: { nodeId: target } })
  }
  fs.writeFileSync(graphFile, JSON.stringify(graph))
  for (const name of ['classroom', 'sunset'])
    fs.copyFileSync(path.join(projectDir, 'Assets/Backgrounds', name + '.png'), path.join(projectDir, 'UI', name + '.png'))
  const keys = ['dialogue', 'vignette', 'btn-log', 'location', 'deco']
  const css = keys.map(key => '--vn-stage-skin-' + key + ':url(' + (key === 'deco' ? 'sunset' : 'classroom') + '.png);')
  fs.writeFileSync(path.join(projectDir, 'UI/Theme/theme.css'), ':root { --vn-stage-background:#000;' + css.join('') + '}')
  const result = await exportNative({ projectDir, outputDir, templateDir, passphrase: 'test-only' })
  const proc = spawnSync(result.executablePath, ['--test', 'sample', out], {
    env: { ...process.env, VISUNOVIA_GAME_PASSPHRASE: 'test-only' }, cwd: outputDir, windowsHide: true, timeout: 60000,
  })
  const log = fs.readFileSync(path.join(out, 'run.log'), 'utf8')
  assert.equal(proc.status, 0, proc.error?.message || log.slice(-1200))
  assert.match(log, /Theme menu OK history=1/)
  assert.match(log, /PASS sample routes=2 .* AOT=0 /)
  const pixel = (name, x, y) => fs.readFileSync(path.join(out, name + '.bmp')).readUInt32LE(54 + (y * 1280 + x) * 4) & 0xffffff
  assert.equal(pixel('opening', 124, 6), 0x965428)
  // The 4:3 fixture is contained inside the wide plaque, with transparent margins.
  assert.equal(pixel('opening', 91, 43), 0x3c4c6e)
  assert.equal(pixel('opening', 12, 8), 0)
  assert.equal(pixel('dialogue', 124, 6), 0)
  assert.equal(pixel('dialogue', 91, 43), 0)
  assert.equal(pixel('hidden', 124, 6), 0)
  const frame = name => fs.readFileSync(path.join(out, name + '.bmp'))
  const typing = frame('typing'), full = frame('opening')
  const aboveText = 54 + 600 * 1280 * 4
  assert(typing.subarray(0, aboveText).equals(full.subarray(0, aboveText)), 'reveal keeps the stage in place')
  assert(!typing.subarray(aboveText).equals(full.subarray(aboveText)), 'first advance reveals the rest of the line')
  const prefs = JSON.parse(fs.readFileSync(path.join(out, 'preferences.json')))
  assert.equal(prefs.music, 100, 'cancel must restore the previous volume')

  // Reposition the same HUD using selectors only. The test runner hovers
  // and clicks the moved badge, verifying render and input coordinates agree.
  fs.appendFileSync(path.join(projectDir, 'UI/Theme/theme.css'), `
    :root { --vn-stage-skin-btn-menu: url(classroom.png); }
    .vn-location { left: calc(25% + 4px); top: 12px; width: 200px; height: 52px;
                   transform: none; background-size: 100% 100%; }
    .vn-location::before { opacity: 0; }
    .vn-quick-menu { top: 6px; right: 16vw; gap: 3px; }
    .vn-quick-button { width: 48px; height: 36px; }
  `)
  const moved = await exportNative({ projectDir, outputDir: path.join(tmp, 'moved'), templateDir })
  const shots = path.join(tmp, 'moved-frames')
  const run = spawnSync(moved.executablePath, ['--test', 'sample', shots], {
    cwd: moved.outputDir, windowsHide: true, timeout: 60000,
  })
  const report = fs.readFileSync(path.join(shots, 'run.log'), 'utf8')
  assert.equal(run.status, 0, run.error?.message || report.slice(-1200))
  assert.match(report, /Theme menu OK history=1/)
  const opening = fs.readFileSync(path.join(shots, 'opening.bmp'))
  const sample = (x,y) => opening.readUInt32LE(54 + (y * 1280 + x) * 4) & 0xffffff
  assert.equal(sample(124, 6), 0)
  assert.equal(sample(91, 43), 0)
  assert.equal(sample(334, 20), 0x3c4c6e)
  assert.equal(sample(1034, 16), 0x3c4c6e)
})
