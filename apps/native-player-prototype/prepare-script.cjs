'use strict'

// Inject the Weather fixture into a fresh copy of the generated sample.
const fs = require('node:fs')
const path = require('node:path')

// Same script and inspector value as tests/vnscript-release.test.cjs.
const weather = `using Visunovia;
[Script("weather")]
public class Weather {
    [Range(1, 10)] public int Intensity = 2;
    public void Awake() => Game.SetVariable("initial", Intensity);
    public void OnEvent() => Dialog.Say(Game.GetVariable<int>("initial").ToString(), "Weather");
}`

function addWeather(scene) {
  const trigger = scene.nodes.find(n => n.id === 'custom' && n.type === 'CustomEventNode')
  const link = scene.connections.find(e => e.from.nodeId === 'custom' && e.to.nodeId === 'd_after')
  if (scene.nodes.some(n => n.id === 'jit_weather' && n.data?.vnScript === 'VNScripts/Weather.vnscript')) return
  if (!trigger || !link) throw Error('Expected the generated sample start.lor')
  scene.nodes.push({ id: 'jit_weather', type: 'CustomEventNode',
    position: { x: trigger.position.x + 150, y: trigger.position.y + 150 },
    data: { vnScript: 'VNScripts/Weather.vnscript' } })
  link.id = 'e_custom_execOut_jit_weather'
  link.to.nodeId = 'jit_weather'
  scene.connections.push({ id: 'e_jit_weather_execOut_d_after',
    from: { nodeId: 'jit_weather', port: 'execOut' }, to: { nodeId: 'd_after', port: 'execIn' } })
}


module.exports = function prepareWeather(project) {
  const graph = path.join(project, 'Scripts/Main/start.lor')
  const scene = JSON.parse(fs.readFileSync(graph, 'utf8'))
  addWeather(scene)
  const sources = path.join(project, 'VNScripts')
  fs.mkdirSync(sources)
  fs.writeFileSync(path.join(sources, 'Weather.vnscript'), weather)
  fs.writeFileSync(path.join(sources, 'weather.values.json'),
    JSON.stringify({ version: 1, script: 'weather', values: { Intensity: 7 } }))
  fs.writeFileSync(graph, JSON.stringify(scene, null, 2) + '\n')
}
