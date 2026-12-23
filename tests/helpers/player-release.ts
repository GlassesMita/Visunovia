import { expect } from '@playwright/test'
import path from 'node:path'

const { exportGame } = require('../../apps/player-desktop/lib/exportGame.cjs')

export async function exportStandaloneForGuiTest(projectDir: string, outputDir: string, passphrase?: string): Promise<string> {
  const playerExecutable = process.env.VISUNOVIA_PACKED_PLAYER!
  const executableDirectory = path.dirname(playerExecutable)
  const playerTemplateDir = process.platform === 'darwin' ? path.resolve(executableDirectory, '../..') : executableDirectory
  // Playwright 的 Electron 控制通道依赖 Node inspector。只在此测试进程构建的
  // 临时 GUI 样例中保留它，正式导出和 verify-packed-player 不加载本测试文件。
  const fuses = require('@electron/fuses')
  const original = fuses.flipFuses
  const inspect = fuses.FuseV1Options.EnableNodeCliInspectArguments
  try {
    fuses.flipFuses = (file: string, config: Record<string, unknown>) => {
      expect(config[inspect]).toBe(false)
      expect(path.relative(outputDir, file).startsWith('..')).toBe(false)
      return original(file, { ...config, [inspect]: true })
    }
    const result = await exportGame({ projectDir, outputDir, playerTemplateDir, passphrase })
    expect(result.shardVersion).toBe(4)
    return result.executablePath
  } finally {
    fuses.flipFuses = original
  }
}
