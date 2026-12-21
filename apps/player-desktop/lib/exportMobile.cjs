'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { exportWeb } = require('./exportWeb.cjs')

const CAPACITOR_VERSION = '8.6.3'
const APP_IDS = {
  android: /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/,
  ios: /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/,
}

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}

function mobileReadme(platforms) {
  const lines = [
    '# Visunovia 移动端工程',
    '',
    '作品随应用一同安装，网页资源位于 `www/`。应用使用本地 WebView，运行时不需要连接开发服务器。',
    '请随发行版保留 `www/LICENSE-PLAYER.txt`（播放器与 Core）、`www/LICENSE-VUE.txt` 及模板附带的其他许可声明。',
    'Web 运行时支持的项目功能同样适用于此工程。依赖 .NET 的 C# 事件和非 JS 程序集应发行桌面版。',
    '',
    '首次开发需要 Node.js 22 或更新版本。在此目录运行 `npm install`。',
  ]
  if (platforms.includes('android')) lines.push(
    '', '## Android', '',
    '安装 Android Studio 2025.2.1 或更新版本及 Android SDK 36。在此目录运行 `npm run init:android` 生成原生工程，再运行 `npm run open:android` 在 Android Studio 中打开。',
    '更换 `www/` 后运行 `npm run sync:android`。选择模拟器或已连接设备调试。发布版本可通过 Android Studio 生成签名的 AAB 或 APK。',
  )
  if (platforms.includes('ios')) lines.push(
    '', '## iOS', '',
    '在 macOS 上安装 Xcode 26 或更新版本及其命令行工具。在此目录运行 `npm run init:ios` 生成原生工程，再运行 `npm run open:ios` 在 Xcode 中打开。',
    '更换 `www/` 后运行 `npm run sync:ios`。选择模拟器调试，或在 Xcode 的签名设置中选择团队后部署至设备。发布版本通过 Xcode Archive 打包。',
  )
  lines.push('', '应用标识和名称位于 `capacitor.config.json`。正式发行请在原生工程里设置版本号、应用图标和签名。升级同一作品时保留原应用标识和本地 WebView 服务配置。', '',
    '[Capacitor 环境安装](https://capacitorjs.com/docs/v8/getting-started/environment-setup)', '')
  return lines.join('\n')
}

async function exportMobile({ projectDir, outputDir, rendererDir, target = 'both', appId } = {}) {
  if (!projectDir || !outputDir) throw new Error('需要指定项目文件夹和移动端输出文件夹')
  if (!['both', 'android', 'ios'].includes(target)) throw new Error('移动端导出目标必须是 android、ios 或 both')
  const platforms = target === 'both' ? ['android', 'ios'] : [target]
  if (appId !== undefined && (typeof appId !== 'string' || appId.length > 150 || !platforms.every((platform) => APP_IDS[platform].test(appId)))) {
    throw new Error('应用标识需要反向域名格式，例如 com.example.story')
  }
  const project = await fs.realpath(projectDir)
  const resolved = path.resolve(outputDir)
  const output = path.join(await fs.realpath(path.dirname(resolved)), path.basename(resolved))
  if (isWithin(project, output)) throw new Error('请在工程以外选择移动端输出目录')
  await fs.mkdir(output)
  try {
    const website = await exportWeb({ projectDir: project, outputDir: path.join(output, 'www'), rendererDir })
    const data = JSON.parse(await fs.readFile(path.join(website.outputDir, 'web-project', 'data.json'), 'utf8'))
    const fingerprint = createHash('sha256').update(data.manifest.packageId).digest('hex').slice(0, 12)
    const packageId = appId || `com.visunovia.game${fingerprint}`
    const config = { appId: packageId, appName: website.title, webDir: 'www' }
    const dependencies = { '@capacitor/core': CAPACITOR_VERSION }
    const scripts = {}
    for (const platform of platforms) {
      dependencies[`@capacitor/${platform}`] = CAPACITOR_VERSION
      scripts[`init:${platform}`] = platform === 'ios' ? 'cap add ios --packagemanager SPM' : 'cap add android'
      scripts[`open:${platform}`] = `cap open ${platform}`
      scripts[`sync:${platform}`] = `cap sync ${platform}`
      scripts[`run:${platform}`] = `cap run ${platform}`
    }
    const packageJson = {
      name: packageId.toLowerCase().replace(/_/g, '-'),
      version: '1.0.0',
      private: true,
      engines: { node: '>=22' },
      scripts,
      dependencies,
      devDependencies: { '@capacitor/cli': CAPACITOR_VERSION },
    }
    await Promise.all([
      fs.writeFile(path.join(output, 'package.json'), JSON.stringify(packageJson, null, 2) + '\n'),
      fs.writeFile(path.join(output, 'capacitor.config.json'), JSON.stringify(config, null, 2) + '\n'),
      fs.writeFile(path.join(output, 'README.md'), mobileReadme(platforms)),
      fs.writeFile(path.join(output, '.gitignore'), 'node_modules/\nandroid/local.properties\n'),
    ])
    return { outputDir: output, executablePath: path.join(output, 'capacitor.config.json'), title: website.title, appId: packageId, target }
  } catch (error) {
    await fs.rm(output, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

module.exports = { exportMobile }
