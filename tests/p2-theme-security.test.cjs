// P2 主题/播放器安全修复的回归测试。
//
// 覆盖：
//  1. 主题 token 禁止 url()/image-set()/@import/expression()/javascript:，
//     但内置包与正常颜色/渐变/字体栈/阴影仍然通过；
//  2. extends 链继承 mode（light 父包 → 子包仍是 light，显式 mode 优先）；
//  3. 旧版 UI/Theme/theme.css 的注入前过滤保留本地 url() 图片/字体；
//  4. 解密媒体目录的启动清理只删除超过 24 小时的 visunovia-media-*；
//  5. 口令优先读 VISUNOVIA_GAME_PASSPHRASE，argv 兼容路径会警告。

const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const {
  BUILTIN_PACKS,
  normalizeThemePack,
  resolveThemePack,
  tokensToCssDeclarations,
  validateThemePack,
} = require('../Visunovia.Core/src/index.mjs')
const { cleanupStaleMediaCaches } = require('../apps/player-desktop/lib/mediaRangeCache.cjs')

const REPO_ROOT = path.resolve(__dirname, '..')
const THEME_SERVICE_PATH = path.join(REPO_ROOT, 'Visunovia.Player', 'src', 'services', 'theme.ts')
const MAIN_PATH = path.join(REPO_ROOT, 'apps', 'player-desktop', 'main.cjs')

