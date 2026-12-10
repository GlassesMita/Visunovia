// VNPKG 加密容器单元测试：往返一致性、篡改检测、密钥隔离、口令层、Range、路径安全
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { packProject, loadPackage, PackageError, normalizeEntryPath } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { runHeadlessCommands } = require('../apps/player-desktop/lib/headlessCommands.cjs')

test('无界面过图解释台词、音频和变量的数据指令', () => {
  const runtime = { variables: {} }
  const trace = { dialogues: [], events: [] }
  runHeadlessCommands(`// 数据指令
    visunovia.setVar('route', "图书馆"); visunovia.say(visunovia.getVar('route'), '绫濑')
    visunovia.playSfx('bell.wav')
    visunovia.playBgm(visunovia.assetUrl('music.wav'))`, runtime, trace)

  assert.deepStrictEqual(runtime.variables, { route: '图书馆' })
  assert.deepStrictEqual(trace.dialogues, [{ speaker: '绫濑', text: '图书馆' }])
  assert.deepStrictEqual(trace.events, ['playSfx:bell.wav', 'playBgm:asset://music.wav'])
})

test('无界面过图拒绝含有普通 JavaScript 语句的自定义事件，且不执行局部指令', () => {
  const runtime = { variables: {} }
  const trace = { dialogues: [], events: [] }
  assert.throws(() => runHeadlessCommands(`visunovia.log('ready');
    const message = 'Hello'; visunovia.say(message)`, runtime, trace), /仅支持数据指令/)
  assert.deepStrictEqual(trace.dialogues, [])
})

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vnpkg-test-'))
  fs.mkdirSync(path.join(dir, 'Scripts', 'Main'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'Assets', 'Backgrounds'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'Assemblies', 'demo'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'Project.tlor'), '<?xml version="1.0"?><project version="1.1"><metadata><title>测试项目</title><version>3.1</version></metadata></project>')
  fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ id: 'start', nodes: [], connections: [] }))
  fs.writeFileSync(path.join(dir, 'Assets', 'Backgrounds', 'a.png'), crypto.randomBytes(2048))
  fs.writeFileSync(path.join(dir, 'Assemblies', 'demo', 'assembly.json'), JSON.stringify({ id: 'demo', entry: 'Assemblies/demo/index.js' }))
  fs.writeFileSync(path.join(dir, 'Assemblies', 'demo', 'index.js'), 'visunovia.registerHooks({})')
  fs.mkdirSync(path.join(dir, 'Settings', 'Editor'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'Saves'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'Settings', 'Editor', 'secret.json'), 'classified')
  fs.writeFileSync(path.join(dir, 'Saves', 'junk.json'), '{}')
  return dir
}

