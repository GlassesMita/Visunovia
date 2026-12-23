const fs = require('node:fs/promises')
const path = require('node:path')

const DEFAULT_BASE_URL = 'http://127.0.0.1:9880'
const DEFAULT_TIMEOUT_MS = 180_000
const MAX_WAV_BYTES = 32 * 1024 * 1024
const MAX_ERROR_BYTES = 16 * 1024
const MAX_OPENAPI_BYTES = 256 * 1024

class GptSovitsError extends Error {
  constructor(message, code, status, options) {
    super(message, options)
    this.name = 'GptSovitsError'
    this.code = code
    this.status = status
  }
}

function getApiUrl(baseUrl, resource) {
  const url = typeof baseUrl === 'string' ? URL.parse(baseUrl.trim()) : null
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new GptSovitsError('GPT-SoVITS 服务地址须为 HTTP 或 HTTPS 基础 URL', 'GPT_SOVITS_INVALID_URL', 500)
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${resource}`
  return url
}

async function findVoiceServiceLauncher({ platform = process.platform, isPackaged, appPath, executablePath, baseUrl }) {
  if (platform !== 'win32' || baseUrl) return null

  try {
    const root = isPackaged ? path.dirname(executablePath) : path.resolve(appPath)
    const launcherDirectory = isPackaged ? root : path.join(root, 'scripts')
    const setupDirectory = path.join(launcherDirectory, 'gpt-sovits-windows')
    const launcher = path.join(launcherDirectory, 'Start-GPT-SoVITS.cmd')

    if (!(await fs.lstat(root)).isDirectory()) return null
    if (launcherDirectory !== root && !(await fs.lstat(launcherDirectory)).isDirectory()) return null
    if (!(await fs.lstat(setupDirectory)).isDirectory()) return null
    if (!(await fs.lstat(path.join(setupDirectory, 'Setup-GptSovits.ps1'))).isFile()) return null
    return (await fs.lstat(launcher)).isFile() ? launcher : null
  } catch {
    return null
  }
}

function readText(value, label, maxLength, { optional = false } = {}) {
  const text = typeof value === 'string' ? value.trim() : null
  if (text === null || (!text && !optional) || text.length > maxLength || text.includes('\0')) {
    const requirement = optional ? '可留空，最多' : '须填写，最多'
    throw new GptSovitsError(`${label}${requirement} ${maxLength} 个字符`, 'GPT_SOVITS_INVALID_INPUT', 400)
  }
  return text
}

function readLanguage(value, label) {
  const language = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[a-z]{2,12}(?:_[a-z]{2,12})?$/.test(language)) {
    throw new GptSovitsError(`请输入有效的${label}代码`, 'GPT_SOVITS_INVALID_INPUT', 400)
  }
  return language
}

function readReferencePath(value) {
  const path = readText(value, '参考音频路径', 4096)
  const windowsDrivePath = /^[a-z]:[\\/](?![\\/])/i.test(path)
  if (/^[\\/]{2}/.test(path) || (!windowsDrivePath && /^[a-z][a-z\d+.-]*:/i.test(path))) {
    throw new GptSovitsError('参考音频须使用 GPT-SoVITS 服务上的本地文件路径', 'GPT_SOVITS_INVALID_INPUT', 400)
  }
  return path
}

async function readResponseBytes(response, limit) {
  if (!response.body) return Buffer.alloc(0)
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel().catch(() => {})
    return null
  }
  const chunks = []
  const reader = response.body.getReader()
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, total)
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

async function probeVoiceService({ baseUrl = DEFAULT_BASE_URL, timeoutMs = 2_000 } = {}) {
  try {
    const response = await fetch(getApiUrl(baseUrl, 'openapi.json'), {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return false
    }

    const bytes = await readResponseBytes(response, MAX_OPENAPI_BYTES)
    const post = bytes && JSON.parse(bytes.toString('utf8'))?.paths?.['/tts']?.post
    return Boolean(post && typeof post === 'object' && !Array.isArray(post))
  } catch {
    return false
  }
}

function isCompleteWave(wav) {
  if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') return false
  if (wav.readUInt32LE(4) !== wav.length - 8) return false

  let offset = 12
  let blockSize = 0
  let samplesSize = 0
  while (offset + 8 <= wav.length) {
    const chunkId = wav.toString('latin1', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    const start = offset + 8
    offset = start + size + (size % 2)
    if (offset > wav.length) return false
    if (chunkId === 'fmt ') {
      if (size < 16 || wav.readUInt16LE(start + 2) === 0 || wav.readUInt32LE(start + 4) === 0) return false
      blockSize = wav.readUInt16LE(start + 12)
    }
    if (chunkId === 'data') samplesSize = size
  }
  return offset === wav.length && blockSize > 0 && samplesSize > 0 && samplesSize % blockSize === 0
}

async function readServiceError(response) {
  const body = await readResponseBytes(response, MAX_ERROR_BYTES)
  if (!body?.length) return ''
  try {
    const error = JSON.parse(body.toString('utf8'))
    return [error?.message, error?.Exception, error?.detail]
      .filter((part) => typeof part === 'string' && part.trim())
      .join(' · ')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim()
      .slice(0, 400)
  } catch {
    return ''
  }
}

async function synthesizeVoice({ baseUrl = DEFAULT_BASE_URL, text, textLang, refAudioPath, promptText = '', promptLang }, {
  signal, timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const url = getApiUrl(baseUrl, 'tts')
  const payload = {
    text: readText(text, '对白文本', 5000),
    text_lang: readLanguage(textLang, '对白语言'),
    ref_audio_path: readReferencePath(refAudioPath),
    prompt_text: readText(promptText, '参考音频台词', 5000, { optional: true }),
    prompt_lang: readLanguage(promptLang, '参考音频语言'),
    media_type: 'wav',
    streaming_mode: false,
  }
  const deadline = AbortSignal.timeout(timeoutMs)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'audio/wav, application/json' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    })
    if (!response.ok) {
      const detail = await readServiceError(response)
      const message = `GPT-SoVITS 合成请求失败（HTTP ${response.status}）`
      throw new GptSovitsError(detail ? `${message}。${detail}` : message, 'GPT_SOVITS_UPSTREAM', 502)
    }

    const audio = await readResponseBytes(response, MAX_WAV_BYTES)
    if (!audio) {
      throw new GptSovitsError('GPT-SoVITS 生成的音频超过 32 MiB', 'GPT_SOVITS_WAV_TOO_LARGE', 502)
    }
    if (!isCompleteWave(audio)) {
      throw new GptSovitsError('GPT-SoVITS 返回的音频无效或不完整', 'GPT_SOVITS_INVALID_WAV', 502)
    }
    return audio
  } catch (error) {
    if (error instanceof GptSovitsError) throw error
    if (signal?.aborted) {
      throw new GptSovitsError('GPT-SoVITS 配音生成已取消', 'GPT_SOVITS_CANCELLED', 409, { cause: error })
    }
    if (deadline.aborted) {
      throw new GptSovitsError('GPT-SoVITS 配音生成超时', 'GPT_SOVITS_TIMEOUT', 504, { cause: error })
    }
    throw new GptSovitsError('无法读取 GPT-SoVITS 响应，请确认 API v2 服务已启动且地址正确', 'GPT_SOVITS_UNREACHABLE', 502, { cause: error })
  }
}

module.exports = { GptSovitsError, synthesizeVoice, probeVoiceService, findVoiceServiceLauncher }
