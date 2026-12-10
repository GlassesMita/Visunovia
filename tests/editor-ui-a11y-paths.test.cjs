// P2 UI-6 回归：资源选择器的路径拼接必须跨平台。
//
// 前端没有 Vitest，纯函数放在 Visunovia.Editor/src/utils/paths.ts，
// 用 Node 24+ 的 TypeScript type stripping 直接 import，由 `node --test` 覆盖。
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const REPO = path.resolve(__dirname, '..')
const PATHS_MODULE = pathToFileURL(
  path.join(REPO, 'Visunovia.Editor', 'src', 'utils', 'paths.ts'),
).href

let paths
test.before(async () => {
  paths = await import(PATHS_MODULE)
})

test('joinProjectPath: Windows 盘符路径统一使用 /', () => {
  assert.equal(
    paths.joinProjectPath('D:\\Visunovia\\Demo', 'Assets', 'Backgrounds'),
    'D:/Visunovia/Demo/Assets/Backgrounds',
  )
  assert.equal(
    paths.joinProjectPath('C:\\Demo\\', 'Assets'),
    'C:/Demo/Assets',
  )
})

test('joinProjectPath: POSIX 绝对路径不丢根斜杠', () => {
  assert.equal(
    paths.joinProjectPath('/home/user/Demo', 'Assets', 'Voices', 'alice'),
    '/home/user/Demo/Assets/Voices/alice',
  )
  assert.equal(
    paths.joinProjectPath('/home/user/Demo/', '/Assets/', 'Sfx/'),
    '/home/user/Demo/Assets/Sfx',
  )
})

test('joinProjectPath: 混合分隔符、空片段与 UNC 前缀', () => {
  assert.equal(
    paths.joinProjectPath('D:\\Demo', null, '', 'Assets\\Emoji\\Resources'),
    'D:/Demo/Assets/Emoji/Resources',
  )
  assert.equal(
    paths.joinProjectPath('\\\\server\\share\\Demo', 'Assets'),
    '//server/share/Demo/Assets',
  )
  assert.ok(!paths.joinProjectPath('D:\\Demo', 'Assets').includes('\\'))
})

test('normalizePathSlashes: 折叠重复分隔符但保留 UNC 双斜杠', () => {
  assert.equal(paths.normalizePathSlashes('C:\\a\\\\b\\c.png'), 'C:/a/b/c.png')
  assert.equal(paths.normalizePathSlashes('\\\\server\\share\\\\x'), '//server/share/x')
})

test('toProjectRelativePath: Windows/POSIX 项目根都能求出相对路径', () => {
  assert.equal(
    paths.toProjectRelativePath('D:\\Demo', 'D:/Demo/Assets/Characters/alice/1.png'),
    'Assets/Characters/alice/1.png',
  )
  assert.equal(
    paths.toProjectRelativePath('/home/user/Demo', '/home/user/Demo/Assets/Characters/alice/1.png'),
    'Assets/Characters/alice/1.png',
  )
  assert.equal(paths.toProjectRelativePath('D:\\Demo', 'E:/Other/1.png'), null)
  assert.equal(paths.toProjectRelativePath('', 'D:/Demo/1.png'), null)
})