test('打包后可被 Player 加载且内容一致', async () => {
  const dir = makeTempProject()
  try {
    const out = path.join(dir, 'out.vnpkg')
    const { packageId } = await packProject({ projectDir: dir, outputPath: out })
    const reader = await loadPackage({ packagePath: out })
    assert.strictEqual(reader.manifest.title, '测试项目')
    assert.strictEqual(reader.manifest.version, '3.1')
    assert.strictEqual(reader.packageId, packageId)
    assert.deepStrictEqual(reader.manifest.scenes, ['start'])
    assert.strictEqual(reader.manifest.entryScene, 'start')
    assert.ok(reader.has('Assets/Backgrounds/a.png'))
    const asset = await reader.read('Assets/Backgrounds/a.png')
    assert.ok(asset.equals(fs.readFileSync(path.join(dir, 'Assets', 'Backgrounds', 'a.png'))))
    // 编辑器私有目录与存档目录必须被排除
    assert.ok(!reader.has('Settings/Editor/secret.json'))
    assert.ok(!reader.has('Saves/junk.json'))
    // 程序集清单进入 manifest
    assert.strictEqual(reader.manifest.assemblies[0].id, 'demo')
    await reader.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Player 以含剧本源的 LOR 为准，旧工程仍读取场景图文件', async (t) => {
  const { openSource } = require('../apps/player-desktop/lib/source.cjs')
  const dir = makeTempProject()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const lorPath = path.join(dir, 'Scripts', 'Main', 'start.lor')
  const legacyPath = path.join(dir, 'Settings', 'Editor', 'start.scenegraph.json')
  const scene = { id: 'start', nodes: [{ id: 'lor-node', type: 'StartNode' }], connections: [] }
  fs.writeFileSync(lorPath, JSON.stringify(scene))
  fs.writeFileSync(legacyPath, JSON.stringify({ ...scene, nodes: [{ id: 'old-node', type: 'StartNode' }] }))

  const project = await openSource({ projectPath: dir })
  assert.strictEqual((await project.readScene('start')).nodes[0].id, 'old-node')
  fs.writeFileSync(lorPath, JSON.stringify({ ...scene, vns: { source: 'Narrator: Hi\nend\n' } }))
  const linkedGraph = await project.readScene('start')
  assert.strictEqual(linkedGraph.nodes[0].id, 'lor-node')
  assert.strictEqual(linkedGraph.vns, undefined)

  const sceneConfig = { background: 'Assets/Backgrounds/a.png', bgm: { path: 'Assets/Musics/theme.ogg', volume: 38 } }
  fs.writeFileSync(lorPath, JSON.stringify({ ...scene, sceneGraphAuthority: 'lor', sceneConfig }))
  const canonicalGraph = await project.readScene('start')
  assert.strictEqual(canonicalGraph.nodes[0].id, 'lor-node')
  assert.deepStrictEqual(canonicalGraph.sceneConfig, sceneConfig)

  const packagePath = path.join(dir, 'linked-scene.vnpkg')
  await packProject({ projectDir: dir, outputPath: packagePath })
  const packaged = await openSource({ packagePath })
  try {
    assert.deepStrictEqual(await packaged.readScene('start'), canonicalGraph)
  } finally {
    await packaged.close()
    await project.close()
  }
})

test('工程编辑器和发行清单从场景文件取场景列表，入口随场景重命名与删除更新', async (t) => {
  const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')
  const { openSource } = require('../apps/player-desktop/lib/source.cjs')
  const dir = makeTempProject()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const scripts = path.join(dir, 'Scripts', 'Main')
  const projectFile = path.join(dir, 'Project.tlor')
  fs.writeFileSync(projectFile, '<project><metadata><title>场景清单</title></metadata><entryScene>chapter &amp; one</entryScene><scenes><scene id="ghost" /></scenes></project>')
  fs.writeFileSync(path.join(scripts, 'chapter & one.lor'), JSON.stringify({ id: 'chapter & one', nodes: [], connections: [] }))
  fs.writeFileSync(path.join(scripts, 'case.LOR'), JSON.stringify({ id: 'case', nodes: [], connections: [] }))
  fs.writeFileSync(path.join(scripts, 'start.lor.prev'), '{}')
  fs.mkdirSync(path.join(scripts, 'ghost.lor'))
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ scenes: ['start'], entryScene: 'start' }))

  const app = { getPath: () => path.join(dir, 'Settings', 'Test'), getAppPath: () => path.resolve(__dirname, '..') }
  const state = createBackendState()
  const request = (method, url, data) => handleBackendRequest({ method, url, data }, app, state)
  const imported = await request('POST', '/project/import', { projectPath: dir })
  assert.strictEqual(imported.status, 200)
  assert.strictEqual(imported.data.data.entryScene, 'chapter & one')
  const listed = await request('GET', '/project/scenes')
  const sceneIds = listed.data.data.map(scene => scene.id)
  assert.deepStrictEqual(sceneIds, ['case', 'chapter & one', 'start'])

  const packagePath = path.join(dir, 'scene-inventory.vnpkg')
  await packProject({ projectDir: dir, outputPath: packagePath })
  const project = await openSource({ projectPath: dir })
  const packaged = await openSource({ packagePath })
  try {
    for (const source of [project, packaged]) {
      assert.deepStrictEqual(source.manifest.scenes, sceneIds)
      assert.strictEqual(source.manifest.entryScene, 'chapter & one')
      assert.strictEqual((await source.readScene('case')).id, 'case')
    }
  } finally {
    await project.close()
    await packaged.close()
  }

  assert.strictEqual((await request('PUT', '/project/scenes/chapter%20%26%20one/rename', { newSceneId: 'scene & two' })).status, 200)
  assert.match(fs.readFileSync(projectFile, 'utf8'), /<entryScene>scene &amp; two<\/entryScene>/)
  assert.strictEqual((await request('DELETE', '/project/scenes/scene%20%26%20two')).status, 200)
  assert.match(fs.readFileSync(projectFile, 'utf8'), /<entryScene>start<\/entryScene>/)
})

