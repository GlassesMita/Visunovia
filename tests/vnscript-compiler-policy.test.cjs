'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { createHash } = require('node:crypto')
const path = require('node:path')
const os = require('node:os')
const { resolveHostLaunch, VnScriptHost } = require('../apps/editor-desktop/lib/vnscript/host.cjs')
const { VnScriptService } = require('../apps/editor-desktop/lib/vnscript/service.cjs')
const { compileReleaseScripts } = require('../apps/player-desktop/lib/vnscript-release.cjs')
const { exportNative } = require('../apps/player-desktop/lib/exportNative.cjs')

// Compile only. Neither source fixture is loaded or invoked.
const launch = resolveHostLaunch({ appPath: path.resolve(__dirname, '..') })
test('Roslyn 编译策略按调用生效，拒绝受限 API 时不写 DLL', { skip: !launch }, async (t) => {
  const compiler = new VnScriptHost({ ...launch, timeoutMs: 60_000 })
  const projectPath = await fs.mkdtemp(path.join(os.tmpdir(), 'vnscript-policy-'))
  t.after(async () => {
    await compiler.stop()
    await fs.rm(projectPath, { recursive: true, force: true })
  })
  const folder = path.join(projectPath, 'VNScripts')
  const source = path.join(folder, 'Test.vnscript')
  await fs.mkdir(folder)
  const compile = (policy, outputDir) => compiler.call('compile', { projectPath, policy, outputDir })
  assert.deepEqual((await compiler.call('hello')).policies, ['standard', 'restricted'])
  for (const value of ['other', '', null, false, 42]) await assert.rejects(compile(value), /policy/)

  const lines = [
    'using Disk = System.IO.File;',
    'using static System.IO.Directory;',
    'using Native = System.Runtime.InteropServices.DllImportAttribute;',
    'public class Test {',
    '  [Native("unused")] public static extern int Example();',
    '  public void OnEvent() {',
    '    _ = Disk.Exists("example");',
    '    _ = GetCurrentDirectory();',
    '    _ = global::System.Environment.MachineName;',
    '    _ = System.Diagnostics.Process.GetCurrentProcess();',
    '    _ = new System.Net.Http.HttpClient();',
    '    _ = System.Reflection.Assembly.GetExecutingAssembly();',
    '    _ = System.Runtime.Loader.AssemblyLoadContext.Default;',
    '    _ = new System.IO.StreamReader("example");',
    '    _ = this.GetType();',
    '    System.Console.WriteLine("log");',
    '    dynamic value = 1;',
    '    _ = System.IO.Path.GetTempFileName();',
    '  }',
    '}',
  ]
  await fs.writeFile(source, lines.join('\n'))
  const rejected = await compile('restricted')
  assert.equal(rejected.policy, 'restricted')
  assert.equal(rejected.compiled, false)
  assert.equal(rejected.assembly, null)
  assert.equal(rejected.bundle, null)
  assert.equal(rejected.assemblySha256, undefined)
  await assert.rejects(fs.stat(path.join(folder, 'build')), { code: 'ENOENT' })
  const diagnostics = rejected.diagnostics.filter(d => d.id === 'VNCS001')
  assert.deepEqual([...new Set(diagnostics.map(d => d.line))], [5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18])
  assert.ok(rejected.diagnostics.some(d => d.id === 'VNCS002' && d.line === 17))
  assert.match(diagnostics.find(d => d.line === 7).message, /Game\.SetPersistent.*Audio\.PlaySfx/)
  assert.match(diagnostics.find(d => d.line === 16).message, /Visunovia\.Debug\.Log/)
  for (const entry of diagnostics) {
    assert.equal(entry.file, 'VNScripts/Test.vnscript')
    assert.equal(entry.severity, 'error')
    assert.ok(entry.column > 0 && entry.column <= lines[entry.line - 1].length)
    assert.ok(entry.message.includes('受限模式'))
  }
  const outputDir = path.join(projectPath, 'release')
  const blocked = await compile('restricted', outputDir)
  assert.equal(blocked.compiled, false)
  await assert.rejects(fs.stat(outputDir), { code: 'ENOENT' })

  for (const policy of [undefined, 'standard']) {
    const standard = await compile(policy, outputDir)
    assert.equal(standard.compiled, true, JSON.stringify(standard.diagnostics))
    assert.equal(standard.policy, 'standard')
  }

  await fs.writeFile(source, `using Visunovia;
using System.IO;
[Script("Test")]
public class Test {
  static class File { public static string ReadAllText() => "System.IO.File"; }
  public void OnEvent() {
    // System.Diagnostics.Process
    using var input = new StreamReader(new MemoryStream());
    Game.SetPersistent("score", File.ReadAllText());
    Audio.PlaySfx("ding.wav");
  }
}`)
  const accepted = await compile('restricted', outputDir)
  assert.equal(accepted.compiled, true, JSON.stringify(accepted.diagnostics))
  assert.equal(accepted.policy, 'restricted')
  const hash = createHash('sha256').update(await fs.readFile(accepted.assembly)).digest('hex')
  assert.equal(accepted.assemblySha256, hash.toUpperCase())

  // Project reference bundles are excluded from the restricted reference set.
  const libs = path.join(folder, 'Lib', 'any')
  await fs.mkdir(libs, { recursive: true })
  await fs.copyFile(accepted.assembly, path.join(libs, 'UserLib.dll'))
  await fs.writeFile(source, 'public class Other { public Test Field; }')
  const external = await compile('restricted')
  assert.equal(external.compiled, false)
  assert.ok(external.diagnostics.some(d => d.id === 'CS0246'))
  assert.equal((await compile('standard')).compiled, true)
})

