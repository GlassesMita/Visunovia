/**
 * 无 Electron 的独立后端启动器（开发/测试用）
 *
 * 启动与桌面端相同的 HTTP 服务：静态前端 + /api 后端 + /mcp MCP 端点，
 * 全部仅绑定 127.0.0.1。浏览器直接访问 http://127.0.0.1:<port>/?project=<路径>
 * 即可在纯 Web 模式下运行编辑器（使用 HttpBackendProvider，无需 Electron bridge）。
 *
 * 用法：node scripts/dev-backend.cjs [port]
 */
const path = require('node:path')
const { createBackendState } = require('../apps/editor-desktop/backend.cjs')
const { startFrontendServer } = require('../apps/editor-desktop/server.cjs')

const port = Number(process.argv[2] || process.env.VISUNOVIA_BACKEND_PORT || '32523')
const staticRoot = path.resolve(__dirname, '..', 'www_build')

startFrontendServer({
  port,
  staticRoot,
  app: { quit: () => process.exit(0) },
  state: createBackendState(),
}).then((server) => {
  const actualPort = new URL(server.url).port
  console.log(`[Visunovia Standalone] 编辑器: http://127.0.0.1:${actualPort}/`)
  console.log(`[Visunovia Standalone] MCP:     http://127.0.0.1:${actualPort}/mcp`)
  console.log('[Visunovia Standalone] Ctrl+C 退出')
}).catch((error) => {
  console.error('[Visunovia Standalone] 启动失败:', error)
  process.exit(1)
})
