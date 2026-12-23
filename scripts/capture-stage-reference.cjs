'use strict'

// Read-only, localhost-only layout probe. Do not save object handles, credentials,
// story content, texture data or arbitrary object dumps. Every run rediscovers IDs.
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { isDeepStrictEqual } = require('node:util')
const output = path.resolve(__dirname, '../build/native-player-poc/stage-reference')

function read(route) {
  const token = process.env.VISUNOVIA_STAGE_DEBUG_TOKEN
  if (!token) throw Error('Set VISUNOVIA_STAGE_DEBUG_TOKEN for this process before capture.')
  return new Promise((resolve, reject) => {
    const req = http.get({
      hostname: '127.0.0.1', port: 18765, path: '/api/' + route,
      headers: { Authorization: 'Bearer ' + token },
    }, res => {
      if (res.statusCode !== 200) {
        res.resume()
        return reject(Error('Stage debugger HTTP ' + res.statusCode + ' for ' + route))
      }
      const chunks = []
      let bytes = 0
      res.on('data', part => {
        if ((bytes += part.length) > 8 * 1024 * 1024) res.destroy(Error('Debugger reply too large'))
        else chunks.push(part)
      })
      res.on('error', reject)
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks))) }
        catch { reject(Error('Invalid debugger reply for ' + route)) }
      })
    })
    req.on('error', reject)
    req.setTimeout(5000, () => req.destroy(Error('Stage debugger timeout')))
  })
}

function scalar(v) {
  if (v == null || v.kind === 'null') return null
  const s = v.text
  if (v.kind === 'number') {
    if (!Number.isFinite(Number(s))) throw Error('Non-finite number')
    return Number(s)
  }
  if (v.kind === 'bool') return s === 'true'
  if (/^(Vector[234]|Rect|Color|Quaternion)$/.test(v.type)) {
    const tuple = s.slice(1, -1).split(',').map(Number)
    if (!tuple.every(Number.isFinite)) throw Error('Invalid ' + v.type)
    return tuple
  }
  return s
}
function handle(n) {
  if (!Number.isSafeInteger(n) || n <= 0) throw Error('Missing stage object')
  return n
}
const ref = (o, name) => o?.members.find(m => m.name === name)?.value
function pick(o, keys) {
  return o && Object.fromEntries(keys.split(' ').map(k => [k, scalar(ref(o, k))]))
}
const rect = o => pick(o, 'rect anchorMin anchorMax pivot anchoredPosition sizeDelta localPosition localScale localEulerAngles')
const object = n => read('objects/' + handle(n))
const follow = (o, key) => ref(o, key)?.handle ? object(ref(o, key).handle) : null
const components = async n => Object.fromEntries((await read('objects/' + handle(n) + '/components'))
  .map(c => [c.value.type, c.value.handle]))
const children = n => read('objects/' + handle(n) + '/children')
async function items(o, key) {
  const h = ref(o, key)?.handle
  if (!h) return []
  const data = await read('objects/' + handle(h) + '/items?offset=0&limit=128')
  if (data.more || data.items.length !== data.count) throw Error('Incomplete ' + key)
  return data.items
}
async function controller(manager) {
  const m = await object(manager)
  const c = await follow(m, '_standingCon')
  if (!c) throw Error('No standing controller in scene')
  const members = (await items(c, '_members')).map(i => ({ actor: scalar(i.key), slot: scalar(i.value) }))
    .sort((a, b) => a.slot - b.slot)
  return { m, c, cursor: { ...pick(m, '_storyID _pin'), members } }
}

