'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { resolveHostLaunch } = require('../apps/editor-desktop/lib/vnscript/host.cjs')
const { packProject } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { openSource } = require('../apps/player-desktop/lib/source.cjs')
const { BUNDLE_INDEX, PlayerVnScripts } = require('../apps/player-desktop/lib/vnscript-release.cjs')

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
