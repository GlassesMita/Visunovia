import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import playerInterfaceSandbox from '../Visunovia.Shared/playerInterfaceSandboxPlugin.mjs'

export default defineConfig({
  plugins: [vue(), playerInterfaceSandbox()],
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
      // 核心引擎与播放器共用同一份 Visunovia.Core（UnityEngine 的定位）
      '@core': resolve(import.meta.dirname, '../Visunovia.Core/src/index.mjs')
    }
  },
  base: '/',
  build: {
    outDir: '../www_build',
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            { name: 'baklavajs', test: /node_modules[\\/](?:@baklavajs|baklavajs)[\\/]/ },
            { name: 'vue-vendor', test: /node_modules[\\/](?:@vue|vue|vue-router|pinia)[\\/]/ },
            {
              name: 'editor-i18n',
              test: /[\\/]src[\\/](?:services[\\/]translationService|composables[\\/]useLocalization|stores[\\/]useLocalizationStore)\.ts$/,
            },
          ],
        }
      }
    }
  },
  server: {
    // 核心包在项目根之外，开发态显式放行上一层目录
    fs: { allow: [resolve(import.meta.dirname, '..')] },
    port: 32423,
    strictPort: false,
    open: false,
    hmr: {
      protocol: 'ws',
      host: 'localhost'
    },
    proxy: {
      '/api': {
        target: 'http://localhost:32523',
        changeOrigin: true,
        secure: false
      }
    }
  }
})
