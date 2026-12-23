[CmdletBinding(DefaultParameterSetName = 'SetupAndStart')]
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Visunovia\GPT-SoVITS'),
    [ValidateRange(1, 65535)][int]$Port = 9880,
    [Parameter(ParameterSetName = 'Check')][switch]$CheckOnly,
    [Parameter(ParameterSetName = 'Setup')][switch]$SetupOnly,
    [Parameter(ParameterSetName = 'Start')][switch]$StartOnly
)

$ErrorActionPreference = 'Stop'
$InstallDir = [IO.Path]::GetFullPath($InstallDir)
if ($InstallDir -eq [IO.Path]::GetPathRoot($InstallDir)) { throw 'Choose a folder for -InstallDir.' }
$InstallDir = $InstallDir.TrimEnd([char]'\')
$timer = [Diagnostics.Stopwatch]::StartNew()
. (Join-Path $PSScriptRoot 'Get-GptSovitsHost.ps1')

function Write-Phase([string]$Message) {
    Write-Host ('[{0:hh\:mm\:ss}] {1}' -f $timer.Elapsed, $Message)
}

function Invoke-Checked([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$([IO.Path]::GetFileName($Executable)) exited with code $LASTEXITCODE. See the preceding output."
    }
}

function Get-Sha256([string]$Path) {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::OpenRead($Path)
        try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose() }
    } finally {
        $algorithm.Dispose()
    }
}

function Test-FileDigest([string]$Path, [string]$Sha256) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    if ((Get-Item -LiteralPath $Path).Length -eq 0) { return $false }
    return -not $Sha256 -or (Get-Sha256 $Path) -eq $Sha256
}

function Get-Download([hashtable]$Source, [string]$Destination) {
    if (Test-FileDigest $Destination $Source.Sha256) { return }
    if (-not $Source.Url.StartsWith('https://', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Download URL must use HTTPS: $($Source.Url)"
    }
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Destination))
    $partialFile = "$Destination.part"
    Write-Phase "Downloading $([IO.Path]::GetFileName($Destination))"
    if (-not $Source.Sha256 -or -not (Test-FileDigest $partialFile $Source.Sha256)) {
        $curlArgs = @('--fail', '--location', '--proto', '=https', '--proto-redir', '=https',
            '--retry', '3', '--connect-timeout', '30', '--output', $partialFile, '--url', $Source.Url)
        if (Test-Path -LiteralPath $partialFile -PathType Leaf) {
            & curl.exe @curlArgs --continue-at -
            $downloadCode = $LASTEXITCODE
            if ($downloadCode -in @(22, 33, 36)) {
                # A server or intermediary can decline a resumed range. Retry as a new transfer.
                Remove-Item -LiteralPath $partialFile -Force
                Invoke-Checked 'curl.exe' $curlArgs
            } elseif ($downloadCode -ne 0) {
                throw "Download interrupted (curl $downloadCode). Run the launcher again to resume $partialFile."
            }
        } else {
            Invoke-Checked 'curl.exe' $curlArgs
        }
    }
    if (-not (Test-FileDigest $partialFile $Source.Sha256)) {
        Remove-Item -LiteralPath $partialFile -Force -ErrorAction SilentlyContinue
        throw "Download failed integrity verification: $Destination. Run the launcher again to retry."
    }
    Move-Item -LiteralPath $partialFile -Destination $Destination -Force
}

function Install-Archive([hashtable]$Source, [string]$ArchiveName, [scriptblock]$Install) {
    $archivePath = Join-Path $downloadCache $ArchiveName
    Get-Download $Source $archivePath
    $stage = Join-Path $InstallDir ('.extract-' + [Guid]::NewGuid().ToString('N'))
    $null = [IO.Directory]::CreateDirectory($stage)
    try {
        Invoke-Checked 'tar.exe' @('-xf', $archivePath, '-C', $stage)
        & $Install $stage
    } finally {
        if ([IO.Path]::GetDirectoryName($stage) -eq $InstallDir -and (Test-Path -LiteralPath $stage)) {
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
    }
}

function Install-DataArchive([hashtable]$DataArchive, [string]$ArchiveName) {
    $destination = Join-Path $app $DataArchive.Path
    if (Test-Path -LiteralPath (Join-Path $destination $DataArchive.Marker) -PathType Leaf) { return }
    Install-Archive $DataArchive $ArchiveName {
        param($stage)
        $directory = Join-Path $stage $DataArchive.Root
        if (-not (Test-Path -LiteralPath (Join-Path $directory $DataArchive.Marker) -PathType Leaf)) {
            throw "$($DataArchive.Marker) is missing from the verified $ArchiveName archive."
        }
        if (Test-Path -LiteralPath $destination) { throw "The destination exists but is incomplete: $destination" }
        Move-Item -LiteralPath $directory -Destination $destination
    }
}

function Test-PortInUse([int]$LocalPort) {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $client.Connect([Net.IPAddress]::Loopback, $LocalPort)
        return $true
    } catch [Net.Sockets.SocketException] {
        return $false
    } finally {
        $client.Dispose()
    }
}

