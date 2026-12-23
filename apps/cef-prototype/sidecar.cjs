'use strict'
// Only the isolated sample is used. No project or credentials on the command line.
const path = require('node:path')
const fs = require('node:fs')
const {randomBytes} = require('node:crypto')
const {once} = require('node:events')
async function main() {
  const [mode, ui, work] = process.argv.slice(2)
  const project = path.join(work,'sample')
  const repo = fs.existsSync(path.join(__dirname, 'apps')) ? __dirname : path.resolve(__dirname, '../..')
  const token = randomBytes(32).toString('hex')
  let server
  if (mode === 'editor') {
    const { startFrontendServer } = require(path.join(repo, 'apps/editor-desktop/server.cjs'))
    const app = { getPath: () => work, getAppPath: () => repo, quit: () => process.exit(0) }
    server = await startFrontendServer({port:0, staticRoot:ui, httpApiToken:token, mcpToken:randomBytes(32).toString('hex'), app})
  } else if (mode === 'player') {
    const { ProjectSource } = require(path.join(repo, 'apps/player-desktop/lib/source.cjs'))
    const { createPlayerServer } = require(path.join(repo, 'apps/player-desktop/lib/contentServer.cjs'))
    server = await createPlayerServer({port:0, staticRoot:ui, source:new ProjectSource(project),sessionToken:token})
  } else throw Error('Unknown mode')
  process.stdout.write(server.url + ' ' + token + '\n')
  process.stdin.resume()
  await once(process.stdin,'end')
  await server.close()
  process.exit(0)
}
main().catch(e=>{ console.error(e); process.exit(1) })