test('受限编译失败后编辑器和导出器均不复用上一次成功的 DLL', { skip: !launch }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vnscript-build-'))
  const projectDir = path.join(root, 'game')
  const templateDir = path.join(root, 'template')
  const outputDir = path.join(root, 'game-out')
  const scripts = path.join(projectDir, 'VNScripts')
  const source = path.join(scripts, 'Probe.vnscript')
  const before = process.env.VISUNOVIA_VNSCRIPT_POLICY
  process.env.VISUNOVIA_VNSCRIPT_POLICY = 'restricted'
  const service = new VnScriptService()
  t.after(async () => {
    if (before === undefined) delete process.env.VISUNOVIA_VNSCRIPT_POLICY
    else process.env.VISUNOVIA_VNSCRIPT_POLICY = before
    await service.dispose()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  await fs.mkdir(scripts, { recursive: true })
  await fs.mkdir(templateDir)
  await fs.writeFile(path.join(templateDir, 'native-template.json'), JSON.stringify({
    version: 6, rid: 'win-x64', packageFormat: 'VNPN4',
  }))
  await fs.writeFile(path.join(projectDir, 'Project.tlor'), '<project><metadata><title>Policy</title></metadata></project>')
  const scenes = path.join(projectDir, 'Scripts', 'Main')
  await fs.mkdir(scenes, { recursive: true })
  await fs.writeFile(path.join(scenes, 'start.lor'), JSON.stringify({
    id: 'start', nodes: [{ id: 'a', type: 'StartNode' },
      { id: 'b', type: 'CustomEventNode', data: { vnScript: 'VNScripts/Probe.vnscript' } },
      { id: 'c', type: 'EndNode' }],
    connections: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
  }))
  const safe = 'using Visunovia; [Script("probe")] public class Probe { public void OnEvent() => Game.SetPersistent("chapter", 2); }'
  await fs.writeFile(source, safe)
  const ok = await service.compile(projectDir)
  assert.equal(ok.compiled, true)
  assert.equal(ok.policy, 'restricted')
  assert.equal((await compileReleaseScripts(projectDir)).length, 2)
  await fs.writeFile(source, safe.replace('Game.SetPersistent("chapter", 2)', 'System.IO.File.WriteAllText("save.txt", "2")'))
  const rejected = await service.compile(projectDir)
  assert.equal(rejected.compiled, false)
  assert.ok(rejected.diagnostics.some(item => item.id === 'VNCS001'))
  assert.ok((await fs.stat(ok.assembly)).isFile())
  await assert.rejects(service.enableExecution(projectDir, () => assert.fail('no authorization for stale output')),
    { code: 'VNSCRIPT_BUNDLE_MISSING' })
  await assert.rejects(compileReleaseScripts(projectDir), /VNCS001/)
  await assert.rejects(exportNative({ projectDir, templateDir, outputDir }), /VNCS001/)
  await assert.rejects(fs.stat(outputDir), { code: 'ENOENT' })
})
