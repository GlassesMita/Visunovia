'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const {
  RELEASE_KEYS_FILE, generateProjectKeys, createReleaseKeys, readOrCreateProjectKeys,
} = require('../apps/player-desktop/lib/projectKeys.cjs')
const { packProject, loadPackage } = require('../apps/player-desktop/lib/vnpkg.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-release-keys-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const project = path.join(root, 'project')
  fs.mkdirSync(path.join(project, 'Scripts', 'Main'), { recursive: true })
  fs.writeFileSync(path.join(project, 'Project.tlor'), '<project><entryScene>start</entryScene></project>')
  fs.writeFileSync(path.join(project, 'Scripts', 'Main', 'start.lor'), '{"id":"start","nodes":[]}')
  return { root, project, file: path.join(project, RELEASE_KEYS_FILE) }
}

function encodePair(pair) {
  return {
    algorithm: pair.algorithm,
    privateKeyDer: pair.privateKeyDer.toString('base64'),
    publicKeyRaw: pair.publicKeyRaw.toString('base64'),
  }
}

test('同项目的每次发行沿用签名身份，只有当次 X25519 密钥能读取整包', async (t) => {
  const { root, project, file } = fixture(t)
  const a = createReleaseKeys(project)
  const b = createReleaseKeys(project)
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(stored.version, 2)
  assert.equal(stored.encryption, undefined)
  assert.deepEqual(stored.signing, encodePair(a.signing))
  assert.deepEqual(a.signing, b.signing)
  assert.notDeepEqual(a.encryption.publicKeyRaw, b.encryption.publicKeyRaw)
  fs.mkdirSync(path.join(project, 'Archive'))
  fs.copyFileSync(file, path.join(project, 'Archive', 'ReleaseKeys.json'))
  fs.copyFileSync(file, path.join(project, 'ReleaseKeys.JSON.bak'))
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0)

  const ids = new Set()
  for (const [name, current, other] of [['a', a, b], ['b', b, a]]) {
    const packagePath = path.join(root, name)
    const packed = await packProject({
      projectDir: project,
      outputPath: packagePath,
      recipientPublicKeyRaw: current.encryption.publicKeyRaw,
      signingPrivateKeyDer: current.signing.privateKeyDer,
      chunkedMedia: true,
    })
    ids.add(packed.packageId)
    const options = { packagePath, requireSignature: true, publisherPublicKeyRaw: a.signing.publicKeyRaw }
    await assert.rejects(loadPackage({ ...options, privateKeyDer: other.encryption.privateKeyDer }),
      { code: 'EWRONGKEY' })
    const reader = await loadPackage({ ...options, privateKeyDer: current.encryption.privateKeyDer })
    try {
      assert.equal(reader.manifest.entryScene, 'start')
      assert.equal(reader.list().some((entry) => entry.startsWith('Settings/')), false)
      assert.equal(reader.list().some((entry) => /releasekeys\.json/i.test(entry)), false)
    } finally {
      await reader.close()
    }
  }
  assert.equal(ids.size, 1, '轮换解密密钥时应保持存档标识')
})

test('读取旧版身份时不改写原文件，新旧导出入口均丢弃旧的接收密钥', (t) => {
  const { project, file } = fixture(t)
  const legacy = generateProjectKeys()
  const raw = JSON.stringify({
    ...legacy, signing: encodePair(legacy.signing), encryption: encodePair(legacy.encryption),
  })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, raw)
  for (const create of [createReleaseKeys, readOrCreateProjectKeys]) {
    const keys = create(project)
    assert.deepEqual(keys.signing, legacy.signing)
    assert.notDeepEqual(keys.encryption.publicKeyRaw, legacy.encryption.publicKeyRaw)
  }
  assert.equal(fs.readFileSync(file, 'utf8'), raw)
})

test('损坏、未知或不配对的签名身份会阻止导出，保留原文件以便恢复', (t) => {
  const { project, file } = fixture(t)
  const valid = encodePair(createReleaseKeys(project).signing)
  const other = generateProjectKeys()
  for (const raw of [
    '{',
    JSON.stringify({ version: 3, signing: valid }),
    JSON.stringify({ version: 2, signing: null }),
    ...[
      { ...valid, algorithm: 'x25519' },
      { ...valid, publicKeyRaw: valid.publicKeyRaw + '!' },
      { ...valid, publicKeyRaw: encodePair(other.signing).publicKeyRaw },
      { ...valid, privateKeyDer: encodePair(other.encryption).privateKeyDer },
      { ...valid, privateKeyDer: Buffer.alloc(48).toString('base64') },
    ].map((signing) => JSON.stringify({ version: 2, signing })),
  ]) {
    fs.writeFileSync(file, raw)
    assert.throws(() => createReleaseKeys(project), { code: 'ERELEASEKEYS' })
    assert.equal(fs.readFileSync(file, 'utf8'), raw)
  }
})

test('并发首次导出只发布一个项目签名身份，接收密钥互相独立', async (t) => {
  const { project, file } = fixture(t)
  const modulePath = require.resolve('../apps/player-desktop/lib/projectKeys.cjs')
  const script = [
    'const keys = require(process.argv[1]).createReleaseKeys(process.argv[2])',
    "console.log(keys.signing.publicKeyRaw.toString('base64'), keys.encryption.publicKeyRaw.toString('base64'))",
  ].join('\n')
  const run = promisify(execFile)
  const results = await Promise.all(Array.from({ length: 5 }, async () => {
    const { stdout } = await run(process.execPath, ['-e', script, modulePath, project], { windowsHide: true })
    return stdout.trim().split(' ')
  }))
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.ok(results.every(([signing]) => signing === stored.signing.publicKeyRaw))
  assert.equal(new Set(results.map(([, encryption]) => encryption)).size, results.length)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)])
})

test('不支持硬链接时同样保留并发创建的签名文件', (t) => {
  const { project, file } = fixture(t)
  const signing = generateProjectKeys().signing
  const concurrentFile = JSON.stringify({ version: 2, signing: encodePair(signing) })
  t.mock.method(fs, 'linkSync', () => {
    fs.writeFileSync(file, concurrentFile, { flag: 'wx' })
    throw Object.assign(new Error('硬链接不可用'), { code: 'ENOTSUP' })
  })
  assert.deepEqual(createReleaseKeys(project).signing, signing)
  assert.equal(fs.readFileSync(file, 'utf8'), concurrentFile)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)])
})
