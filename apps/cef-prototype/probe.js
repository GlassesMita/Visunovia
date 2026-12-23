(function () {
  // The host polls this expression once per tick. Only the real sample app saves data.
  var mode = window.__vnMode
  var state = window.__vnProbe
  if (!state) {
    state = window.__vnProbe = {
      phase: mode === 'editor' ? 'import' : 'title',
      reloaded: Boolean(window.__vnReloaded)
    }
  }

  function find(selector) { return document.querySelector(selector) }
  function byId(id) { return find('[data-testid="' + id + '"]') }
  function text(element) { return element ? element.textContent.trim() : '' }
  function wait() { return 'wait:' + state.phase }
  function next(phase, shot) {
    state.phase = phase
    return shot ? 'shot:' + shot : wait()
  }
  function click(element, phase) {
    if (!element || element.disabled) return wait()
    element.click()
    return next(phase)
  }
  function fail(error) {
    state.error = state.phase + ' ' + String(error && error.message || error).slice(0, 200)
    return 'fail:' + state.error
  }

  function editorTest() {
    if (state.phase === 'monaco') {
      var lines = find('.script-editor-host .monaco-editor .view-lines')
      if (!lines || !lines.getBoundingClientRect().width || lines.textContent.indexOf('classroom.png') < 0) return wait()
      return next('done', 'monaco')
    }
    if (state.phase === 'done') return 'pass:editor import, save, reopen (19 nodes / 19 edges), Monaco visible'
    var stores = window.__pinia && window.__pinia._s
    var editor = stores && stores.get('editor')
    var graph = stores && stores.get('nodeGraph')
    if (!editor || !graph || !find('.app-layout')) return wait()
    if (graph.isLoadingScene || graph.isRestoring || find('.scene-loading-overlay')) return wait()
    if (graph.loadIncomplete) return fail(graph.incompleteReason || 'incomplete graph')
    if (editor.error) return fail(editor.error)
    var count = document.querySelectorAll('.baklava-editor .baklava-node:not(.--palette):not(.fade-leave-active)').length
    if (graph.currentSceneId !== 'start' || graph.nodes.length !== 19 || count !== 19) {
      return wait() + ' nodes=' + count
    }
    if (state.phase === 'import') {
      if (graph.connections.length !== 19) return fail('expected 19 links')
      console.log('[probe] imported start.lor, nodes=' + count + ', links=' + graph.connections.length)
      return next('save-editor', 'editor')
    }
    if (state.phase === 'save-editor') {
      state.phase = 'saving-editor'
      window.addEventListener('visunovia:scene-saved', function (event) {
        state.saved = event.detail && event.detail.sceneId === 'start'
      }, { once: true })
      editor.save().then(function (ok) {
        if (!ok || !state.saved) throw new Error(editor.error || 'missing save confirmation')
        state.phase = 'reading-editor'
        return editor.load('start')
      }).then(function () {
        if (editor.error) throw new Error(editor.error)
        state.phase = 'verify-editor'
      }).catch(fail)
      return wait()
    }
    if (state.phase === 'verify-editor') {
      if (graph.connections.length !== 19) return fail('reloaded link count changed')
      return click(find('.center-tab[data-workspace="script"]'), 'monaco')
    }
    return wait()
  }

  // Run only in test mode. Observe the game's detached new Audio() elements.
  // Do not alter their playback options, volume, return values or errors.
  function observe(track, element, playback) {
    var start = element.currentTime
    var resolved = false
    var progressed = false
    var ended = false
    function check() {
      if (state.audio[track] || !resolved || !progressed || (track !== 'theme' && !ended)) return
      state.audio[track] = true
      console.log('[probe] audio ' + track + ' play=resolved progress=true ended=' + ended +
        ' currentTime=' + element.currentTime.toFixed(3) + ' duration=' + element.duration.toFixed(3))
      element.removeEventListener('timeupdate', onProgress)
    }
    function onProgress() {
      if (element.currentTime > 0 && element.currentTime !== start) progressed = true
      check()
    }
    element.addEventListener('timeupdate', onProgress)
    element.addEventListener('ended', function () {
      ended = true
      onProgress()
    }, { once: true })
    playback.then(function () {
      resolved = true
      check()
    }, function (error) {
      fail(track + ' play(): ' + error + (element.error ? ' ' + element.error.message : ''))
    })
  }

  function monitorAudio() {
    state.audio = {}
    var original = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      var playback = Reflect.apply(original, this, arguments)
      if (this instanceof HTMLAudioElement) {
        var path = this.dataset.assetPath
        if (path === 'Assets/Musics/theme.wav') observe('theme', this, playback)
        if (path === 'Assets/Sfx/bell.wav') observe('bell', this, playback)
      }
      return playback
    }
    if (!state.reloaded) {
      // Independent <audio> test against the actual generated 16-bit PCM sample.
      var clip = state.clip = document.createElement('audio')
      clip.muted = true
      clip.src = (mode === 'web' ? '/web-project/content/' : '/api/player/asset/') + 'Assets/Sfx/bell.wav'
      observe('<audio>', clip, clip.play())
    }
  }

  function playerTest() {
    if (!state.audio) monitorAudio()
    var bootError = text(find('.vn-boot-error'))
    if (bootError) return fail(bootError)
    var notice = text(byId('player-notice'))
    if (notice && notice !== state.notice) {
      state.notice = notice
      console.log('[probe] player notice: ' + notice)
      if (notice.indexOf("Can't find variable: Audio") !== -1) return fail(notice)
    }
    var line = byId('dialogue-text')
    var choices = document.querySelectorAll('[data-testid="choice-button"]')
    var slot = byId('save-slot')
    var saved = slot && text(slot.querySelector('.vn-slot-name')) === 'start @ choice'
    switch (state.phase) {
      case 'title':
        if (text(byId('game-title')) !== '放学后的方程式') return wait()
        if (state.reloaded) return click(byId('title-load'), 'load-slot')
        if (!state.audio['<audio>']) return 'wait:<audio> bell.wav ended'
        return next('settings', 'title')
      case 'settings':
        return click(byId('title-settings'), 'language')
      case 'language':
        var select = byId('player-language')
        if (!select) return wait()
        select.value = 'zh-CN'
        select.dispatchEvent(new Event('change', { bubbles: true }))
        return next('close-settings')
      case 'close-settings':
        if (document.documentElement.lang !== 'zh-CN') return wait()
        return click(find('[data-testid="prefs-screen"] .vn-close'), 'start')
      case 'start':
        return click(byId('start-button'), 'localized-dialogue')
      case 'localized-dialogue':
        if (text(line) !== '早安，绫濑同学。（本地化）') return wait()
        if (!state.audio.theme) return 'wait:theme.wav progression'
        var sprite = find('img.vn-character')
        if (!sprite || !sprite.complete) return wait()
        if (!sprite.naturalWidth) return fail('character image did not decode')
        console.log('[probe] localized dialogue, sprite width=' + sprite.naturalWidth +
          ', JS assembly=' + JSON.stringify(window.__visunoviaAssembly || null))
        return next('advance', 'dialogue')
      case 'advance':
        return click(line, 'second-line')
      case 'second-line':
        return text(line) === '今天放学后，有空吗？' ? click(line, 'branch') : wait()
      case 'branch':
        return text(line) === '她轻轻点了点头。' ? click(line, 'choices') : wait()
      case 'choices':
        return choices.length === 2 ? next('open-save', 'choices') : wait()
      case 'open-save':
        return click(find('[data-vn-element="quick-save"]'), 'save-slot')
      case 'save-slot':
        return click(slot && slot.querySelector('button'), 'confirm-save')
      case 'confirm-save':
        if (!saved) return wait()
        return click(find('[data-testid="saveload-screen"] .vn-close'), 'library')
      case 'library':
        return click(choices[0], 'library-line')
      case 'library-line':
        if (text(line) !== '两个人去了图书馆。') return wait()
        state.phase = 'reloading'
        return 'reload:manual-save'
      case 'load-slot':
        return saved ? click(slot.querySelector('button'), 'restore-choices') : wait()
      case 'restore-choices':
        if (choices.length !== 2 || byId('saveload-screen')) return wait()
        if (!state.audio.theme) return 'wait:restored theme.wav progression'
        return click(choices[1], 'store-line')
      case 'store-line':
        return text(line) === '两个人去了便利店。' ? next('advance-store', 'restored') : wait()
      case 'advance-store':
        return click(line, 'input')
      case 'input':
        return click(find('.vn-input-prompt .vn-button'), 'after-custom')
      case 'after-custom':
        return text(line) === '那……走吧。' ? click(line, 'second-scene') : wait()
      case 'second-scene':
        return text(line) === '夕阳把教室染成了橙色。' ? next('finish', 'sunset') : wait()
      case 'finish':
        if (!state.audio.bell) return 'wait:bell.wav ended'
        return click(line, 'ending')
      case 'ending':
        return byId('end-screen') ? next('done','end') : wait()
      case 'done':
        return 'pass:' + mode + ' title, dialogue, branch, save, reload, alternate choice, input, second scene and ending, native <audio>, theme.wav playing and bell.wav ended'
      default:
        return wait()
    }
  }

  try {
    if (state.error) return 'fail:' + state.error
    return mode === 'editor' ? editorTest() : playerTest()
  } catch (error) {
    return fail(error)
  }
})()
