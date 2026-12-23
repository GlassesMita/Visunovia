'use strict'

// Windows x64. Build the native template and fixtures first, then run
// node tests/native-aot-integration.cjs. Keep each run for size comparisons.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { nightProject, checkNightVolumes, checkNightPlayback } = require('../apps/native-player-prototype/nightFixture.cjs')

assert.equal(process.platform, 'win32', 'Requires the Windows NativeAOT build tools and player')
const root = path.resolve(__dirname, '..')
const work = path.join(root, 'build/native-player-poc')
const results = path.join(work, 'v4-comparison')
fs.mkdirSync(results, { recursive: true })
const run = fs.mkdtempSync(path.join(results, 'aot-integration-'))
console.log('Results:', run)
const player = 'Visunovia.Native.exe'
const host = 'Script.Host/VNScriptHost.exe'
const volumeKiB = 16384
const system = path.join(process.env.SystemRoot, 'System32')
const env = { ...process.env }
for (const key of Object.keys(env)) {
  if (/^(VISUNOVIA_GAME_PASSPHRASE|VISUNOVIA_NATIVE_.*|VISUNOVIA_RENDERER|NODE_OPTIONS|NODE_PATH)$/i.test(key)) delete env[key]
}
// Isolate playback from the development tools used to publish the game.
const playback = { ...env }
for (const key of Object.keys(playback)) {
  if (/^(PATH|DOTNET_.*|CORECLR_.*|COMPlus_.*)$/i.test(key)) delete playback[key]
}
const missing = path.join(run, 'no-shared-dotnet')
Object.assign(playback, { PATH: system, DOTNET_ROOT: missing, DOTNET_ROOT_X64: missing, DOTNET_MULTILEVEL_LOOKUP: '0' })

function execute(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: root, env, windowsHide: true, encoding: 'utf8', timeout: 180000, ...options,
  })
  if (result.error) throw result.error
  return result
}

function extract(name, dir) {
  fs.mkdirSync(dir)
  const result = execute(path.join(system, 'tar.exe'), ['-xf', path.join(run, name + '.zip'), '-C', dir])
  assert.equal(result.status, 0, result.stderr)
}

function checkHeader(file, magic, version) {
  const header = Buffer.alloc(24)
  const fd = fs.openSync(file, 'r')
  try { assert.equal(fs.readSync(fd, header), header.length) }
  finally { fs.closeSync(fd) }
  assert.equal(header.toString('latin1', 0, 4), magic, file)
  assert.equal(header.readUInt32LE(4), version, file)
}

function inspect(dir, scripted, split) {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  const parts = []
  const sizes = {}
  for (const item of files) {
    if (item.isDirectory()) continue
    const file = path.join(item.parentPath, item.name)
    const name = path.relative(dir, file).replaceAll('\\', '/')
    assert(item.isFile(), name)
    sizes[name] = fs.statSync(file).size
    if (split && /^Game\.Data\/(Assets|Theme)\.Part\d{4}\.vnpkg$/.test(name)) {
      checkHeader(file, 'VNPS', 2)
      assert(sizes[name] > 24 && sizes[name] <= 24 + volumeKiB * 1024, name)
      parts.push(sizes[name])
    } else {
      assert([player, 'game.vnpkg', 'LICENSE', 'LICENSE-PLAYER'].includes(name) ||
        (scripted && name === host) || /^licenses\/.*\.txt$/i.test(name), 'Unexpected loose file: ' + name)
    }
  }
  assert(sizes[player] && sizes['game.vnpkg'])
  checkHeader(path.join(dir, 'game.vnpkg'), 'VNPN', 4)
  assert.equal(fs.existsSync(path.join(dir, 'Game.Data')), split)
  if (split) {
    assert.equal(parts.length, checkNightVolumes(dir, true).length)
    const lengths = [sizes['game.vnpkg'], ...parts]
    assert.equal(new Set(lengths).size, lengths.length, 'Repeated physical volume size')
    assert(lengths.every(bytes => bytes > 6 * 1024 * 1024), 'Unexpectedly small volume in night')
  }
  assert.equal(Boolean(sizes[host]), scripted)
  return {
    unpackedBytes: Object.values(sizes).reduce((sum, n) => sum + n, 0),
    playerBytes: sizes[player], hostBytes: sizes[host] || 0, packageBytes: sizes['game.vnpkg'],
    volumes: parts.length, volumeBytes: parts.sort((a, b) => b - a),
  }
}

function play(name, dir, logs, mode, rejected = false) {
  const restore = mode === '--restore-test'
  const result = execute(path.join(dir, player), [mode, name, logs], {
    cwd: dir, env: { ...playback, VISUNOVIA_NATIVE_TEST: logs, VISUNOVIA_NATIVE_MEMORY: restore ? '0' : '1' },
  })
  const text = fs.readFileSync(path.join(logs, restore ? 'restore.log' : 'run.log'), 'utf8')
  assert.equal(result.status, rejected ? 1 : 0, result.stderr + text.slice(-1400))
  assert.match(text, /^NativeAOT=True /m)
  assert(text.includes('VNPN/4 NativeAOT package opened; scripted=' + (name === 'sample' ? 'False' : 'True')))
  assert.doesNotMatch(text, /^JIT |JIT=|Audio failed|Event skipped|Audio unavailable/m)
  return text
}

