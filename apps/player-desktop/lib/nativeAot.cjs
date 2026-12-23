'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const run = promisify(execFile)
const host = process.resourcesPath && __dirname.includes('app.asar' + path.sep)
  ? path.join(process.resourcesPath, 'vnscript-aot/VNScriptAotHost')
  : path.resolve(__dirname, '../../script-host/VNScriptAotHost')
const publish = path.join(host, 'publish.ps1')
const dll = 'VNScript.NativeGame.dll'

function gameAssembly(records) {
  const prefix = records.some(r => r.relative === 'Runtime/VNScript/bundle.json') ? 'Runtime/VNScript/' : ''
  const manifest = records.find(r => r.relative === prefix + 'bundle.json')
  const assembly = records.find(r => r.relative === prefix + dll)
  if (records.length !== 2 || !manifest || !Buffer.isBuffer(assembly?.data) || !assembly.data.length)
    throw new Error('NativeAOT 仅支持 bundle.json 和单个 VNScript.NativeGame.dll 程序集。')
  const info = JSON.parse(manifest.data.toString('utf8'))
  if (info?.version !== 1 || info.rid !== 'win-x64' || !Array.isArray(info.dlls) ||
      info.dlls.length !== 1 || info.dlls[0] !== dll)
    throw new Error('VNScript 清单与 Windows x64 NativeAOT 编译产物不一致。')
  return assembly.data
}

async function buildAotHost(records, destination) {
  const data = gameAssembly(records)
  if (process.platform !== 'win32') throw new Error('VNScript NativeAOT 导出需要 Windows 构建环境。')
  try {
    await fs.access(publish)
    await fs.access(path.join(host, 'VNScriptAotHost.csproj'))
  } catch {
    throw new Error('找不到 VNScriptAotHost 构建工具，请从完整的 Visunovia 开发目录导出。')
  }

  // Never let project files supply an MSBuild project, script, assembly path or working directory.
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-aot-'))
  try {
    const assembly = path.join(temp, dll)
    const output = path.join(temp, 'publish')
    await fs.writeFile(assembly, data, { flag: 'wx' })
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const env = { ...process.env }
    delete env.VISUNOVIA_GAME_PASSPHRASE
    try {
      await run(powershell, [
        '-NoProfile', '-NonInteractive', '-File', publish,
        '-Assembly', assembly, '-Output', output, '-Artifacts', path.join(temp, 'artifacts'),
      ], { cwd: host, env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
    } catch (error) {
      const detail = [error.stdout, error.stderr].filter(Boolean).join('\n').trim() || error.message
      throw new Error('VNScript NativeAOT 构建失败，请检查 .NET SDK、MSVC x64 和 Windows SDK。\n' + detail.slice(-4096))
    }
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.copyFile(path.join(output, 'VNScriptHost.exe'), destination, fs.constants.COPYFILE_EXCL)
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 })
  }
}

module.exports = { buildAotHost }
