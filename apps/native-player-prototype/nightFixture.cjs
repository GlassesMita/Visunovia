'use strict'

// Both local copies have the same title, scene graph and script events. The
// classic copy also reports "themed" because it declares a color palette.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const nightProject = path.resolve(__dirname, '../../build/native-player-poc/theme-run/project')
const minimumSkins = 32

async function checkNightSource(root) {
  const { readNativeTheme } = require('../player-desktop/lib/nativeTheme.cjs')
  const { fileAt } = require('../player-desktop/lib/nativeProject.cjs')
  const { theme } = await readNativeTheme(root, fileAt, [])
  assert(theme?.fontFile && Object.keys(theme.skins ?? {}).length >= minimumSkins &&
    ['dialogue', 'vignette', 'location', 'name-tag', 'btn-log'].every(key => theme.skins[key]),
  'Expected the custom night project with its complete skin set and embedded font: ' + root)
  assert(theme.styles?.stage && theme.styles?.line && theme.styles?.location,
    'Missing CSS stage, dialogue or location rules for night')
}

// Even at the default 128 MiB limit, this fixture has a separate theme
// volume. At 16 MiB the other assets also spill over from the master.
function checkNightVolumes(dir, split) {
  const files = fs.readdirSync(path.join(dir, 'Game.Data')).sort()
  const counts = { Assets: 0, Theme: 0 }
  for (const file of files) {
    const match = /^(Assets|Theme)\.Part(\d{4})\.vnpkg$/.exec(file)
    assert(match, 'Unexpected night volume: ' + file)
    assert.equal(Number(match[2]), ++counts[match[1]], 'Unexpected volume number: ' + file)
  }
  assert(counts.Theme > 0, 'Missing separate night theme volume')
  assert.equal(counts.Assets > 0, split, 'Unexpected night asset volume count')
  return files
}

function checkNightPlayback(log, shots) {
  const theme = /^Theme .*\bskins=(\d+)\b.*\bstoryMenu=True\b/m.exec(log)
  assert(theme && Number(theme[1]) >= minimumSkins, 'Custom night theme missing or incomplete')
  assert.match(log, /^Theme .*\bstyles=[1-9]\d*/m)
  assert.match(log, /^Font embedded: .+/m)
  assert.doesNotMatch(log, /^Theme skin .* skipped:/m)
  if (!shots) return // Restart checks reload the theme without reopening the menu.
  assert.match(log, /^Theme menu OK history=[1-9]\d*/m)
  for (const frame of ['characters', 'quick-menu', 'history', 'settings', 'hidden']) {
    assert(fs.existsSync(path.join(shots, frame + '.bmp')), 'Missing night screenshot: ' + frame)
  }
}

module.exports = { nightProject, checkNightSource, checkNightVolumes, checkNightPlayback }
