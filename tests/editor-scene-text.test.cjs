// 剧本本地化工作表：抽取 / 补文本键 / CSV 往返
const test = require('node:test')
const assert = require('node:assert')
const {
  sanitizeTextKey,
  suggestTextKey,
  collectSceneStrings,
  applyTextKeys,
  buildTranslationCsv,
  parseTranslationCsv,
  prepareTranslationImport,
  rowsToTranslations,
} = require('../Visunovia.Editor/src/localization/sceneText.mjs')

function scene(nodes, id = 's1', name = '第一幕') {
  return { id, name, nodes, connections: [] }
}

function dialogue(id, text, extra = {}) {
  return { id, type: 'DialogueNode', data: { speakerSlot: 'all', text, ...extra } }
}

function choice(id, texts, extra = {}) {
  const data = { optionCount: texts.length, ...extra }
  texts.forEach((text, index) => { data[`choiceText_${index + 1}`] = text })
  return { id, type: 'ChoiceNode', data }
}

test('文本键：过滤非法字符，保持稳定', () => {
  assert.strictEqual(sanitizeTextKey('第一幕/n1 line'), '第一幕_n1_line')
  assert.strictEqual(sanitizeTextKey('  a.b-c  '), 'a.b-c')
  assert.strictEqual(suggestTextKey('scene 1', 'node/2', 'choice1'), 'scene_1.node_2.choice1')
})

test('抽取：台词与选项都被收集，空文案跳过', () => {
  const graph = scene([
    { id: 'start', type: 'StartNode', data: {} },
    dialogue('d1', '你好。'),
    dialogue('d2', '   '),
    choice('c1', ['打招呼', '沉默']),
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ])
  const rows = collectSceneStrings([graph])
  assert.deepStrictEqual(rows.map((row) => [row.nodeId, row.kind, row.option, row.text]), [
    ['d1', 'dialogue', 0, '你好。'],
    ['c1', 'choice', 1, '打招呼'],
    ['c1', 'choice', 2, '沉默'],
  ])
  assert.deepStrictEqual(rows.map((row) => row.keyField), ['textKey', 'choiceText_1Key', 'choiceText_2Key'])
  assert.deepStrictEqual(rows.map((row) => row.suggestedKey), ['s1.d1.line', 's1.c1.choice1', 's1.c1.choice2'])
  assert.strictEqual(rows[0].sceneName, '第一幕')
})

test('抽取：选项数缺省时按实际存在的文案补齐，不会漏掉第 5、6 项', () => {
  const node = { id: 'c9', type: 'ChoiceNode', data: { choiceText_5: '第五个', choiceText_6: '第六个' } }
  const rows = collectSceneStrings([scene([node])])
  assert.deepStrictEqual(rows.map((row) => row.option), [5, 6])
})

test('补文本键：只补空缺、不改动入参', () => {
  const graph = scene([
    dialogue('d1', '已有键的台词', { textKey: 'custom.key' }),
    dialogue('d2', '没有键的台词'),
    choice('c1', ['选项一'], { choiceText_1Key: 'already.there' }),
  ])
  const snapshot = JSON.parse(JSON.stringify(graph))
  const { scenes, changes } = applyTextKeys([graph])

  // 入参完全没被改
  assert.deepStrictEqual(graph, snapshot)
  assert.deepStrictEqual(changes, [{ sceneId: 's1', nodeId: 'd2', keyField: 'textKey', from: '', to: 's1.d2.line' }])

  const [next] = scenes
  assert.strictEqual(next.nodes[0].data.textKey, 'custom.key')
  assert.strictEqual(next.nodes[1].data.textKey, 's1.d2.line')
  assert.strictEqual(next.nodes[2].data.choiceText_1Key, 'already.there')
  // 未受影响的节点保持同一个对象引用（方便上层判断是否需要保存）
  assert.strictEqual(next.nodes[0], graph.nodes[0])
})

test('补文本键：overwrite 会覆盖已有键并逐条记录', () => {
  const graph = scene([dialogue('d1', '台词', { textKey: 'old.key' })])
  const { changes } = applyTextKeys([graph], { overwrite: true })
  assert.deepStrictEqual(changes, [{ sceneId: 's1', nodeId: 'd1', keyField: 'textKey', from: 'old.key', to: 's1.d1.line' }])
})

