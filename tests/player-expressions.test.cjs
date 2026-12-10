// 表情差分：表情名 → 立绘解析 + 台词行把表情写进角色槽位
const test = require('node:test')
const assert = require('node:assert')
const {
  GameRuntime,
  SceneRunner,
  normalizeSceneGraph,
  resolveCharacterSprite,
  applyCharacterControls,
} = require('../Visunovia.Core/src/index.mjs')

const MANIFEST = {
  id: 'hero',
  displayId: '主角',
  sprites: ['Assets/Characters/hero/默认.png', 'Assets/Characters/hero/微笑.png', 'Assets/Characters/hero/生气.png'],
  expressions: { 害羞: 'Assets/Characters/hero/害羞差分.png' },
}

test('立绘解析：显式映射优先于文件名约定', () => {
  assert.strictEqual(resolveCharacterSprite(MANIFEST, '害羞'), 'Assets/Characters/hero/害羞差分.png')
  // 同名文件也存在时，显式映射仍然赢
  const withBoth = { ...MANIFEST, sprites: [...MANIFEST.sprites, 'Assets/Characters/hero/害羞.png'] }
  assert.strictEqual(resolveCharacterSprite(withBoth, '害羞'), 'Assets/Characters/hero/害羞差分.png')
})

test('立绘解析：文件名约定支持纯名、下划线、短横线、点分隔与子目录', () => {
  assert.strictEqual(resolveCharacterSprite(MANIFEST, '微笑'), 'Assets/Characters/hero/微笑.png')
  assert.strictEqual(resolveCharacterSprite(MANIFEST, '生气'), 'Assets/Characters/hero/生气.png')
  const variants = {
    sprites: [
      'Assets/Characters/hero/hero_难过.png',
      'Assets/Characters/hero/hero-惊讶.png',
      'Assets/Characters/hero/hero.无奈.png',
      'Assets/Characters/hero/sub/平静.png',
    ],
  }
  assert.strictEqual(resolveCharacterSprite(variants, '难过'), 'Assets/Characters/hero/hero_难过.png')
  assert.strictEqual(resolveCharacterSprite(variants, '惊讶'), 'Assets/Characters/hero/hero-惊讶.png')
  assert.strictEqual(resolveCharacterSprite(variants, '无奈'), 'Assets/Characters/hero/hero.无奈.png')
  assert.strictEqual(resolveCharacterSprite(variants, '平静'), 'Assets/Characters/hero/sub/平静.png')
})

test('立绘解析：没有表情 / 表情不存在 / 没有立绘时的兜底', () => {
  assert.strictEqual(resolveCharacterSprite(MANIFEST, ''), 'Assets/Characters/hero/默认.png')
  assert.strictEqual(resolveCharacterSprite(MANIFEST, '不存在的表情'), 'Assets/Characters/hero/默认.png')
  assert.strictEqual(resolveCharacterSprite({ sprites: [] }, '微笑'), '')
  assert.strictEqual(resolveCharacterSprite(null, '微笑'), '')
  assert.strictEqual(resolveCharacterSprite({ sprites: ['a.png'], expressions: { 微笑: '' } }, '微笑'), 'a.png')
})

test('立绘解析：大小写不敏感（英文表情名）', () => {
  const character = { sprites: ['Assets/Characters/hero/Happy.png'] }
  assert.strictEqual(resolveCharacterSprite(character, 'happy'), 'Assets/Characters/hero/Happy.png')
})

function makeGraph(nodes, connections) {
  return normalizeSceneGraph({
    id: 'demo',
    nodes,
    connections: connections || [],
  }, 'demo')
}

function chain(ids) {
  return ids.slice(0, -1).map((id, index) => ({
    id: `c-${index}`,
    from: { nodeId: id, port: 'execOut' },
    to: { nodeId: ids[index + 1], port: 'execIn' },
  }))
}