function measurements(logs, invocations) {
  const rows = JSON.parse(fs.readFileSync(path.join(logs, 'memory.json'), 'utf8'))
  const calls = rows.filter(row => row.kind === 'script' && row.phase === 'current')
  assert.equal(calls.length, invocations)
  assert(calls.every(row => row.hostPrivate > 0 && row.hostWs > 0))
  assert.equal(rows.at(-1).hostPrivate, 0, 'Host still active after return to title')
  const max = field => Math.max(...rows.map(row => row[field]))
  assert.equal(max('hostPrivate') > 0, invocations > 0)
  return { sampledPlayerPrivateBytes: max('playerPrivate'), sampledHostPrivateBytes: max('hostPrivate') }
}

function verify(name, project, routes, events) {
  const dest = path.join(run, name)
  const dir = dest + '-unpacked'
  const logs = dest + '-logs'
  const split = name === 'night'
  const args = ['scripts/export-native.cjs', project, '-o', dest, '--zip']
  if (split) args.push('--volume-kib', String(volumeKiB))
  const exported = execute(process.execPath, args, { timeout: 300000 })
  fs.writeFileSync(dest + '-export.log', exported.stdout + exported.stderr)
  assert.equal(exported.status, 0, exported.stdout + exported.stderr)
  if (events.length) assert.match(exported.stdout, /NativeAOT/)
  extract(name, dir)
  const sizes = inspect(dir, events.length > 0, split)
  assert.deepEqual(sizes, inspect(dest, events.length > 0, split))

  const log = play(name, dir, logs, '--test')
  const count = 'AOT=' + events.length
  assert.match(log, new RegExp('^PASS ' + name + ' routes=' + routes + ' .* ' + count + ' audio=[1-9]\\d*$', 'm'))
  assert.equal((log.match(/^Non-IL NativeAOT \S+ win-x64$/gm) || []).length, events.length)
  assert.deepEqual([...log.matchAll(/^AOT invoke ([\w-]+)\.OnEvent$/gm)].map(m => m[1]), events)
  assert.match(log, /^Restore OK /m)
  assert.match(log, /^Slots OK /m)
  if (name === 'scripted') {
    assert.match(log, /AOT setValues weather .*"Intensity":7/)
    assert.equal((log.match(/^AOT invoke weather\.Awake$/gm) || []).length, routes)
    assert.match(log, /jit_weather Weather 7 /)
  }
  if (name === 'night') {
    checkNightPlayback(log, logs)
    assert.match(log, /XAudio2 blip\.wav:.*gain=0\.4/)
    for (const line of ['路线进度 1/2', '路线进度 2/2', '夜班归档完成']) assert(log.includes(line), line)
  }
  const resume = play(name, dir, logs, '--restore-test')
  if (name === 'night') checkNightPlayback(resume)
  assert(resume.includes('PASS restart ' + name))
  assert.doesNotMatch(resume, /^AOT invoke /m)
  assert.deepEqual(inspect(dir, events.length > 0, split), sizes, 'Release files changed during play')
  const report = { ...sizes, zipBytes: fs.statSync(dest + '.zip').size, routes, events, ...measurements(logs, events.length) }
  console.log('PASS', name, report)
  return report
}

const report = {
  sample: verify('sample', path.join(work, 'game-staging/sample'), 2, []),
  scripted: verify('scripted', path.join(work, 'game-staging/scripted'), 2, ['weather', 'weather']),
}

if (fs.existsSync(path.join(nightProject, 'Project.tlor'))) {
  report.night = verify('night', nightProject, 3, ['night-drive-log', 'night-drive-log', 'night-drive-archive'])

  // Use a separate extraction: preserve the successful products and their logs.
  const wrong = path.join(run, 'wrong-host')
  extract('scripted', wrong)
  fs.copyFileSync(path.join(run, 'night-unpacked', host), path.join(wrong, host))
  const rejected = play('scripted', wrong, wrong + '-logs', '--test', true)
  assert.match(rejected, /^FAIL /m)
  assert.match(rejected, /播放器组件与构建版本不匹配 VNScriptHost\.exe/)
  assert.doesNotMatch(rejected, /^Non-IL NativeAOT |^AOT invoke |^PASS /m)
  report.mismatchedHostRejected = true
  console.log('PASS mismatched AOT host rejected before startup')
} else {
  report.mismatchedHostRejected = null
  console.warn('Skipping night and cross-game host comparison, missing local project:', nightProject)
}
fs.writeFileSync(path.join(run, 'report.json'), JSON.stringify(report, null, 2) + '\n')
