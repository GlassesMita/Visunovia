function Get-GptSovitsHost {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    $processors = @(Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop)
    $windowsRegistryPath = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $windowsRelease = Get-ItemPropertyValue -LiteralPath $windowsRegistryPath -Name DisplayVersion -ErrorAction SilentlyContinue
    $windowsRevision = Get-ItemPropertyValue -LiteralPath $windowsRegistryPath -Name UBR -ErrorAction SilentlyContinue
    $windowsBuild = [int]$os.BuildNumber
    $isAmd64 = [Environment]::Is64BitOperatingSystem -and $processors.Count -gt 0 -and $processors[0].Architecture -eq 9
    $isSupportedWindows = $isAmd64 -and $os.ProductType -eq 1 -and $windowsBuild -ge 26200

    $recommendedDriver = 'AMD Software: Adrenalin Edition 26.11.2 or a newer OEM/AMD driver with ROCm 10.2 support'
    $recommendedDriverUrl = 'https://www.amd.com/en/resources/support-articles/release-notes/RN-RAD-WIN-26-11-2.html'
    $driverStoreBaseline = [version]'32.0.32029.2010'
    $alternateDriverStoreBaseline = [version]'32.0.21045.29003'
    $warnings = [System.Collections.Generic.List[string]]::new()

    if (-not $isSupportedWindows) {
        $warnings.Add('ROCm 10.2 setup requires x64 Windows 11 25H2 (build 26200) or newer.')
    } elseif ($windowsBuild -ne 26200) {
        $warnings.Add('AMD validates ROCm 10.2 on Windows 11 25H2. The GPU smoke test will check this Windows build.')
    }

    $radeonAdapters = @(
        foreach ($controller in Get-CimInstance -ClassName Win32_VideoController -ErrorAction Stop) {
            if ($controller.PNPDeviceID -notlike 'PCI\VEN_1002&*') { continue }

            $deviceId = ''
            if ($controller.PNPDeviceID -match '&DEV_([0-9A-F]{4})') { $deviceId = $Matches[1] }
            # GPU names and PCI IDs identify candidates. HIP checks the actual architecture at runtime.
            $isGfx1103Candidate = $deviceId -in @('1900', '15BF') -or $controller.Name -match '\b(740M|760M|780M|gfx1103)\b'
            [version]$driverVersion = $null
            $driverVersionKnown = [version]::TryParse([string]$controller.DriverVersion, [ref]$driverVersion)
            $baseline = if ($driverVersionKnown -and $driverVersion.Build -lt 30000) {
                $alternateDriverStoreBaseline
            } else {
                $driverStoreBaseline
            }
            $meetsBaseline = $driverVersionKnown -and $driverVersion -ge $baseline

            if ($isGfx1103Candidate -and -not $meetsBaseline) {
                $driverLabel = if ($driverVersionKnown) { $driverVersion.ToString() } else { 'unknown' }
                $warnings.Add("$($controller.Name) driver is $driverLabel. The ROCm 10.2 driver baseline for this branch is $baseline. If GPU validation fails, use $recommendedDriver. $recommendedDriverUrl")
            }

            [pscustomobject]@{
                Name = [string]$controller.Name
                PciDeviceId = $deviceId
                DriverVersion = [string]$controller.DriverVersion
                DriverMeetsBaseline = $meetsBaseline
                Gfx1103Candidate = $isGfx1103Candidate
            }
        }
    )

    $hasGfx1103Candidate = @($radeonAdapters | Where-Object Gfx1103Candidate).Count -gt 0
    if (-not $hasGfx1103Candidate) {
        $warnings.Add('Windows did not report a gfx1103 Radeon candidate. Check the AMD graphics driver and the display adapter in Device Manager.')
    }

    [pscustomobject]@{
        IsSupportedWindows = $isSupportedWindows
        WindowsName = [string]$os.Caption
        WindowsRelease = [string]$windowsRelease
        WindowsBuild = $windowsBuild
        WindowsRevision = $windowsRevision
        ProcessorName = (($processors | ForEach-Object Name) -join ', ').Trim()
        RadeonAdapters = $radeonAdapters
        HasGfx1103Candidate = $hasGfx1103Candidate
        RecommendedDriver = $recommendedDriver
        RecommendedDriverUrl = $recommendedDriverUrl
        Warnings = $warnings.ToArray()
    }
}
