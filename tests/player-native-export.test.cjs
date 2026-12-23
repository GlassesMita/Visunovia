'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createPublicKey, generateKeyPairSync, verify } = require('node:crypto')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { inspectNativeProject, exportNative, checkWindowClass, hasSdl3 } = require('../apps/player-desktop/lib/exportNative.cjs')

function put(root, name, value) {
  const dest = path.join(root, name)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
}

const slotPrefix = 'Visunovia.ReleaseSlot.v4:'
const slotBytes = 128
const releaseSlot = slotPrefix + '.'.repeat(slotBytes) + ':EndSlot'

// A non-executable fixture with just the PE32+ fields inspected by the exporter.
function templateBytes(slot = releaseSlot) {
  const header = Buffer.alloc(512)
  header.write('MZ')
  header.writeUInt32LE(128, 60)
  header.write('PE', 128)
  header.writeUInt16LE(0x8664, 128 + 4)
  header.writeUInt16LE(0x20b, 128 + 24)
  return Buffer.concat([header, Buffer.from(slot), Buffer.from('end')])
}

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-export-test-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
  const projectDir = path.join(tmp, '工程')
  const templateDir = path.join(tmp, 'template')
  const outputDir = path.join(tmp, '原生 试玩版')
  put(templateDir, 'native-template.json', { version: 7, rid: 'win-x64', packageFormat: 'VNPN4' })
  put(templateDir, 'Visunovia.Native.exe', templateBytes())
  for (const file of ['LICENSE', 'LICENSE-PLAYER', 'licenses/Microsoft.NETCore.App/LICENSE.TXT',
    'licenses/Microsoft.NETCore.App/THIRD-PARTY-NOTICES.TXT', 'other.pdb']) put(templateDir, file, 'fake')
  const graph = {
    id: 'start', nodes: [
      { id: 'a', type: 'StartNode' },
      { id: 'b', type: 'DialogueNode', data: { text: '你好' } },
      { id: 'c', type: 'EndNode' },
    ],
    connections: [{ from: { nodeId: 'a' }, to: { nodeId: 'b' } }, { from: { nodeId: 'b' }, to: { nodeId: 'c' } }],
  }
  put(projectDir, 'Project.tlor', '<project><metadata><title>Tea &amp; Cake</title></metadata></project>')
  const update = (type, data) => {
    graph.nodes[1] = { id: 'b', type, data }
    put(projectDir, 'Scripts/Main/start.lor', graph)
  }
  put(projectDir, 'Scripts/Main/start.lor', graph)
  return { tmp, projectDir, outputDir, templateDir, graph, update }
}

