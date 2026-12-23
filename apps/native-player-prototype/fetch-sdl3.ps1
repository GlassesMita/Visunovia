# Official SDL Windows x64 redistributable and its zlib license.
param([string]$Archive)
$ErrorActionPreference = 'Stop'
$work = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../build/native-player-poc'))
$target = Join-Path $work 'sdl3'
$version = '3.4.22'
$name = "SDL3-$version-win32-x64.zip"
# https://github.com/libsdl-org/SDL/releases/expanded_assets/release-3.4.22
$expected = '274A51D063F1E66DC4A529AF80E52E5F9DE382BE3F045B84F0560D76B277F417'
if (!$Archive) {
    $tools = Join-Path $work 'tools'
    New-Item -ItemType Directory -Force -Path $tools | Out-Null
    $Archive = Join-Path $tools $name
    if (!(Test-Path -LiteralPath $Archive) -or (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $expected) {
        & curl.exe --retry 2 -fsSL -o $Archive "https://github.com/libsdl-org/SDL/releases/download/release-$version/$name"
        if ($LASTEXITCODE -ne 0) { throw "Download failed for $name" }
    }
}
if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $expected) {
    throw "Unexpected SHA-256 for $name"
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Archive).Path)
try {
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    foreach ($file in 'SDL3.dll','LICENSE.txt') {
        [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($file), (Join-Path $target $file), $true)
    }
} finally {
    $zip.Dispose()
}
Write-Host "SDL $version x64 cached in $target"
