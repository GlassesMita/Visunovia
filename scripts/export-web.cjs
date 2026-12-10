'use strict'

const { parseArgs } = require('node:util')
const { exportWeb } = require('../apps/player-desktop/lib/exportWeb.cjs')

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { output: { type: 'string', short: 'o' }, renderer: { type: 'string' } },
  })
  if (positionals.length !== 1 || !values.output) {
    throw new Error('用法：npm run player:export:web -- <项目目录> -o <新输出目录> [--renderer <Player 前端构建目录>]')
  }
  const result = await exportWeb({ projectDir: positionals[0], outputDir: values.output, rendererDir: values.renderer })
  console.log(result.outputDir)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
