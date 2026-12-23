'use strict'

const { parseArgs, promisify } = require('node:util')
const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const { lstatSync } = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline/promises')
const { Writable } = require('node:stream')
const { inspectNativeProject, describeTheme, exportNative, checkNativeOptions, checkWindowClass, defaultWindowClass, findTemplate, hasSdl3, plainNotice } = require('../apps/player-desktop/lib/exportNative.cjs')

async function password() {
  if (!process.stdin.isTTY) throw new Error('--password 需要交互终端。自动打包可设置 VISUNOVIA_GAME_PASSPHRASE。')
  const output = new Writable({ write(_chunk, _encoding, done) { done() } })
  const reader = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  try {
    process.stderr.write('请设置启动口令（不回显） ')
    const first = await reader.question('')
    process.stderr.write('\n再次输入启动口令 ')
    if (first !== await reader.question('')) throw new Error('两次口令不一致。')
    return first
  } finally {
    reader.close()
    process.stderr.write('\n')
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      template: { type: 'string' },
      check: { type: 'boolean' },
      password: { type: 'boolean' },
      'data-dir': { type: 'string' },
      split: { type: 'boolean' },
      'volume-kib': { type: 'string' },
      recipient: { type: 'string' },
      'script-backend': { type: 'string' },
      loose: { type: 'boolean' },
      'window-class': { type: 'string' },
      sdl3: { type: 'boolean' },
      'single': { type: 'boolean' },
      'sign-cert': { type: 'string' },
      '7z': { type: 'boolean' },
      zip: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const usage = [
    'node scripts/export-native.cjs <工程目录或 Project.tlor> (--check | -o <新目录> [--template <模板目录>] [--zip | --7z] [--sign-cert <证书指纹>] [--window-class <类名>] [--sdl3] [--single | --split [--volume-kib <KiB>] [--data-dir <Game.Data>]] [--recipient <公钥.pem> | --password | --loose])',
    '默认免口令加密。game.vnpkg 绑定本次导出的播放器，请将整个导出目录一并分发。',
    '默认按实际压缩量自动分卷，目标 128 MiB。主题和游戏各满 8 MiB 时另生成 Theme.Part*.vnpkg。--volume-kib 可指定 16384 至 1048576 KiB，--single 禁用分卷。',
    '--sign-cert 可选。使用当前用户证书在本机签署并校验脚本宿主和播放器，不申请在线时间戳。',
    '--recipient 使用目标 Windows 账户运行 Visunovia.Native.exe --create-recipient <新公钥.pem> 生成的公钥。',
    '原生脚本仅支持 NativeAOT，玩家无需安装 .NET。脚本仍有当前用户权限。',
    '--password 交互设置启动口令。设置 VISUNOVIA_GAME_PASSPHRASE 时自动使用口令模式。',
    '--loose 仅供无脚本工程明文测试。',
  ].join('\n')
  if (values.help) return console.log(usage)
  const sevenZip = values['7z']
  if (positionals.length !== 1 || (values.check ? values.out || values.zip || sevenZip : !values.out)
    || (values.zip && sevenZip) || (values.single && values.split) || (values.password && values.loose)) throw new Error(usage)
  const given = process.env.VISUNOVIA_GAME_PASSPHRASE
  delete process.env.VISUNOVIA_GAME_PASSPHRASE
  const projectDir = positionals[0]
  const windowClass = checkWindowClass(values['window-class'] ?? '')
  const sdl3 = values.sdl3 === true
  if (values.loose) console.warn(plainNotice)
  const volumeKiB = values['volume-kib']
  if (volumeKiB !== undefined && (!/^[1-9]\d{0,6}$/.test(volumeKiB) || Number(volumeKiB) < 16384 || Number(volumeKiB) > 1048576))
    throw new Error('--volume-kib 范围 16384 到 1048576 KiB。')
  const scriptBackend = values['script-backend'] ?? 'aot'
  let recipientPem
  if (values.recipient !== undefined) {
    const info = await fs.lstat(values.recipient)
    if (!info.isFile() || info.size > 2048) throw new Error('接收方公钥文件无效。')
    recipientPem = await fs.readFile(values.recipient, 'utf8')
  }
  const options = { signCert: values['sign-cert'], split: values.split || (!values.single && !values.loose), dataDir: values['data-dir'],
    volumeKiB: volumeKiB === undefined ? undefined : Number(volumeKiB),
    scriptBackend, recipientPem, loose: !!values.loose, windowClass, sdl3 }
  // Validate combinations before prompting. A static check needs no actual password.
  checkNativeOptions({ ...options, passphrase: values.loose ? null : given ?? (values.password ? 'check' : null) })
  const report = ({ scenes, scripts, warnings, themed, themeSummary }) => {
    const runtime = scripts ? 'Non-IL NativeAOT' : '仅 NativeAOT'
    console.log('Windows x64 · ' + scenes + ' 个场景 · ' + scripts + ' 份 VNScript · ' + runtime)
    console.log([themed ? '项目主题' : '默认主题', sdl3 ? 'Direct2D + SDL3' : 'Direct2D + Win32', windowClass || defaultWindowClass].join(' · '))
    if (themeSummary) console.log(themeSummary)
    warnings.forEach(message => console.warn(message))
    return true
  }
  if (values.check) {
    const project = await inspectNativeProject(projectDir)
    if (values.loose && project.scripts.size) throw new Error('明文试玩版不支持脚本。')
    if (options.signCert !== undefined) await require('../apps/player-desktop/lib/nativeSigning.cjs').signReleaseFile(options.signCert)
    if (sdl3 || values.template) {
      const template = await findTemplate(values.template, project.theme)
      if (sdl3 && (!template || !await hasSdl3(template))) throw new Error('模板缺少 SDL3 或其许可证。请使用 -WithSdl3 重新构建。')
    }
    report({ scenes: project.ids.length, scripts: project.scripts.size, warnings: project.warnings,
      themed: !!project.theme, themeSummary: describeTheme(project.theme) })
    return console.log('静态检查通过，未编译脚本或写入输出。')
  }
  const outputDir = path.resolve(values.out)
  const extension = sevenZip ? '.7z' : '.zip'
  const zip = outputDir + extension
  if (values.zip || sevenZip) {
    if (process.platform !== 'win32') throw new Error('压缩输出需要 Windows tar.exe。')
    if (lstatSync(zip, { throwIfNoEntry: false })) throw new Error('压缩包已存在 ' + zip)
  }
  let passphrase = null
  if (!values.loose) {
    if (given !== undefined) passphrase = given
    else if (values.password) passphrase = await password()
  }
  const result = await exportNative({ ...options, projectDir, outputDir, templateDir: values.template,
    confirm: report, passphrase })
  if (result.volumes) console.log('另有 ' + result.volumes + ' 个素材卷，必须一并分发 ' + result.dataDir + ' 目录。')
  if (options.signCert) console.log('已验证 Authenticode 发行签名。')
  if (result.runtime === 'aot') console.log('已将 VNScript 编入独立 NativeAOT 宿主。')
  if (result.protection === 'auto') console.log('已生成免口令加密 game.vnpkg，绑定本次导出的播放器。请将整个导出目录一并分发。')
  if (result.protection === 'password') console.log('已生成加密 game.vnpkg，请单独告知玩家启动口令。')
  console.log(result.executablePath)
  if (values.zip || sevenZip) {
    const temp = await fs.mkdtemp(path.join(path.dirname(outputDir), '.visunovia-zip-'))
    const archive = path.join(temp, 'game' + extension)
    try {
      await promisify(execFile)(path.join(process.env.SystemRoot, 'System32/tar.exe'),
        [...(sevenZip ? ['--format', '7zip'] : ['-a']), '-cf', archive, '-C', result.outputDir, '.'], { windowsHide: true })
      await fs.copyFile(archive, zip, fs.constants.COPYFILE_EXCL)
      console.log(zip, ((await fs.stat(zip)).size / 1048576).toFixed(3), 'MiB')
    } finally {
      await fs.rm(temp, { recursive: true, force: true })
    }
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
