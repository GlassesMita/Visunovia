'use strict'
// Run from any working directory. Production frontend outputs are never touched.
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const root = path.resolve(__dirname, '../..')
const out = path.join(root, 'build/cef-poc')
const { exportWeb } = require('../player-desktop/lib/exportWeb.cjs')
function run(file, args, cwd = root) {
  execFileSync(file, args, { cwd, stdio: 'inherit', windowsHide: true })
}
async function prepare() {
  fs.mkdirSync(out, { recursive: true })
  const fresh = fs.mkdtempSync(path.join(out, 'stage-'))
  for (const name of ['Player','Editor']) {
    const cwd = path.join(root, 'Visunovia.' + name)
    run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', path.join(fresh, name.toLowerCase())], cwd)
  }
  const projectDir = path.join(fresh, 'sample')
  run(process.execPath, ['scripts/make-sample-project.cjs', projectDir])
  fs.mkdirSync(path.join(projectDir,'Assets/Characters/ayase/Avatars'), { recursive: true })
  await exportWeb({projectDir, outputDir:path.join(fresh, 'web'), rendererDir:path.join(fresh,'player')})
  for (const name of ['editor','player','sample','web']) {
    const target = path.join(out, name)
    if (fs.existsSync(target)) fs.renameSync(target, path.join(fresh,'previous-' + name))
    fs.renameSync(path.join(fresh, name), target)
  }
}
prepare().catch(err => { console.error(err); process.exitCode = 1 })