$hostInfo = Get-GptSovitsHost
Write-Host "$($hostInfo.WindowsName) $($hostInfo.WindowsRelease) ($($hostInfo.WindowsBuild).$($hostInfo.WindowsRevision)) / $($hostInfo.ProcessorName)"
foreach ($adapter in $hostInfo.RadeonAdapters) {
    Write-Host "$($adapter.Name) PCI 1002:$($adapter.PciDeviceId), driver $($adapter.DriverVersion)"
}
foreach ($notice in $hostInfo.Warnings) { Write-Warning $notice }

$manifestFile = Join-Path $PSScriptRoot 'GptSovitsSources.psd1'
$parseErrors = $null
$manifestAst = [System.Management.Automation.Language.Parser]::ParseFile($manifestFile, [ref]$null, [ref]$parseErrors)
$manifestLiteral = $manifestAst.Find({ $args[0] -is [System.Management.Automation.Language.HashtableAst] }, $false)
if ($parseErrors.Count -or -not $manifestLiteral) { throw "Cannot read the release manifest: $manifestFile" }
$sources = $manifestLiteral.SafeGetValue()
$fingerprint = Get-Sha256 $manifestFile
$sourceTag = $sources.Source.Revision.Substring(0, 12)
$downloadCache = Join-Path $InstallDir 'downloads'
$app = Join-Path $InstallDir "gpt-sovits-$sourceTag"
$runtime = Join-Path $app 'runtime'
$venv = Join-Path $InstallDir "venv-$sourceTag"
$python = Join-Path $venv 'Scripts\python.exe'
$pythonLauncher = Join-Path $PSScriptRoot 'Run-GptSovits.py'
$readyMarker = Join-Path $InstallDir 'setup-ready.txt'
$expected = @($python, $pythonLauncher, (Join-Path $app 'api_v2.py'), (Join-Path $runtime 'ffmpeg.exe'), (Join-Path $runtime 'ffprobe.exe'))
foreach ($asset in $sources.Models) { $expected += Join-Path $app $asset.Path }
foreach ($asset in @($sources.G2pw, $sources.Nltk)) { $expected += Join-Path (Join-Path $app $asset.Path) $asset.Marker }
$installed = (Test-Path -LiteralPath $readyMarker -PathType Leaf) -and ([string](Get-Content -LiteralPath $readyMarker -Raw)).Trim() -eq $fingerprint
foreach ($file in $expected) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { $installed = $false; break }
}

if ($CheckOnly) {
    Write-Host "Install directory: $InstallDir"
    if ($installed) {
        Invoke-Checked $python @('-X', 'utf8', '-u', $pythonLauncher, 'probe', $app, [string]$Port)
    } else {
        Write-Host 'The runtime is not installed. Check only made no changes or downloads.'
    }
    if (-not ($hostInfo.IsSupportedWindows -and $hostInfo.HasGfx1103Candidate)) { exit 1 }
    return
}
if (-not $hostInfo.IsSupportedWindows) { throw 'This native setup requires x64 Windows 11 25H2 or newer.' }
if (-not $hostInfo.HasGfx1103Candidate) { throw 'Install the AMD graphics driver before setting up the gfx1103 runtime.' }
if (-not $SetupOnly -and (Test-PortInUse $Port)) {
    throw "Local port $Port is already in use. Keep using the running service or use -Port with a free port."
}
if ($StartOnly -and -not $installed) { throw 'Setup is incomplete. Run the launcher without -StartOnly first.' }

