'use strict'
// Exercise the ZIPs in clean folders outside the repo. Do not resolve modules from the workspace.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const work = path.resolve(__dirname,'../../build/cef-poc')
const packages = path.join(work,'packages')
const result = path.join(work,'results')
const sizes = JSON.parse(fs.readFileSync(path.join(packages,'sizes.json'),'utf8'))
const names = process.argv.slice(2)
const all = ['framework','standalone'].flatMap(runtime => ['editor','player','web'].map(m => m+'-'+runtime))

function verify(name) {
  if (!all.includes(name) || !sizes[name]) throw Error('Missing build: '+name)
  const [mode, runtime] = name.split('-')
  const archive = path.join(packages, name+'.zip')
  const parent = fs.realpathSync(os.tmpdir())
  const dir = fs.mkdtempSync(path.join(parent,'Visunovia-CEF-test-'))
  try {
    if (fs.statSync(archive).size !== sizes[name].zipBytes) throw Error('Archive size mismatch')
    require('./extract.cjs')(archive, dir)
    const files = fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e => e.isFile())
    const bytes = files.reduce((n,e) => n+fs.statSync(path.join(e.parentPath,e.name)).size,0)
    if (bytes !== sizes[name].bytes) throw Error('Unexpected unpacked size: '+bytes)
    if (files.some(e=>/^(?:electron\.exe|WebView2Loader\.dll|app\.asar|Ultralight\.dll)$/i.test(e.name))) throw Error('Unexpected browser runtime')
    if (fs.existsSync(path.join(dir,'node.exe')) !== (mode!=='web')) throw Error('Unexpected Node distribution')
    const out = path.join(result,runtime)
    fs.mkdirSync(out,{recursive:true})
    const flags = ['--test','--out',out]
    const required = ['libcef.dll', 'LICENSE', 'LICENSE-PLAYER', 'licenses/CEF/CREDITS.html',
      'licenses/CEF/LICENSE.txt', 'licenses/CEF/README.txt', 'licenses/CefSharp/LICENSE', 'licenses/Frontend-NOTICES.txt']
    if (runtime === 'standalone') required.push('coreclr.dll', 'licenses/Microsoft.NETCore.App/LICENSE.TXT',
      'licenses/Microsoft.NETCore.App/THIRD-PARTY-NOTICES.TXT', 'licenses/Microsoft.WindowsDesktop.App/LICENSE')
    if (mode !== 'web' && !fs.readdirSync(path.join(dir, 'licenses')).some(n => /^node-LICENSE-v.+\.txt$/.test(n)))
      throw Error('Missing Node.js license')
    for (const file of required) {
      if (!fs.statSync(path.join(dir, file)).size) throw Error('Missing runtime or license: ' + file)
    }
    const run = spawnSync(path.join(dir,'Visunovia.Cef.exe'),flags, {
      cwd:dir, windowsHide:true, encoding:'utf8', timeout:90000,
      env:{ ...process.env, NODE_PATH:'', NODE_OPTIONS:'' }
    })
    const log = [run.stdout,run.stderr,run.error?.message,'Exit status '+run.status].filter(Boolean).join('\n')
    fs.writeFileSync(path.join(out,mode+'.log'),log)
    if (run.status !== 0 || !log.includes('pass:')) throw Error(name+'\n'+log.slice(-1600))
    if (mode==='editor' && !log.includes('PUT /api/scenegraphs/start -> 200')) throw Error('Missing scene save')
    if (mode !== 'editor' && (!log.includes('audio <audio> play=resolved progress=true ended=true')
        || !log.includes('audio bell play=resolved progress=true ended=true')
        || (log.match(/audio theme play=resolved progress=true/g) || []).length < 2))
      throw Error('HTML audio playback not confirmed: ' + name)
    console.log(name, 'OK', sizes[name].mib,'MiB, zip',sizes[name].zipMiB,'MiB')
  } finally {
    if (fs.realpathSync(dir) === dir && path.dirname(dir)===parent && path.basename(dir).startsWith('Visunovia-CEF-test-'))
      fs.rmSync(dir,{recursive:true,force:true})
  }
}
for (const name of (names.length ? names : all)) {
  try { verify(name) }
  catch (error) { console.error(error); process.exitCode=1 }
}
