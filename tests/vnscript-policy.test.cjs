'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { VnScriptHost } = require('../apps/editor-desktop/lib/vnscript/host.cjs')
const { VnScriptService, compileVnScripts } = require('../apps/editor-desktop/lib/vnscript/service.cjs')
const { compileReleaseScripts } = require('../apps/player-desktop/lib/vnscript-release.cjs')
const { packProject } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { exportNative } = require('../apps/player-desktop/lib/exportNative.cjs')

function env(t, key, value) {
  const before = process.env[key]
  process.env[key] = value
  t.after(() => {
    if (before === undefined) delete process.env[key]
    else process.env[key] = before
  })
}

const setting = 'VISUNOVIA_VNSCRIPT_POLICY'
const request = { projectPath: 'project', rid: 'win-x64', policy: 'standard' }
const capabilities = { policies: ['standard', 'restricted'] }

test('standard preserves the old compile request and ignores caller policy, unknown policy fails before RPC', async t => {
  env(t, setting, '')
  const call = t.mock.fn(async () => ({ compiled: true }))
  for (const policy of ['', 'standard']) {
    process.env[setting] = policy
    await compileVnScripts({ call }, { ...request, policy: 'restricted' }, 1234)
    assert.deepEqual(call.mock.calls.at(-1).arguments, ['compile', { projectPath: 'project', rid: 'win-x64' }, { timeoutMs: 1234 }])
  }
  process.env[setting] = 'invalid'
  await assert.rejects(compileVnScripts({ call }, request), { code: 'VNSCRIPT_INVALID_POLICY' })
  assert.equal(call.mock.callCount(), 2)
})

test('restricted requires an advertised policy, a matching reply and the compiler digest on success', async t => {
  env(t, setting, 'restricted')
  for (const policies of [undefined, 'restricted', ['standard']]) {
    const call = t.mock.fn(async () => ({ policies }))
    await assert.rejects(compileVnScripts({ call }, request), { code: 'VNSCRIPT_POLICY_UNSUPPORTED' })
    assert.deepEqual(call.mock.calls.map(c => c.arguments[0]), ['hello'])
  }
  for (const reply of [{}, { policy: 'standard', compiled: true }, { policy: 'restricted', compiled: true, assembly: 'test.dll' }]) {
    const call = t.mock.fn(async method => method === 'hello' ? capabilities : reply)
    await assert.rejects(compileVnScripts({ call }, request), { code: 'VNSCRIPT_POLICY_MISMATCH' })
    assert.deepEqual(call.mock.calls.map(c => c.arguments[0]), ['hello', 'compile'])
    assert.equal(call.mock.calls[1].arguments[1].policy, 'restricted')
  }
})

async function fixture(t) {
  env(t, setting, 'restricted')
  env(t, 'VISUNOVIA_SCRIPT_HOST', process.execPath)
  t.mock.method(VnScriptHost.prototype, 'start', () => assert.fail('the test must not start a host'))
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-policy-'))
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const projectDir = path.join(root, 'game')
  const scripts = path.join(projectDir, 'VNScripts')
  await fs.mkdir(path.join(scripts, 'bundle'), { recursive: true })
  await fs.writeFile(path.join(scripts, 'bundle', 'previous.dll'), 'old')
  await fs.writeFile(path.join(scripts, 'Weather.vnscript'), 'public class Weather {}')
  return { root, projectDir, scripts }
}

async function emit(params) {
  assert.equal(params.policy, 'restricted')
  const bundle = params.outputDir || path.join(params.projectPath, 'VNScripts', 'build', params.rid, 'v1000')
  await fs.mkdir(bundle, { recursive: true })
  const assembly = path.join(bundle, 'VNScript.Test.dll')
  await fs.writeFile(assembly, 'fresh')
  const assemblySha256 = createHash('sha256').update('fresh').digest('hex').toUpperCase()
  return { policy: params.policy, compiled: true, bundle, assembly, assemblySha256 }
}

