'use strict'

// node apps/native-player-prototype/benchmark.cjs [--rounds 9] [--auto-only] [--split] [--loose] [sample scripted night]
// Use trusted, locally built fixtures. One fresh process per sample. Timings come
// from the native reader, excluding process startup, rendering and script execution.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { parseArgs } = require('node:util')
const { checkNightVolumes } = require('./nightFixture.cjs')

const work = path.resolve(__dirname, '../../build/native-player-poc')
const supported = ['sample', 'scripted', 'night']
const { values, positionals } = parseArgs({
  options: { rounds: { type: 'string', default: '9' }, 'auto-only': { type: 'boolean' }, split: { type: 'boolean' }, loose: { type: 'boolean' } }, allowPositionals: true,
})
const variants = values['auto-only'] ? ['auto'] : ['encrypted', 'auto']
if (values.split) variants.push('auto-split')
const rounds = Number(values.rounds)
assert(/^[1-9]\d*$/.test(values.rounds) && rounds <= 100, '--rounds must be an integer from 1 to 100')
assert(process.platform === 'win32' && process.arch === 'x64', 'Windows x64 required')
const games = positionals.length ? positionals : supported
assert(games.every(name => supported.includes(name) || name === 'canteen') && new Set(games).size === games.length,
  'Choose from sample, scripted, canteen and night, without duplicates')

const exe = 'Visunovia.Native.exe'
const player = fs.readFileSync(path.join(work, 'template', exe))
const prefix = 'Visunovia.ReleaseSlot.v4:'
const marker = Buffer.from(prefix + '.'.repeat(128) + ':EndSlot')
const offset = player.indexOf(marker)
assert(offset >= 0 && offset === player.lastIndexOf(marker), 'Expected a unique release slot in the player template')
const slot = offset + Buffer.byteLength(prefix)

function matchesPlayer(candidate, variant, scriptHost, scripted) {
  if (fs.existsSync(scriptHost) !== scripted) return false
  if (variant === 'packages') return !scripted && candidate.equals(player)
  const digest = scripted ? createHash('sha256').update(fs.readFileSync(scriptHost)).digest() : Buffer.alloc(32)
  return candidate.length === player.length &&
    candidate.subarray(0, slot).equals(player.subarray(0, slot)) &&
    candidate.subarray(slot + 128).equals(player.subarray(slot + 128)) &&
    candidate.subarray(slot + 96, slot + 128).equals(digest) &&
    candidate.subarray(slot + 64, slot + 96).some(byte => byte !== 0) &&
    !candidate.equals(player)
}

function checkPackage(file, variant) {
  if (variant === 'packages') return assert(!fs.existsSync(file))
  const fd = fs.openSync(file, 'r')
  const header = Buffer.alloc(32)
  try { assert.equal(fs.readSync(fd, header), header.length) }
  finally { fs.closeSync(fd) }
  assert.equal(header.toString('latin1', 0, 4), 'VNPN')
  assert.equal(header.readUInt32LE(4), 4, 'Rebuild package ' + file)
  assert.equal(header[24], variant === 'encrypted' ? 1 : 0, 'Unexpected access mode for ' + file)
}

const fixtures = []
for (const game of games) {
  const scripted = game === 'scripted' || game === 'night'
  const selected = values.loose && !scripted ? [...variants, 'packages'] : variants
  const dirs = selected.map(variant => path.join(work, variant, game))
  if (game === 'night' && !positionals.length && dirs.every(dir => !fs.existsSync(dir))) {
    console.warn('Skipping unavailable local fixture: night')
    continue
  }
  fixtures.push(selected.map((variant, index) => {
    const dir = dirs[index]
    const host = path.join(dir, exe)
    const scriptHost = path.join(dir, 'Script.Host/VNScriptHost.exe')
    assert(fs.existsSync(host) && matchesPlayer(fs.readFileSync(host), variant, scriptHost, scripted),
      variant + '/' + game + ' missing or built with a different player. Rebuild all fixtures.')
    checkPackage(path.join(dir, 'game.vnpkg'), variant)
    if (game === 'night') checkNightVolumes(dir, variant === 'auto-split')
    else assert(!fs.existsSync(path.join(dir, 'Game.Data')))
    assert.equal(fs.existsSync(path.join(dir, 'game/project.json')), variant === 'packages')
    return { dir, host, game, variant, samples: [] }
  }))
}

