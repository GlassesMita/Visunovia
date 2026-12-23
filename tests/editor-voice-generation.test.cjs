const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { createBackendState, handleBackendRequest } = require('../apps/editor-desktop/backend.cjs')

const wav = Buffer.from('524946462600000057415645666d74201000000001000100803e0000007d00000200100064617461020000000100', 'hex')

async function voiceFixture(t, onSynthesis) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-voice-generation-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const state = createBackendState()
  const app = {
    getAppPath: () => path.resolve(__dirname, '..'),
    getPath: () => path.join(root, 'user-data'),
  }
  const requests = []
  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    requests.push({ method: request.method, path: request.url, body: JSON.parse(Buffer.concat(chunks)) })
    if (onSynthesis) await onSynthesis(response)
    else response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wav)
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })

  const previousUrl = process.env.VISUNOVIA_GPT_SOVITS_URL
  process.env.VISUNOVIA_GPT_SOVITS_URL = `http://127.0.0.1:${server.address().port}`
  t.after(() => {
    if (previousUrl === undefined) delete process.env.VISUNOVIA_GPT_SOVITS_URL
    else process.env.VISUNOVIA_GPT_SOVITS_URL = previousUrl
  })

  const createProject = async (name) => {
    const response = await handleBackendRequest({
      method: 'POST', url: '/project/new', data: { name, path: root },
    }, app, state)
    assert.equal(response.status, 200, JSON.stringify(response.data))
    return response.data.data.projectPath
  }
  const projectPath = await createProject('Voice Project')
  const generate = (data = {}) => handleBackendRequest({
    method: 'POST',
    url: '/project/voices/generate',
    data: {
      projectPath,
      text: '你好。',
      textLang: 'zh',
      refAudioPath: 'samples/reference.wav',
      promptText: '参考台词。',
      promptLang: 'zh',
      ...data,
    },
  }, app, state)

  return { root, projectPath, requests, createProject, generate }
}

test('generated voices use the trusted service and become regular project assets', { timeout: 15_000 }, async (t) => {
  const { projectPath, generate, requests } = await voiceFixture(t)
  const characterId = '角色 甲'
  const first = await generate({ characterId, baseUrl: 'http://127.0.0.1:1' })
  assert.equal(first.status, 200, JSON.stringify(first.data))
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].path, '/tts')
  assert.equal(requests[0].body.text, '你好。')
  assert.equal(requests[0].body.ref_audio_path, 'samples/reference.wav')

  const asset = first.data.data
  assert.equal(asset.extension, '.wav')
  assert.equal(asset.isDirectory, false)
  assert.equal(asset.size, wav.length)
  assert.equal(asset.relativePath, `Assets/Voices/${characterId}/${asset.name}`)
  assert.equal(asset.path, path.join(projectPath, 'Assets', 'Voices', characterId, asset.name))
  assert.deepEqual(await fs.readFile(asset.path), wav)

  const next = await generate({ characterId })
  assert.equal(next.status, 200)
  assert.notEqual(next.data.data.path, asset.path)
  assert.deepEqual((await fs.readdir(path.dirname(asset.path))).sort(), [asset.name, next.data.data.name].sort())

  const narration = await generate()
  assert.equal(narration.status, 200)
  assert.equal(narration.data.data.relativePath, `Assets/Voices/${narration.data.data.name}`)
})

test('invalid project destinations and upstream errors do not write audio assets', { timeout: 15_000 }, async (t) => {
  const { projectPath, generate, requests } = await voiceFixture(t, (response) => {
    response.writeHead(400, { 'Content-Type': 'application/json' }).end('{"message":"reference missing"}')
  })
  assert.equal((await generate({ projectPath: path.join(projectPath, 'Wrong Project') })).status, 409)
  assert.equal((await generate({ characterId: '../outside' })).status, 400)
  assert.equal(requests.length, 0)

  const failed = await generate({ characterId: 'New Character' })
  assert.equal(failed.status, 502)
  assert.equal(failed.data.code, 'GPT_SOVITS_UPSTREAM')
  assert.deepEqual(await fs.readdir(path.join(projectPath, 'Assets', 'Voices')), [])
})

test('voice generation cannot write into a linked project asset directory', { timeout: 15_000 }, async (t) => {
  const { root, projectPath, generate } = await voiceFixture(t)
  const outside = path.join(root, 'outside')
  await fs.mkdir(outside)
  await fs.symlink(outside, path.join(projectPath, 'Assets', 'Voices', 'Linked'), 'junction')

  assert.equal((await generate({ characterId: 'Linked' })).status, 400)
  assert.deepEqual(await fs.readdir(outside), [])
})

test('one synthesis runs at a time and a project switch discards its result', { timeout: 15_000 }, async (t) => {
  const entered = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const { projectPath, generate, createProject } = await voiceFixture(t, async (response) => {
    entered.resolve()
    await finish.promise
    response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wav)
  })
  const running = generate({ characterId: 'Character' })
  t.after(() => finish.resolve())
  await entered.promise
  const concurrent = await generate()
  assert.equal(concurrent.status, 409)
  assert.equal(concurrent.data.code, 'VOICE_GENERATION_BUSY')
  const otherProject = await createProject('Other Project')
  finish.resolve()

  const stale = await running
  assert.equal(stale.status, 409)
  assert.equal(stale.data.code, 'PROJECT_CHANGED')
  assert.deepEqual(await fs.readdir(path.join(projectPath, 'Assets', 'Voices')), [])
  assert.deepEqual(await fs.readdir(path.join(otherProject, 'Assets', 'Voices')), [])
})
