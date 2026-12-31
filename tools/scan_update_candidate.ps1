$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$reportFile=Join-Path $root 'candidate-scan-report.json'
$scanStarted=[DateTimeOffset]::Parse($env:MMG_CANDIDATE_START).LocalDateTime
$temp=Join-Path ([System.IO.Path]::GetTempPath()) ('MMG-Candidate-'+[guid]::NewGuid().ToString('N'))
$state=[ordered]@{
  status='not_verified'
  initialBuildTimeUtc=$scanStarted.ToUniversalTime().ToString('o')
  sourceCommit=$env:GITHUB_SHA
  defender=$null
  files=@()
  installerPackageSha256=$null
  targetScans=@()
  detections=@()
  error=$null
}
try {
    if (-not (Get-Command Get-MpComputerStatus -ErrorAction SilentlyContinue) -or
        -not (Get-Command Get-MpThreatDetection -ErrorAction SilentlyContinue)) {
        throw 'Microsoft Defender diagnostics unavailable on this runner.'
    }
    $defender=Get-MpComputerStatus
    $state.defender=$defender | Select-Object AMRunningMode,AMServiceEnabled,AntivirusEnabled,RealTimeProtectionEnabled,
      AMProductVersion,AMEngineVersion,AntivirusSignatureVersion,AntivirusSignatureLastUpdated,AntivirusSignatureAge
    if (-not $defender.AMServiceEnabled -or -not $defender.AntivirusEnabled -or
        $defender.AMRunningMode -ne 'Normal' -or
        -not $defender.AntivirusSignatureVersion -or
        $null -eq $defender.AntivirusSignatureAge -or $defender.AntivirusSignatureAge -gt 2) {
        throw 'Microsoft Defender is not in active normal mode with a known, current signature version.'
    }
    $platform=Join-Path $env:ProgramData 'Microsoft\Windows Defender\Platform'
    $mpExe=Get-ChildItem -LiteralPath $platform -Directory -ErrorAction SilentlyContinue |
      Sort-Object Name -Descending |
      ForEach-Object {Join-Path $_.FullName 'MpCmdRun.exe'} |
      Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
      Select-Object -First 1
    if (-not $mpExe) { $mpExe=Join-Path $env:ProgramFiles 'Windows Defender\MpCmdRun.exe' }
    if (-not (Test-Path -LiteralPath $mpExe -PathType Leaf)) { throw 'MpCmdRun.exe is not available.' }
    $out=Join-Path $root 'outputs'
    $assets=@(Get-ChildItem -LiteralPath $out -File -ErrorAction SilentlyContinue |
      Where-Object { $_.Extension -in '.exe','.zip' })
    $version=(Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw | ConvertFrom-Json).version
    $expected=@("SegretarioMMG-Setup-$version.exe",'segretario-mmg-update.zip',"SegretarioMMG-Aggiorna-$version.zip","SegretarioMMG-Trascrizione-$version.zip")
    if ($assets.Count -ne $expected.Count -or @(Compare-Object -ReferenceObject $expected -DifferenceObject @($assets.Name) -CaseSensitive).Count -ne 0) {
      throw 'Expected Setup, update ZIP and manual update ZIP and optional transcription ZIP; unexpected or missing assets.'
    }
    $package=Join-Path $root 'work\installer-package.zip'
    if (-not (Test-Path -LiteralPath $package -PathType Leaf)) { throw 'Installer package missing.' }
    $state.installerPackageSha256=(Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash
    $state.files=@($assets | ForEach-Object {
      [ordered]@{ name=$_.Name; bytes=$_.Length; sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash;
        authenticode=if ($_.Extension -eq '.exe') { (Get-AuthenticodeSignature -LiteralPath $_.FullName).Status.ToString() } else { $null } }
    })
    New-Item -ItemType Directory -Path $temp | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    foreach($asset in ($assets | Where-Object Extension -eq '.zip')) {
        $dest=Join-Path $temp $asset.BaseName
        [System.IO.Compression.ZipFile]::ExtractToDirectory($asset.FullName,$dest)
    }
    [System.IO.Compression.ZipFile]::ExtractToDirectory($package,(Join-Path $temp 'embedded-installer-package'))
    $scanTargets=@($assets | ForEach-Object { @{name=$_.Name;path=$_.FullName} })
    $scanTargets+=@{name='Installer package';path=$package}
    $scanTargets+=@{name='Extracted distribution packages';path=$temp}
    foreach($target in $scanTargets) {
        # No remediation override: Defender keeps its existing policies.
        & $mpExe -Scan -ScanType 3 -File $target.path
        $code=$LASTEXITCODE
        $state.targetScans+=@{name=$target.name;exitCode=$code}
        if ($code -ne 0) { throw ('Microsoft Defender scan returned '+$code+' for '+$target.name) }
    }
    foreach($file in $state.files) {
        $path=Join-Path $out $file.name
        if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or
            (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $file.sha256) {
          throw ('Candidate archive changed or disappeared during scanning: '+$file.name)
        }
    }
    if ((Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -cne $state.installerPackageSha256) {
      throw 'Installer package changed during scanning.'
    }
    $state.status='scan_returned_without_error'
} catch {
    $state.error=$_.Exception.Message
} finally {
    # Microsoft documents exit 0 as either no malware or successfully remediated.
    # Check all detections since before compilation, including real-time findings.
    try {
      if ($state.defender) {
        $state.detections=@(Get-MpThreatDetection | Where-Object {
          $_.InitialDetectionTime -ge $scanStarted -or $_.LastThreatStatusChangeTime -ge $scanStarted
        } | Select-Object ThreatId,InitialDetectionTime,LastThreatStatusChangeTime,ActionSuccess,Resources)
      }
    } catch { $state.status='not_verified'; $state.error='Unable to enumerate Microsoft Defender detections.' }
    if ($state.detections.Count -gt 0) { $state.status='detection'; $state.error='A Defender detection was recorded during the candidate build or scan.' }
    elseif ($state.status -eq 'scan_returned_without_error') { $state.status='no_detection_observed' }
    $state | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath $reportFile -Encoding UTF8
    Get-Content -LiteralPath $reportFile
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue }
}
if ($state.status -ne 'no_detection_observed') { throw ('Candidate not approved by the isolated scan: '+$state.status) }
