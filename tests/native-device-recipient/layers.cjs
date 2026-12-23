'use strict'

// Windows end-to-end test with the real template. Run from the repository root:
// node tests/native-device-recipient/layers.cjs
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const work = path.join(root, 'build/native-player-poc')
const cli = path.join(root, 'scripts/export-native.cjs')
const env = { ...process.env }
for (const key of Object.keys(env)) {
  if (/^(?:VISUNOVIA_GAME_PASSPHRASE|VISUNOVIA_NATIVE_TEST|VISUNOVIA_NATIVE_MEMORY|NODE_OPTIONS|NODE_PATH)$/i.test(key))
    delete env[key]
}

function run(command, args, cwd, childEnv) {
  const result = spawnSync(command, args, {
    cwd, env: childEnv, windowsHide: true, timeout: 90000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error) throw result.error
  return result
}

function publish(project, output, ...options) {
  const result = run(process.execPath, [cli, project, '-o', output, ...options], root, env)
  assert.equal(result.status, 0, path.basename(output) + ': ' + result.stderr)
}

function test(temp) {
  const project = path.join(temp, 'sample')
  const single = path.join(temp, 'single')
  const release = path.join(temp, 'split')
  const other = path.join(temp, 'other')
  const data = path.join(release, 'Game.Data')
  const split = ['--split', '--volume-kib', '16384']
  let fixtureSize = 40 * 1024 * 1024
  fs.cpSync(path.join(work, 'game-staging/sample'), project, {
    recursive: true, filter(file) {
      assert(!fs.lstatSync(file).isSymbolicLink(), 'Unexpected link in the sample fixture')
      return true
    },
  })

  for (const options of [
    ['--volume-kib', '16383'],
    ['--data-dir', '../Outside'],
    ['--data-dir', 'Script.Host'],
    ['--data-dir', 'Game.Vnpkg'],
  ]) {
    const check = run(process.execPath, [cli, project, '--check', '--split', ...options], root, env)
    assert.equal(check.status, 1, 'Unexpectedly accepted ' + options.join(' '))
  }

  function player(dir, label, mode = '--benchmark', reject = false) {
    const logs = path.join(temp, label)
    const result = run(path.join(dir, 'Visunovia.Native.exe'), [mode, 'sample', logs], dir,
      { ...env, VISUNOVIA_NATIVE_TEST: logs })
    const log = fs.readFileSync(path.join(logs, 'run.log'), 'utf8')
    assert.equal(result.status, reject ? 1 : 0, label + ': ' + log)
    const report = path.join(logs, 'bench.json')
    if (reject) {
      assert.match(log, /^FAIL /m)
      assert.doesNotMatch(log, /PASS sample|Non-IL NativeAOT|Missing benchmark approval/)
      assert(!fs.existsSync(report))
      return log
    }
    if (mode === '--test') {
      assert.match(log, /VNPN\/4 NativeAOT package opened; scripted=False/)
      assert.match(log, /^PASS sample routes=2 .*AOT=0 audio=[1-9]\d*$/m)
      return
    }
    const { bytes, entries, largest, seekBlocks, seekBytes } = JSON.parse(fs.readFileSync(report, 'utf8'))
    assert(bytes > fixtureSize && entries > 0 && largest === fixtureSize)
    assert.equal(seekBlocks, 1)
    assert.equal(seekBytes, 256 * 1024)
    return { bytes, entries, largest }
  }

  // A padded, unreferenced fixture creates a long asset stream without allocating
  // 40 MiB in the test runner. The sample never sends this asset to the renderer.
  const padding = path.join(project, 'Assets/Images/VolumeFixture.png')
  fs.mkdirSync(path.dirname(padding), { recursive: true })
  fs.copyFileSync(path.join(project, 'Assets/Backgrounds/classroom.png'), padding, fs.constants.COPYFILE_EXCL)
  fs.truncateSync(padding, fixtureSize)

  // The default 128 MiB threshold keeps this game in one file.
  publish(project, single)
  assert(!fs.existsSync(path.join(single, 'Game.Data')))
  assert(fs.statSync(path.join(single, 'game.vnpkg')).size > fixtureSize)
  const baseline = player(single, 'baseline')
  publish(project, release, ...split)
  assert(fs.readdirSync(release).includes('Game.Data'))
  const master = path.join(release, 'game.vnpkg')
  const parts = fs.readdirSync(data).sort()
  assert(parts.length >= 2, 'Expected at least two external volumes')
  const header = 24
  const sizes = new Set([fs.statSync(master).size])
  for (const [i, name] of parts.entries()) {
    assert.equal(name, 'Assets.Part' + String(i + 1).padStart(4, '0') + '.vnpkg')
    const part = path.join(data, name)
    const fd = fs.openSync(part, 'r')
    try {
      const buffer = Buffer.alloc(header)
      assert.equal(fs.readSync(fd, buffer), header)
      assert.equal(buffer.toString('ascii', 0, 4), 'VNPS')
      assert.equal(buffer.readUInt32LE(4), 2)
    } finally { fs.closeSync(fd) }
    const size = fs.statSync(part).size
    assert(size > header && size <= header + 16384 * 1024, name + ': unexpected volume size')
    assert(!sizes.has(size), name + ': repeated package length')
    sizes.add(size)
  }
  player(release, 'play', '--test')
  assert.deepEqual(player(release, 'all-volumes'), baseline)
  console.log('PASS both routes, single-file and cross-volume reads, distinct package sizes', [...sizes])

  const nested = path.join(data, 'Audio.Main', 'Stage.Room')
  fs.mkdirSync(nested, { recursive: true })
  const moved = path.join(nested, 'Renamed.Volume.vnpkg')
  fs.renameSync(path.join(data, parts[0]), moved)
  assert.deepEqual(player(release, 'nested-part'), baseline)
  console.log('PASS recursively discovered renamed volume')

  const saved = path.join(temp, 'saved')
  for (const [label, file] of [['missing-master', master], ['missing-part', moved]]) {
    fs.renameSync(file, saved)
    player(release, label, '--benchmark', true)
    fs.renameSync(saved, file)
  }
  const extra = path.join(nested, 'Unexpected.Volume.vnpkg')
  fs.copyFileSync(moved, extra, fs.constants.COPYFILE_EXCL)
  player(release, 'duplicate-part', '--benchmark', true)
  fs.unlinkSync(extra)
  fs.writeFileSync(extra, Buffer.alloc(100, 42), { flag: 'wx' })
  player(release, 'unsigned-junk', '--benchmark', true)
  fs.unlinkSync(extra)
  console.log('PASS missing master, missing volume, duplicate volume and unsigned junk rejected')

  // Verify a custom directory in a separate export from the same project.
  publish(project, other, ...split, '--data-dir', 'Studio.Content')
  assert(!fs.existsSync(path.join(other, 'Game.Data')))
  assert(fs.readdirSync(other).includes('Studio.Content'))
  const custom = path.join(other, 'Studio.Content')
  assert.deepEqual(fs.readdirSync(custom).sort(), parts)
  assert.deepEqual(player(other, 'independent'), baseline)
  console.log('PASS custom Studio.Content directory')
  fs.renameSync(moved, saved)
  fs.copyFileSync(path.join(custom, parts[0]), moved, fs.constants.COPYFILE_EXCL)
  player(release, 'foreign-volume', '--benchmark', true)
  fs.unlinkSync(moved)
  fs.renameSync(saved, moved)
  assert.deepEqual(player(release, 'restored'), baseline)

  // Damage one payload byte in the test copy, leaving the VNPS header intact.
  const fd = fs.openSync(moved, 'r+')
  try {
    const byte = Buffer.alloc(1)
    assert.equal(fs.readSync(fd, byte, 0, 1, header), 1)
    byte[0] ^= 1
    assert.equal(fs.writeSync(fd, byte, 0, 1, header), 1)
  } finally { fs.closeSync(fd) }
  assert.match(player(release, 'damaged-data', '--benchmark', true), /分片未通过认证/)
  console.log('PASS foreign release rejected and damaged volume failed authentication on read')

  // Just above the default threshold, redistribute the excess rather than
  // creating a 1 MiB tail or treating a 129 MiB asset as indivisible.
  fixtureSize = 129 * 1024 * 1024
  fs.truncateSync(padding, fixtureSize)
  const automatic = path.join(temp, 'automatic')
  publish(project, automatic)
  const automaticDir = path.join(automatic, 'Game.Data')
  assert.deepEqual(fs.readdirSync(automaticDir), ['Assets.Part0001.vnpkg'])
  const lengths = [path.join(automatic, 'game.vnpkg'), path.join(automaticDir, 'Assets.Part0001.vnpkg')]
    .map(file => fs.statSync(file).size)
  assert.notEqual(lengths[0], lengths[1])
  assert(lengths.every(n => n > 50 * 1024 * 1024 && n < 80 * 1024 * 1024))
  player(automatic, 'automatic-boundary')
  console.log('PASS default 128 MiB threshold, no small tail', lengths)
}

assert.equal(process.platform, 'win32', 'The NativeAOT integration test requires Windows')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-layers-'))
try { test(temp) }
finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }) }
