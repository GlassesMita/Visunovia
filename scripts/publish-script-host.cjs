#!/usr/bin/env node
'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const { currentRid } = require('../apps/player-desktop/lib/vnscript-release.cjs')

const root = path.resolve(__dirname, '..')
const target = process.argv[2]

function copyCompilerReferences(output) {
  const listing = spawnSync('dotnet', ['--list-sdks'], { encoding: 'utf8', windowsHide: true })
  const sdkFolders = [...(listing.stdout || '').matchAll(/^[^\r\n]+\[([^\r\n]+)]\s*$/gm)].map((match) => match[1])
  for (const sdkFolder of new Set(sdkFolders)) {
    const pack = path.resolve(sdkFolder, '../packs/Microsoft.NETCore.App.Ref')
    if (!fs.existsSync(pack)) continue
    const reference = fs.readdirSync(pack).filter((version) => /^10\.\d+\.\d+$/.test(version)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((version) => path.join(pack, version, 'ref/net10.0')).find((folder) => fs.existsSync(folder))
    if (reference) {
      fs.cpSync(reference, path.join(output, 'ref/net10.0'), { recursive: true })
      return
    }
  }
  throw new Error('找不到 .NET 10 引用程序集。发布编辑器编译宿主需要安装 .NET 10 SDK。')
}

if (!['player', 'editor'].includes(target)) {
  console.error('用法: node scripts/publish-script-host.cjs <player|editor> [目标 RID]')
  process.exitCode = 1
} else {
  const rid = process.argv[3] || currentRid()
  if (!/^(win|osx|linux)-(x64|arm64)$/.test(rid)) throw new Error(`不支持的目标 RID: ${rid}`)
  const hostProject = path.join(root, 'apps/script-host/VNScriptHost/VNScriptHost.csproj')
  const output = path.join(root, 'build', target === 'player' ? 'vnscript-host' : 'vnscript-compiler', rid)
  const args = ['publish', hostProject, '-c', 'Release', '-r', rid, '--self-contained', 'true', '-o', output]
  if (target === 'player') args.push('-p:VNScriptPlayer=true', '-p:PublishSingleFile=true')
  const result = spawnSync('dotnet', args, { stdio: 'inherit', windowsHide: true })
  if (result.error) console.error(`[VNScript] ${result.error.message}`)
  if (result.status === 0 && target === 'editor') copyCompilerReferences(output)
  process.exitCode = result.status ?? 1
}
