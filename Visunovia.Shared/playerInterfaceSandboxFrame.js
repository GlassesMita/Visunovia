// This file is the only script trusted by the sandbox document's hashed CSP.
// Author code runs on a separate thread and never executes in the frame itself.
(() => {
  'use strict'

  if (window.origin !== 'null' || window.parent === window) return

  function runWorker() {
    const send = self.postMessage.bind(self)
    const propertyDescriptor = Object.getOwnPropertyDescriptor
    const defineProperty = Object.defineProperty
    const prototypeOf = Object.getPrototypeOf

    // Keep the browser's CSP and opaque origin as the security boundary. Removing
    // these capabilities also keeps author code from spawning workers or emitting
    // arbitrary structured-clone messages directly to the frame.
    for (const name of [
      'postMessage', 'Worker', 'SharedWorker', 'importScripts', 'BroadcastChannel',
      'fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource',
      'indexedDB', 'caches', 'OffscreenCanvas', 'navigator', 'WebAssembly',
    ]) {
      try {
        for (let level = self; level; level = prototypeOf(level)) {
          if (propertyDescriptor(level, name)) defineProperty(level, name, { value: undefined })
        }
        if (self[name] !== undefined) throw new Error('unavailable')
      } catch {
        send({ kind: 'error', code: 'unavailable' })
        return
      }
    }

    self.addEventListener('message', ({ data }) => {
      if (self.origin !== 'null' || typeof data.code !== 'string' || data.code.length > 65536) {
        send({ kind: 'error', code: 'unavailable' })
        return
      }

      const isArray = Array.isArray
      const entries = Object.entries
      const freeze = Object.freeze
      const create = Object.create
      const stringify = String
      const isFinite = Number.isFinite
      const validId = RegExp.prototype.exec.bind(/^[a-z][a-z0-9-]{0,47}$/)
      const validProperty = RegExp.prototype.exec.bind(/^[a-z][a-zA-Z0-9]{0,39}$/)
      const validClass = RegExp.prototype.exec.bind(/^(?:[a-zA-Z_][a-zA-Z0-9_-]{0,47})?$/)
      const patches = create(null)
      let count = 0
      let className = ''
      let action

      function setClass(name) {
        if (typeof name === 'string' && validClass(name)) className = name
      }

      function setLegacyClass(name) {
        if (name == null || typeof name === 'string' || typeof name === 'number' || typeof name === 'boolean') {
          const value = name == null ? '' : stringify(name)
          if (value.length <= 256) className = value
        }
      }

      function setStyles(id, styles) {
        if (typeof id !== 'string' || !validId(id) || !styles || typeof styles !== 'object' || isArray(styles)) return
        if (!patches[id] && count >= 48) return
        const next = create(null)
        let size = 0
        for (const entry of entries(styles)) {
          const key = entry[0]
          const value = entry[1]
          if (!validProperty(key)) continue
          if (typeof value === 'string' && value.length > 240) continue
          if (typeof value === 'number' && !isFinite(value)) continue
          if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue
          next[key] = value
          size += 1
          if (size >= 24) break
        }
        if (!patches[id]) count += 1
        patches[id] = next
      }

      try {
        const state = freeze(data.state)
        if (data.legacy === true) {
          const ui = freeze({ state, setClass: setLegacyClass, setThemeClass: setLegacyClass })
          const game = freeze({
            screen: state.screen,
            overlay: state.overlay,
            booted: Boolean(state.booted),
            language: state.language || '',
            autoMode: Boolean(state.auto),
            skipMode: Boolean(state.skip),
            uiHidden: Boolean(state.uiHidden),
            manifest: freeze({ title: state.title || '', version: state.version || '' }),
          })
          const startGame = () => { action = 'startGame' }
          const returnToTitle = () => { action = 'returnToTitle' }
          const client = freeze({ startGame, returnToTitle })
          const legacy = freeze({ ...ui, game, client, startGame, returnToTitle, log: console.log.bind(console) })
          const runLegacy = new Function('visunovia', 'visunoviaUI', 'state', '"use strict";\n' + data.code)
          runLegacy(legacy, ui, state)
          send({ kind: 'result', className, action })
          return
        }
        const api = freeze({ state, setClass, setThemeClass: setClass, setStyles })
        const run = new Function('visunoviaUI', 'state', '"use strict";\n' + data.code)
        run(api, api.state)
        const styles = []
        const records = entries(patches)
        for (let index = 0; index < records.length; index++) {
          const entry = records[index]
          // Define an own property even if author code modified Array.prototype.
          defineProperty(styles, index, { value: { id: entry[0], styles: entry[1] }, enumerable: true })
        }
        send({ kind: 'result', className, styles })
      } catch {
        send({ kind: 'error', code: 'runtime' })
      }
    }, { once: true })
  }

  window.addEventListener('message', function connect(event) {
    if (event.source !== window.parent || event.data !== 'visunovia-player-interface' || event.ports.length !== 1) return
    window.removeEventListener('message', connect)
    const port = event.ports[0]
    const workerUrl = URL.createObjectURL(new Blob([`(${runWorker.toString()})()`], { type: 'text/javascript' }))
    let busy = false

    port.onmessage = ({ data }) => {
      if (busy || data?.kind !== 'run') return
      busy = true
      let worker
      let timeout
      let finished = false
      function finish(result) {
        if (finished) return
        finished = true
        clearTimeout(timeout)
        worker?.terminate()
        busy = false
        port.postMessage(result)
      }

      try {
        worker = new Worker(workerUrl, { name: 'Visunovia player interface' })
        timeout = setTimeout(() => finish({ kind: 'error', code: 'timeout' }), 600)
        worker.onmessage = ({ data: result }) => finish(result)
        worker.onerror = (event) => {
          event.preventDefault()
          finish({ kind: 'error', code: 'unavailable' })
        }
        worker.postMessage({ code: data.code, state: data.state, legacy: data.legacy === true })
      } catch {
        finish({ kind: 'error', code: 'unavailable' })
      }
    }
    window.addEventListener('pagehide', () => URL.revokeObjectURL(workerUrl), { once: true })
    port.postMessage({ kind: 'ready' })
  })
})()
