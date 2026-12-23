'use strict'
// Optional codec check. FFmpeg generates inputs on the development machine only.
// Only replace the test script inside a disposable copy of a published Web package.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const work = path.resolve(__dirname, '../../build/cef-poc')
const parent = fs.realpathSync(os.tmpdir())
const dir = fs.mkdtempSync(path.join(parent, 'Visunovia-CEF-codecs-'))
const codecs = { wav: 'pcm_s16le', mp3: 'libmp3lame', ogg: 'libvorbis', opus: 'libopus', flac: 'flac', m4a: 'aac', aac: 'aac' }
const out = path.join(work, 'results', 'formats')

// Executed inside CEF. Observe play(), progression and ended on a real HTML element per file.
function exercise(types) {
  if (!window.__audioResults) {
    const results = window.__audioResults = {}
    for (const ext of types) {
      const tag = document.createElement('audio')
      document.body.appendChild(tag)
      tag.src = '/codec-test.' + ext
      const report = results[ext] = { played: false, advanced: false, ended: false }
      tag.ontimeupdate = () => { if (tag.currentTime > 0) report.advanced = true }
      tag.onended = () => { report.ended = true }
      tag.onerror = () => { report.error = tag.error.message || 'code ' + tag.error.code }
      tag.play().then(() => { report.played = true }, e => { report.error = e.message })
    }
  }
  const results = window.__audioResults
  if (!Object.values(results).every(row => row.error || row.played && row.advanced && row.ended)) return 'wait:codecs'
  console.log('[probe] format results ' + JSON.stringify(results))
  return results.wav.ended ? 'pass:codecs' : 'fail:baseline WAV'
}

try {
  fs.mkdirSync(out, { recursive: true })
  require('./extract.cjs')(path.join(work, 'packages/web-framework.zip'), dir)
  const ui = path.join(dir, 'ui')
  const source = path.join(ui, 'web-project/content/Assets/Sfx/bell.wav')
  for (const [ext, encoder] of Object.entries(codecs)) {
    execFileSync('ffmpeg.exe', ['-loglevel', 'error', '-nostdin', '-i', source, '-ar', '48000', '-c:a', encoder,
      path.join(ui, 'codec-test.' + ext)], { windowsHide: true })
  }
  fs.writeFileSync(path.join(dir, 'probe.js'), '(' + exercise.toString() + ')(' + JSON.stringify(Object.keys(codecs)) + ')')
  const run = spawnSync(path.join(dir, 'Visunovia.Cef.exe'), ['--test', '--out', out],
    { cwd: dir, windowsHide: true, encoding: 'utf8', timeout: 90000 })
  const log = [run.stdout, run.stderr, run.error?.message].filter(Boolean).join('\n')
  fs.writeFileSync(path.join(out, 'codecs.log'), log)
  const row = log.match(/\[probe\] format results (.+)/)
  if (run.status !== 0 || !row) throw Error(log.slice(-1200))
  const results = JSON.parse(row[1])
  fs.writeFileSync(path.join(out,'codecs.json'), JSON.stringify(results, null, 2) + '\n')
  console.table(results)
} finally {
  if (fs.realpathSync(dir) === dir && path.dirname(dir) === parent && path.basename(dir).startsWith('Visunovia-CEF-codecs-'))
    fs.rmSync(dir, { recursive: true, force: true })
}
