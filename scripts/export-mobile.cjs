#!/usr/bin/env node
'use strict'

const { parseArgs } = require('node:util')
const { exportMobile } = require('../apps/player-desktop/lib/exportMobile.cjs')

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      renderer: { type: 'string' },
      target: { type: 'string' },
      'app-id': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || positionals.length !== 1 || !values.output) {
    console.log('用法: node scripts/export-mobile.cjs <项目目录> -o <新输出目录> [--target android|ios|both] [--app-id com.example.story] [--renderer <播放器前端目录>]')
    process.exitCode = values.help ? 0 : 1
    return
  }
  const result = await exportMobile({ projectDir: positionals[0], outputDir: values.output, rendererDir: values.renderer, target: values.target, appId: values['app-id'] })
  console.log(JSON.stringify(result, null, 2))
}

main().catch((error) => {
  console.error(`[Mobile export] ${error.message}`)
  process.exitCode = 1
})
