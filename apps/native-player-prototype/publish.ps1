# Windows x64, .NET SDK 10+, Visual Studio C++ x64 build tools.
param([switch]$UseLocalSdk, [switch]$RecipientTest)
$ErrorActionPreference = 'Stop'
$project = Join-Path $PSScriptRoot 'NativePlayer.csproj'
$work = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../build/native-player-poc'))
$extra = @()
$oldPath = $env:PATH
$oldLib = $env:LIB
try {
    if ($UseLocalSdk) {
        # The development PC has MSVC but no installed UM/UCRT import libraries.
        # Keep the Microsoft NuGet Windows SDK package local to this build.
        $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
        $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if (!$vs) { throw 'MSVC x64 tools not found' }
        $msvc = (Get-ChildItem -LiteralPath (Join-Path $vs 'VC\Tools\MSVC') -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName
        $tools = Join-Path $work 'tools'
        New-Item -ItemType Directory -Force -Path $tools | Out-Null
        $archive = Join-Path $tools 'sdk.nupkg'
        $sdk = Join-Path $tools 'sdk'
        if (!(Test-Path -LiteralPath $archive)) {
            $pkg = 'microsoft.windows.sdk.cpp.x64'
            $version = '10.0.26100.8249'
            & curl.exe --retry 2 -fsSL -o $archive "https://api.nuget.org/v3-flatcontainer/$pkg/$version/$pkg.$version.nupkg"
            if ($LASTEXITCODE -ne 0) { throw 'Windows SDK library download failed' }
        }
        $sha = [Security.Cryptography.SHA256]::Create()
        $stream = [IO.File]::OpenRead($archive)
        try { $digest = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose(); $sha.Dispose() }
        if ($digest -ne 'DBA411916AFDD47C99FECDF7D5558DF7679D291DC338746590AE9ADF5FD0511B') {
            throw 'Unexpected Windows SDK NuGet package'
        }
        if (!(Test-Path -LiteralPath $sdk)) {
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [System.IO.Compression.ZipFile]::ExtractToDirectory($archive, $sdk)
        }
        $env:PATH = "$msvc\bin\Hostx64\x64;$oldPath"
        $env:LIB = "$msvc\lib\x64;$sdk\c\um\x64;$sdk\c\ucrt\x64"
        $extra = @('-p:IlcUseEnvironmentalTools=true')
    }
    # Never install the temporary recipient build in the production template.
    if ($RecipientTest) {
        $dir = Join-Path $work ('recipient-build-' + [Guid]::NewGuid().ToString('N'))
        $out = Join-Path $dir 'template'
        New-Item -ItemType Directory -Path $dir | Out-Null
        Copy-Item -LiteralPath (Join-Path $work 'template') -Destination $out -Recurse
        $manifest = Join-Path $work 'module-pins.json'
        & dotnet publish $project -c Release -r win-x64 -o $out --artifacts-path (Join-Path $dir 'artifacts') `
            "-p:NativeModulePins=$manifest" '-p:DefineConstants=VISUNOVIA_RECIPIENT_TEST' @extra
        if ($LASTEXITCODE -ne 0) { throw 'Recipient test publish failed' }
        & (Join-Path $PSScriptRoot '../../tests/native-device-recipient/integration.ps1') -Template $out
        return
    }
    # Embed hashes for this exact build. The player never reads an adjacent
    # list of allowed binaries at runtime. The extra copy is for pack.cjs only.
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    $pins = [ordered]@{}
    $sdl = Join-Path $work 'sdl3/SDL3.dll'
    if (Test-Path -LiteralPath $sdl -PathType Leaf) {
        $pins['sdl3/SDL3.dll'] = (Get-FileHash -LiteralPath $sdl -Algorithm SHA256).Hash
    }
    $manifest = Join-Path $work 'module-pins.json'
    $pins | ConvertTo-Json -Compress | Set-Content -LiteralPath $manifest -Encoding Ascii
    & dotnet publish $project -r win-x64 -c Release -o (Join-Path $work 'publish') "-p:NativeModulePins=$manifest" @extra
    if ($LASTEXITCODE -ne 0) { throw 'NativeAOT publish failed' }
    $pins['Visunovia.Native.exe'] = (Get-FileHash -LiteralPath (Join-Path $work 'publish/Visunovia.Native.exe') -Algorithm SHA256).Hash
    $pins['themeSchema'] = 1
    $pins['templateVersion'] = 7
    $pins | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $work 'publish/module-build.json') -Encoding Ascii
} finally {
    $env:PATH = $oldPath
    $env:LIB = $oldLib
}
