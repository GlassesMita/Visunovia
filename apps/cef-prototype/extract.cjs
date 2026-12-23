'use strict'
const { execFileSync } = require('node:child_process')
const path = require('node:path')

// Use absolute paths for every entry. A process-wide working directory can
// change while a command-line extractor is expanding relative file names.
module.exports = function extract(archive, destination) {
  if (!path.isAbsolute(archive) || !path.isAbsolute(destination)) throw Error('Absolute ZIP paths required')
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
    '[System.IO.Compression.ZipFile]::ExtractToDirectory($env:VN_ZIP_PATH, $env:VN_ZIP_DIR)'],
  { windowsHide: true, env: { ...process.env, VN_ZIP_PATH: archive, VN_ZIP_DIR: destination } })
}
