'use strict'

const { ipcRenderer } = require('electron')

window.addEventListener('DOMContentLoaded', () => {
  const form = document.querySelector('form')
  const enabled = document.querySelector('#offline-unlock')
  const protection = document.querySelector('#native-protection')
  const fields = document.querySelector('fieldset')
  const password = document.querySelector('#password')
  const confirmation = document.querySelector('#confirm-password')
  const split = document.querySelector('#split')
  let splitSelected = split.checked
  const windowClass = document.querySelector('#window-class')
  const sdl3 = document.querySelector('#sdl3')
  const query = new URLSearchParams(location.search)
  const native = query.get('mode') === 'native'
  const mode = () => form.elements.namedItem('protection').value
  const needsPassword = () => native ? mode() === 'password' : enabled.checked

  function clearErrors() {
    password.setCustomValidity('')
    confirmation.setCustomValidity('')
  }
  function updateSplit() {
    split.disabled = mode() === 'loose'
    split.checked = !split.disabled && splitSelected
    document.querySelector('#split-note').textContent = split.disabled
      ? '明文测试直接保存文件，无需分卷。'
      : split.checked
        ? '小包只生成 game.vnpkg。大型素材写入 Game.Data/Assets.Part*.vnpkg，主题和游戏压缩后各满 8 MiB 时另有 Game.Data/Theme.Part*.vnpkg。请压缩整个导出目录再分发。'
        : '剧情和素材一起写入 game.vnpkg。'
  }
  function updateFields() {
    fields.disabled = !needsPassword()
    clearErrors()
    if (native) {
      fields.hidden = fields.disabled
      document.querySelector('#description').textContent = {
        auto: '公开版通过 game.vnpkg 加载加密内容，玩家无需口令，双击即可离线游玩。',
        recipient: '定向版免口令离线运行，需要目标电脑上指定 Windows 账户的密钥。',
        password: '玩家每次启动游戏时都需要输入口令。',
        loose: '仅支持不含 C# 脚本的工程。场景和素材以明文保存到 game 目录。',
      }[mode()]
      document.querySelector('#notice').textContent = {
        auto: '游戏包绑定本次导出的播放器。请将整个导出目录一并分发。',
        recipient: '请接收方用该账户在新版播放器目录运行以下命令，生成新的 request.pem。下一步选择接收方发回的公钥文件。',
        password: '编辑器不保存启动口令。请妥善保管并单独告知玩家。',
        loose: '明文试玩版仅供测试，请勿公开分发。',
      }[mode()]
      document.querySelector('#recipient-command').hidden = mode() !== 'recipient'
      form.querySelector('[type=submit]').textContent = mode() === 'recipient' ? '选择公钥…' : '下一步'
      updateSplit()
    }
    if (fields.disabled) password.value = confirmation.value = ''
    else if (!native) password.focus()
  }
  if (native) {
    document.title = '导出 Windows 原生试玩版'
    enabled.closest('label').hidden = true
    protection.hidden = false
    protection.addEventListener('change', updateFields)
    protection.querySelector(':checked').focus()
    document.querySelector('#password-label').textContent = '启动口令'
    document.querySelector('#confirmation-label').textContent = '再次输入启动口令'
    document.querySelector('#native-options').hidden = false
    if (query.get('sdl3') === '1') {
      sdl3.disabled = false
      document.querySelector('#sdl3-note').textContent = '随游戏提供 SDL3.dll 和许可证。SDL3 不可用时自动改用 Win32。'
    }
    windowClass.addEventListener('input', () => windowClass.setCustomValidity(''))
    ipcRenderer.on('editor:invalid-window-class', (_, message) => {
      windowClass.setCustomValidity(message)
      windowClass.reportValidity()
    })
    split.addEventListener('change', () => {
      splitSelected = split.checked
      updateSplit()
    })
    updateFields()
  }
  enabled.addEventListener('change', updateFields)
  fields.addEventListener('input', clearErrors)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (native && needsPassword() && !password.value.trim()) {
      password.setCustomValidity('启动口令不能只包含空白字符。')
      password.reportValidity()
      return
    }
    if (needsPassword() && confirmation.value !== password.value) {
      confirmation.setCustomValidity(native ? '两次输入的启动口令不一致，请重新输入。' : '两次输入的认证字符串不一致，请重新输入。')
      confirmation.reportValidity()
      return
    }
    const passphrase = needsPassword() ? password.value : null
    if (native) {
      // Keep the passphrase in this dialog if the main process rejects the window class.
      ipcRenderer.send('editor:submit-export-access', passphrase, windowClass.value, sdl3.checked, mode(), split.checked)
    } else {
      ipcRenderer.send('editor:submit-export-access', passphrase, null)
      password.value = confirmation.value = ''
    }
  })
  document.querySelector('#cancel').addEventListener('click', () => window.close())
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) window.close()
  })
})
