const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const editorRoot = path.resolve(__dirname, '../Visunovia.Editor')
const goodHealth = { status: 200, data: { success: true, status: 'ok' } }
let vitePath
try {
  vitePath = require.resolve('vite/package.json', { paths: [editorRoot] })
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error
}

test('编辑器后端连接回归', { skip: !vitePath && '需要安装 Editor 前端依赖' }, async (t) => {
  const viteEntry = path.join(path.dirname(vitePath), 'dist', 'node', 'index.js')
  const { createServer } = await import(pathToFileURL(viteEntry).href)
  const vite = await createServer({
    configFile: false,
    root: editorRoot,
    appType: 'custom',
    resolve: { alias: { '@': path.join(editorRoot, 'src') } },
    server: { middlewareMode: true, hmr: false, watch: null },
  })
  t.after(() => vite.close())

  const { createBackendProvider } = await vite.ssrLoadModule('/src/api/backendProvider.ts')
  const { useBackendConnectionMonitor } = await vite.ssrLoadModule('/src/composables/useBackendConnectionMonitor.ts')

  function setup(subtest, request) {
    global.window = { setInterval, clearInterval, setTimeout, clearTimeout, visunoviaDesktop: { platform: 'electron', request } }
    const monitor = useBackendConnectionMonitor()
    subtest.after(() => {
      monitor.stopBackendHealthMonitor()
      delete global.window
    })
    return { monitor, provider: createBackendProvider() }
  }

  await t.test('按桌面能力独立选择请求和资源通道，无能力时回退到 Web', async (subtest) => {
    const urls = await vite.ssrLoadModule('/src/utils/backendUrl.ts')
    setup(subtest, async () => goodHealth)
    delete window.visunoviaDesktop.platform
    assert.deepEqual(await createBackendProvider().checkHealth(), goodHealth)
    assert.equal(await urls.initializeBackendBaseUrl(), '')
    window.visunoviaDesktop = { platform: 'electron', getBackendBaseUrl: async () => 'visunovia://resource' }
    assert.ok(createBackendProvider().client)
    await urls.initializeBackendBaseUrl()
    assert.equal(urls.resolveBackendUrl('/api/file'), 'visunovia://resource/api/file')
    delete window.visunoviaDesktop
    await urls.initializeBackendBaseUrl()
    assert.equal(urls.resolveBackendUrl('/api/file'), '/api/file')
  })

  await t.test('桌面走 IPC，工程状态或接口错误不会弹出断线提示', async (subtest) => {
    const healthCalls = []
    let businessStatus = 400
    const { monitor, provider } = setup(subtest, async (request) => {
      if (request.url === '/system/health') {
        healthCalls.push(request)
        return goodHealth
      }
      return { status: businessStatus, data: { error: '业务请求失败' } }
    })
    monitor.startBackendHealthMonitor(() => provider.checkHealth())
    await monitor.checkBackendHealth()
    for (const status of [400, 403, 500]) {
      businessStatus = status
      await assert.rejects(provider.request({ method: 'GET', url: '/project' }), { status })
    }
    assert.deepEqual(healthCalls, [{ method: 'GET', url: '/system/health', timeout: 5_000 }])
    assert.equal(monitor.visible.value, false)
    assert.equal(monitor.retryCount.value, 0)
  })

  await t.test('第一次探测失败不打断工作，持续失联后提示并在恢复时关闭', async (subtest) => {
    let available = false
    const { monitor, provider } = setup(subtest, async ({ url }) => {
      if (available) return goodHealth
      if (url === '/system/health') throw new Error('测试 IPC 断线')
      return { status: 404, data: { error: '未找到工程' } }
    })
    monitor.startBackendHealthMonitor(() => provider.checkHealth())
    await monitor.checkBackendHealth()
    assert.equal(monitor.retryCount.value, 1)
    assert.equal(monitor.visible.value, false)

    await monitor.checkBackendHealth()
    assert.equal(monitor.retryCount.value, 2)
    assert.equal(monitor.visible.value, true)
    assert.equal(monitor.lastError.value, '测试 IPC 断线')

    available = true
    await monitor.checkBackendHealth()
    assert.equal(monitor.retryCount.value, 0)
    assert.equal(monitor.visible.value, false)
  })

  await t.test('配置的 Web 服务需返回健康 JSON，HTML 页面不会被当成后端', async (subtest) => {
    const { monitor } = setup(subtest, async () => goodHealth)
    delete window.visunoviaDesktop
    const provider = createBackendProvider()
    const requests = []
    provider.client.defaults.adapter = async (config) => {
      requests.push([config.baseURL, config.url, config.timeout])
      return { status: 200, data: '<!doctype html>', headers: {}, config }
    }
    monitor.startBackendHealthMonitor(() => provider.checkHealth())
    await monitor.checkBackendHealth()
    await monitor.checkBackendHealth()
    assert.equal(monitor.visible.value, true)
    assert.match(monitor.lastError.value, /健康状态无效/)
    assert.deepEqual(requests, [['/api', '/system/health', 5_000], ['/api', '/system/health', 5_000]])
  })

  await t.test('延迟失败的探测不会覆盖已收到的新响应', async (subtest) => {
    let failProbe
    const probe = new Promise((_resolve, reject) => { failProbe = reject })
    const { monitor, provider } = setup(subtest, async ({ url }) => url === '/system/health' ? probe : goodHealth)
    monitor.startBackendHealthMonitor(() => provider.checkHealth())
    const waiting = monitor.checkBackendHealth()
    await provider.request({ method: 'GET', url: '/settings' })
    failProbe(new Error('先前的 IPC 请求取消'))
    await waiting
    assert.equal(monitor.retryCount.value, 0)
    assert.equal(monitor.visible.value, false)
  })
})
