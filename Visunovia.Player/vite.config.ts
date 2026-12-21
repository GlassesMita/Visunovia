import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import playerInterfaceSandbox from '../Visunovia.Shared/playerInterfaceSandboxPlugin.mjs'
import playerLicenses from '../apps/player-desktop/lib/playerLicenses.cjs'

export default defineConfig({
  base: './',
  plugins: [
    vue(),
    playerInterfaceSandbox(),
    {
      name: 'visunovia-player-licenses',
      async generateBundle() {
        for (const notice of await playerLicenses.readPlayerLicenses()) {
          this.emitFile({ type: 'asset', ...notice })
        }
      },
    },
  ],
  resolve: {
    alias: {
      // 核心引擎与编辑器共用同一份 Visunovia.Core（UnityEngine 的定位）
      '@core': resolve(import.meta.dirname, '../Visunovia.Core/src/index.mjs'),
    },
  },
  server: {
    // 核心包在项目根之外，开发态显式放行上一层目录
    fs: { allow: [resolve(import.meta.dirname, '..')] },
    port: 32424,
    strictPort: false,
  },
  build: {
    outDir: '../www_player_build',
    emptyOutDir: true,
  },
})
