// VNScript 宿主进程客户端：JSON-RPC 分帧、超时、崩溃重启。
// 用假的子进程替代 dotnet，验证协议层本身，不依赖 .NET 安装。
const test = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const { VnScriptHost } = require('../apps/editor-desktop/lib/vnscript/host.cjs')

function createFakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.written = []
  child.stdin = {
    write(line) {
      child.written.push(JSON.parse(line))
    },
    end() {},
  }
  child.kill = () => {
    if (child.exited) return
    child.exited = true
    child.emit('exit', 0)
  }
  child.reply = (payload) => child.stdout.emit('data', Buffer.from(`${JSON.stringify(payload)}\n`))
  return child
}

function createHost(options = {}) {
  const children = []
  const host = new VnScriptHost({
    command: 'fake-host',
    args: [],
    timeoutMs: options.timeoutMs ?? 1000,
    spawn: () => {
      const child = createFakeChild()
      children.push(child)
      return child
    },
  })
  return { host, children }
}

test('call 写出 id/method/params，收到回话后 resolve', async () => {
  const { host, children } = createHost()
  const pending = host.call('hello', { a: 1 })
  const child = children[0]
  assert.deepStrictEqual(child.written[0], { id: 1, method: 'hello', params: { a: 1 } })

  child.reply({ id: 1, ok: true, result: { protocol: 1 } })
  assert.deepStrictEqual(await pending, { protocol: 1 })
})

test('一次 data 里有多行时逐行解析，互不串号', async () => {
  const { host, children } = createHost()
  const first = host.call('schema', { script: 'weather' })
  const second = host.call('schema', { script: 'other' })
  const child = children[0]

  child.stdout.emit('data', Buffer.from(
    `${JSON.stringify({ id: 1, ok: true, result: { script: 'weather' } })}\n`
    + `${JSON.stringify({ id: 2, ok: true, result: { script: 'other' } })}\n`,
  ))

  assert.deepStrictEqual(await first, { script: 'weather' })
  assert.deepStrictEqual(await second, { script: 'other' })
})

test('宿主返回 error 时转成带 code 的 VnScriptError', async () => {
  const { host, children } = createHost()
  const pending = host.call('setValues', { script: 'weather', values: { Missing: 1 } })
  children[0].reply({ id: 1, ok: false, error: { code: 'READ_ONLY', message: '只读字段' } })

  await assert.rejects(pending, (error) => {
    assert.strictEqual(error.code, 'READ_ONLY')
    assert.strictEqual(error.status, 400)
    return true
  })
})

test('超时拒绝并累计次数，连续两次后杀掉宿主', async () => {
  const { host, children } = createHost({ timeoutMs: 20 })
  await assert.rejects(host.call('hello'), (error) => error.code === 'SCRIPT_HOST_TIMEOUT')
  await assert.rejects(host.call('hello'), (error) => error.code === 'SCRIPT_HOST_TIMEOUT')

  assert.strictEqual(children[0].exited, true)
  assert.strictEqual(host.running, false)
})

test('宿主退出时挂起的调用全部拒绝，下次调用重新拉起', async () => {
  const { host, children } = createHost()
  const pending = host.call('hello')
  children[0].emit('exit', 3)

  await assert.rejects(pending, (error) => error.code === 'SCRIPT_HOST_EXITED')
  assert.strictEqual(host.running, false)

  const again = host.call('hello')
  assert.strictEqual(children.length, 2)
  children[1].reply({ id: 2, ok: true, result: {} })
  await again
})

test('未配置命令时抛出 SCRIPT_HOST_UNAVAILABLE，而不是崩在 spawn 里', () => {
  const host = new VnScriptHost({ command: null })
  assert.throws(() => host.call('hello'), (error) => error.code === 'SCRIPT_HOST_UNAVAILABLE')
})