$null = [IO.Directory]::CreateDirectory($InstallDir)
try {
    $lock = [IO.File]::Open((Join-Path $InstallDir 'runtime.lock'), [IO.FileMode]::OpenOrCreate,
        [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
} catch [IO.IOException] {
    throw "Setup or GPT-SoVITS is already running in $InstallDir. Use the existing window."
}

try {
    if (-not $installed) {
        Write-Phase 'Preparing portable Python'
        $toolDir = Join-Path $InstallDir ("tools\uv-" + $sources.Uv.Sha256.Substring(0, 12))
        $uv = Join-Path $toolDir 'uv.exe'
        if (-not (Test-Path -LiteralPath $uv -PathType Leaf)) {
            Install-Archive $sources.Uv ("uv-" + $sources.Uv.Sha256.Substring(0, 12) + '.zip') {
                param($stage)
                $exe = Get-ChildItem -LiteralPath $stage -Filter 'uv.exe' -File -Recurse | Select-Object -First 1
                if (-not $exe) { throw 'uv.exe is missing from the verified archive.' }
                $null = [IO.Directory]::CreateDirectory($toolDir)
                Move-Item -LiteralPath $exe.FullName -Destination $uv -Force
            }
        }
        $env:UV_CACHE_DIR = Join-Path $InstallDir 'package-cache'
        $env:UV_PYTHON_INSTALL_DIR = Join-Path $InstallDir 'python'
        $env:UV_PYTHON_BIN_DIR = Join-Path $InstallDir 'tools'
        if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
            Invoke-Checked $uv @('--no-config', 'venv', '--managed-python', '--python', $sources.Python, $venv)
        }

        Write-Phase 'Installing and probing AMD ROCm PyTorch'
        # Exact ROCm pins come from AMD. General packages can fall back to PyPI when AMD lacks a compatible version.
        $pipArgs = @('--no-config', 'pip', 'install', '--python', $python, '--index', $sources.Rocm.IndexUrl,
            '--default-index', 'https://pypi.org/simple', '--index-strategy', 'unsafe-first-match',
            '--only-binary', ':all:', '--no-binary', 'jieba', '--no-binary', 'distance', '--no-binary', 'rocm')
        Invoke-Checked $uv ($pipArgs + $sources.Rocm.Packages)
        Invoke-Checked $python @('-X', 'utf8', '-u', $pythonLauncher, 'probe', $app, [string]$Port)

        Write-Phase 'Preparing GPT-SoVITS API v2'
        if (-not (Test-Path -LiteralPath (Join-Path $app 'api_v2.py') -PathType Leaf)) {
            Install-Archive $sources.Source "gpt-sovits-$sourceTag.zip" {
                param($stage)
                $sourceDir = Get-ChildItem -LiteralPath $stage -Directory | Select-Object -First 1
                if (-not $sourceDir -or -not (Test-Path -LiteralPath (Join-Path $sourceDir.FullName 'api_v2.py') -PathType Leaf)) {
                    throw 'api_v2.py is missing from the verified GPT-SoVITS archive.'
                }
                if (Test-Path -LiteralPath $app) { throw "The source directory already exists but is incomplete: $app" }
                Move-Item -LiteralPath $sourceDir.FullName -Destination $app
            }
        }
        $null = [IO.Directory]::CreateDirectory($runtime)
        if (-not ((Test-Path -LiteralPath (Join-Path $runtime 'ffmpeg.exe')) -and (Test-Path -LiteralPath (Join-Path $runtime 'ffprobe.exe')))) {
            Install-Archive $sources.Ffmpeg ("ffmpeg-" + $sources.Ffmpeg.Sha256.Substring(0, 12) + '.zip') {
                param($stage)
                foreach ($exeName in @('ffmpeg.exe', 'ffprobe.exe')) {
                    $exe = Get-ChildItem -LiteralPath $stage -Filter $exeName -File -Recurse | Select-Object -First 1
                    if (-not $exe) { throw "$exeName is missing from the verified FFmpeg archive." }
                    Move-Item -LiteralPath $exe.FullName -Destination (Join-Path $runtime $exeName) -Force
                }
            }
        }
        $requirementsFile = Join-Path $InstallDir 'inference-requirements.txt'
        Set-Content -LiteralPath $requirementsFile -Value $sources.Requirements -Encoding ASCII
        Invoke-Checked $uv ($pipArgs + @('-r', $requirementsFile) + $sources.Rocm.Packages)

        Write-Phase 'Preparing inference weights and dictionaries'
        foreach ($asset in $sources.Models) { Get-Download $asset (Join-Path $app $asset.Path) }
        Install-DataArchive $sources.G2pw 'g2pw-model.zip'
        Install-DataArchive $sources.Nltk 'nltk-data.zip'
        Set-Content -LiteralPath $readyMarker -Value $fingerprint -Encoding ASCII
        Write-Phase 'Setup completed'
    }
    if (-not $SetupOnly) {
        if (Test-PortInUse $Port) { throw "Local port $Port became busy during setup. Try another -Port." }

        Write-Phase "Starting GPT-SoVITS API v2 on 127.0.0.1:$Port"
        if ($Port -ne 9880) { Write-Host "Set VISUNOVIA_GPT_SOVITS_URL=http://127.0.0.1:$Port before starting Visunovia." }
        Invoke-Checked $python @('-X', 'utf8', '-u', $pythonLauncher, 'serve', $app, [string]$Port)
    }
} finally {
    $lock.Dispose()
}