async function sample() {
  const started = new Date().toISOString()
  const scene = (await read('scenes')).find(s => s.loaded && s.name === 'StoryScene')
  const root = scene?.roots.find(n => n.activeInHierarchy && n.name === 'StoryManager')
  if (!root) throw Error('Open a StoryScene with a visible stage first.')
  const manager = (await components(root.handle)).StoryManager
  const { m, c, cursor } = await controller(manager)
  const view = await follow(m, 'playData')
  const incoming = []
  for (const item of await items(view, 'StandingParameters')) {
    incoming.push(pick(await object(item.value.handle),
      'StandingCode Position PositionToIndex AppearType FadeDuration1 FadeDuration2 FadeDelay1 FadeDelay2'))
  }
  const parents = c.gameObject.ancestors
  const canvasComponents = await components(parents.find(n => n.text === '[Rect]PostProcessCanvas')?.handle)
  const canvas = await object(canvasComponents.Canvas)
  const camera = await follow(canvas, 'worldCamera')
  const zoomNode = (await read('objects/search?q=CameraMoveZoom')).find(n =>
    n.path?.startsWith('StoryManager/') && n.components.includes('StoryEffect_CameraMoveZoom'))
  const zoom = zoomNode && await object((await components(zoomNode.handle)).StoryEffect_CameraMoveZoom)
  const layers = {}
  for (const node of parents.filter(n => ['[Rect]PostProcessCanvas', '[Rect]Images', '[Rect]CameraZoom'].includes(n.text)))
    layers[node.text] = rect(await object((await components(node.handle)).RectTransform))
  layers[c.gameObject.name] = rect(await follow(c, 'rect_standings'))
  const shake = (await children(c.gameObject.handle)).find(n => n.name === '[Rect]Shake')
  layers[shake.name] = rect(await object((await components(shake.handle)).RectTransform))
  const order = async () => (await children(shake.handle)).map(n => ({ name: n.name, active: n.activeInHierarchy }))
  const siblings = await order()
  const slots = []
  for (const item of await items(c, '_standings')) {
    const image = await object(item.value.handle)
    const id = scalar(ref(image, '_index'))
    const material = await follow(image, '_images')
    const parts = material && await components(material.gameObject.handle)
    const node = image.gameObject
    const sibling = siblings.findIndex(s => s.name === node.name)
    const renderer = parts?.CanvasRenderer && await object(parts.CanvasRenderer)
    const spriteCanvas = parts?.Canvas && await object(parts.Canvas)
    slots.push({
      id, arrayIndex: item.index, sibling, activeInHierarchy: node.activeInHierarchy,
      member: cursor.members.find(a => a.slot === id)?.actor ?? null,
      ...pick(image, '_isUsingMoveAnimation _curScaleFactor _bodySize _headPosition _grayColor'),
      root: rect(await follow(image, 'rect_standing')),
      move: rect(await follow(image, '_effectRect')),
      opacity: scalar(ref(await follow(image, '_canvasGroup'), 'alpha')),
      asset: pick(await follow(image, '_standingAsset'),
        '_standingCode _scale _canvasScale _pngHeight _bodyRectPos _faceRectPos _facePivotPosY'),
      graphic: material && {
        active: material.gameObject.activeInHierarchy,
        rect: rect(await object(parts.RectTransform)),
        ...pick(material, 'offset1 size1 color1 offset2 size2 color2 color'),
        ...pick(renderer, 'absoluteDepth relativeDepth cull'),
        ...pick(spriteCanvas, 'renderOrder sortingOrder overrideSorting sortingLayerName'),
      },
    })
  }
  const snapshot = {
    schema: 1, started, scene: scene.name, ...cursor,
    dialog: pick(await follow(m, '_dialog'), 'Id OriginalId CharacterList Model Feeling Emotion WaitTime'),
    playing: pick(view, 'Teller Model ModelName IsMonologue'), incoming,
    controller: pick(c, '_standingScaleFactor _stdPosY _emotionDelayTime'),
    positionRule: pick(await follow(c, '_positionCalculator'), '_isCustom _width'),
    opacity: scalar(ref(await follow(c, '_canvasGroup'), 'alpha')),
    canvas: pick(canvas, 'renderMode pixelRect planeDistance scaleFactor renderOrder sortingOrder sortingLayerName'),
    scaler: pick(await object(canvasComponents.CanvasScaler), 'uiScaleMode referenceResolution screenMatchMode matchWidthOrHeight'),
    camera: pick(camera, 'orthographic orthographicSize fieldOfView aspect depth pixelRect'),
    zoom: pick(zoom, '_width _height IsEffectActive Duration HorizontalMovePercentage VerticalMovePercentage ZoomPercentage'),
    layers, slots,
  }
  if (!isDeepStrictEqual(siblings, await order()) || !isDeepStrictEqual(cursor, (await controller(manager)).cursor))
    throw Error('Stage changed during capture. Retry at a stable line.')
  if (!slots.length || new Set(slots.map(s => s.id)).size !== slots.length ||
      slots.some(s => !Number.isInteger(s.id) || s.sibling < 0 || !s.root?.anchoredPosition))
    throw Error('Cannot resolve standing nodes')
  snapshot.finished = new Date().toISOString()
  return snapshot
}

async function main() {
  const snapshot = await sample()
  fs.mkdirSync(output, { recursive: true })
  const file = path.join(output, 'stage-' + Date.now() + '.json')
  fs.writeFileSync(file, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' })
  console.log(file)
  console.table(snapshot.slots.map(s => ({ id: s.id, actor: s.member, active: s.activeInHierarchy,
    x: s.root.anchoredPosition[0], y: s.root.anchoredPosition[1], depth: s.graphic?.absoluteDepth })))
}

if (require.main === module) main().catch(err => { console.error(err.message); process.exitCode = 1 })
