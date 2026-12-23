'use strict'

// Optional publisher identity. Use only an explicit local signing certificate,
// never a PFX or password supplied by a project or by a renderer.
const { execFile } = require('node:child_process')
const path = require('node:path')
const { promisify } = require('node:util')

const command = String.raw`
$ErrorActionPreference = 'Stop'
$signer = Get-ChildItem -Path Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object { $_.Thumbprint -eq $env:VN_SIGN_CERT -and $_.HasPrivateKey -and $_.NotBefore -le (Get-Date) -and $_.NotAfter -gt (Get-Date) }
if (@($signer).Count -ne 1) { throw 'No valid local code signing certificate.' }
if ($env:VN_SIGN_TARGET) {
    $null = Set-AuthenticodeSignature -LiteralPath $env:VN_SIGN_TARGET -Certificate $signer -HashAlgorithm SHA256 -IncludeChain NotRoot
    $signature = Get-AuthenticodeSignature -LiteralPath $env:VN_SIGN_TARGET
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $env:VN_SIGN_CERT) {
        throw 'Publisher signature verification failed.'
    }
}
`

async function signReleaseFile(thumbprint, target) {
  if (thumbprint === undefined) return
  if (process.platform !== 'win32' || typeof thumbprint !== 'string' || !/^[0-9A-F]{40}$/i.test(thumbprint))
    throw new Error('请指定 Windows 当前用户代码签名证书的 40 位指纹。')
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const env = { ...process.env, VN_SIGN_CERT: thumbprint, VN_SIGN_TARGET: target || '' }
  delete env.VISUNOVIA_GAME_PASSPHRASE
  try {
    await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', command],
      { env, windowsHide: true, timeout: 120000 })
  } catch {
    throw new Error(target ? 'Authenticode 签名或验证失败，已取消发行。' : '未找到具有私钥的有效代码签名证书。')
  }
}

module.exports = { signReleaseFile }