test('editor requires this session’s restricted output, validates the approval snapshot and forgets failed builds', async t => {
  const { projectDir } = await fixture(t)
  let rejectBuild = false
  const load = t.mock.fn(() => ({ scripts: [] }))
  t.mock.method(VnScriptHost.prototype, 'call', async (method, params) => {
    if (method === 'hello') return capabilities
    if (method === 'load') return load(params)
    assert.equal(method, 'compile')
    if (rejectBuild) return { policy: 'restricted', compiled: false, diagnostics: [{ severity: 'error', id: 'blocked' }] }
    return emit(params)
  })
  const service = new VnScriptService()
  const confirm = t.mock.fn(() => true)
  try {
    assert.equal((await service.list(projectDir)).bundle, null)
    await assert.rejects(service.enableExecution(projectDir, confirm), { code: 'VNSCRIPT_BUNDLE_MISSING' })
    const result = await service.compile(projectDir)
    await fs.writeFile(result.assembly, 'other')
    await assert.rejects(service.enableExecution(projectDir, confirm), { code: 'VNSCRIPT_BUNDLE_CHANGED' })
    assert.equal(confirm.mock.callCount(), 0)
    await fs.writeFile(result.assembly, 'fresh')
    await service.enableExecution(projectDir, confirm)
    assert.equal(load.mock.callCount(), 1)
    assert.notEqual(load.mock.calls[0].arguments[0].bundle, result.bundle)
    rejectBuild = true
    assert.equal((await service.compile(projectDir)).diagnostics[0].id, 'blocked')
    await assert.rejects(service.enableExecution(projectDir, confirm), { code: 'VNSCRIPT_BUNDLE_MISSING' })
    assert.equal(load.mock.callCount(), 1)
  } finally {
    await service.dispose()
  }
})

test('release packs only verified output and rejects replaced or extra assemblies', async t => {
  const { projectDir } = await fixture(t)
  let change
  t.mock.method(VnScriptHost.prototype, 'call', async (method, params) => {
    if (method === 'hello') return capabilities
    assert.equal(method, 'compile')
    const result = await emit(params)
    if (change) await fs.writeFile(path.join(result.bundle, change), 'other')
    return result
  })
  const output = await compileReleaseScripts(projectDir, { policy: 'standard' })
  assert.deepEqual(output.map(f => f.relativePath), ['Runtime/VNScript/bundle.json', 'Runtime/VNScript/VNScript.Test.dll'])
  assert.equal(output[1].data.toString(), 'fresh')
  for (change of ['VNScript.Test.dll', 'Extra.dll']) {
    await assert.rejects(compileReleaseScripts(projectDir), /受限编译结果不一致/)
  }
})

test('Electron and native exports both stop at an old compiler, even if the project requests standard', async t => {
  const { root, projectDir } = await fixture(t)
  const templateDir = path.join(root, 'template')
  await fs.mkdir(templateDir)
  await fs.writeFile(path.join(templateDir, 'native-template.json'), JSON.stringify({ version: 7, rid: 'win-x64', packageFormat: 'VNPN4' }))
  await fs.writeFile(path.join(projectDir, 'Project.tlor'), '<project><metadata><title>Policy</title></metadata></project>')
  const scenes = path.join(projectDir, 'Scripts', 'Main')
  await fs.mkdir(scenes, { recursive: true })
  await fs.writeFile(path.join(scenes, 'start.lor'), JSON.stringify({
    id: 'start', nodes: [{ id: 'a', type: 'StartNode' },
      { id: 'b', type: 'CustomEventNode', data: { vnScript: 'VNScripts/Weather.vnscript', policy: 'standard' } },
      { id: 'c', type: 'EndNode' }],
    connections: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
  }))
  const calls = t.mock.method(VnScriptHost.prototype, 'call', async () => ({ protocol: 1 }))
  const outputPath = path.join(root, 'desktop.vnpkg')
  const outputDir = path.join(root, 'native')
  await assert.rejects(packProject({ projectDir, outputPath }), { code: 'VNSCRIPT_POLICY_UNSUPPORTED' })
  await assert.rejects(exportNative({ projectDir, outputDir, templateDir }), { code: 'VNSCRIPT_POLICY_UNSUPPORTED' })
  assert.deepEqual(calls.mock.calls.map(c => c.arguments[0]), ['hello', 'hello'])
  for (const file of [outputPath, outputDir]) await assert.rejects(fs.stat(file), { code: 'ENOENT' })
})
