# Run against a trusted template built with DefineConstants=VISUNOVIA_RECIPIENT_TEST.
# The normal player does not implement --create-test-recipient.
[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$Template)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$work = Join-Path $root 'build\native-player-poc'
$sample = Join-Path $work 'game-staging\sample'
$exporter = Join-Path $root 'scripts\export-native.cjs'
$resolved = (Get-Item -LiteralPath $Template).FullName
$native = Join-Path $resolved 'Visunovia.Native.exe'
$manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $resolved 'native-template.json') | ConvertFrom-Json
if ($manifest.version -ne 6 -or $manifest.packageFormat -ne 'VNPN4' -or $manifest.rid -ne 'win-x64') { throw 'Expected a VNPN4 Windows x64 template.' }
foreach ($file in $native, $exporter, (Join-Path $sample 'Project.tlor')) {
    if (![IO.File]::Exists($file)) { throw "Missing file: $file" }
}
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
# Keep the CNG identity stable across package format changes (DeviceRecipient.KeyName).
$name = 'Visunovia.VNPN3.TestRecipient'
$provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider

function Invoke-RecipientPlayer([string]$Executable, [string]$Arguments) {
    $child = Start-Process -FilePath $Executable -ArgumentList $Arguments -WorkingDirectory (Split-Path -Parent $Executable) -WindowStyle Hidden -PassThru
    try {
        if (!$child.WaitForExit(120000)) {
            $child.Kill()
            $child.WaitForExit()
            throw "Timeout running $Executable"
        }
        return $child.ExitCode
    } finally { $child.Dispose() }
}

# Serialize concurrent tests. Never open or delete a key that was already present.
$gate = [Threading.Mutex]::new($false, 'Local\Visunovia.VNPN3.TestRecipient.Integration')
$acquired = $false
$environment = @{}
try {
    try { $acquired = $gate.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { throw 'Another device recipient test is running.' }
    if ([Security.Cryptography.CngKey]::Exists($name, $provider)) { throw "Pre-existing test key left untouched: $name" }

    $run = Join-Path $work ('recipient-test-' + [Guid]::NewGuid().ToString('N'))
    [void](New-Item -ItemType Directory -Path $run)
    Write-Host "Test files: $run"
    $request = Join-Path $run 'public.pem'
    $game = Join-Path $run 'sample'
    $player = Join-Path $game 'Visunovia.Native.exe'
    $ok = Join-Path $run 'allowed'
    $denied = Join-Path $run 'denied'
    foreach ($key in 'VISUNOVIA_GAME_PASSPHRASE','VISUNOVIA_NATIVE_TEST','VISUNOVIA_NATIVE_MEMORY','NODE_OPTIONS','NODE_PATH') {
        $environment[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $null)
    }

    $status = Invoke-RecipientPlayer $native ('--create-test-recipient "' + $request + '"')
    if ($status -ne 0 -or ![IO.File]::Exists($request) -or ![Security.Cryptography.CngKey]::Exists($name, $provider)) {
        throw "Test public request failed ($status). Use the VISUNOVIA_RECIPIENT_TEST build."
    }
    # Keep the original handle throughout. Never reopen a key by name for cleanup.
    $owned = [Security.Cryptography.CngKey]::Open($name, $provider)
    try {
        if ($owned.IsMachineKey -or $owned.KeySize -ne 2048 -or $owned.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None) {
            throw 'Unexpected recipient key policy.'
        }
        & $node $exporter $sample -o $game --template $resolved --recipient $request
        if ($LASTEXITCODE -ne 0 -or ![IO.File]::Exists((Join-Path $game 'game.vnpkg'))) {
            throw "Bound sample export failed ($LASTEXITCODE)."
        }

        $header = [IO.BinaryReader]::new([IO.File]::OpenRead((Join-Path $game 'game.vnpkg')))
        try {
            if ([Text.Encoding]::ASCII.GetString($header.ReadBytes(4)) -cne 'VNPN' -or $header.ReadInt32() -ne 4) {
                throw 'Expected VNPN/4.'
            }
            $header.BaseStream.Position = 24
            if ($header.ReadByte() -ne 2) { throw 'Expected a recipient-bound fixture.' }
        } finally { $header.Dispose() }

        $env:VISUNOVIA_NATIVE_TEST = $ok
        $status = Invoke-RecipientPlayer $player ('--test sample "' + $ok + '"')
        $text = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $ok 'run.log')
        if ($status -ne 0 -or $text -notmatch 'VNPN/4 NativeAOT package opened' -or
            $text -notmatch '(?m)^PASS sample routes=2 .*AOT=0 audio=[1-9]\d*\r?$') {
            throw "Playback failed ($status). See $ok\run.log"
        }
        Write-Host 'PASS: recipient-bound VNPN/4 sample completed both routes without a passphrase.'
    } finally {
        try { $owned.Delete() } finally { $owned.Dispose() }
    }

    if ([Security.Cryptography.CngKey]::Exists($name, $provider)) { throw 'The temporary test key was not removed.' }
    $env:VISUNOVIA_NATIVE_TEST = $denied
    $status = Invoke-RecipientPlayer $player ('--test sample "' + $denied + '"')
    if ([Security.Cryptography.CngKey]::Exists($name, $provider)) { throw 'Playback created a key unexpectedly.' }
    $text = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $denied 'run.log')
    # The specific missing-user-key message, not a generic signature or startup failure.
    if ($status -ne 1 -or $text -notmatch '(?m)^FAIL ' -or
        $text -notmatch 'Windows \u7528\u6237\u6ca1\u6709\u8bbe\u5907\u5bc6\u94a5' -or
        $text -match 'package opened|PASS sample|Non-IL NativeAOT') {
        throw "Expected a missing recipient key error ($status). See $denied\run.log"
    }
    Write-Host 'PASS: the same sample refused to open after removal and did not create a replacement key.'
} finally {
    foreach ($key in $environment.Keys) { [Environment]::SetEnvironmentVariable($key, $environment[$key]) }
    if ($acquired) { $gate.ReleaseMutex() }
    $gate.Dispose()
}
