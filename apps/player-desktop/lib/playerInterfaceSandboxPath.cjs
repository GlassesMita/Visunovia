const fs = require('node:fs/promises')
const path = require('node:path')

const PLAYER_INTERFACE_SANDBOX_PATH = '/player-interface-sandbox.html'
const LEGACY_THEME_SANDBOX_MARKER = '<meta name="visunovia-legacy-theme-sandbox" content="1">'

const sandboxFrameHeaders = Object.freeze({
  'Content-Security-Policy': "sandbox allow-scripts; frame-ancestors 'self'",
  'X-Frame-Options': 'SAMEORIGIN',
})

const sandboxFrameSources = [
  `http://127.0.0.1:*${PLAYER_INTERFACE_SANDBOX_PATH}`,
  `http://localhost:*${PLAYER_INTERFACE_SANDBOX_PATH}`,
].join(' ')

function hasLegacyTheme(theme) {
  return Boolean(
    (typeof theme?.js === 'string' && theme.js.trim()) ||
    (typeof theme?.html === 'string' && theme.html.trim()),
  )
}

function isLegacyThemeSource(relativePath) {
  return /^(?:Locales\/[^/]+\/)?UI\/Theme\/(?:dialogue\.js|index\.html)$/i.test(relativePath)
}

async function hasLegacyThemeSandbox(directory) {
  const html = await fs.readFile(path.join(directory, 'index.html'), 'utf8').catch(() => '')
  if (!html.includes(LEGACY_THEME_SANDBOX_MARKER)) return false
  return fs.lstat(path.join(directory, PLAYER_INTERFACE_SANDBOX_PATH.slice(1)))
    .then((entry) => entry.isFile(), () => false)
}

module.exports = {
  PLAYER_INTERFACE_SANDBOX_PATH, sandboxFrameHeaders, sandboxFrameSources, hasLegacyTheme, hasLegacyThemeSandbox, isLegacyThemeSource,
}
