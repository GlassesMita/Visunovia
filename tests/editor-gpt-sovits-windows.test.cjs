const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { findVoiceServiceLauncher } = require('../apps/editor-desktop/lib/gptSovits.cjs')

const repoRoot = path.resolve(__dirname, '..')
const setupDir = path.join(repoRoot, 'scripts', 'gpt-sovits-windows')
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

test('Windows packaging puts the native voice launcher beside its setup files', () => {
  const { build: { win: { extraFiles } } } = require('../package.json')
  assert.deepEqual(extraFiles.find(({ to }) => to === 'Start-GPT-SoVITS.cmd'), {
    from: 'scripts/Start-GPT-SoVITS.cmd', to: 'Start-GPT-SoVITS.cmd',
  })
  assert.deepEqual(extraFiles.find(({ to }) => to === 'gpt-sovits-windows'), {
    from: 'scripts/gpt-sovits-windows', to: 'gpt-sovits-windows',
    filter: ['**/*', '!**/__pycache__/**', '!**/*.pyc'],
  })
  assert.ok(fs.statSync(path.join(repoRoot, 'scripts', 'Start-GPT-SoVITS.cmd')).isFile())
  assert.ok(fs.statSync(path.join(setupDir, 'Setup-GptSovits.ps1')).isFile())
  assert.ok(fs.statSync(path.join(setupDir, 'KoreanG2p.py')).isFile())
})

test('uses only the shipped Windows launcher for the default voice service', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-voice-launcher-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const bin = path.join(root, 'source checkout', 'scripts')
  const copiedSetup = path.join(bin, 'gpt-sovits-windows')
  fs.mkdirSync(copiedSetup, { recursive: true })
  const cmd = path.join(bin, 'Start-GPT-SoVITS.cmd')
  fs.writeFileSync(cmd, '')
  const options = { platform: 'win32', appPath: path.dirname(bin), executablePath: path.join(bin, 'Editor.exe') }

  assert.equal(await findVoiceServiceLauncher({ ...options, isPackaged: false }), null)
  fs.writeFileSync(path.join(copiedSetup, 'Setup-GptSovits.ps1'), '')
  assert.equal(await findVoiceServiceLauncher({ ...options, isPackaged: false }), cmd)
  assert.equal(await findVoiceServiceLauncher({ ...options, isPackaged: true }), cmd)
  assert.equal(await findVoiceServiceLauncher({ ...options, isPackaged: true, platform: 'linux' }), null)
  assert.equal(await findVoiceServiceLauncher({ ...options, isPackaged: true, baseUrl: 'http://127.0.0.1:9900' }), null)
})

test('Windows setup parses in built-in PowerShell and preflight leaves an empty install alone', {
  skip: process.platform !== 'win32',
}, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'visunovia-voice-preflight-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const installDir = path.join(root, 'Sample install')
  const parse = spawnSync(powershell, ['-NoProfile', '-Command', [
    '$found = @(foreach ($file in Get-ChildItem -LiteralPath $env:VISUNOVIA_SETUP_TEST_DIR -Filter *.ps1) {',
    '  $tokens = $null; $errors = $null;',
    '  $null = [System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors);',
    '  $errors',
    '}); if ($found.Count) { $found | Out-String; exit 1 }',
  ].join(' ')], { env: { ...process.env, VISUNOVIA_SETUP_TEST_DIR: setupDir }, encoding: 'utf8', timeout: 30_000 })
  assert.ifError(parse.error)
  assert.equal(parse.status, 0, `${parse.stdout}\n${parse.stderr}`)

  const check = spawnSync(powershell, [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDir, 'Setup-GptSovits.ps1'),
    '-InstallDir', installDir, '-CheckOnly',
  ], { encoding: 'utf8', timeout: 30_000 })
  assert.ifError(check.error)
  const output = `${check.stdout}\n${check.stderr}`
  assert.match(output, /Windows/i)
  assert.match(output, /gfx1103|ROCm/i)
  assert.match(output, /Check only made no changes or downloads/i)
  assert.equal(fs.existsSync(installDir), false, output)
})
