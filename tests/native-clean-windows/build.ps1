# Build the standalone GUI on the development machine, then copy the entire
# output directory to the guest. Only use trusted player test archives.
[CmdletBinding()]
param(
    [string]$Packages,
    [string]$Output,
    [string]$Template,
    [switch]$PasswordFixtures,
    [string]$TitleBaseline,
    [ValidateRange(1, 100)][int]$TitleCycles = 20
)
$ErrorActionPreference = 'Stop'
if ($TitleBaseline -and $PasswordFixtures) { throw 'Title cycles require passwordless VNPN/4 fixtures.' }
if (-not $TitleBaseline -and $PSBoundParameters.ContainsKey('TitleCycles')) {
    throw 'Specify -TitleBaseline with -TitleCycles.'
}
$cycles = if ($TitleBaseline) { $TitleCycles } else { 0 }
$work = Join-Path $PSScriptRoot '..\..\build\native-player-poc'
if ($PasswordFixtures) {
    if (-not $Packages) { $Packages = Join-Path $work 'encrypted' }
    if (-not $Output) { $Output = Join-Path $work 'clean-windows\tools' }
    $mode = 1
} else {
    if (-not $Packages) { $Packages = Join-Path $work 'auto' }
    if (-not $Output) { $Output = Join-Path $work 'clean-windows-auto\tools' }
    $mode = 0
}
$version = 4
if (-not $Template) { $Template = Join-Path $work 'template' }
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'VNCheck.cs'
$packageDir = (Get-Item -LiteralPath $Packages).FullName
$destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
if (Test-Path -LiteralPath $destination) { throw "Choose a new -Output directory. Already exists: $destination" }
if (-not [IO.File]::Exists($csc)) { throw "Missing Windows .NET Framework compiler: $csc" }
$names = 'sample', 'scripted', 'canteen', 'night'
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Get-ReleaseSlot([byte[]]$Player) {
    # Locate the reserved field in the trusted template only. ASCII preserves byte offsets.
    $prefix = 'Visunovia.ReleaseSlot.v4:'
    $marker = $prefix + ('.' * 128) + ':EndSlot'
    $image = [Text.Encoding]::ASCII.GetString($player)
    $start = $image.IndexOf($marker, [StringComparison]::Ordinal)
    if ($start -lt 0 -or $start -ne $image.LastIndexOf($marker, [StringComparison]::Ordinal)) {
        throw 'Expected a unique VNPN/4 release slot in the template.'
    }
    return $start + $prefix.Length
}

