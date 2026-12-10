#!/usr/bin/env node
'use strict'

const { parseArgs } = require('node:util')
const { exportGame } = require('../apps/player-desktop/lib/exportGame.cjs')

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      player: { type: 'string' },
      password: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || positionals.length !== 1 || !values.output) {
    console.log('用法: npm run player:export -- <项目目录> -o <新输出目录> [--player <播放器模板目录>] [--password <口令>]')
    process.exitCode = values.help ? 0 : 1
    return
  }
  const result = await exportGame({ projectDir: positionals[0], outputDir: values.output, playerTemplateDir: values.player, passphrase: values.password })
  console.log(JSON.stringify(result, null, 2))
}

main().catch((error) => {
  console.error(`[Export] ${error.message}`)
  process.exitCode = 1
})