test('Player 界面从当前项目保存，并通过项目和加密包的只读 API 加载', async (t) => {
  const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')
  const { createPlayerServer } = require('../apps/player-desktop/lib/contentServer.cjs')
  const { openSource } = require('../apps/player-desktop/lib/source.cjs')
  const dir = makeTempProject()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const app = { getPath: () => path.join(dir, 'Settings', 'Test'), getAppPath: () => path.resolve(__dirname, '..') }
  const state = createBackendState()
  const opened = await handleBackendRequest({ method: 'POST', url: '/project/import', data: { projectPath: dir } }, app, state)
  assert.strictEqual(opened.data.success, true)
  const edit = (method, data, projectPath = dir) =>
    handleBackendRequest({ method, url: '/project/player-interface', data, params: { projectPath } }, app, state)
  assert.deepStrictEqual((await edit('GET')).data, { success: true, data: null })

  const document = {
    version: 1,
    elements: { dialogue: { x: 10, y: 70, opacity: 90, background: '#223344' } },
    css: '[data-vn-element="dialogue"] { letter-spacing: .025em; }',
    script: 'const highlightOpacity = 90;',
  }
  assert.deepStrictEqual((await edit('PUT', document)).data, { success: true, data: document })
  assert.strictEqual((await edit('PUT', document, path.join(dir, 'OtherProject'))).status, 409)
  const oversized = { ...document, script: '字'.repeat(60_000), css: '文'.repeat(60_000) }
  assert.strictEqual((await edit('PUT', oversized)).status, 400)
  assert.deepStrictEqual((await edit('GET')).data, { success: true, data: document })

  const packagePath = path.join(dir, 'custom-ui.vnpkg')
  await packProject({ projectDir: dir, outputPath: packagePath })
  for (const input of [{ projectPath: dir }, { packagePath }]) {
    const source = await openSource(input)
    const server = await createPlayerServer({ staticRoot: dir, source })
    try {
      const response = await fetch(new URL('api/player/interface', server.url))
      assert.strictEqual(response.status, 200)
      assert.match(response.headers.get('content-type'), /^application\/json/)
      assert.deepStrictEqual(await response.json(), { success: true, data: document })
      const raw = await fetch(new URL('api/player/asset/PlayerInterface.json', server.url))
      assert.strictEqual(raw.status, 404)
    } finally {
      await new Promise((resolve) => server.close().once('close', resolve))
      await source.close()
    }
  }
})

test('打包拒绝损坏的 Player 界面文档', async (t) => {
  const dir = makeTempProject()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'PlayerInterface.json'), JSON.stringify({
    version: 1, elements: { dialogue: { height: { value: 50 } } }, css: '', script: '',
  }))
  const outputPath = path.join(dir, 'invalid-ui.vnpkg')
  await assert.rejects(packProject({ projectDir: dir, outputPath }), /Player 界面元素样式无效/)
  assert.strictEqual(fs.existsSync(outputPath), false)
})