test('no referenced scripts means no compiler, no JIT, no private authoring files', async t => {
  const f = fixture(t)
  for (const file of ['Settings/Editor/ReleaseKeys.json', 'Assets/Editor/hidden.png', 'Saves/slot-1.json',
    'VNScripts/Unused.vnscript', 'VNScripts/Lib/Fake.dll', 'Assets/Notes.txt', 'Assets/.backup/hidden.wav',
    'UI/index.html', 'Scripts/Main/start.lor.prev', 'Locales/ja-JP.po']) put(f.projectDir, file, 'private')
  put(f.projectDir, 'Assets/Backgrounds/雨.png', 'picture')
  put(f.projectDir, 'Locales/zh-CN.po', 'translation')
  put(f.projectDir, 'Settings/Editor/PackageId.txt', 'sample-package')
  const result = await exportNative({ ...f, loose: true, projectDir: path.join(f.projectDir, 'Project.tlor') })
  assert.equal(result.encrypted, false)
  assert.equal(result.protection, 'loose')
  assert.equal(result.scripts, 0)
  assert.equal(result.runtime, 'none')
  assert.equal(result.windowClass, 'VisunoviaWndClass')
  assert.equal(result.sdl3, false)
  assert.equal(result.scenes, 1)
  assert.match(result.warnings.join(), /UI/)
  assert.ok(fs.existsSync(result.executablePath))
  const output = file => fs.readFileSync(path.join(f.outputDir, file), 'utf8')
  assert.equal(JSON.parse(output('game/project.json')).title, 'Tea & Cake')
  const config = JSON.parse(output('native.json'))
  assert.equal(config.scripted, false)
  assert.match(config.saveId, /^[a-f0-9]{24}$/)
  assert.equal(output('game/Assets/Backgrounds/雨.png'), 'picture')
  assert.equal(output('game/Locales/zh-CN.po'), 'translation')
  for (const file of fs.readdirSync(f.outputDir, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue
    assert.doesNotMatch(file.name, /VNScript|\.dll|\.pdb|\.prev/)
    assert.notEqual(fs.readFileSync(path.join(file.parentPath, file.name), 'utf8'), 'private')
  }
  const second = path.join(f.tmp, 'other')
  await exportNative({ ...f, outputDir: second, loose: true })
  assert.equal(JSON.parse(fs.readFileSync(path.join(second, 'native.json'))).saveId, config.saveId)
})

test('native exports preserve only valid per-scene save aliases from the release manifest', async t => {
  const f = fixture(t)
  const saveAliases = { start: { before: 'b', after: 'c' } }
  put(f.projectDir, 'manifest.json', { saveAliases, privateNotes: 'never ship' })
  await exportNative({ ...f, loose: true })
  const config = JSON.parse(fs.readFileSync(path.join(f.outputDir, 'game/project.json'), 'utf8'))
  assert.deepEqual(config.saveAliases, saveAliases)
  assert(!Object.hasOwn(config, 'privateNotes'))
  for (const [invalid, message] of [
    [{ unknown: { old: 'b' } }, /场景无效.*unknown/],
    [{ start: { ' ': 'b' } }, /节点 ID/],
    [{ start: { before: 'removed' } }, /start\/before.*目标节点 removed/],
    [{ start: { before: 'after', after: 'b' } }, /start\/before.*目标节点 after/],
  ]) {
    put(f.projectDir, 'manifest.json', { saveAliases: invalid })
    await assert.rejects(inspectNativeProject(f.projectDir), message)
  }
})

test('window class is independent of the title, and only a requested, complete SDL3 pair is exported', async t => {
  const f = fixture(t)
  assert.equal(checkWindowClass(''), undefined)
  assert.equal(checkWindowClass('文'.repeat(255)), '文'.repeat(255))
  for (const windowClass of [null, 8, '#32770', ' ', 'class ', 'a\nb', 'x\0y', '\ud800', '😃'.repeat(128)])
    await assert.rejects(exportNative({ ...f, windowClass }), /窗口类名/)
  put(f.templateDir, 'sdl3/SDL3.dll', 'runtime')
  assert.equal(await hasSdl3(f.templateDir), false)
  await assert.rejects(exportNative({ ...f, sdl3: true }), /许可证/)
  assert(!fs.existsSync(f.outputDir))
  put(f.templateDir, 'sdl3/LICENSE.txt', 'license')
  assert.equal(await hasSdl3(f.templateDir), true)
  put(f.projectDir, 'UI/Theme/theme.css', ':root { --vn-stage-dialogue-accent: #badec0 }')
  put(f.projectDir, 'UI/Theme/layout.json', { title: { heading: 'Demo', align: 'right' } })
  put(f.projectDir, 'Assets/Characters/npc/avatar.png', 'avatar')
  put(f.projectDir, 'Assets/Characters/Manifest.resona', { characters: [
    { id: 'npc', avatar: '/npc/avatar.png', affiliation: '社团', color: '#abcdef', notes: 'private' },
  ] })
  const windowClass = 'Visunovia.游戏'
  const result = await exportNative({ ...f, windowClass, sdl3: true, loose: true })
  assert(result.sdl3 && result.themed)
  assert.equal(result.windowClass, windowClass)
  const read = file => fs.readFileSync(path.join(f.outputDir, file), 'utf8')
  assert.equal(read('SDL3.dll'), 'runtime')
  assert.equal(read('licenses/SDL3/LICENSE.txt'), 'license')
  assert(!fs.existsSync(path.join(f.outputDir, 'game/UI')))
  const project = JSON.parse(read('game/project.json'))
  assert.equal(project.title, 'Tea & Cake')
  assert.equal(project.windowClass, windowClass)
  assert.equal(project.theme.colors['dialogue-accent'], '#badec0ff')
  assert.equal(project.theme.layout.title.align, 'right')
  const [actor] = JSON.parse(read('game/Assets/Characters/Manifest.resona')).characters
  assert.equal(actor.affiliation, '社团')
  assert.equal(actor.avatar, 'Assets/Characters/npc/avatar.png')
  assert.equal(actor.color, '#abcdef')
  assert(!Object.hasOwn(actor, 'notes'))
  const outputDir = path.join(f.tmp, 'default')
  await exportNative({ ...f, outputDir, loose: true })
  assert(!fs.existsSync(path.join(outputDir, 'SDL3.dll')))
  assert(!fs.existsSync(path.join(outputDir, 'licenses/SDL3')))
  assert(!Object.hasOwn(JSON.parse(fs.readFileSync(path.join(outputDir, 'game/project.json'))), 'windowClass'))
})

test('authoritative lor, legacy graph and literal custom events', async t => {
  const f = fixture(t)
  put(f.projectDir, 'Settings/Editor/start.scenegraph.json', { ...f.graph, nodes: [] })
  await assert.rejects(inspectNativeProject(f.projectDir), /StartNode/)
  f.graph.sceneGraphAuthority = 'lor'
  f.update('CustomEventNode', { scriptRef: 'Assets/CustomScripts/test.actelia' })
  put(f.projectDir, 'Assets/CustomScripts/test.actelia', "// comment\nvisunovia.setVar('flag', 1);\nvisunovia.log('ok')")
  await exportNative({ ...f, loose: true })
  const out = JSON.parse(fs.readFileSync(path.join(f.outputDir, 'game/Scripts/Main/start.lor')))
  assert.equal(out.nodes[1].data.code, "visunovia.setVar('flag', 1);\nvisunovia.log('ok')")
  assert.ok(!fs.existsSync(path.join(f.outputDir, 'game/Assets/CustomScripts')))
  f.update('CustomEventNode', { code: 'while(true){}' })
  await assert.rejects(inspectNativeProject(f.projectDir), /start\/b.*JavaScript/)
})

test('preflight locates incompatible media, malformed choices, unsupported events and missing scripts', async t => {
  const f = fixture(t)
  put(f.projectDir, 'Assets/clip.mp3', 'audio')
  for (const [type, data, pattern] of [
    ['EventNode', { subType: 'changeBackground', imagePath: 'Assets/clip.mp3' }, /素材/],
    ['DialogueNode', { voice1: 'Assets/missing.wav' }, /missing.wav/],
    ['ChoiceNode', { optionCount: 9 }, /分支/],
    ['RandomNode', { branchCount: 1 }, /分支/],
    ['BranchNode', {}, /execTrue/],
    ['EventNode', { subType: 'playVideo' }, /playVideo/],
    ['EndNode', { eventType: 'jump_to_scene', sceneId: 'missing' }, /目标场景/],
    ['EndNode', { eventType: 'unsupported' }, /start\/b.*unsupported/],
    ...['rotate180', 'moveReturn', 'exitLeft', 'exitRight', 'shakeFallExit'].map(mode =>
      ['CharacterControlNode', { characterControls: [{ slot: '1', mode }] }, new RegExp('start/b.*' + mode, 'i')]),
    ...['expressionPreset', 'expressionBalloon', 'expressionIcon'].map(key =>
      ['CharacterControlNode', { characterControlsJson: JSON.stringify([{ slot: '1', mode: 'expression', [key]: 'bang' }]) },
        new RegExp('start/b.*' + key)]),
    ['CharacterControlNode', { characterControlsJson: [{ slot: '2', action: 'move', toPosition: 'invalid' }] }, /start\/b.*invalid/],
    ['CustomEventNode', { vnScript: '../Outside.vnscript' }, /无效/],
    ['CustomEventNode', { vnScript: 'VNScripts/Missing.vnscript' }, /Missing/],
  ]) {
    f.update(type, data)
    await assert.rejects(inspectNativeProject(f.projectDir), pattern)
  }
  f.update('CharacterControlNode', { characterControlsJson: '' })
  assert.deepEqual((await inspectNativeProject(f.projectDir)).graphs[0].nodes[1].data.characterControlsJson, [])
  put(f.projectDir, 'Assets/Characters/Manifest.resona', { characters: [{ id: 'a', sprites: ['/a/a.png'] }] })
  await assert.rejects(inspectNativeProject(f.projectDir), /立绘/)
  put(f.projectDir, 'Assets/Characters/a/a.png', 'pic')
  assert.deepEqual((await inspectNativeProject(f.projectDir)).characters[0].sprites, ['Assets/Characters/a/a.png'])
})

test('no writes on cancel, unsafe output, template errors or symlinked asset folders', async t => {
  const f = fixture(t)
  const initial = fs.readdirSync(f.tmp)
  assert.equal(await exportNative({ ...f, confirm: () => false }), null)
  for (const dir of [f.projectDir, f.templateDir])
    await assert.rejects(exportNative({ ...f, outputDir: path.join(dir, 'out') }), /不能位于/)
  await assert.rejects(exportNative({ ...f, outputDir: f.tmp }), /覆盖/)
  fs.unlinkSync(path.join(f.templateDir, 'LICENSE-PLAYER'))
  await assert.rejects(exportNative(f), /LICENSE-PLAYER/)
  assert.deepEqual(fs.readdirSync(f.tmp), initial)
  fs.symlinkSync(f.templateDir, path.join(f.projectDir, 'Assets'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(inspectNativeProject(f.projectDir), /链接/)
})

test('only node references trigger AOT and are shown before compilation', async t => {
  const f = fixture(t)
  put(f.projectDir, 'VNScripts/One.vnscript', 'uncompiled')
  put(f.projectDir, 'VNScripts/Two.vnscript', 'unused')
  f.update('CustomEventNode', { scriptRef: 'VNScripts\\One.vnscript' })
  const project = await inspectNativeProject(f.projectDir)
  assert.deepEqual([...project.scripts.keys()], ['VNScripts/One.vnscript'])
  let prompted = false
  assert.equal(await exportNative({ ...f, confirm: info => {
    prompted = true
    assert.equal(info.scripts, 1)
    assert.match(info.warnings.join(), /当前用户权限/)
    return false
  } }), null)
  assert.equal(prompted, true)
  assert.equal(fs.existsSync(f.outputDir), false)
})

// Check the wire format against an independent verifier using only public data.
// The test player is a non-executable fixture with a known patch location.
function checkRelease(output, { device = false } = {}) {
  const original = templateBytes()
  const player = fs.readFileSync(output.executablePath)
  const offset = original.indexOf(releaseSlot) + slotPrefix.length
  assert.equal(player.length, original.length)
  assert(!player.includes(releaseSlot))
  assert(player.subarray(0, offset).equals(original.subarray(0, offset)))
  assert(player.subarray(offset + slotBytes).equals(original.subarray(offset + slotBytes)))
  assert.equal(player.subarray(offset + 64, offset + 96).every(b => b === 0), device)
  const key = createPublicKey({ format: 'jwk', key: {
    kty: 'EC', crv: 'P-256',
    x: player.subarray(offset, offset + 32).toString('base64url'),
    y: player.subarray(offset + 32, offset + 64).toString('base64url'),
  } })
  const raw = fs.readFileSync(path.join(output.outputDir, 'game.vnpkg'))
  assert.equal(raw.subarray(0, 4).toString('ascii'), 'VNPN')
  assert.equal(raw.readUInt32LE(4), 4)
  assert.equal(raw[24], device ? 2 : output.protection === 'password' ? 1 : 0)
  assert(player.subarray(offset + 96, offset + slotBytes).every(b => b === 0))
  const headerLength = device ? 32 + 256 : 32
  const indexBytes = raw.readUInt32LE(raw.length - 4)
  const signatureOffset = raw.length - 4 - 64
  const indexOffset = signatureOffset - 16 - indexBytes
  assert(indexBytes > 0 && indexOffset > headerLength)
  const message = Buffer.concat([raw.subarray(0, headerLength), raw.subarray(indexOffset, signatureOffset), raw.subarray(-4)])
  const signature = raw.subarray(signatureOffset, -4)
  const accepts = (publicKey, data = message) =>
    verify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature)
  assert(accepts(key))
  // Each field must be covered, including the envelope in account-bound exports.
  for (const pos of [8, headerLength - 1, headerLength, message.length - 5, message.length - 1]) {
    const damaged = Buffer.from(message)
    damaged[pos] ^= 1
    assert(!accepts(key, damaged))
  }
  return { raw, key, accepts }
}

test('the default export signs VNPN/4 for its own player and leaves the template intact', async t => {
  const f = fixture(t)
  const template = path.join(f.templateDir, 'Visunovia.Native.exe')
  const original = fs.readFileSync(template)
  const marker = 'fixture-content-not-for-plain-export'
  put(f.projectDir, 'Assets/Backgrounds/unused.png', marker)
  const confirm = t.mock.fn(info => info.encrypted && info.protection === 'auto')
  const first = await exportNative({ ...f, confirm })
  assert.equal(confirm.mock.callCount(), 1)
  assert.equal(first.protection, 'auto')
  assert.equal(first.encrypted, true)
  assert.deepEqual(fs.readdirSync(first.outputDir).sort(),
    ['LICENSE', 'LICENSE-PLAYER', 'Visunovia.Native.exe', 'game.vnpkg', 'licenses'])
  const { raw, key, accepts } = checkRelease(first)
  for (const text of [marker, 'Assets/Backgrounds/unused.png', 'Scripts/Main/start.lor']) assert(!raw.includes(text))
  const second = await exportNative({ ...f, outputDir: path.join(f.tmp, 'second') })
  const other = checkRelease(second)
  assert(!accepts(other.key))
  assert(!other.accepts(key))
  assert(fs.readFileSync(template).equals(original))
})

test('automatic splitting keeps small games inline and enforces size, mode and directory constraints', async t => {
  const f = fixture(t)
  const initial = fs.readdirSync(f.tmp)
  for (const dataDir of ['../Escape', 'game-data', 'Game', 'A.b', '.Game', 'A..B', 'Con.File',
    'COM1.Data', 'Game.Vnpkg', 'Visunovia.Native.Exe', 'SDL3.Dll', 'Game.' + 'A'.repeat(92), null]) {
    await assert.rejects(exportNative({ ...f, split: true, dataDir }), /PascalCase/)
  }
  for (const extra of [
    { split: true, loose: true }, { split: false, volumeKiB: 16384 },
    { split: true, volumeKiB: 0 }, { split: true, volumeKiB: 1048577 }, { split: true, volumeKiB: 1.5 },
    { split: false, dataDir: 'Studio.Content' }, { volumeKiB: 10 }, { scriptBackend: 'unknown' },
    { scriptBackend: 'il' }, { scriptBackend: 'aot', systemDotnet: true },
    { scriptBackend: 'aot', fullRuntime: true }, { split: true, volumeKiB: 16383 },
  ]) await assert.rejects(exportNative({ ...f, ...extra }), /分卷|脚本后端|Non-IL/)
  assert.deepEqual(fs.readdirSync(f.tmp), initial)

  const out = await exportNative({ ...f, split: true, dataDir: 'Studio.Content', scriptBackend: 'aot', volumeKiB: 16384 })
  assert.equal(out.runtime, 'none')
  assert.equal(out.split, true)
  assert.equal(out.volumes, 0)
  assert(!fs.existsSync(path.join(f.outputDir, out.dataDir)))
  checkRelease(out)
})

test('VNPN/4 accepts only a recipient SPKI public key for passwordless account-bound exports', async t => {
  const f = fixture(t)
  const publicKeyEncoding = { type: 'spki', format: 'pem' }
  const { publicKey: recipientPem } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding })
  const { publicKey: wrongType } = generateKeyPairSync('ec', { namedCurve: 'prime256v1', publicKeyEncoding })
  const initial = fs.readdirSync(f.tmp)
  for (const options of [
    { recipientPem: 'invalid' },
    { recipientPem: wrongType },
    { recipientPem: recipientPem.replaceAll('PUBLIC KEY', 'PRIVATE KEY') },
    { recipientPem, loose: true },
    { recipientPem, passphrase: 'fixture-password' },
  ]) {
    await assert.rejects(exportNative({ ...f, ...options }), /公钥|接收|设备|绑定|RSA|密钥/)
    assert.deepEqual(fs.readdirSync(f.tmp), initial)
  }
  const out = await exportNative({ ...f, recipientPem })
  assert.deepEqual(fs.readdirSync(out.outputDir).sort(),
    ['LICENSE', 'LICENSE-PLAYER', 'Visunovia.Native.exe', 'game.vnpkg', 'licenses'])
  checkRelease(out, { device: true })
})