test('台词行：speakerEmotion 写进说话人槽位，并传给驱动', async () => {
  const nodes = [
    { id: 'start', type: 'StartNode', data: {} },
    {
      id: 'show',
      type: 'EventNode',
      data: { subType: 'showCharacter', characterId: 'hero', position: 'center' },
    },
    {
      id: 'say',
      type: 'DialogueNode',
      data: { speakerSlot: '1', speakerEmotion: '微笑', text: '早上好。' },
    },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ]
  const graph = makeGraph(nodes, chain(['start', 'show', 'say', 'end']))
  const runtime = new GameRuntime()
  runtime.characterSlots.set('1', {
    characterId: 'hero',
    displayName: '主角',
    sprite: 'Assets/Characters/hero/默认.png',
    expression: '',
    position: 'center',
    mode: 'show',
  })

  const entries = []
  const driver = {
    showDialogue: async (entry) => { entries.push(entry) },
    applyEvent: async () => {},
    showChoices: async () => 1,
    setPersistent: () => {},
    waitInput: async () => {},
  }
  await new SceneRunner({ graph, runtime, driver }).run()

  const slot = runtime.characterSlots.get('1')
  assert.strictEqual(slot.expression, '微笑')
  assert.strictEqual(entries.length, 1)
  assert.strictEqual(entries[0].speakerSlot, '1')
  assert.strictEqual(entries[0].emotion, '微笑')
  assert.strictEqual(entries[0].text, '早上好。')
  // 视图层据此换图（这里直接验证解析结果，避免复制视图逻辑）
  assert.strictEqual(resolveCharacterSprite(MANIFEST, entries[0].emotion), 'Assets/Characters/hero/微笑.png')
})

test('台词行：没有表情时不改动槽位上的既有表情', async () => {
  const nodes = [
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'say', type: 'DialogueNode', data: { speakerSlot: '1', text: '嗯。' } },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ]
  const graph = makeGraph(nodes, chain(['start', 'say', 'end']))
  const runtime = new GameRuntime()
  runtime.characterSlots.set('1', {
    characterId: 'hero', displayName: '主角', sprite: '', expression: '生气', position: 'center', mode: 'show',
  })
  const driver = {
    showDialogue: async () => {},
    applyEvent: async () => {},
    showChoices: async () => 1,
    setPersistent: () => {},
    waitInput: async () => {},
  }
  await new SceneRunner({ graph, runtime, driver }).run()
  assert.strictEqual(runtime.characterSlots.get('1').expression, '生气')
})

test('角色控制节点：expression 模式只改表情，不动立绘与位置', () => {
  const runtime = new GameRuntime()
  runtime.characterSlots.set('2', {
    characterId: 'hero', displayName: '主角', sprite: 'Assets/Characters/hero/默认.png', expression: '', position: 'left', mode: 'show',
  })
  applyCharacterControls(runtime, [{ slot: '2', mode: 'expression', expression: '生气' }])
  const slot = runtime.characterSlots.get('2')
  assert.strictEqual(slot.expression, '生气')
  assert.strictEqual(slot.sprite, 'Assets/Characters/hero/默认.png')
  assert.strictEqual(slot.position, 'left')
})

test('旁白（speakerSlot=all）不受表情影响', async () => {
  const nodes = [
    { id: 'start', type: 'StartNode', data: {} },
    { id: 'say', type: 'DialogueNode', data: { speakerSlot: 'all', speakerEmotion: '微笑', text: '夜。' } },
    { id: 'end', type: 'EndNode', data: { eventType: 'end_game' } },
  ]
  const graph = makeGraph(nodes, chain(['start', 'say', 'end']))
  const runtime = new GameRuntime()
  const entries = []
  await new SceneRunner({
    graph,
    runtime,
    driver: {
      showDialogue: async (entry) => { entries.push(entry) },
      applyEvent: async () => {},
      showChoices: async () => 1,
      setPersistent: () => {},
      waitInput: async () => {},
    },
  }).run()
  assert.strictEqual(entries[0].speaker, '')
  assert.strictEqual(runtime.characterSlots.size, 0)
})
