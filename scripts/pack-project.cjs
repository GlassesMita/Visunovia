#!/usr/bin/env node
// Visunovia 项目打包 CLI：把项目目录加密为 .vnpkg 游戏包。
// 用法：
//   node scripts/pack-project.cjs <项目目录> [-o 输出.vnpkg] [--password 口令]
// 说明：包体使用 X25519(ECIES) 信封 + AES-256-GCM 加密，只能被内嵌对应私钥的 Player 加载；
// 打包端只持有公钥，因此打包工具自身也无法解密已产出的包。--password 追加可选口令层。
'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { packProject, PackageError } = require('../apps/player-desktop/lib/vnpkg.cjs')

function parseArguments(argv) {
  const options = { projectDir: null, output: null, password: null }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '-o' || argument === '--output') options.output = argv[++index]
    else if (argument === '--password') options.password = argv[++index]
    else if (argument === '--help' || argument === '-h') options.help = true
    else if (!options.projectDir) options.projectDir = argument
  }
  return options
}

async function main() {
  const options = parseArguments(process.argv.slice(2))
  if (options.help || !options.projectDir) {
    console.log('用法: node scripts/pack-project.cjs <项目目录> [-o 输出.vnpkg] [--password 口令]')
    process.exit(options.help ? 0 : 1)
  }

  const projectDir = path.resolve(options.projectDir)
  if (!fs.existsSync(path.join(projectDir, 'Project.tlor'))) {
    console.error(`[Pack] 错误: ${projectDir} 不是 Visunovia 项目（缺少 Project.tlor）`)
    process.exit(1)
  }

  const output = path.resolve(options.output || `${path.basename(projectDir)}.vnpkg`)
  try {
    const result = await packProject({ projectDir, outputPath: output, passphrase: options.password })
    console.log('[Pack] 打包完成:')
    console.log(`  包路径 : ${result.outputPath}`)
    console.log(`  包 ID  : ${result.packageId}`)
    console.log(`  文件数 : ${result.fileCount}`)
    console.log(`  大小   : ${(result.totalBytes / 1024).toFixed(1)} KiB`)
    console.log(`  场景   : ${result.manifest.scenes.join(', ') || '(无)'}`)
    console.log(`  程序集 : ${result.manifest.assemblies.map((assembly) => assembly.id).join(', ') || '(无)'}`)
  } catch (error) {
    console.error(`[Pack] 失败: ${error instanceof PackageError ? error.message : error}`)
    process.exit(1)
  }
}

main()
