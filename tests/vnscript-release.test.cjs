'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { VnScriptHost, resolveHostLaunch } = require('../apps/editor-desktop/lib/vnscript/host.cjs')
const { packProject } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { openSource } = require('../apps/player-desktop/lib/source.cjs')
const { BUNDLE_INDEX, PlayerVnScripts } = require('../apps/player-desktop/lib/vnscript-release.cjs')

test('等待授权、取消或缺少确认回调时不读取 VNScript、不启动宿主、不加载程序集', async (t) => {
  const readAsset = t.mock.fn(() => assert.fail('授权前读取了脚本资源'))
  const start = t.mock.method(VnScriptHost.prototype, 'start', () => assert.fail('授权前启动了宿主'))
  const call = t.mock.method(VnScriptHost.prototype, 'call', () => assert.fail('授权前调用了宿主'))
  const assertIdle = () => {
    assert.equal(readAsset.mock.callCount(), 0)
    assert.equal(start.mock.callCount(), 0)
    assert.equal(call.mock.callCount(), 0)
  }

  const source = { kind: 'package', readAsset }
  const ref = 'VNScripts/Weather.vnscript'
  const decision = Promise.withResolvers()
  const confirm = t.mock.fn(() => decision.promise)
  const player = new PlayerVnScripts(source, { confirm })
  const pending = player.invoke(ref)
  let settled = false
  pending.then(() => { settled = true }, () => { settled = true })
  await new Promise(setImmediate)
  assert.equal(confirm.mock.callCount(), 1)
  assert.equal(settled, false)
  assertIdle()

  decision.resolve(false)
  await assert.rejects(pending, /未授权/)
  await player.close()
  assertIdle()

  const noPrompt = new PlayerVnScripts(source)
  await assert.rejects(noPrompt.invoke(ref), /未授权/)
  await noPrompt.close()
  assertIdle()
})

test('C# release compiles, excludes source, applies inspector fields and runs OnEvent', {
  skip: !resolveHostLaunch(), timeout: 60000,
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-clr-release-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'VNScripts'))
  await fs.mkdir(path.join(root, 'Scripts', 'Main'), { recursive: true })
  const script = `using Visunovia;
[Script("weather")]
public class Weather {
    [Range(1, 10)] public int Intensity = 2;
    public void Awake() => Game.SetVariable("initial", Intensity);
    public void OnEvent() => Dialog.Say(Game.GetVariable<int>("initial").ToString(), "Weather");
}`
  const graph = { id: 'start', nodes: [{ id: 'start', type: 'StartNode' },
    { id: 'event', type: 'CustomEventNode', data: { vnScript: 'VNScripts/Weather.vnscript' } },
    { id: 'end', type: 'EndNode' }], connections: [] }
  await fs.writeFile(path.join(root, 'Project.tlor'), '<project><metadata><title>CLR Test</title></metadata></project>')
  await fs.writeFile(path.join(root, 'Scripts', 'Main', 'start.lor'), JSON.stringify(graph))
  await fs.writeFile(path.join(root, 'VNScripts', 'Weather.vnscript'), script)
  await fs.writeFile(path.join(root, 'VNScripts', 'weather.values.json'), JSON.stringify({ version: 1, script: 'weather', values: { Intensity: 7 } }))
  const packagePath = path.join(root, 'game.vnpkg')
  await packProject({ projectDir: root, outputPath: packagePath })
  const source = await openSource({ packagePath })
  t.after(() => source.close())
  assert.equal(source.hasAsset(BUNDLE_INDEX), true)
  assert.equal(source.hasAsset('VNScripts/Weather.vnscript'), false)
  assert.equal((await source.readScene('start')).nodes[1].data.code, '')
  const refused = new PlayerVnScripts(source, { confirm: () => false })
  await assert.rejects(refused.invoke('VNScripts/Weather.vnscript'), /未授权/)
  const player = new PlayerVnScripts(source, { confirm: () => true })
  try {
    assert.deepEqual(await player.invoke('VNScripts/Weather.vnscript'), { commands: [
      { kind: 'setVariable', args: ['initial', 7] }, { kind: 'say', args: ['7', 'Weather'] },
    ] })
  } finally {
    await player.close()
    await source.close()
  }
})
