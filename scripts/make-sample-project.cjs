#!/usr/bin/env node
// 生成端到端测试用样例项目（未加密目录）。
// 用法: node scripts/make-sample-project.cjs <输出目录>
// 覆盖：场景链、对话/名字框、本地化、背景/BGM/立绘、CharacterControl、
//       逻辑变量 + 分支、选项、标签跳转、等待输入、自定义事件脚本、程序集、自定义主题 CSS、EndNode 场景跳转。
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

function tinyPng(width, height, r, g, b) {
  const row = Buffer.alloc(1 + width * 3)
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = r
    row[2 + x * 3] = g
    row[3 + x * 3] = b
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const chunk = (type, data) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crcTable = []
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
    let crc = 0xffffffff
    for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
    crc = (crc ^ 0xffffffff) >>> 0
    const crcBuffer = Buffer.alloc(4)
    crcBuffer.writeUInt32BE(crc)
    return Buffer.concat([length, body, crcBuffer])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function tinyWav(frequency = 440, seconds = 0.4, rate = 22050) {
  const samples = Math.floor(rate * seconds)
  const data = Buffer.alloc(samples * 2)
  for (let index = 0; index < samples; index += 1) {
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * index) / rate) * 12000), index * 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

function node(id, type, x, y, data = {}) {
  return { id, type, position: { x, y }, data }
}

function edge(fromId, fromPort, toId) {
  return { id: `e_${fromId}_${fromPort}_${toId}`, from: { nodeId: fromId, port: fromPort }, to: { nodeId: toId, port: 'execIn' } }
}

function buildStartScene() {
  const nodes = [
    node('start', 'StartNode', 0, 0),
    node('ev_bg', 'EventNode', 300, 0, { subType: 'changeBackground', imagePath: 'Assets/Backgrounds/classroom.png', transition: 'fade', duration: 0.4 }),
    node('ev_bgm', 'EventNode', 600, 0, { subType: 'playBgm', bgmPath: 'Assets/Musics/theme.wav', volume: 0.5, loop: true }),
    node('ctrl', 'CharacterControlNode', 900, 0, {
      characterControlsJson: JSON.stringify([
        { slot: '1', mode: 'show', character: '绫濑', unmanagedCharacter: '', sprite: 'Assets/Characters/ayase/normal.png', sfx: '', expression: 'normal', fromPosition: '', toPosition: 'center', position: 'center', animation: '', easing: '', duration: 0, expressionBalloon: '', expressionIcon: '', expressionPreset: '', expressionCorner: '' },
      ]),
    }),
    node('d1', 'DialogueNode', 1200, 0, { speakerSlot: '1', unmanagedCharacter: '', voiceCount: '0', text: '早安，绫濑同学。', textKey: 'scene.start.d1', speakerKey: '' }),
    node('d2', 'DialogueNode', 1500, 0, { speakerSlot: '1', unmanagedCharacter: '', voiceCount: '0', text: '今天放学后，有空吗？', textKey: '', speakerKey: '' }),
    node('set_trust', 'LogicNode', 1800, 0, { subType: 'setVariable', varName: 'trust', value: '1', operation: 'set' }),
    node('branch', 'BranchNode', 2100, 0, { condition: 'trust >= 1' }),
    node('d_yes', 'DialogueNode', 2400, -130, { speakerSlot: '', voiceCount: '0', text: '她轻轻点了点头。', textKey: '', speakerKey: '' }),
    node('d_no', 'DialogueNode', 2400, 150, { speakerSlot: '', voiceCount: '0', text: '（这个分支不应该被走到）', textKey: '', speakerKey: '' }),
    node('choice', 'ChoiceNode', 2700, 0, { optionCount: '2', choiceText_1: '去图书馆', choiceText_1Key: '', choiceText_2: '去买吃的', choiceText_2Key: '' }),
    node('d_lib', 'DialogueNode', 3000, -150, { speakerSlot: '', voiceCount: '0', text: '两个人去了图书馆。', textKey: '', speakerKey: '' }),
    node('jump_back', 'JumpNode', 3300, -150, { targetLabel: 'converge' }),
    node('d_food', 'DialogueNode', 3000, 180, { speakerSlot: '', voiceCount: '0', text: '两个人去了便利店。', textKey: '', speakerKey: '' }),
    node('label', 'LabelNode', 3600, 0, { labelName: 'converge' }),
    node('input', 'InputNode', 3900, 0, { prompt: '（点击继续）', waitMode: 'any', timeoutSeconds: '0' }),
    node('custom', 'CustomEventNode', 4200, 0, { code: '', scriptRef: 'Assets/CustomScripts/ce_clock.actelia' }),
    node('d_after', 'DialogueNode', 4500, 0, { speakerSlot: '1', voiceCount: '0', text: '那……走吧。', textKey: '', speakerKey: '' }),
    node('end_scene', 'EndNode', 4800, 0, { eventType: 'jump_to_scene', sceneId: 'second' }),
  ]
  const connections = [
    edge('start', 'execOut', 'ev_bg'),
    edge('ev_bg', 'execOut', 'ev_bgm'),
    edge('ev_bgm', 'execOut', 'ctrl'),
    edge('ctrl', 'execOut', 'd1'),
    edge('d1', 'execOut', 'd2'),
    edge('d2', 'execOut', 'set_trust'),
    edge('set_trust', 'execOut', 'branch'),
    edge('branch', 'execTrue', 'd_yes'),
    edge('branch', 'execFalse', 'd_no'),
    edge('d_yes', 'execOut', 'choice'),
    edge('choice', 'execOut_1', 'd_lib'),
    edge('choice', 'execOut_2', 'd_food'),
    edge('d_lib', 'execOut', 'jump_back'),
    edge('jump_back', 'execOut', 'label'),
    edge('d_food', 'execOut', 'label'),
    edge('d_no', 'execOut', 'choice'),
    edge('label', 'execOut', 'input'),
    edge('input', 'execOut', 'custom'),
    edge('custom', 'execOut', 'd_after'),
    edge('d_after', 'execOut', 'end_scene'),
  ]
  return { id: 'start', background: '', bgm: { path: '', volume: 80, loop: true }, dialogues: [], nodes, connections, viewport: { x: 0, y: 0, zoom: 1 } }
}

