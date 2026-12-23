const { once } = require('node:events')
const { createServer } = require('node:http')
const assert = require('node:assert/strict')
const test = require('node:test')
const { probeVoiceService, synthesizeVoice } = require('../apps/editor-desktop/lib/gptSovits.cjs')

const voiceRequest = {
  text: '欢迎回来。',
  textLang: 'zh',
  refAudioPath: 'C:\\参考音频\\角色.wav',
  promptText: 'こんにちは。',
  promptLang: 'ja',
}

function createWave() {
  const wav = Buffer.alloc(48)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(32_000, 24)
  wav.writeUInt32LE(64_000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(4, 40)
  wav.writeInt16LE(1, 44)
  return wav
}

async function listen(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  return `http://127.0.0.1:${server.address().port}`
}

test('checks the configured API prefix for POST /tts without following redirects', async (t) => {
  let responseMode = 'ready'
  const requests = []
  const url = await listen(t, (request, response) => {
    requests.push(`${request.method} ${request.url}`)
    if (responseMode === 'redirect') {
      response.writeHead(302, { Location: '/elsewhere' }).end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    const paths = responseMode === 'ready' ? { '/tts': { post: {} } } : { '/tts': { get: {} } }
    response.end(JSON.stringify({ openapi: '3.1.0', paths }))
  })
  const baseUrl = `${url}/engine/`
  assert.equal(await probeVoiceService({ baseUrl }), true)
  responseMode = 'get-only'
  assert.equal(await probeVoiceService({ baseUrl }), false)
  responseMode = 'redirect'
  assert.equal(await probeVoiceService({ baseUrl }), false)
  assert.deepEqual(requests, Array(3).fill('GET /engine/openapi.json'))
})

test('treats a stalled API schema as unconfirmed', async (t) => {
  const baseUrl = await listen(t, (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.write('{')
  })
  assert.equal(await probeVoiceService({ baseUrl, timeoutMs: 100 }), false)
})

test('sends a non-streaming API v2 request with UTF-8 text and returns the WAV bytes', async (t) => {
  const wav = createWave()
  let received
  const baseUrl = await listen(t, async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    received = {
      method: request.method,
      url: request.url,
      contentType: request.headers['content-type'],
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
    }
    response.writeHead(200, { 'Content-Type': 'audio/wav' })
    response.end(wav)
  })

  assert.deepEqual(await synthesizeVoice({ ...voiceRequest, baseUrl: `${baseUrl}/api/` }), wav)
  assert.deepEqual(received, {
    method: 'POST',
    url: '/api/tts',
    contentType: 'application/json',
    body: {
      text: voiceRequest.text,
      text_lang: voiceRequest.textLang,
      ref_audio_path: voiceRequest.refAudioPath,
      prompt_text: voiceRequest.promptText,
      prompt_lang: voiceRequest.promptLang,
      media_type: 'wav',
      streaming_mode: false,
    },
  })
})

test('surfaces bounded GPT-SoVITS error details', async (t) => {
  const baseUrl = await listen(t, (request, response) => {
    response.writeHead(400, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ message: 'tts failed', Exception: `参考音频不存在\n${'a'.repeat(500)}` }))
  })
  await assert.rejects(synthesizeVoice({ ...voiceRequest, baseUrl }), (error) => {
    assert.equal(error.code, 'GPT_SOVITS_UPSTREAM')
    assert.equal(error.status, 502)
    assert.match(error.message, /HTTP 400.+参考音频不存在/)
    assert.ok(error.message.length < 450)
    return true
  })
})

test('rejects truncated, empty, and non-WAV success bodies', async (t) => {
  const wav = createWave()
  const invalidBodies = [wav.subarray(0, 46), Buffer.alloc(0), Buffer.from('{"message":"error"}')]
  const baseUrl = await listen(t, (request, response) => response.end(invalidBodies.shift()))
  for (let index = 0; index < 3; index += 1) {
    await assert.rejects(synthesizeVoice({ ...voiceRequest, baseUrl }), { code: 'GPT_SOVITS_INVALID_WAV' })
  }
})

test('rejects a WAV above the response limit before buffering it', async (t) => {
  const baseUrl = await listen(t, (request, response) => {
    response.writeHead(200, { 'Content-Length': 33 * 1024 * 1024 })
    response.flushHeaders()
  })
  await assert.rejects(synthesizeVoice({ ...voiceRequest, baseUrl }), { code: 'GPT_SOVITS_WAV_TOO_LARGE' })
})

test('times out when an inference response has started but stops sending audio', async (t) => {
  const baseUrl = await listen(t, (request, response) => {
    response.writeHead(200, { 'Content-Type': 'audio/wav' })
    response.write('RIFF')
  })
  await assert.rejects(synthesizeVoice({ ...voiceRequest, baseUrl }, { timeoutMs: 100 }), { code: 'GPT_SOVITS_TIMEOUT' })
})

test('cancels pending generation when the caller aborts', async (t) => {
  const controller = new AbortController()
  const baseUrl = await listen(t, (request, response) => {
    response.writeHead(200, { 'Content-Type': 'audio/wav' })
    response.write('RIFF')
    controller.abort()
  })
  await assert.rejects(synthesizeVoice({ ...voiceRequest, baseUrl }, { signal: controller.signal }), { code: 'GPT_SOVITS_CANCELLED' })
})

test('does not follow a redirect with dialogue text and reference path', async (t) => {
  let requests = 0
  const baseUrl = await listen(t, (request, response) => {
    requests += 1
    if (request.url === '/tts') {
      response.writeHead(307, { Location: '/different-endpoint' }).end()
      return
    }
    response.end(createWave())
  })
  await assert.rejects(synthesizeVoice({ ...voiceRequest, baseUrl }), { code: 'GPT_SOVITS_UPSTREAM' })
  assert.equal(requests, 1)
})

test('rejects empty dialogue and reference URLs before sending a request', async () => {
  await assert.rejects(synthesizeVoice({ ...voiceRequest, text: '  ' }), { code: 'GPT_SOVITS_INVALID_INPUT' })
  for (const refAudioPath of ['https://example.com/reference.wav', 'file:///tmp/reference.wav', '\\\\host\\reference.wav']) {
    await assert.rejects(synthesizeVoice({ ...voiceRequest, refAudioPath }), { code: 'GPT_SOVITS_INVALID_INPUT' })
  }
  await assert.rejects(synthesizeVoice({ ...voiceRequest, baseUrl: 'file:///tmp' }), { code: 'GPT_SOVITS_INVALID_URL' })
})