test('CSV：导出带表头、预填已有译文、正确转义', () => {
  const rows = collectSceneStrings([scene([
    dialogue('d1', '逗号, 引号" 与换行'),
    choice('c1', ['选项, 一']),
  ])])
  const csv = buildTranslationCsv(rows, { translations: { 's1.d1.line': 'Hello, "world"' } })
  const lines = csv.split('\r\n')
  assert.strictEqual(lines[0], 'scene,node,kind,option,key,source,translation')
  assert.ok(csv.includes('"逗号, 引号"" 与换行"'))
  assert.ok(csv.includes('s1.c1.choice1'))

  const parsed = parseTranslationCsv(csv)
  assert.deepStrictEqual(parsed.errors, [])
  assert.strictEqual(parsed.rows.length, 2)
  assert.strictEqual(parsed.rows[0].source, '逗号, 引号" 与换行')
  assert.strictEqual(parsed.rows[0].translation, 'Hello, "world"')
  assert.strictEqual(parsed.rows[1].translation, '')
})

test('CSV：解析容忍 BOM、CRLF、末尾空行与引号内换行', () => {
  const csv = '\uFEFFscene,node,kind,option,key,source,translation\r\n'
    + 's1,d1,dialogue,,s1.d1.line,"第一行\n第二行","Line1\nLine2"\r\n'
    + '\r\n'
  const { rows, errors } = parseTranslationCsv(csv)
  assert.deepStrictEqual(errors, [])
  assert.strictEqual(rows.length, 1)
  assert.strictEqual(rows[0].source, '第一行\n第二行')
  assert.strictEqual(rows[0].translation, 'Line1\nLine2')
})

test('CSV：列数不足的记录被忽略并报错，不抛异常', () => {
  const { rows, errors } = parseTranslationCsv('scene,node,kind,option,key,source,translation\ns1,d1,dialogue\n')
  assert.deepStrictEqual(rows, [])
  assert.strictEqual(errors.length, 1)
})

test('译文汇总：只收非空译文，未翻译的单独列出', () => {
  const rows = [
    { key: 'a', translation: '甲' },
    { key: 'b', translation: '  ' },
    { key: '', translation: '空的键' },
    { key: 'c', translation: '丙' },
  ]
  const { translations, missing } = rowsToTranslations(rows)
  assert.deepStrictEqual(translations, { a: '甲', c: '丙' })
  assert.deepStrictEqual(missing.map((row) => row.key), ['b', ''])
})

test('往返：导出 → 改译文 → 解析 → 汇总，键和文案都不变', () => {
  const rows = collectSceneStrings([scene([dialogue('d1', '原文一'), dialogue('d2', '原文二')])])
  const csv = buildTranslationCsv(rows)
  const parsed = parseTranslationCsv(csv)
  const filled = parsed.rows.map((row) => ({ ...row, translation: `译:${row.source}` }))
  const { translations } = rowsToTranslations(filled)
  assert.deepStrictEqual(translations, {
    's1.d1.line': '译:原文一',
    's1.d2.line': '译:原文二',
  })
})

// ---------------------------------------------------------------------------
// 端到端：编辑器写 Locales/<lang>.po → 播放器解析 → 引擎按语言显示译文
// ---------------------------------------------------------------------------
test('工作表导入报告原文已变、移除键和冲突键，保存有效行的原文', () => {
  const rows = collectSceneStrings([scene([
    dialogue('d1', '有效\n行', { textKey: 'one' }),
    dialogue('d2', '更新原文', { textKey: 'two' }),
    dialogue('d3', '第三行', { textKey: 'dupe' }),
    dialogue('d4', '第四行', { textKey: 'dupe' }),
  ])])
  const result = prepareTranslationImport([
    { key: 'ONE', source: '有效\r\n行', translation: 'Valid line' },
    { key: 'two', source: '过时原文', translation: 'Old line' },
    { key: 'deleted', source: '已删原文', translation: 'Deleted line' },
    { key: 'dupe', source: '第三行', translation: 'Ambiguous' },
  ], rows)
  assert.deepStrictEqual(result.translations, { one: 'Valid line' })
  assert.deepStrictEqual(result.sources, { one: '有效\n行' })
  assert.deepStrictEqual(result.stale.map(row => row.key), ['two', 'deleted', 'dupe'])
})

