import { expect, test, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Keep even the disposable test passphrase out of Playwright traces and arguments.
test.use({ trace: 'off' })

async function clickAndClose(modal: Page, selector: string) {
  // Electron can destroy the renderer before Playwright acknowledges mouse-up.
  const closed = modal.waitForEvent('close', { timeout: 10000 })
  try {
    await modal.locator(selector).click()
  } catch (error) {
    if (!modal.isClosed() || !String(error).includes('has been closed')) throw error
  }
  await closed
}

type Protection = 'auto' | 'recipient' | 'password' | 'loose'
type DisplayChoice = { windowClass: string, sdl3: boolean, split: boolean }

async function enterAccess(modal: Page, protection: Protection, display: DisplayChoice) {
  await expect(modal.getByRole('radio', { name: '免口令加密' })).toBeChecked()
  await expect(modal.locator('#password')).toBeDisabled()
  await expect(modal.locator('#runtime, #script-backend')).toHaveCount(0)
  const note = modal.locator('#native-build-note')
  await expect(note).toContainText('NativeAOT')
  await expect(note).toContainText('玩家无需预装 .NET')
  await expect(note).toContainText('.NET SDK、MSVC')
  await expect(note).toContainText('可信')
  await expect(modal.locator('#password')).toHaveValue('')
  await expect(modal.locator('#confirm-password')).toHaveValue('')
  const split = modal.locator('#split')
  await expect(split).toBeChecked()
  if (protection === 'password') {
    await modal.getByRole('radio', { name: '启动口令加密' }).check()
    await expect(modal.locator('#password')).toBeVisible()
    await expect(modal.locator('#notice')).toContainText('单独告知玩家')
    await modal.evaluate(() => {
      const value = ' ' + crypto.randomUUID() + ' '
      for (const input of document.querySelectorAll<HTMLInputElement>('input[type=password]')) {
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
  } else if (protection === 'loose') {
    await modal.getByRole('radio', { name: '明文测试' }).check()
    await expect(modal.locator('#password')).toBeDisabled()
    await expect(modal.locator('#notice')).toContainText('明文')
    await expect(modal.locator('#description')).toContainText('仅支持不含 C# 脚本')
  } else if (protection === 'recipient') {
    await modal.getByRole('radio', { name: '绑定接收方' }).check()
    await expect(modal.locator('#recipient-command')).toContainText('--create-recipient request.pem')
  } else if (!display.split) {
    await split.uncheck()
    await expect(modal.locator('#split-note')).toContainText('一起写入 game.vnpkg')
  }
  if (protection === 'loose') await expect(split).toBeDisabled()
  else await expect(split).toBeEnabled()
  await expect(split).toBeChecked({ checked: display.split })
  await expect(modal.locator('#window-class')).toHaveValue('')
  await expect(modal.locator('#sdl3')).not.toBeChecked()
  if (display.windowClass) await modal.locator('#window-class').fill(display.windowClass)
  if (display.sdl3) await modal.locator('#sdl3').check()
  await expect(modal.locator('[type=submit]')).toBeInViewport({ ratio: 1 })
  await clickAndClose(modal, '[type=submit]')
}

for (const scenario of [
  { protection: 'auto', scripted: false, split: false },
  { protection: 'auto', scripted: false, split: true },
  { protection: 'recipient', scripted: false, split: true },
  { protection: 'auto', scripted: true, split: true },
  { protection: 'password', scripted: false, split: true },
  { protection: 'password', scripted: true, split: true },
  { protection: 'loose', scripted: false, split: false },
  { protection: 'loose', scripted: true, split: false },
] as const) {
  const { protection, scripted, split } = scenario
  const variant = scripted ? protection === 'loose' ? '拒绝含脚本工程' : '带 VNScript · NativeAOT' : '无脚本'
  const mode = { auto: split ? '免口令加密自动分卷' : '免口令加密单文件', recipient: '绑定接收方', password: '启动口令加密', loose: '明文试玩版' }[protection]
  test('原生试玩版可取消，确认后按需部署 · ' + mode + ' · ' + variant, async ({}, testInfo) => {
    test.skip(process.platform !== 'win32' || process.arch !== 'x64', '仅 Windows x64 编辑器提供原生试玩版导出')
    test.setTimeout(scripted ? 300000 : 90000)
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'visunovia-native-editor-'))
    const project = path.join(root, 'Sample')
    const output = path.join(root, '试玩版')
    const template = path.resolve('build/native-player-poc/template')
    const executablePath = process.env.VISUNOVIA_PACKED_EDITOR
    try {
      const ready = await fs.stat(path.join(template, 'native-template.json')).catch(() => null)
      test.skip(!ready, '请先运行 npm run player:build:native')
      const sdl3Available = await require('../apps/player-desktop/lib/exportNative.cjs').hasSdl3(template)
      const display = {
        windowClass: scripted ? 'Visunovia.测试播放器' : '',
        sdl3: sdl3Available && scripted,
        split,
      }
      execFileSync(process.execPath, ['scripts/make-sample-project.cjs', project], { windowsHide: true })
      const request = path.join(root, 'request.pem')
      if (protection === 'recipient') {
        const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
        await fs.writeFile(request, publicKey.export({ format: 'pem', type: 'spki' }))
      }
      if (scripted) require('../apps/native-player-prototype/prepare-script.cjs')(project)
      const app = await electron.launch({
        executablePath,
        args: [...(executablePath ? [] : [path.resolve('apps/editor-desktop/main.cjs')]), '--user-data-dir=' + path.join(root, 'profile')],
        env: { ...process.env, VISUNOVIA_BACKEND_PORT: String(33360 + testInfo.parallelIndex) },
      })
      try {
        // Drive the real menu and IPC. Replace OS dialogs and Explorer only.
        await app.evaluate(({ dialog, shell }, { output, template, request }) => {
          dialog.showSaveDialog = async () => ({ canceled: false, filePath: output })
          dialog.showOpenDialog = async (...args: any[]) => ({
            canceled: false, filePaths: [args.at(-1).properties.includes('openFile') ? request : template],
          })
          const state = (globalThis as any).nativeTest = { prompts: [] as string[], details: [] as string[], revealed: '' }
          dialog.showMessageBox = async (...args: any[]) => {
            const options = args[args.length - 1]
            if (options.defaultId !== 0 || options.cancelId !== 0) throw Error('取消必须是默认选项')
            state.prompts.push(options.message)
            state.details.push(options.detail)
            return { response: state.prompts.length === 1 ? 0 : 1, checkboxChecked: false }
          }
          shell.showItemInFolder = file => { state.revealed = file }
        }, { output, template, request })
        const welcome = await app.firstWindow()
        await expect(welcome.locator('.wm-overlay')).toBeVisible()
        const opened = app.waitForEvent('window')
        await welcome.evaluate(dir => window.visunoviaDesktop!.openProjectFromWelcome(dir), project)
        const editor = await opened
        await expect(editor.locator('.app-layout')).toBeVisible({ timeout: 15000 })
        await expect.poll(() => editor.evaluate(async () => {
          const response = await window.visunoviaDesktop!.request<{ data: { projectPath: string } | null }>({
            method: 'GET', url: '/project/currentProject',
          })
          return response.data.data?.projectPath
        })).toBe(project)
        const openAccess = async () => {
          const opening = app.waitForEvent('window', { timeout: 15000 })
          const result = editor.evaluate(() => window.visunoviaDesktop!.exportNative!())
          const modal = await opening
          await expect(modal.locator('#offline-unlock')).toBeHidden()
          await expect(modal.getByRole('radio', { name: '免口令加密' })).toBeChecked()
          await expect(modal.locator('#password')).toBeHidden()
          await expect(modal.locator('#description')).toContainText('game.vnpkg')
          await expect(modal.locator('#notice')).toContainText('绑定本次导出的播放器')
          await expect(modal.locator('#notice')).toContainText('一并分发')
          await expect(modal.locator('#split')).toBeChecked()
          await expect(modal.getByRole('checkbox', { name: /自动分卷.*128 MiB/ })).toBeChecked()
          await expect(modal.locator('#split-note')).toContainText('小包只生成 game.vnpkg')
          await expect(modal.locator('#split-note')).toContainText('Game.Data/Assets.Part*.vnpkg')
          return { modal, result }
        }
        const canceled = await openAccess()
        const password = canceled.modal.locator('#password')
        const confirm = canceled.modal.locator('#confirm-password')
        const submit = canceled.modal.locator('[type=submit]')
        const sdl3 = canceled.modal.locator('#sdl3')
        await expect(sdl3).toBeVisible()
        await expect(sdl3).not.toBeChecked()
        if (sdl3Available) {
          await expect(sdl3).toBeEnabled()
          await expect(canceled.modal.locator('#sdl3-note')).toContainText('自动改用 Win32')
        } else {
          await expect(sdl3).toBeDisabled()
          await expect(canceled.modal.locator('#sdl3-note')).toContainText('模板缺少 SDL3')
        }
        await canceled.modal.getByRole('radio', { name: '绑定接收方' }).check()
        await expect(canceled.modal.locator('#split')).toBeEnabled()
        await expect(canceled.modal.locator('#split')).toBeChecked()
        await expect(submit).toBeInViewport({ ratio: 1 })
        await canceled.modal.getByRole('radio', { name: '启动口令加密' }).check()
        await expect(canceled.modal.locator('#split')).toBeEnabled()
        await expect(canceled.modal.locator('#split')).toBeChecked()
        await expect(submit).toBeInViewport({ ratio: 1 })
        await submit.click()
        await expect(password).toBeFocused()
        await password.fill('   ')
        await confirm.fill('   ')
        await submit.click()
        await expect(password).toHaveJSProperty('validationMessage', '启动口令不能只包含空白字符。')
        await password.fill('a')
        await confirm.fill('b')
        await submit.click()
        await expect(confirm).toHaveJSProperty('validationMessage', '两次输入的启动口令不一致，请重新输入。')
        await confirm.fill('a')
        const windowClass = canceled.modal.locator('#window-class')
        await windowClass.fill('#invalid')
        await submit.click()
        await expect.poll(() => windowClass.evaluate(el => (el as HTMLInputElement).validationMessage)).toContain('窗口类名')
        await expect(password).toHaveValue('a')
        await windowClass.fill('Visunovia.合法类名')
        await expect(windowClass).toHaveJSProperty('validationMessage', '')
        await canceled.modal.getByRole('radio', { name: '免口令加密' }).check()
        await expect(canceled.modal.locator('#split')).toBeChecked()
        await expect(password).toBeDisabled()
        await expect(password).toHaveValue('')
        await expect(confirm).toHaveValue('')
        await clickAndClose(canceled.modal, '#cancel')
        expect(await canceled.result).toBeNull()
        await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })

        const declined = await openAccess()
        if (scripted && protection === 'loose') {
          const rejected = expect(declined.result).rejects.toThrow(/明文/)
          await enterAccess(declined.modal, protection, display)
          await rejected
          expect(await app.evaluate(() => (globalThis as any).nativeTest.prompts)).toEqual([])
          await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
          return
        }
        await enterAccess(declined.modal, protection, display)
        expect(await declined.result).toBeNull()
        await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
        const opening = app.waitForEvent('window', { timeout: 15000 })
        await editor.locator('.menu-bar .menu-label').first().click()
        await editor.locator('.menu-dropdown-item').filter({ hasText: /Windows.*(试玩版|試玩版|体験版)|Native Windows Demo/ }).click()
        await enterAccess(await opening, protection, display)
        await expect.poll(() => app.evaluate(() => (globalThis as any).nativeTest.prompts.length)).toBe(2)
        await expect.poll(() => app.evaluate(() => (globalThis as any).nativeTest.revealed), { timeout: scripted ? 240000 : 30000 }).toBe(path.join(output, 'Visunovia.Native.exe'))
        const { prompts, details } = await app.evaluate(() => (globalThis as any).nativeTest)
        const expected = expect.stringMatching({
          auto: /免口令加密.*game\.vnpkg.*一并分发/,
          recipient: /绑定接收方.*game\.vnpkg.*Windows 账户/,
          password: /game\.vnpkg.*启动口令/,
          loose: /明文/,
        }[protection])
        expect(prompts).toEqual([expected, expected])
        for (const detail of details) {
          expect(detail).toContain(display.sdl3 ? 'Direct2D + SDL3' : 'Direct2D + Win32')
          expect(detail).toContain(display.windowClass || 'VisunoviaWndClass')
          expect(detail.includes('Game.Data/Assets.Part*.vnpkg')).toBe(split)
          expect(detail).toContain('NativeAOT')
          expect(detail).toContain('玩家无需预装 .NET')
          if (scripted) expect(detail).toContain('脚本来源可信')
        }
        const files = await fs.readdir(output)
        // The sample stays below the automatic 128 MiB threshold in every mode.
        expect(files).not.toContain('Game.Data')
        expect(files.includes('SDL3.dll')).toBe(display.sdl3)
        if (display.sdl3) {
          expect((await fs.stat(path.join(output, 'SDL3.dll'))).size).toBeGreaterThan(0)
          expect(await fs.readFile(path.join(output, 'licenses/SDL3/LICENSE.txt'), 'utf8'))
            .toBe(await fs.readFile(path.join(template, 'sdl3/LICENSE.txt'), 'utf8'))
        }
        expect(files).not.toContain('jit')
        expect(files.includes('Script.Host')).toBe(scripted)
        if (scripted) {
          const { size } = await fs.stat(path.join(output, 'Script.Host/VNScriptHost.exe'))
          expect(size).toBeGreaterThan(0)
        }
        if (protection !== 'loose') {
          const pkg = await fs.open(path.join(output, 'game.vnpkg'), 'r')
          try {
            const header = Buffer.alloc(8)
            expect((await pkg.read(header)).bytesRead).toBe(8)
            expect(header.toString('ascii', 0, 4)).toBe('VNPN')
            expect(header.readUInt32LE(4)).toBe(4)
          } finally {
            await pkg.close()
          }
          expect(files).not.toContain('game')
          expect(files).not.toContain('native.json')
        } else {
          expect(files).not.toContain('game.vnpkg')
          expect(JSON.parse(await fs.readFile(path.join(output, 'native.json'), 'utf8')).scripted).toBe(scripted)
          expect(JSON.parse(await fs.readFile(path.join(output, 'game/project.json'), 'utf8')).windowClass)
            .toBe(display.windowClass || undefined)
          await fs.access(path.join(output, 'game/Scripts/Main/start.lor'))
        }
      } finally {
        await app.close()
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
    }
  })
}
