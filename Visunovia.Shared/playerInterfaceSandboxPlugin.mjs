import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import sandboxPath from '../apps/player-desktop/lib/playerInterfaceSandboxPath.cjs'

const fileName = sandboxPath.PLAYER_INTERFACE_SANDBOX_PATH.slice(1)

export default function playerInterfaceSandboxPlugin() {
  const runner = readFileSync(new URL('./playerInterfaceSandboxFrame.js', import.meta.url), 'utf8').replace(/\r\n?/g, '\n')
  const hash = createHash('sha256').update(runner).digest('base64')
  const policy = [
    "default-src 'none'",
    `script-src 'sha256-${hash}' 'unsafe-eval'`,
    'worker-src blob:',
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><title>Visunovia UI sandbox</title></head><body><script>${runner}</script></body></html>`

  return {
    name: 'visunovia-player-interface-sandbox',
    // Serve a standalone document. Vite must not inject HMR or other app scripts into it.
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== sandboxPath.PLAYER_INTERFACE_SANDBOX_PATH) return next()
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
          ...sandboxPath.sandboxFrameHeaders,
        })
        response.end(html)
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source: html })
    },
  }
}
