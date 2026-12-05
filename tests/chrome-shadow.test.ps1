$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../installer/runtime/Uninstall.Helpers.ps1')

$root=Join-Path ([IO.Path]::GetTempPath()) ('segretario-shadow-test-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $root | Out-Null
try {
    $files=@('manifest.json','Chrome-Extension/manifest.json','Chrome-Extension/vendor/segretario-mmg/lab-matching.js','installer/runtime/Repair.ChromeRegistration.ps1')
    foreach($relative in $files) {
        $path=Join-Path $root $relative
        New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
        Set-Content -LiteralPath $path -Value 'synthetic' -Encoding UTF8
    }
    $accepted=@(Get-OwnedFilePaths -Root $root -RelativePaths $files)
    if ($accepted.Count -ne $files.Count) { throw 'L inventario Chrome verificato non e completo.' }
    foreach($bad in @('Chrome-Extension/installation-defaults.json','Chrome-Extension/../manifest.json','Chrome-Extension/installer/runtime/Update.ps1')) {
        $rejected=$false
        try { Get-OwnedFilePaths -Root $root -RelativePaths @($bad) | Out-Null }
        catch { $rejected=$true }
        if (-not $rejected) { throw ('Percorso non autorizzato accettato: '+$bad) }
    }
    foreach($script in @('Update.ps1','Repair.ChromeRegistration.ps1','Uninstall.Helpers.ps1')) {
        $path=Join-Path $PSScriptRoot ('../installer/runtime/'+$script)
        $tokens=$null; $errors=$null
        [Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors) | Out-Null
        if (@($errors).Count) { throw ('Script PowerShell non valido: '+$script) }
    }
    Write-Host 'Copia Chrome: percorsi consentiti, rifiuti e sintassi verificati.'
} finally {
    $resolved=[IO.Path]::GetFullPath($root)
    $temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    if (-not $resolved.StartsWith($temp+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Percorso temporaneo inatteso.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