test('auto export rejects invalid, duplicated or signed templates without publishing staged files', async t => {
  const f = fixture(t)
  const signed = templateBytes()
  signed.writeUInt32LE(512, 128 + 168)
  const initial = fs.readdirSync(f.tmp)
  for (const [bytes, error] of [
    [Buffer.from(releaseSlot), /发行区/],
    [templateBytes(''), /发行区/],
    [templateBytes(releaseSlot.repeat(2)), /发行区/],
    [signed, /未签名/],
  ]) {
    put(f.templateDir, 'Visunovia.Native.exe', bytes)
    await assert.rejects(exportNative(f), error)
    assert.deepEqual(fs.readdirSync(f.tmp), initial)
  }
})

test('VNPN/4 password mode packs scenes and assets into a single game.vnpkg without a loose fallback', async t => {
  const f = fixture(t)
  const passphrase = '  私用 test 确认  '
  const marker = 'native-test-content-unique-marker'
  put(f.projectDir, 'Assets/Backgrounds/a.png', marker)
  put(f.projectDir, 'UI/Theme/layout.json', { title: { heading: 'native-test-heading' } })
  f.update('DialogueNode', { text: marker.repeat(64) })
  for (const invalid of ['', '   ', 'a\nb', 'a\0b']) {
    await assert.rejects(exportNative({ ...f, passphrase: invalid }), /启动口令/)
    assert(!fs.existsSync(f.outputDir))
  }
  await assert.rejects(exportNative({ ...f, loose: true, passphrase }), /明文测试模式/)
  const out = await exportNative({ ...f, passphrase, windowClass: 'TestWndClass' })
  assert.equal(out.encrypted, true)
  assert.equal(out.protection, 'password')
  checkRelease(out)
  assert.equal(out.themed, true)
  const files = fs.readdirSync(out.outputDir).sort()
  assert.deepEqual(files, ['LICENSE', 'LICENSE-PLAYER', 'Visunovia.Native.exe', 'game.vnpkg', 'licenses'])
  const raw = fs.readFileSync(path.join(out.outputDir, 'game.vnpkg'))
  assert.equal(raw.subarray(0, 4).toString('ascii'), 'VNPN')
  assert.equal(raw.readUInt32LE(4), 4)
  for (const text of [passphrase, marker, 'native-test-heading', 'TestWndClass', 'Scripts/Main', 'Assets/Backgrounds/a.png'])
    assert(!raw.includes(text))
})

