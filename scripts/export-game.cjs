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
      'password-env': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || positionals.length !== 1 || !values.output) {
    console.log('用法: npm run player:export -- <项目目录> -o <新输出目录> [--player <播放器模板目录>] [--password-env | --password <口令>]')
    console.log('默认免认证。--password-env 从 VISUNOVIA_GAME_PASSPHRASE 读取离线认证字符串。')
    process.exitCode = values.help ? 0 : 1
    return
  }
  if (values['password-env'] && values.password !== undefined) throw new Error('请只选择一种口令输入方式')
  const passphrase = values['password-env'] ? process.env.VISUNOVIA_GAME_PASSPHRASE : values.password
  delete process.env.VISUNOVIA_GAME_PASSPHRASE
  if (values['password-env'] && !passphrase) throw new Error('尚未设置 VISUNOVIA_GAME_PASSPHRASE')
  const result = await exportGame({ projectDir: positionals[0], outputDir: values.output, playerTemplateDir: values.player, passphrase })
  console.log(JSON.stringify(result, null, 2))
}

main().catch((error) => {
  console.error(`[Export] ${error.message}`)
  process.exitCode = 1
})
