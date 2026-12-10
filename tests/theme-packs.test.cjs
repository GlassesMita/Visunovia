// 主题包内核的回归测试（R2 主题包改造）。
//
// 覆盖：
//  - 内置包全部通过校验
//  - token 白名单：拼错 / 注入 / 超长值会被拒绝
//  - extends 链合并顺序（子包覆盖父包）与环检测
//  - editor / stage 两个 scope 互不污染（这是「主题分离」的硬要求）
//  - CSS 渲染（前缀正确、不产生可注入声明）
//  - 关键对比度（Unity 包必须能看清正文）

const assert = require('node:assert/strict')
const test = require('node:test')

const {
  BUILTIN_PACKS,
  BUILTIN_PACK_MAP,
  DEFAULT_EDITOR_PACK_ID,
  DEFAULT_STAGE_PACK_ID,
  EDITOR_TOKENS,
  STAGE_TOKENS,
  auditPackContrast,
  contrastRatio,
  listEditorPacks,
  listStagePacks,
  normalizePlayerUiLayout,
  normalizeThemePack,
  resolveThemePack,
  resolvedPackToCss,
  themeToCssText,
  tokensToCssDeclarations,
  validateThemePack,
} = require('../Visunovia.Core/src/index.mjs')

test('玩家菜单与画廊可由项目主题保存，并进入发行清单', async () => {
  const fs = require('node:fs/promises')
  const os = require('node:os')
  const path = require('node:path')
  const { handleBackendRequest, createBackendState } = require('../apps/editor-desktop/backend.cjs')
  const { buildManifest } = require('../apps/player-desktop/lib/vnpkg.cjs')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-theme-layout-'))
  try {
    const state = createBackendState()
    state.initialized = true
    state.currentProject = { projectPath: root }
    await fs.mkdir(path.join(root, 'Assets', 'Backgrounds'), { recursive: true })
    await fs.writeFile(path.join(root, 'Assets', 'Backgrounds', 'cg.png'), Buffer.from([0]))
    const request = (method, data) => handleBackendRequest({
      method, url: '/project/theme', data, params: {},
    }, { quit() {} }, state)

    assert.equal(normalizePlayerUiLayout(null), null)
    const layout = {
      title: { heading: '山间车站', align: 'right', position: 'bottom' },
      palette: { accent: '#123456', background: 'url(http://example.test/image)' },
      buttons: { start: { visible: false, label: '出发' }, about: { visible: false } },
      ending: { heading: '下一站再见', showQuit: false },
    }
    const gallery = [{ id: 'station-cg', title: '站台', image: 'Assets/Backgrounds/cg.png', unlockKey: 'visited_station' }]
    assert.equal((await request('PUT', { css: '.example {}', js: '', layout })).status, 200)
    assert.equal((await request('PUT', { gallery })).status, 200)
    const theme = (await request('GET')).data.data
    assert.equal(theme.css.content, '.example {}')
    assert.equal(theme.layout.title.heading, '山间车站')
    assert.equal(theme.layout.title.align, 'right')
    assert.equal(theme.layout.palette.background, '#191922')
    assert.equal(theme.layout.palette.accent, '#123456')
    assert.equal(theme.layout.buttons.start.visible, true)
    assert.equal(theme.layout.buttons.about.visible, false)
    assert.deepEqual(theme.gallery, gallery)

    const manifest = buildManifest(root, ['start'])
    assert.deepEqual(manifest.theme.layout, theme.layout)
    assert.deepEqual(manifest.gallery, gallery)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('主题包: 内置包全部通过校验，且默认包存在', () => {
  assert.ok(BUILTIN_PACKS.length >= 6)
  for (const pack of BUILTIN_PACKS) {
    const result = validateThemePack(pack)
    assert.equal(result.ok, true, `${pack.id}: ${result.errors.join('; ')}`)
  }
  assert.ok(BUILTIN_PACK_MAP[DEFAULT_EDITOR_PACK_ID], '默认编辑器包必须存在')
  assert.ok(BUILTIN_PACK_MAP[DEFAULT_STAGE_PACK_ID], '默认舞台包必须存在')
})

test('主题包: 编辑器包与舞台包分列，互不混入', () => {
  const editorIds = listEditorPacks().map((pack) => pack.id)
  const stageIds = listStagePacks().map((pack) => pack.id)
  assert.deepEqual(editorIds.sort(), ['unity-classic', 'visunovia-dark', 'visunovia-light', 'visunovia-studio'])
  assert.deepEqual(stageIds.sort(), ['vn-aurora', 'vn-bright', 'vn-classic', 'vn-limbus', 'vn-noir', 'vn-parchment', 'vn-vermilion'])
  // 默认编辑器包里不允许出现舞台 token，反之亦然（防止作者串味）
  for (const id of editorIds) {
    assert.equal(BUILTIN_PACK_MAP[id].stage, undefined, `${id} 不应定义 stage tokens`)
  }
  for (const id of stageIds) {
    assert.equal(BUILTIN_PACK_MAP[id].editor, undefined, `${id} 不应定义 editor tokens`)
  }
})

test('主题包: 解析编辑器包不会产出任何 --vn-stage-* token', () => {
  const resolved = resolveThemePack(BUILTIN_PACK_MAP, 'unity-classic')
  assert.equal(Object.keys(resolved.stage).length, 0)
  const css = resolvedPackToCss(resolved)
  assert.ok(css.editorCss.includes('--vn-bg: #383838;'))
  assert.ok(!css.editorCss.includes('--vn-stage-'))
  assert.equal(css.stageCss, '')
})

test('主题包: 解析舞台包不会产出编辑器 token', () => {
  const resolved = resolveThemePack(BUILTIN_PACK_MAP, 'vn-classic')
  assert.equal(Object.keys(resolved.editor).length, 0)
  const css = resolvedPackToCss(resolved)
  assert.equal(css.editorCss, '')
  assert.ok(css.stageCss.includes('--vn-stage-dialogue-bg:'))
  assert.ok(!css.stageCss.includes('--vn-text:'))
})

test('主题包: 未知 token、注入字符、空值都会被拒绝', () => {
  const unknown = validateThemePack({
    id: 'bad-pack',
    name: 'Bad',
    editor: { tokens: { 'backgroudn': '#000000' } },
  })
  assert.equal(unknown.ok, false)
  assert.match(unknown.errors.join('\n'), /unknown token "backgroudn"/)

  const injection = validateThemePack({
    id: 'bad-pack',
    name: 'Bad',
    editor: { tokens: { 'bg': '#000; } body { display: none' } },
  })
  assert.equal(injection.ok, false)
  assert.match(injection.errors.join('\n'), /injection guard/)

  const empty = validateThemePack({ id: 'bad-pack', name: 'Bad', editor: { tokens: { 'bg': '   ' } } })
  assert.equal(empty.ok, false)

  const noTokens = validateThemePack({ id: 'bad-pack', name: 'Bad' })
  assert.equal(noTokens.ok, false)
})

test('主题包: id 必须是 kebab-case 且不超过 64 字符', () => {
  for (const id of ['Bad Pack', 'not_ok', '-leading', '']) {
    assert.equal(validateThemePack({ id, name: 'x', stage: { tokens: { text: '#fff' } } }).ok, false, id)
  }
  assert.equal(validateThemePack({ id: 'ok-pack-1', name: 'x', stage: { tokens: { text: '#fff' } } }).ok, true)
})

test('主题包: extends 链按「子覆盖父」合并，并记录链路', () => {
  const packs = new Map([
    ['base', { id: 'base', name: 'Base', mode: 'dark', editor: { tokens: { 'bg': '#111111', 'text': '#eeeeee', 'accent': '#1111ff' } } }],
    ['child', {
      id: 'child',
      name: 'Child',
      extends: 'base',
      editor: { tokens: { 'bg': '#222222', 'accent': '#2222ff' } },
    }],
  ])
  const resolved = resolveThemePack(packs, 'child')
  assert.deepEqual(resolved.chain, ['base', 'child'])
  assert.equal(resolved.editor.bg, '#222222', '子包覆盖 bg')
  assert.equal(resolved.editor.accent, '#2222ff', '子包覆盖 accent')
  assert.equal(resolved.editor.text, '#eeeeee', '父包的 text 应被继承')
})

test('主题包: extends 成环 / 引用不存在的包会抛错', () => {
  const cyclic = new Map([
    ['a', { id: 'a', name: 'A', extends: 'b', editor: { tokens: { bg: '#000000' } } }],
    ['b', { id: 'b', name: 'B', extends: 'a', editor: { tokens: { bg: '#111111' } } }],
  ])
  assert.throws(() => resolveThemePack(cyclic, 'a'), /cycle/)
  assert.throws(() => resolveThemePack(cyclic, 'missing'), /unknown theme pack/)
})

test('主题包: normalize 补齐默认值并丢弃未知字段', () => {
  const normalized = normalizeThemePack({
    id: 'my-pack',
    name: '  My Pack  ',
    editor: { tokens: { bg: '#123456' } },
    evil: 'ignored',
  })
  assert.equal(normalized.name, 'My Pack')
  assert.equal(normalized.version, 1)
  assert.equal(normalized.mode, 'dark')
  assert.equal(normalized.skin, 'default')
  assert.equal(normalized.evil, undefined)
})

test('主题包: CSS 渲染前缀正确、只输出合法 token', () => {
  const editorCss = tokensToCssDeclarations({ bg: '#1e1e1e', text: '#d4d4d4', nope: '#fff' }, 'editor')
  assert.ok(editorCss.includes('--vn-bg: #1e1e1e;'))
  assert.ok(editorCss.includes('--vn-text: #d4d4d4;'))
  assert.ok(!editorCss.includes('nope'))

  const stageCss = tokensToCssDeclarations({ text: '#fff', 'dialogue-bg': 'rgba(0,0,0,.5)' }, 'stage')
  assert.ok(stageCss.includes('--vn-stage-text: #fff;'))
  assert.ok(stageCss.includes('--vn-stage-dialogue-bg: rgba(0,0,0,.5);'))

  const rule = themeToCssText({ tokens: { bg: '#000000' }, scope: 'editor', selector: '[data-vn-scope="stage"]' })
  assert.equal(rule, '[data-vn-scope="stage"] {\n  --vn-bg: #000000;\n}')
})

test('主题包: 契约覆盖编辑器与舞台的关键 token', () => {
  for (const key of ['bg', 'surface', 'text', 'text-muted', 'border', 'accent', 'danger', 'radius-md', 'font-ui']) {
    assert.ok(EDITOR_TOKENS[key], `缺少编辑器 token: ${key}`)
  }
  for (const key of ['background', 'text', 'dialogue-bg', 'dialogue-radius', 'choice-bg', 'choice-text', 'font']) {
    assert.ok(STAGE_TOKENS[key], `缺少舞台 token: ${key}`)
  }
  const variables = [...Object.values(EDITOR_TOKENS), ...Object.values(STAGE_TOKENS)]
  assert.equal(new Set(variables).size, variables.length, '变量名不能重复，否则两个 scope 会互相覆盖')
})

test('主题包: Unity 包的关键取色符合 Unity 深色皮肤', () => {
  const unity = resolveThemePack(BUILTIN_PACK_MAP, 'unity-classic')
  assert.equal(unity.skin, 'unity')
  assert.equal(unity.editor.bg, '#383838')
  assert.equal(unity.editor.surface, '#424242')
  assert.equal(unity.editor.border, '#232323')
  assert.equal(unity.editor.selection, '#2c5d87')
  assert.equal(unity.editor['control-height'], '20px')
})

test('主题包: Studio 是编辑器默认值并保留既有主题标识', () => {
  assert.equal(DEFAULT_EDITOR_PACK_ID, 'visunovia-studio')
  assert.equal(DEFAULT_STAGE_PACK_ID, 'vn-classic')
  assert.equal(listEditorPacks()[0].id, DEFAULT_EDITOR_PACK_ID)

  const studio = resolveThemePack(BUILTIN_PACK_MAP, DEFAULT_EDITOR_PACK_ID)
  assert.equal(studio.skin, 'studio')
  assert.deepEqual(Object.keys(studio.stage), [])
  assert.equal(resolveThemePack(BUILTIN_PACK_MAP, 'visunovia-dark').editor.bg, '#1e1e1e')
  assert.equal(resolveThemePack(BUILTIN_PACK_MAP, 'visunovia-light').mode, 'light')
  assert.equal(resolveThemePack(BUILTIN_PACK_MAP, 'unity-classic').skin, 'unity')

  for (const { id } of listEditorPacks()) {
    const { editor } = resolveThemePack(BUILTIN_PACK_MAP, id)
    for (const radius of ['radius-sm', 'radius-md', 'radius-lg']) {
      assert.equal(editor[radius], '0px', `${id} ${radius}`)
    }
  }
})

test('主题包: Studio 控件状态和画布焦点具有可读对比度', () => {
  const { editor } = resolveThemePack(BUILTIN_PACK_MAP, DEFAULT_EDITOR_PACK_ID)
  const pairs = [
    ['text-muted', 'surface'],
    ['accent-text', 'accent'],
    ['accent-text', 'accent-hover'],
    ['accent-text', 'accent-pressed'],
    ['selection-text', 'selection'],
    ['danger-text', 'danger-soft'],
  ]
  for (const [foreground, background] of pairs) {
    assert.ok(contrastRatio(editor[foreground], editor[background]) >= 4.5, `${foreground}/${background}`)
  }
  assert.ok(contrastRatio(editor['focus-ring'], editor['canvas-bg']) >= 3)
})

test('主题包: 内置包的文字对比度达到可读标准', () => {
  for (const pack of BUILTIN_PACKS) {
    const resolved = resolveThemePack(BUILTIN_PACK_MAP, pack.id)
    const failures = auditPackContrast(resolved).filter((entry) => !entry.ok)
    assert.deepEqual(failures, [], `${pack.id} 对比度不足: ${JSON.stringify(failures)}`)
  }
})

test('主题包: 新舞台预设的完整界面配色与选项交互状态具有可读对比度', () => {
  const pairs = [
    ['text', 'dialogue-bg'],
    ['text', 'history-bg'],
    ['text-muted', 'dialogue-bg'],
    ['name-text', 'name'],
    ['choice-text', 'choice-bg'],
    ['choice-text', 'choice-hover'],
    ['hud-text', 'hud-bg'],
  ]
  for (const id of ['vn-aurora', 'vn-parchment', 'vn-limbus', 'vn-vermilion']) {
    const { stage } = resolveThemePack(BUILTIN_PACK_MAP, id)
    assert.deepEqual(Object.keys(stage).sort(), Object.keys(STAGE_TOKENS).sort(), id)
    for (const [foreground, background] of pairs) {
      assert.ok(contrastRatio(stage[foreground], stage[background]) >= 4.5, `${id}: ${foreground}/${background}`)
    }
  }
})

test('主题包: contrastRatio 对不可解析颜色返回 null 而不是误报', () => {
  assert.equal(contrastRatio('rgba(0,0,0,.5)', '#ffffff'), null)
  assert.equal(contrastRatio('var(--x)', '#ffffff'), null)
  assert.equal(contrastRatio('#000000', '#ffffff'), 21)
})

test('主题包: 编辑器皮肤 CSS 只引用契约内或已知别名变量', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const {
    EDITOR_TOKENS,
    STAGE_TOKENS,
  } = require('../Visunovia.Core/src/index.mjs')

  const known = new Set([
    ...Object.values(EDITOR_TOKENS),
    ...Object.values(STAGE_TOKENS),
    // 兼容别名（由运行时 legacyBridge / stageLegacyAliases 提供）
    '--vn-text-dim', '--vn-control-bg', '--vn-code-bg', '--vn-header-bg', '--vn-shadow-color',
    '--vn-frame', '--vn-frame-soft', '--edge', '--panel', '--panel-bg', '--surface', '--text',
    '--text-primary', '--text-secondary', '--muted', '--border-color', '--input-bg',
    '--button-bg', '--accent', '--blue',
    '--vn-dialogue-background', '--vn-dialogue-text', '--vn-dialogue-accent',
    '--vn-dialogue-radius', '--vn-dialogue-opacity', '--vn-stage-bg',
    // --md-sys-* 由兼容桥注入，值来源同 token
  ])

  const stylesDir = path.resolve(__dirname, '../Visunovia.Editor/src/styles')
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.css')) files.push(full)
    }
  }
  walk(stylesDir)
  assert.ok(files.length >= 2, '应能找到皮肤与舞台样式文件')

  const unknown = new Set()
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    for (const match of text.matchAll(/var\((--[a-z0-9-]+)/g)) {
      const name = match[1]
      if (name.startsWith('--md-sys-')) continue
      if (!known.has(name)) unknown.add(`${path.basename(file)}: ${name}`)
    }
  }
  assert.deepEqual([...unknown], [], `皮肤 CSS 引用了未定义的变量: ${[...unknown].join(', ')}`)
})