// theme.ts 依赖 vue 与共享运行时，Node 不能直接 import；用播放器自带的
// TypeScript 转成 CommonJS，再在 vm 里用轻量 stub 执行，从而测试真实源码。
function loadThemeService(documentMock) {
  const ts = ['../Visunovia.Player/node_modules/typescript', '../Visunovia.Editor/node_modules/typescript', 'typescript']
    .map((id) => { try { return require(id) } catch { return null } })
    .find(Boolean)
  assert.ok(ts, '需要 TypeScript 把 theme.ts 转成可执行代码')
  const source = fs.readFileSync(THEME_SERVICE_PATH, 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText

  const module = { exports: {} }
  const requireStub = (id) => {
    if (id === 'vue') return { ref: (value) => ({ value }) }
    if (id.includes('playerInterfaceRuntime')) return { createLegacyPlayerThemeScript: () => ({ dispose() {} }) }
    throw new Error(`theme.ts 引入了测试未覆盖的依赖: ${id}`)
  }
  const context = { module, exports: module.exports, require: requireStub, console }
  if (documentMock) context.document = documentMock
  vm.runInNewContext(output, context, { filename: THEME_SERVICE_PATH })
  return module.exports
}

/* -------------------------------------------------------------------------- */
/* 1. 主题 token 不允许 url()/image-set()/@import/expression()/javascript:     */
/* -------------------------------------------------------------------------- */

test('P2-1: 主题 token 拒绝 url()/image-set()/@import/expression()/javascript:', () => {
  const injections = [
    'url(https://evil.example/theme.png)',
    'URL ( https://evil.example/theme.png )',
    'u r l ( https://evil.example/theme.png )',
    'image-set("https://evil.example/theme.png" 1x)',
    'IMAGE-SET ( "https://evil.example/theme.png" 1x )',
    '@import "https://evil.example/theme.css"',
    '@ IMPORT "https://evil.example/theme.css"',
    'expression(alert(1))',
    'EXPRESSION ( alert(1) )',
    'javascript:alert(1)',
    'java script:alert(1)',
    // CSS 反斜杠转义不能成为绕过手段
    'u\\72l(https://evil.example/theme.png)',
    '\\75 rl(https://evil.example/theme.png)',
    'expre\\73 sion(alert(1))',
    'java\\73 cript:alert(1)',
  ]
  for (const value of injections) {
    const result = validateThemePack({
      id: 'evil-pack',
      name: 'Evil',
      editor: { tokens: { 'bg': value } },
    })
    assert.equal(result.ok, false, `应拒绝: ${value}`)
    assert.match(result.errors.join('\n'), /injection guard/, value)
  }

  // stage scope 与 editor scope 共用同一套值检查
  const stage = validateThemePack({
    id: 'evil-stage',
    name: 'Evil Stage',
    stage: { tokens: { 'background': 'url(https://evil.example/bg.png)' } },
  })
  assert.equal(stage.ok, false)
})

test('P2-1: 内置主题包全部仍通过校验，合法样式值不被误杀', () => {
  for (const pack of BUILTIN_PACKS) {
    const result = validateThemePack(pack)
    assert.equal(result.ok, true, `${pack.id}: ${result.errors.join('; ')}`)
  }

  const legit = validateThemePack({
    id: 'legit-pack',
    name: 'Legit',
    editor: {
      tokens: {
        'bg': '#1e1e1e',
        'canvas-grid': 'linear-gradient(90deg, #111111 0%, #222222 100%)',
        'hover': 'rgba(255, 255, 255, 0.055)',
        'font-ui': "Inter, 'Segoe UI Variable', 'Segoe UI', 'Microsoft YaHei UI', system-ui, sans-serif",
        'font-mono': "'JetBrains Mono', Consolas, 'Cascadia Mono', monospace",
        'shadow-1': '0 1px 3px rgba(0, 0, 0, 0.5)',
        'accent': 'var(--vn-info)',
      },
    },
    stage: {
      tokens: {
        'dialogue-bg': 'rgba(20, 14, 14, 0.92)',
        'font': "'DejaVu Sans', 'Noto Sans CJK SC', sans-serif",
      },
    },
  })
  assert.equal(legit.ok, true, legit.errors.join('; '))
})

test('P2-1: 渲染层二次拦截，被污染的值不会进入 CSS 声明', () => {
  const css = tokensToCssDeclarations({
    'bg': 'url(https://evil.example/theme.png)',
    'text': '#ffffff',
    'surface': 'IMAGE-SET("https://evil.example/x.png" 1x)',
    'accent': 'javascript:alert(1)',
    'border': '#333333',
  }, 'editor')
  assert.ok(css.includes('--vn-text: #ffffff;'))
  assert.ok(css.includes('--vn-border: #333333;'))
  assert.ok(!css.includes('--vn-bg:'))
  assert.ok(!css.includes('--vn-surface:'))
  assert.ok(!css.includes('--vn-accent:'))
  assert.ok(!/url\s*\(/i.test(css))
})

/* -------------------------------------------------------------------------- */
/* 2. extends 链继承 mode                                                      */
/* -------------------------------------------------------------------------- */

test('P2-2: 浅色父包派生子包仍解析为 light，显式 mode 优先', () => {
  const packs = new Map([
    ['light-base', {
      id: 'light-base',
      name: 'Light Base',
      mode: 'light',
      editor: { tokens: { 'bg': '#f3f3f3', 'text': '#1f1f1f' } },
    }],
    ['light-child', {
      id: 'light-child',
      name: 'Light Child',
      extends: 'light-base',
      editor: { tokens: { 'accent': '#005a9e' } },
    }],
    ['light-grandchild', {
      id: 'light-grandchild',
      name: 'Light Grandchild',
      extends: 'light-child',
      editor: { tokens: { 'border': '#d4d4d4' } },
    }],
    ['explicit-dark-child', {
      id: 'explicit-dark-child',
      name: 'Explicit Dark Child',
      extends: 'light-base',
      mode: 'dark',
      editor: { tokens: { 'accent': '#3794ff' } },
    }],
  ])

  assert.equal(resolveThemePack(packs, 'light-base').mode, 'light')
  assert.equal(resolveThemePack(packs, 'light-child').mode, 'light', '子包应继承父包 mode')
  assert.equal(resolveThemePack(packs, 'light-grandchild').mode, 'light', 'mode 应沿整条链继承')
  assert.equal(resolveThemePack(packs, 'explicit-dark-child').mode, 'dark', '子包显式 mode 优先')
})

test('P2-2: 规范化派生包不写 mode 时保留继承能力', () => {
  const base = normalizeThemePack({
    id: 'light-base',
    name: 'Light Base',
    mode: 'light',
    editor: { tokens: { 'bg': '#f3f3f3', 'text': '#1f1f1f' } },
  })
  const child = normalizeThemePack({
    id: 'light-derived',
    name: 'Light Derived',
    extends: 'light-base',
    editor: { tokens: { 'accent': '#005a9e' } },
  })
  const registry = new Map([['light-base', base], ['light-derived', child]])
  assert.equal(resolveThemePack(registry, 'light-derived').mode, 'light')

  // 根包仍补默认 dark（既有契约不变）
  const root = normalizeThemePack({
    id: 'dark-root',
    name: 'Dark Root',
    editor: { tokens: { 'bg': '#111111' } },
  })
  assert.equal(root.mode, 'dark')
  assert.equal(resolveThemePack(new Map([['dark-root', root]]), 'dark-root').mode, 'dark')

  // 整条链都没写 mode 才回落 dark
  const bare = new Map([
    ['bare-parent', { id: 'bare-parent', name: 'Bare Parent', editor: { tokens: { 'bg': '#111111' } } }],
    ['bare-child', { id: 'bare-child', name: 'Bare Child', extends: 'bare-parent', editor: { tokens: { 'text': '#eeeeee' } } }],
  ])
  assert.equal(resolveThemePack(bare, 'bare-child').mode, 'dark')
})

/* -------------------------------------------------------------------------- */
/* 3. 旧版 UI/Theme/theme.css 注入过滤                                         */
/* -------------------------------------------------------------------------- */

test('P2-3: sanitizeLegacyCss 移除导入/表达式/绑定/js 协议，保留本地 url()', () => {
  const { sanitizeLegacyCss } = loadThemeService()
  assert.equal(typeof sanitizeLegacyCss, 'function', 'theme.ts 应导出纯函数 sanitizeLegacyCss')

  const dirty = [
    '@import url("https://evil.example/theme.css");',
    '.a { background: url("Assets/bg.png"); color: #ffffff; }',
    '.b { width: expression(alert(1)); }',
    '.c { -moz-binding: url("https://evil.example/x.xml"); }',
    '.d { background: url(javascript:alert(1)); }',
    '@font-face { font-family: Local; src: url("Assets/font.woff2") format("woff2"); }',
  ].join('\n')

  const safe = sanitizeLegacyCss(dirty)
  assert.doesNotMatch(safe, /@import/i)
  assert.doesNotMatch(safe, /expression\s*\(/i)
  assert.doesNotMatch(safe, /-moz-binding/i)
  assert.doesNotMatch(safe, /javascript\s*:/i)
  // 旧主题引用本地图片/字体必须继续可用
  assert.match(safe, /url\("Assets\/bg\.png"\)/)
  assert.match(safe, /url\("Assets\/font\.woff2"\)/)
  assert.match(safe, /@font-face/)
  assert.match(safe, /color: #ffffff;/)

  // 大小写变体
  const upper = sanitizeLegacyCss('@IMPORT "https://evil/x.css"; .a { width: EXPRESSION(1); } .b { -MOZ-BINDING: url(x); } .c { background: url(JavaScript:alert(1)); }')
  assert.doesNotMatch(upper, /@import/i)
  assert.doesNotMatch(upper, /expression\s*\(/i)
  assert.doesNotMatch(upper, /-moz-binding/i)
  assert.doesNotMatch(upper, /javascript\s*:/i)

  // 注释拆分绕过
  const commented = sanitizeLegacyCss('.a { width: expre/**/ssion(alert(1)); }')
  assert.doesNotMatch(commented, /expression\s*\(/i)

  // data:text/html 没有正常用途：拒绝整张样式表
  assert.equal(sanitizeLegacyCss('a { background: url(data:text/html;base64,PHNjcmlwdD4=); }'), '')
  assert.equal(sanitizeLegacyCss('a { background: url("DATA:text/html,<b>x</b>"); }'), '')

  // 空输入
  assert.equal(sanitizeLegacyCss(''), '')
})

test('P2-3: ThemeService.injectCss 注入的是过滤后的 CSS', () => {
  const appended = []
  const documentMock = {
    querySelector: () => null,
    createElement: () => ({
      attributes: {},
      setAttribute(name, value) { this.attributes[name] = value },
      textContent: '',
    }),
    head: { appendChild: (element) => appended.push(element) },
  }
  const { ThemeService } = loadThemeService(documentMock)
  const service = new ThemeService()

  service.injectCss('@import url(https://evil.example/x.css);\n.legacy { background: url("Assets/bg.png"); }')
  assert.equal(appended.length, 1)
  assert.equal(appended[0].attributes['data-visunovia-theme'], 'css')
  assert.doesNotMatch(appended[0].textContent, /@import/i)
  assert.match(appended[0].textContent, /url\("Assets\/bg\.png"\)/)

  // 过滤后为空则完全不产生 <style>，避免注入空壳
  service.injectCss('@import url(https://evil.example/only.css);')
  assert.equal(appended.length, 1)
})

/* -------------------------------------------------------------------------- */
/* 4. 解密媒体明文目录启动清理                                                 */
/* -------------------------------------------------------------------------- */

test('P2-4: 启动清理只删除超过 24 小时的 visunovia-media-* 目录', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vn-media-cleanup-test-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))

  const staleDir = path.join(root, 'visunovia-media-stale')
  const freshDir = path.join(root, 'visunovia-media-fresh')
  const unrelatedDir = path.join(root, 'unrelated')
  await Promise.all([staleDir, freshDir, unrelatedDir].map((dir) => fsp.mkdir(dir)))
  await Promise.all([
    fsp.writeFile(path.join(staleDir, 'media.bin'), 'plaintext'),
    fsp.writeFile(path.join(freshDir, 'media.bin'), 'plaintext'),
  ])
  const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000)
  await fsp.utimes(staleDir, twoDaysAgo, twoDaysAgo)

  const removed = await cleanupStaleMediaCaches({ tempDir: root })
  assert.ok(removed.includes(staleDir), `应删除旧目录，实际删除: ${removed.join(', ') || '(none)'}`)
  await assert.rejects(fsp.stat(staleDir), { code: 'ENOENT' })
  assert.equal((await fsp.stat(freshDir)).isDirectory(), true, '新目录必须保留（可能是正在使用的缓存）')
  assert.equal((await fsp.stat(unrelatedDir)).isDirectory(), true, '非 visunovia-media-* 目录不能动')

  // 临时目录不存在等失败场景返回空数组而不是抛错
  assert.deepEqual(await cleanupStaleMediaCaches({ tempDir: path.join(root, 'missing') }), [])
})

test('P2-4: main.cjs 在 whenReady 早期、加载游戏源之前调用清理', () => {
  const source = fs.readFileSync(MAIN_PATH, 'utf8')
  assert.match(source, /cleanupStaleMediaCaches\(\)/)
  const whenReady = source.indexOf('app.whenReady()')
  const cleanup = source.indexOf('await cleanupStaleMediaCaches()')
  const headless = source.indexOf('await runHeadless()')
  // 独立发行忽略 --project，检查 GUI 的实际加载点，避免依赖命令行解析实现。
  const guiSource = source.indexOf('await openGuiSource(')
  assert.ok(whenReady >= 0 && cleanup > whenReady, '清理应在 app.whenReady 内')
  assert.ok(cleanup < headless, '清理应早于 headless 分支')
  assert.ok(cleanup < guiSource, '清理应早于 GUI 加载游戏源')
})

/* -------------------------------------------------------------------------- */
/* 5. 口令：环境变量优先，argv 兼容但警告                                      */
/* -------------------------------------------------------------------------- */

test('P2-5: 口令环境变量优先于 --passphrase，argv 路径产生警告', () => {
  const source = fs.readFileSync(MAIN_PATH, 'utf8')
  const match = /function pickGamePassphrase\([\s\S]*?\r?\n}\r?\n/.exec(source)
  assert.ok(match, 'main.cjs 应定义纯函数 pickGamePassphrase')
  const pick = new Function(`${match[0]}; return pickGamePassphrase;`)()

  const warnings = []
  const warn = (message) => warnings.push(message)

  assert.equal(pick('from-env', 'from-argv', warn), 'from-env')
  assert.deepEqual(warnings, [], '环境变量可用时不应读 argv，也不应警告')

  assert.equal(pick(undefined, 'from-argv', warn), 'from-argv', '旧 --passphrase 行为必须保留')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /命令行/)
  assert.match(warnings[0], /VISUNOVIA_GAME_PASSPHRASE/)

  assert.equal(pick('', 'from-argv-fallback', warn), 'from-argv-fallback', '空环境变量回退 argv')
  assert.equal(warnings.length, 2)

  assert.equal(pick('', null, warn), null)
  assert.equal(warnings.length, 2)

  // 两处调用点（headless + GUI）都走统一入口；headless 子进程仍按旧参数传递
  assert.equal((source.match(/const passphrase = readGamePassphrase\(\)/g) || []).length, 2)
  assert.ok(!source.includes("const passphrase = parseArgValue('--passphrase')"))
  assert.match(source, /if \(passphrase\) args\.push\('--passphrase', passphrase\)/)
})
