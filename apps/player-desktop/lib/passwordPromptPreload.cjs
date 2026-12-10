'use strict'

const { ipcRenderer } = require('electron')

const submit = (value) => ipcRenderer.send('player:submit-package-password', value)

window.addEventListener('DOMContentLoaded', () => {
  document.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault()
    submit(document.querySelector('#password').value)
  })
  document.querySelector('#cancel').addEventListener('click', () => submit(null))
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') submit(null)
  })
})
