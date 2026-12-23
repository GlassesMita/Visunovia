import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { exportStandaloneForGuiTest } from './helpers/player-release'

const repo = path.resolve(__dirname, '..')
const { packProject } = require('../apps/player-desktop/lib/vnpkg.cjs')
const { resolveHostLaunch } = require('../apps/editor-desktop/lib/vnscript/host.cjs')

test('packaged Player runs the C# event and presents its dialogue after consent', async () => {
  await checkCSharpDialogue('v1')
})

test('v4 独立发行版获得授权后运行内置 C# 事件并展示对话', async () => {
  test.skip(!process.env.VISUNOVIA_PACKED_PLAYER, '需要当前平台的已打包 Player 模板')
  test.setTimeout(90_000)
  await checkCSharpDialogue('v4')
})

async function checkCSharpDialogue(format: 'v1' | 'v4') {
  test.skip(!resolveHostLaunch(), 'Requires a built compiler host')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-vns-gui-'))
  const project = path.join(root, 'project')
  let player: ElectronApplication | undefined
  try {
    await fs.mkdir(path.join(project, 'VNScripts'), { recursive: true })
    await fs.mkdir(path.join(project, 'Scripts', 'Main'), { recursive: true })
    await fs.writeFile(path.join(project, 'Project.tlor'), '<project><metadata><title>CSharp Release</title></metadata></project>')
    await fs.writeFile(path.join(project, 'VNScripts', 'Weather.vnscript'), `using Visunovia;
[Script("weather")]
public class Weather {
    [Range(1, 10)] public int Level = 1;
    public void OnEvent() => Dialog.Say("Intensity: " + Level, "Weather");
}`)
    await fs.writeFile(path.join(project, 'VNScripts', 'weather.values.json'), JSON.stringify({ values: { Level: 8 } }))
    const nodes = [
      { id: 'start', type: 'StartNode' },
      { id: 'event', type: 'CustomEventNode', data: { vnScript: 'VNScripts/Weather.vnscript' } },
      { id: 'end', type: 'EndNode' },
    ]
    const connections = [['start', 'event'], ['event', 'end']].map(([from, to]) => ({
      from: { nodeId: from, port: 'execOut' }, to: { nodeId: to, port: 'execIn' },
    }))
    await fs.writeFile(path.join(project, 'Scripts', 'Main', 'start.lor'), JSON.stringify({ nodes, connections }))
    const args = ['--fast', `--user-data-dir=${path.join(root, 'user-data')}`]
    if (format === 'v4') {
      const executablePath = await exportStandaloneForGuiTest(project, path.join(root, 'game'))
      player = await electron.launch({ executablePath, args })
    } else {
      const game = path.join(root, 'release.vnpkg')
      await packProject({ projectDir: project, outputPath: game })
      const executablePath = process.env.VISUNOVIA_PACKED_PLAYER
      const entry = process.env.VISUNOVIA_PLAYER_ENTRY || path.join(repo, 'apps/player-desktop/main.cjs')
      player = await electron.launch(executablePath ? { executablePath, args: [game, ...args] } : { args: [entry, game, ...args] })
    }
    await player.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    })
    const page = await player.firstWindow()
    await page.getByTestId('start-button').click()
    await expect(page.getByTestId('dialogue-text')).toHaveText('Intensity: 8')
    await expect(page.locator('.vn-namebox')).toHaveText('Weather')
  } finally {
    await player?.close()
    await fs.rm(root, { recursive: true, force: true })
  }
}
