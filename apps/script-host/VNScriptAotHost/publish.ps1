# Windows x64. All per-game outputs, including referenced projects, stay in staging.
param(
    [Parameter(Mandatory = $true)][string]$Assembly,
    [Parameter(Mandatory = $true)][string]$Output,
    [Parameter(Mandatory = $true)][string]$Artifacts
)
$ErrorActionPreference = 'Stop'
$project = Join-Path $PSScriptRoot 'VNScriptAotHost.csproj'
$Assembly = (Resolve-Path -LiteralPath $Assembly).ProviderPath
$extra = @()
$oldPath = $env:PATH
$oldLib = $env:LIB
try {
    # Reuse the Windows SDK import libraries cached by the native player build.
    # On machines with no cache, let NativeAOT discover the installed toolchain.
    $sdk = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../build/native-player-poc/tools/sdk/c'))
    if ((Test-Path -LiteralPath "$sdk\um\x64\kernel32.lib") -and (Test-Path -LiteralPath "$sdk\ucrt\x64\ucrt.lib")) {
        $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
        $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if (!$vs) { throw 'MSVC x64 tools not found' }
        $msvc = (Get-ChildItem -LiteralPath (Join-Path $vs 'VC\Tools\MSVC') -Directory |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'bin\Hostx64\x64\link.exe') } |
            Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1).FullName
        if (!$msvc) { throw 'MSVC x64 linker not found' }
        $env:PATH = "$msvc\bin\Hostx64\x64;$oldPath"
        $env:LIB = "$msvc\lib\x64;$sdk\um\x64;$sdk\ucrt\x64"
        $extra = @('-p:IlcUseEnvironmentalTools=true')
    }
    & dotnet publish $project -c Release -r win-x64 "-p:GameScriptAssembly=$Assembly" -o $Output `
        --artifacts-path $Artifacts -p:UseSharedCompilation=false @extra
    if ($LASTEXITCODE -ne 0) { throw 'VNScript NativeAOT publish failed' }
    if (!(Test-Path -LiteralPath (Join-Path $Output 'VNScriptHost.exe') -PathType Leaf) -or
        (Test-Path -LiteralPath (Join-Path $Output 'VNScriptHost.dll'))) {
        throw 'Expected a standalone NativeAOT VNScriptHost.exe'
    }
} finally {
    $env:PATH = $oldPath
    $env:LIB = $oldLib
}