function Get-FixtureEntry($Archive, [string]$Path) {
    $matchesInZip = @($Archive.Entries | Where-Object { ($_.FullName.Replace('\','/') -replace '^\./','') -eq $Path })
    if ($matchesInZip.Count -ne 1) { throw "Expected exactly one $Path in fixture" }
    return $matchesInZip[0]
}

function Read-FixtureEntry($Entry) {
    if ($Entry.Length -gt [int]::MaxValue) { throw "Oversized fixture entry: $($Entry.FullName)" }
    $reader = [IO.BinaryReader]::new($Entry.Open())
    try {
        $bytes = $reader.ReadBytes([int]$Entry.Length)
        if ($bytes.Length -ne $Entry.Length) { throw "Truncated fixture entry: $($Entry.FullName)" }
        return ,$bytes
    } finally { $reader.Dispose() }
}

function Assert-PortableSignature([byte[]]$Package, [byte[]]$Candidate, [int]$Slot, [string]$File) {
    # Portable fixtures cannot depend on a recipient's Windows key.
    $portable = $false
    for ($i = $Slot + 64; $i -lt ($Slot + 96); $i++) {
        if ($Candidate[$i] -ne 0) { $portable = $true; break }
    }
    if (-not $portable) { throw "Expected a portable VNPN/4 fixture in $File" }

    # Signed message = header || encrypted index || index tag || LE length.
    $length = [BitConverter]::ToInt32($Package, $Package.Length - 4)
    $signatureStart = $Package.Length - 4 - 64
    if ($length -lt 1 -or $length -gt 16MB -or $length -gt ($signatureStart - 16 - 32)) {
        throw "Invalid VNPN/4 index size in $File"
    }
    $indexStart = $signatureStart - 16 - $length
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        [void]$sha.TransformBlock($Package, 0, 32, $null, 0)
        [void]$sha.TransformBlock($Package, $indexStart, $length + 16, $null, 0)
        [void]$sha.TransformFinalBlock($Package, $Package.Length - 4, 4)
        $digest = $sha.Hash
    } finally { $sha.Dispose() }

    # CNG P-256 public blob: ECS1, 32-byte coordinate size, X, Y.
    $blob = [byte[]]::new(72)
    [Array]::Copy([Text.Encoding]::ASCII.GetBytes('ECS1'), $blob, 4)
    $blob[4] = 32
    [Array]::Copy($Candidate, $Slot, $blob, 8, 64)
    $signature = [byte[]]::new(64)
    [Array]::Copy($Package, $signatureStart, $signature, 0, 64)
    $key = [Security.Cryptography.CngKey]::Import($blob, [Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)
    try {
        $verifier = [Security.Cryptography.ECDsaCng]::new($key)
        try {
            if (-not $verifier.VerifyHash($digest, $signature)) {
                throw "Invalid VNPN/4 index signature in $File"
            }
        } finally { $verifier.Dispose() }
    } finally { $key.Dispose() }
}

function Assert-FixturePlayer($Archive, [string]$File, [string]$PlayerTemplate, [bool]$Scripted) {
    $player = [IO.File]::ReadAllBytes((Get-Item -LiteralPath $PlayerTemplate).FullName)
    $entry = Get-FixtureEntry $Archive 'Visunovia.Native.exe'
    if ($entry.Length -ne $player.Length) { throw "Unexpected player size in $File" }
    $candidate = Read-FixtureEntry $entry
    $package = Read-FixtureEntry (Get-FixtureEntry $Archive 'game.vnpkg')
    if ($package.Length -lt 53 -or [Text.Encoding]::ASCII.GetString($package, 0, 4) -cne 'VNPN' -or
        [BitConverter]::ToUInt32($package, 4) -ne $version -or $package[24] -ne $mode) {
        throw "Expected VNPN/$version access mode $mode in $File"
    }
    $slot = Get-ReleaseSlot $player
    Assert-PortableSignature $package $candidate $slot $File
    $expected = [byte[]]::new(32)
    if ($Scripted) {
        $stream = (Get-FixtureEntry $Archive 'Script.Host/VNScriptHost.exe').Open()
        $hash = [Security.Cryptography.SHA256]::Create()
        try { $expected = $hash.ComputeHash($stream) }
        finally { $hash.Dispose(); $stream.Dispose() }
    }
    if ([BitConverter]::ToString($candidate, $slot + 96, 32) -ne [BitConverter]::ToString($expected)) {
        throw "Wrong or missing AOT host digest in $File"
    }
    foreach ($item in $Archive.Entries) {
        $path = $item.FullName.Replace('\','/') -replace '^\./',''
        if ($path -match '\.dll$' -or ($path -match '\.exe$' -and $path -ne 'Visunovia.Native.exe' -and
                (!$Scripted -or $path -ne 'Script.Host/VNScriptHost.exe'))) {
            throw "Unexpected executable or DLL in $File"
        }
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        # Compare the exact trusted template outside the personalized slot.
        [Array]::Copy($player, $slot, $candidate, $slot, 128)
        if ([BitConverter]::ToString($sha.ComputeHash($candidate)) -ne [BitConverter]::ToString($sha.ComputeHash($player))) {
            throw "Unexpected player in $File"
        }
    } finally { $sha.Dispose() }
    return $slot
}

$verified = @{}
$slots = @{}
$inputs = @{}
if ($TitleBaseline) { $names += 'baseline' }
foreach ($name in $names) {
    if ($name -eq 'baseline') {
        $file = Join-Path $TitleBaseline 'night.zip'
        $playerTemplate = Join-Path $TitleBaseline 'template\Visunovia.Native.exe'
    } else {
        $file = Join-Path $packageDir ($name + '.zip')
        $playerTemplate = Join-Path $Template 'Visunovia.Native.exe'
    }
    $file = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($file)
    $inputs[$name] = $file
    if (-not [IO.File]::Exists($file)) { throw "Missing archive: $file" }
    $archive = [IO.Compression.ZipFile]::OpenRead($file)
    try {
        $slots[$name] = Assert-FixturePlayer $archive $file $playerTemplate ($name -in 'scripted', 'night', 'baseline')
        $verified[$name] = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    } finally { $archive.Dispose() }
}

# Pin the exact bytes shipped with this build. The guest never reads a mutable
# checksum file or invokes PowerShell, cmd, dotnet or any other command processor.
[void][IO.Directory]::CreateDirectory($destination)
$constants = @('internal static class ArchiveTrust {')
$constants += '    internal const int PackageVersion = ' + $version + ';'
$constants += '    internal const int AccessMode = ' + $mode + ';'
$constants += '    internal const int Slot = ' + $slots.sample + ';'
$constants += '    internal const int BaselineSlot = ' + [int]$slots.baseline + ';'
$constants += '    internal const int TitleCycles = ' + $cycles + ';'
if (-not $TitleBaseline) { $constants += '    internal const string baseline = "";' }
foreach ($name in $names) {
    $zip = $name + '.zip'
    $target = Join-Path $destination $zip
    [IO.File]::Copy($inputs[$name], $target, $false)
    $digest = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
    if ($digest -ne $verified[$name]) { throw "Fixture changed during copy: $zip" }
    $constants += '    internal const string ' + $name + ' = "' + $digest + '";'
}
$constants += '}'
$digests = Join-Path $destination 'ArchiveTrust.cs'
$exe = Join-Path $destination 'VNCheck.Sidecar.exe'
try {
    [IO.File]::WriteAllLines($digests, [string[]]$constants, [Text.Encoding]::ASCII)
    $references = 'System', 'System.Core', 'System.Windows.Forms', 'System.Drawing', 'System.IO.Compression',
        'System.IO.Compression.FileSystem', 'System.Web.Extensions', 'System.Web'
    $options = @($references | ForEach-Object { "/r:$_.dll" })
    & $csc /nologo /noconfig /target:winexe /platform:x64 /optimize+ /codepage:65001 @options "/out:$exe" $source $digests
    if ($LASTEXITCODE -ne 0) { throw 'C# build failed' }
} finally {
    [IO.File]::Delete($digests)
}
Write-Host "Copy this folder to a clean Windows x64 guest and double-click VNCheck.Sidecar.exe:"
Write-Host $destination
