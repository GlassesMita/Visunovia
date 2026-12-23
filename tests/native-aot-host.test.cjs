'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { existsSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { VnScriptHost, resolveHostLaunch } = require('../apps/editor-desktop/lib/vnscript/host.cjs')
const { BUNDLE_INDEX, compileReleaseScripts } = require('../apps/player-desktop/lib/vnscript-release.cjs')
const { buildAotHost } = require('../apps/player-desktop/lib/nativeAot.cjs')

const probe = `using System.Text.Json.Nodes;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using BigInteger = System.Numerics.BigInteger;
using Visunovia;

public enum Sky { Rain, Sun }

[Script("compact-probe")]
public sealed class Probe {
    [SerializeField, Header("设置"), Tooltip("强度"), Range(1, 5)] private int level = 1;
    [ReadOnly] public int Checked { get; private set; }
    [HideInInspector] public bool Hidden;
    [Asset("audio")] public string Clip { get; set; } = "bell.wav";
    public Sky Weather { get; set; }
    public Vector2 Position;
    public Color Tint;
    private int visits;

    public void OnValidate() => Checked = level;
    public void Awake() => Game.SetVariable("level", Checked);
    public void Start() => Game.SetPersistent("started", true);
    public async Task<int> OnEvent(JsonObject data) {
        await Task.Yield();
        if (System.Runtime.CompilerServices.RuntimeFeature.IsDynamicCodeSupported)
            throw new System.InvalidOperationException("AOT required");
        var saved = Game.GetVariable<JsonObject>("saved");
        Game.SetVariable("copy", saved);
        var total = data["Items"].AsArray().Concat(saved["Items"].AsArray()).Select(i => i["Count"].GetValue<int>()).Where(n => n > 0).Sum();
        var position = Position * 2 + new Vector2(1, 2);
        var name = Regex.Replace(data["Label"].GetValue<string>(), "[0-9]+", "#");
        if (Game.GetPersistent<bool>("started")) {
            Dialog.Say($"{name}|{position.x}|{BigInteger.Pow(2, 80)}", Weather.ToString());
            Audio.PlaySfx(Clip, Tint.A);
            Audio.PlayBgm("theme.wav", 0.5, false);
        }
        visits++;
        return total + Checked;
    }
    public int OnDestroy() => visits;
}`

test('NativeAOT exposes only the linked script, preserves hooks, inspector and JSON APIs', { timeout: 240000 }, async t => {
  if (process.platform !== 'win32') return t.skip('Native Windows build tools required')
  if (!resolveHostLaunch()) return t.skip('VNScript compiler unavailable')

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-compact-'))
  const game = path.join(root, 'NativeGame')
  const command = path.join(root, 'Script.Host/VNScriptHost.exe')
  const host = new VnScriptHost({ command, cwd: root, timeoutMs: 15_000 })
  t.after(async () => {
    try { await host.stop() } finally { await fs.rm(root, { recursive: true, force: true }) }
  })
  const script = 'compact-probe'
  const settings = {
    level: 9, Weather: 'sun', Position: { X: 4, Y: 1 },
    Tint: { R: 1, G: 0, B: 0, A: 0.25 }, Clip: '提示.wav',
  }
  const dir = path.join(game, 'VNScripts')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'Probe.vnscript'), probe)
  await fs.writeFile(path.join(dir, script + '.values.json'), JSON.stringify({ version: 1, script, values: settings }))
  const release = await compileReleaseScripts(game, { rid: 'win-x64', forceRestricted: true })
  await buildAotHost(release.map(({ relativePath, data }) => ({ relative: relativePath, data })), command)
  assert.deepEqual(await fs.readdir(path.dirname(command)), ['VNScriptHost.exe'])
  const files = new Map(release.map(entry => [entry.relativePath, entry.data]))
  const index = JSON.parse(files.get(BUNDLE_INDEX).toString('utf8'))
  assert.equal(index.refs['VNScripts/Probe.vnscript'], script)
  assert.equal((await host.call('hello', {})).aot, true)
  for (const op of ['compile', 'loadMemory', 'load']) await assert.rejects(host.call(op, {}))
  const load = () => host.call('loadStatic', {})
  const invoke = (method, eventData) => host.call('invoke', { script, method, eventData })

  const { scripts } = await load()
  assert.equal(scripts.length, 1)
  assert.equal(scripts[0].id, script)
  assert.deepEqual(scripts[0].hooks.sort(), ['Awake', 'OnDestroy', 'OnEvent', 'OnValidate', 'Start'])
  await assert.rejects(invoke('GetType'))
  const result = await host.call('setValues', { script, values: index.values[script] })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.values, { ...settings, level: 5, Weather: 'Sun' })
  assert.deepEqual((await invoke('Awake')).commands, [{ kind: 'setVariable', args: ['level', 5] }])
  assert.deepEqual((await invoke('Start')).commands, [{ kind: 'setPersistent', args: ['started', true] }])
  const saved = { Label: '存档', Items: [{ Count: 6 }] }
  const event = await invoke('OnEvent', {
    Label: '第123话', Items: [{ Count: 2 }, { Count: -8 }], variables: { saved }, persistent: { started: true },
  })
  assert.equal(event.value, '13')
  assert.deepEqual(event.commands, [
    { kind: 'setVariable', args: ['copy', saved] },
    { kind: 'say', args: ['第#话|9|1208925819614629174706176', 'Sun'] },
    { kind: 'playSfx', args: ['提示.wav', 0.25] },
    { kind: 'playBgm', args: ['theme.wav', 0.5, false] },
  ])
  assert.equal((await invoke('OnDestroy')).value, '1')
  await load()
  assert.equal((await invoke('OnDestroy')).value, '0', 'reloading creates a fresh script instance')
})