test('载荷为高熵密文且不泄露文件名', async () => {
  const dir = makeTempProject()
  try {
    const out = path.join(dir, 'out.vnpkg')
    await packProject({ projectDir: dir, outputPath: out })
    const raw = fs.readFileSync(out)
    const plaintextMarker = Buffer.from('测试项目', 'utf8')
    assert.ok(!raw.includes(plaintextMarker), '标题明文不应出现在包内')
    assert.ok(!raw.includes(Buffer.from('a.png')), '文件名明文不应出现在包内')
    // 熵估算：取 4KB 采样，唯一字节比例应接近高熵
    const sample = raw.subarray(0, Math.min(4096, raw.length))
    assert.ok(new Set(sample).size > 180, `载荷熵过低: 唯一字节数 ${new Set(sample).size}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('篡改任意密文条目在读取时被 GCM 拒绝', async () => {
  const dir = makeTempProject()
  try {
    const out = path.join(dir, 'out.vnpkg')
    await packProject({ projectDir: dir, outputPath: out })
    // 物理上最后一个条目是按打包顺序排列的 Scripts/Main/start.lor
    const tamperTarget = 'Scripts/Main/start.lor'
    const raw = fs.readFileSync(out)
    raw[raw.length - 3] ^= 0x5a
    fs.writeFileSync(out, raw)
    const reader2 = await loadPackage({ packagePath: out })
    try {
      await assert.rejects(
        () => reader2.read(tamperTarget),
        (error) => error instanceof PackageError,
      )
    } finally {
      await reader2.close()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ENG-12: 场景脚本被篡改时读取场景必须失败，不得降级成空脚本', async () => {
  const { openSource } = require('../apps/player-desktop/lib/source.cjs')
  const dir = makeTempProject()
  try {
    // 一个带 CustomEventNode 的场景，脚本放在 Assets/CustomScripts 下
    fs.mkdirSync(path.join(dir, 'Assets', 'CustomScripts'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Assets', 'CustomScripts', 'evt.actelia'), 'visunovia.say("hi")')
    fs.writeFileSync(path.join(dir, 'Scripts', 'Main', 'start.lor'), JSON.stringify({
      id: 'start',
      nodes: [
        { id: 'st', type: 'StartNode', position: { x: 0, y: 0 }, data: {} },
        { id: 'evt', type: 'CustomEventNode', position: { x: 200, y: 0 }, data: { scriptRef: 'Assets/CustomScripts/evt.actelia' } },
        { id: 'en', type: 'EndNode', position: { x: 400, y: 0 }, data: {} },
      ],
      connections: [
        { id: 'c1', from: { nodeId: 'st', port: 'execOut' }, to: { nodeId: 'evt', port: 'execIn' } },
        { id: 'c2', from: { nodeId: 'evt', port: 'execOut' }, to: { nodeId: 'en', port: 'execIn' } },
      ],
    }))

    const out = path.join(dir, 'out.vnpkg')
    await packProject({ projectDir: dir, outputPath: out })

    // 先确认未篡改时能读到脚本内容
    const okSource = await openSource({ packagePath: out })
    try {
      const graph = await okSource.readScene('start')
      const node = graph.nodes.find((item) => item.id === 'evt')
      assert.strictEqual(node.data.code, 'visunovia.say("hi")')
    } finally {
      await okSource.close()
    }

    // 物理上最后一个条目就是 evt.actelia（打包顺序在 start.lor 之后）
    const raw = fs.readFileSync(out)
    raw[raw.length - 3] ^= 0x5a
    fs.writeFileSync(out, raw)

    const badSource = await openSource({ packagePath: out })
    try {
      await assert.rejects(
        () => badSource.readScene('start'),
        (error) => /脚本读取失败|EBADSCRIPT|篡改/.test(`${error.code || ''} ${error.message || error}`),
        '篡改的脚本必须让场景读取失败，而不是变成空脚本继续 ok',
      )
    } finally {
      await badSource.close()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('没有 Player 私钥的独立进程无法解封（打包端不可解密自己产出的包）', async () => {
  const dir = makeTempProject()
  try {
    const out = path.join(dir, 'out.vnpkg')
    await packProject({ projectDir: dir, outputPath: out })
    const raw = fs.readFileSync(out)
    // 用错误公钥模拟“非 Player”场景：重新加密一份使用随机公钥的头部
    const header = raw.subarray(0, 70)
    const forged = Buffer.from(raw)
    crypto.randomBytes(32).copy(forged, 6) // 破坏临时公钥 → ECDH 共享秘密改变
    void header
    fs.writeFileSync(path.join(dir, 'forged.vnpkg'), forged)
    await assert.rejects(
      () => loadPackage({ packagePath: path.join(dir, 'forged.vnpkg') }),
      (error) => error instanceof PackageError && error.code === 'EWRONGKEY',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('口令层：缺省拒绝、正确口令通过、错误口令拒绝', async () => {
  const dir = makeTempProject()
  try {
    const out = path.join(dir, 'pass.vnpkg')
    await packProject({ projectDir: dir, outputPath: out, passphrase: '发布口令' })
    await assert.rejects(() => loadPackage({ packagePath: out }), (error) => error.code === 'EPASSPHRASE')
    await assert.rejects(() => loadPackage({ packagePath: out, passphrase: '错误' }), (error) => error.code === 'EWRONGKEY')
    const reader = await loadPackage({ packagePath: out, passphrase: '发布口令' })
    assert.strictEqual(reader.manifest.title, '测试项目')
    await reader.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Range 读取与全量读取一致（未压缩条目）', async () => {
  const dir = makeTempProject()
  try {
    const out = path.join(dir, 'out.vnpkg')
    await packProject({ projectDir: dir, outputPath: out })
    const reader = await loadPackage({ packagePath: out })
    const asset = 'Assets/Backgrounds/a.png'
    const total = reader.assetSize(asset)
    assert.strictEqual(total, 2048)
    const part1 = await reader.readRange(asset, 100, 612)
    const part2 = await reader.readRange(asset, 613, 1099)
    const whole = await reader.read(asset)
    assert.ok(part1.equals(whole.subarray(100, 613)))
    assert.ok(part2.equals(whole.subarray(613, 1100)))
    await reader.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('路径规范化拒绝目录穿越', () => {
  assert.throws(() => normalizeEntryPath('../etc/passwd'), PackageError)
  assert.throws(() => normalizeEntryPath('a/../../b'), PackageError)
  assert.throws(() => normalizeEntryPath(''), PackageError)
  assert.strictEqual(normalizeEntryPath('Assets\\Backgrounds\\a.png'), 'Assets/Backgrounds/a.png')
})

test('非 VNPKG 文件被拒绝', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vnpkg-neg-'))
  try {
    const fake = path.join(dir, 'fake.vnpkg')
    fs.writeFileSync(fake, '这不是包，只是普通文件')
    await assert.rejects(() => loadPackage({ packagePath: fake }), (error) => error instanceof PackageError)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