function measure({ dir, host, game, variant }, out) {
  fs.mkdirSync(out)
  // Do not inherit a player's real passphrase, script authorization, or debugger settings.
  const env = { PATH: path.join(process.env.SystemRoot, 'System32'), VISUNOVIA_NATIVE_TEST: out }
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LOCALAPPDATA', 'USERPROFILE']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  if (variant === 'encrypted') env.VISUNOVIA_GAME_PASSPHRASE = 'NativeDemo-41-测试' // public fixture only
  const run = spawnSync(host, ['--benchmark', game, out],
    { cwd: dir, env, windowsHide: true, timeout: 120000, stdio: 'ignore' })
  const tag = variant + '/' + game
  assert.equal(run.status, 0, tag + ' benchmark failed: ' + (run.error?.code || run.signal || run.status))
  const { openMs, readMs, readAllocated, bytes, entries, largest, blocks, seekBlocks, seekBytes } = JSON.parse(
    fs.readFileSync(path.join(out, 'bench.json'), 'utf8').replace(/^\uFEFF/, ''))
  assert([openMs, readMs].every(n => Number.isFinite(n) && n >= 0), tag + ' invalid timings')
  assert([bytes, entries].every(n => Number.isSafeInteger(n) && n > 0), tag + ' invalid read counts')
  if (variant !== 'packages') {
    assert.equal(seekBlocks, 1)
    assert.equal(seekBytes, (largest - 1) % (256 * 1024) + 1)
  }
  return { bytes, entries, openMs, readMs, readAllocated, probe: { largest, blocks, seekBlocks, seekBytes } }
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

const temp = fs.realpathSync(os.tmpdir())
const scratch = fs.mkdtempSync(path.join(temp, 'Visunovia-Benchmark-'))
const counts = new Map()
try {
  // Rotate both dimensions to distribute the cost of running first or last.
  // Round 0 warms the OS file cache and supplies the comparison counts.
  for (let round = 0; round <= rounds; round++) {
    for (let i = 0; i < fixtures.length; i++) {
      const group = fixtures[(i + round) % fixtures.length]
      for (let j = 0; j < group.length; j++) {
        const fixture = group[(j + round) % group.length]
        const { game, variant } = fixture
        const { bytes, entries, openMs, readMs, readAllocated, probe } = measure(fixture, path.join(scratch, [round, game, variant].join('-')))
        if (round) assert.deepEqual(probe, fixture.probe)
        else fixture.probe = probe
        if (!counts.has(game)) counts.set(game, { bytes, entries })
        assert.deepEqual({ bytes, entries }, counts.get(game), variant + '/' + game + ' read a different payload')
        if (round) fixture.samples.push({ round, openMs, readMs, readAllocated })
      }
    }
  }

  const results = fixtures.flatMap(group => group.map(({ game, variant, samples, probe }) => ({
    game, variant, ...counts.get(game), ...probe,
    openMs: median(samples.map(s => s.openMs)),
    readMs: median(samples.map(s => s.readMs)),
    readAllocated: median(samples.map(s => s.readAllocated)),
    totalMs: median(samples.map(s => s.openMs + s.readMs)),
    samples,
  })))
  const report = { measuredAt: new Date().toISOString(), autoFormat: 'VNPN/4', warmups: 1, rounds, statistic: 'median', results }
  const filename = values.split ? 'benchmark-split.json' : values['auto-only'] ? 'benchmark-auto.json' : 'benchmark.json'
  fs.writeFileSync(path.join(work, filename), JSON.stringify(report, null, 2) + '\n')
  console.table(results.map(({ samples, ...row }) => row))
} finally {
  if (fs.realpathSync(scratch) === scratch && path.dirname(scratch) === temp &&
      path.basename(scratch).startsWith('Visunovia-Benchmark-'))
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