function buildSecondScene() {
  const nodes = [
    node('start2', 'StartNode', 0, 0),
    node('ev_bg2', 'EventNode', 300, 0, { subType: 'changeBackground', imagePath: 'Assets/Backgrounds/sunset.png', transition: 'instant', duration: 0 }),
    node('ev_sfx', 'EventNode', 600, 0, { subType: 'playSfx', sfxPath: 'Assets/Sfx/bell.wav', volume: 0.8 }),
    node('d_final', 'DialogueNode', 900, 0, { speakerSlot: '', voiceCount: '0', text: '夕阳把教室染成了橙色。', textKey: '', speakerKey: '' }),
    node('end2', 'EndNode', 1200, 0, { eventType: 'end_game', sceneId: '' }),
  ]
  const connections = [
    edge('start2', 'execOut', 'ev_bg2'),
    edge('ev_bg2', 'execOut', 'ev_sfx'),
    edge('ev_sfx', 'execOut', 'd_final'),
    edge('d_final', 'execOut', 'end2'),
  ]
  return { id: 'second', background: '', bgm: { path: '', volume: 80, loop: true }, dialogues: [], nodes, connections, viewport: { x: 0, y: 0, zoom: 1 } }
}

async function main() {
  const target = path.resolve(process.argv[2] || path.join('build', 'sample-project'))
  fs.rmSync(target, { recursive: true, force: true })
  for (const dir of [
    'Scripts/Main',
    'Assets/Backgrounds',
    'Assets/Musics',
    'Assets/Sfx',
    'Assets/Characters/ayase',
    'Assets/CustomScripts',
    'Assemblies/greeting',
    'UI/Theme',
    'Locales',
  ]) {
    fs.mkdirSync(path.join(target, dir), { recursive: true })
  }

  fs.writeFileSync(path.join(target, 'Project.tlor'), `<?xml version="1.0" encoding="utf-8"?>
<project version="1.1">
  <metadata>
    <title>放学后的方程式</title>
    <author>Visunovia Test</author>
    <version>1.2</version>
    <versionCode>2</versionCode>
    <companyName>Abydos Highschool</companyName>
    <ratingSystem>CADPA</ratingSystem>
    <ratingValue>8+</ratingValue>
  </metadata>
  <scenes>
    <scene id="start" />
    <scene id="second" />
  </scenes>
</project>
`)

  fs.writeFileSync(path.join(target, 'Scripts', 'Main', 'start.lor'), JSON.stringify(buildStartScene(), null, 2))
  fs.writeFileSync(path.join(target, 'Scripts', 'Main', 'second.lor'), JSON.stringify(buildSecondScene(), null, 2))

  fs.writeFileSync(path.join(target, 'Assets', 'Backgrounds', 'classroom.png'), tinyPng(8, 6, 60, 76, 110))
  fs.writeFileSync(path.join(target, 'Assets', 'Backgrounds', 'sunset.png'), tinyPng(8, 6, 150, 84, 40))
  fs.writeFileSync(path.join(target, 'Assets', 'Characters', 'ayase', 'normal.png'), tinyPng(4, 8, 210, 190, 220))
  fs.writeFileSync(path.join(target, 'Assets', 'Musics', 'theme.wav'), tinyWav(330, 0.5))
  fs.writeFileSync(path.join(target, 'Assets', 'Sfx', 'bell.wav'), tinyWav(880, 0.25))

  fs.writeFileSync(path.join(target, 'Assets', 'CustomScripts', 'ce_clock.actelia'), `// 自定义事件脚本（Electron 技术栈为 JavaScript）
visunovia.setVar('custom_event_ran', 1)
visunovia.log('自定义事件已执行')
`)

  fs.writeFileSync(path.join(target, 'Assemblies', 'greeting', 'assembly.json'), JSON.stringify({
    id: 'greeting',
    version: '1.0.0',
    entry: 'Assemblies/greeting/index.js',
    description: '示例程序集：在场景开始时打标记',
    permissions: ['variables', 'audio'],
  }, null, 2))
  fs.writeFileSync(path.join(target, 'Assemblies', 'greeting', 'index.js'), `// 自定义程序集示例：向 window 注入标记，供端到端测试断言
visunovia.registerHooks({
  onSceneStart(payload) {
    window.__visunoviaAssembly = window.__visunoviaAssembly || { scenes: [] }
    window.__visunoviaAssembly.scenes.push(payload.sceneId)
  },
  onDialogue(payload) {
    window.__visunoviaAssembly.dialogues = (window.__visunoviaAssembly.dialogues || 0) + 1
  },
})
`)

  fs.writeFileSync(path.join(target, 'UI', 'Theme', 'theme.css'), `/* 自定义主题示例：替换强调色 */
:root {
  --vn-accent: #2e6e4e;
  --vn-accent-hover: #3f8a63;
}
`)

  fs.writeFileSync(path.join(target, 'Locales', 'zh-CN.po'), `msgid "scene.start.d1"
msgstr "早安，绫濑同学。（本地化）"
`)

  console.log(`[Sample] 样例项目已生成: ${target}`)
}

main()