test('old template versions and mismatched formats fail before publication', async t => {
  const f = fixture(t)
  for (const [version, packageFormat] of [[1, undefined], [3, 'VNPN1'], [4, 'VNPN2'], [4, 'VNPN3'], [5, 'VNPN3'], [7, 'VNPN3'], [5, 'VNPN4'], [6, 'VNPN4']]) {
    put(f.templateDir, 'native-template.json', { version, rid: 'win-x64', packageFormat })
    await assert.rejects(exportNative(f), /模板不兼容/)
    assert(!fs.existsSync(f.outputDir))
  }
})

test('a pre-style VNPN4 template cannot silently discard CSS geometry or UI script state', async t => {
  const f = fixture(t)
  for (const css of ['.vn-location { top: 4vh; }', ':root { --vn-native-script: enabled; }']) {
    put(f.projectDir, 'UI/Theme/theme.css', css)
    await assert.rejects(exportNative(f), /模板不支持当前主题/)
    assert(!fs.existsSync(f.outputDir))
  }
  put(f.templateDir, 'native-template.json', { version: 7, themeSchema: 1, rid: 'win-x64', packageFormat: 'VNPN4' })
  assert((await exportNative(f)).themed)
})

test('legacy runtime, invalid signing requests and loose scripts fail before publication', async t => {
  const f = fixture(t)
  await assert.rejects(exportNative({ ...f, systemDotnet: true, fullRuntime: true }), /NativeAOT/)
  await assert.rejects(exportNative({ ...f, signCert: 'invalid' }), /证书/)
  put(f.projectDir, 'VNScripts/One.vnscript', 'uncompiled')
  f.update('CustomEventNode', { scriptRef: 'VNScripts/One.vnscript' })
  await assert.rejects(exportNative({ ...f, loose: true }), /明文/)
  assert(!fs.existsSync(f.outputDir))
})

