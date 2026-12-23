param([switch]$UseLocalSdk, [switch]$WithSdl3)

$ErrorActionPreference = 'Stop'
if ($WithSdl3) { & (Join-Path $PSScriptRoot 'fetch-sdl3.ps1') }
& node (Join-Path $PSScriptRoot 'pack.cjs') --prepare-compiler
if ($LASTEXITCODE -ne 0) { throw 'Authoring compiler build failed' }
& (Join-Path $PSScriptRoot 'publish.ps1') -UseLocalSdk:$UseLocalSdk
& node (Join-Path $PSScriptRoot 'pack.cjs') --refresh-template
if ($LASTEXITCODE -ne 0) { throw 'Native player template build failed' }