test('本地化闭环：写入 PO 后，播放器读到译文，引擎显示的是译文', async () => {
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const os = require('node:os')
  const { handleBackendRequest, createBackendState } = require('../apps/editor-desktop/backend.cjs')
  const { translationsFromPo } = require('../apps/player-desktop/lib/po.cjs')
  const { normalizeSceneGraph, validateSceneGraph, GameRuntime, SceneRunner } = require('../Visunovia.Core/src/index.mjs')
  const { applyTextKeys } = require('../Visunovia.Editor/src/localization/sceneText.mjs')
  const { compileVns } = require('../Visunovia.Editor/src/script/vnsCompile.mjs')

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vns-loc-'))
  try {
    const state = createBackendState()
    state.currentProject = {
      name: 'loc',
      projectPath: root,
      scenes: [],
      settings: { Language: 'zh-CN' },
    }
    await fs.mkdir(path.join(root, 'Locales'), { recursive: true })
    // 预先存在的条目必须保留
    await fs.writeFile(path.join(root, 'Locales', 'en-US.po'), 'msgid "menu.start"\nmsgstr "Start"\n', 'utf8')

    const request = async (method, url, payload) => {
      return await handleBackendRequest({ method, url, data: payload, params: {} }, { quit() {} }, state)
    }

    // 先给场景补文本键，再按真实键写 PO（键来自节点，测试不硬编码）
    const compiled = compileVns('主角: 早上好。\nend', { sceneId: 'demo' })
    const withKeys = applyTextKeys([{ ...compiled.graph, id: 'demo' }])
    const graph = normalizeSceneGraph(withKeys.scenes[0], 'demo')
    assert.deepStrictEqual(validateSceneGraph(graph), [])
    const assignedKey = withKeys.changes[0]?.to
    assert.ok(assignedKey, '没有生成文本键')

    const written = await request('PUT', '/localization/translations', {
      language: 'en-US',
      translations: { [assignedKey]: 'Good morning.' },
      sources: { [assignedKey]: '早上好。' },
    })
    assert.strictEqual(written.status, 200)
    assert.strictEqual(written.data.success, true)

    const poText = await fs.readFile(path.join(root, 'Locales', 'en-US.po'), 'utf8')
    const loaded = translationsFromPo(poText)
    assert.strictEqual(loaded[assignedKey], 'Good morning.')
    assert.ok(poText.includes('menu.start'), '原有条目被覆盖了')
    const catalog = await handleBackendRequest({
      method: 'GET', url: '/localization/translations', params: { lang: 'en-US' },
    }, { quit() {} }, state)
    assert.strictEqual(catalog.data.data.sources[assignedKey], '早上好。')

    const runtime = new GameRuntime()
    runtime.translation = loaded
    const said = []
    const driver = {
      showDialogue: async (entry) => { said.push(entry.text) },
      applyEvent: async () => {},
      showChoices: async () => 1,
      setPersistent: () => {},
      waitInput: async () => {},
    }
    // 需要立绘来确定说话人槽位，否则 speakerSlot 为空 → 这里直接看文本
    await new SceneRunner({ graph, runtime, driver }).run()
    assert.deepStrictEqual(said, ['Good morning.'])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('工程 Locales 只覆盖同名词条，不应替换内置语言包', async () => {
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const os = require('node:os')
  const { handleBackendRequest, createBackendState } = require('../apps/editor-desktop/backend.cjs')

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-locale-merge-'))
  const state = createBackendState()
  state.currentProject = {
    name: 'locale-merge',
    projectPath: root,
    scenes: [],
    settings: { Language: 'zh-CN' },
  }

  try {
    await fs.mkdir(path.join(root, 'Locales'), { recursive: true })
    // 工程里只放一条覆盖词条：其余界面文案必须继续来自内置语言包
    await fs.writeFile(
      path.join(root, 'Locales', 'zh-CN.po'),
      'msgid "panels.console"\nmsgstr "工程自定义控制台"\n',
      'utf8',
    )

    const response = await handleBackendRequest(
      { method: 'GET', url: '/localization/translations', params: { lang: 'zh-CN' } },
      { quit() {} },
      state,
    )

    assert.strictEqual(response.status, 200)
    assert.strictEqual(response.data.success, true)
    const translations = response.data.data.translations
    assert.strictEqual(translations['panels.console'], '工程自定义控制台')
    assert.strictEqual(translations['panels.hierarchy'], '层级')
    assert.ok(Object.keys(translations).length > 100, '内置词条被工程 Locales 覆盖掉了')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