test('volume planner preserves all bytes and avoids duplicate or tiny tails near boundaries', () => {
  const { planVolumes } = require('../apps/player-desktop/lib/nativeVolumes.cjs')
  const limit = 128 * 1024 ** 2
  assert.deepEqual(planVolumes(limit, limit, []), [limit])
  const boundary = Math.floor(limit * 0.73)
  assert.equal(planVolumes(limit * 1.5, limit, [boundary])[0], boundary)
  for (const n of [1, 2, 3, 7, 20, 100, 1023]) {
    for (const delta of [-1, 0, 1, 1024, limit / 3, limit / 2]) {
      const bytes = Math.floor(n * limit + delta)
      const sizes = planVolumes(bytes, limit, [])
      assert.equal(sizes.reduce((sum, x) => sum + x, 0), bytes)
      assert.equal(new Set(sizes).size, sizes.length)
      assert(sizes.every(x => x >= limit * 0.38 && x <= limit))
    }
  }
})

test('large skins share a dedicated VNPS volume and the single-file mode still wins', async t => {
  const { writeNativePackage } = require('../apps/player-desktop/lib/nativePackage.cjs')
  const f = fixture(t)
  const MiB = 1024 ** 2
  const entries = [
    { relative: 'project.json', data: '{}' },
    { relative: 'Theme/dialogue.png', data: Buffer.alloc(5 * MiB, 21) },
    { relative: 'Assets/Backgrounds/night.png', data: Buffer.alloc(9 * MiB, 42) },
    { relative: 'Theme/location.png', data: Buffer.alloc(3 * MiB, 63) },
  ]
  async function pack(label, options) {
    const root = path.join(f.tmp, label)
    put(root, 'player.exe', templateBytes())
    return writeNativePackage(path.join(root, 'game.vnpkg'), {
      executable: path.join(root, 'player.exe'), entries, scripted: false, saveId: 'a'.repeat(24), ...options,
    })
  }
  assert.equal(await pack('auto', { dataDir: 'Studio.Content' }), 1)
  const folder = path.join(f.tmp, 'auto', 'Studio.Content')
  assert.deepEqual(fs.readdirSync(folder), ['Theme.Part0001.vnpkg'])
  const part = fs.readFileSync(path.join(folder, 'Theme.Part0001.vnpkg'))
  assert.equal(part.length, 24 + 8 * MiB)
  assert.equal(part.toString('ascii', 0, 4), 'VNPS')
  assert.equal(part.readUInt32LE(4), 2)
  assert(!part.includes(Buffer.alloc(64, 21)))
  assert.equal(await pack('single', { split: false }), 0)
  // The same source size does not justify an extra file after compression.
  entries[1].relative = 'Theme/font.ttf'
  assert.equal(await pack('compact', {}), 0)
})

test('theme and game payloads share the size, count and uniqueness constraints', () => {
  const { planPayload, planVolumes } = require('../apps/player-desktop/lib/nativeVolumes.cjs')
  const limit = 16 * 1024 ** 2
  const plan = (a, b) => planPayload(a + b, limit, [a, a + b], 1)
  for (const small of [0, 1, limit / 2 - 1]) {
    assert.deepEqual(plan(small, limit).theme, [])
    assert.deepEqual(plan(limit, small).theme, [])
  }
  const collision = planVolumes(1.5 * limit, limit, [])[1]
  for (const [a, b] of [[1.5 * limit, collision], [2 * limit, 2 * limit], [3 * limit - 1, 6 * limit]]) {
    const { game, theme } = plan(a, b)
    assert.equal(game.reduce((sum, x) => sum + x), a)
    assert.equal(theme.reduce((sum, x) => sum + x), b)
    const external = game.slice(1).concat(theme)
    assert.equal(new Set(external).size, external.length)
    assert(external.every(x => x >= limit * 0.38 && x <= limit))
  }
  const capped = plan(1023.5 * limit, limit + 1)
  assert.equal(capped.game.length, 1025)
  assert.deepEqual(capped.theme, [])
})
