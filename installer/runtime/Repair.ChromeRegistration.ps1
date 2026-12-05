param([switch]$Apply)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'Uninstall.Helpers.ps1')

$Root='C:\AI\segretario-mmg-extension'
$State=Join-Path $env:LOCALAPPDATA 'SegretarioMMG'
$shadowName='Chrome-Extension'
$shadowRoot=Join-Path $Root $shadowName
$recordFile=Join-Path $State 'installation.json'
$profile=Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default\Secure Preferences'
$expectedId='nmhikenlhbfgbohbfbjamjmhcfmeclfa'
$repairVersion=[version]'0.16.68'

if (Get-Process chrome -ErrorAction SilentlyContinue) { throw 'Chiudi completamente Chrome prima della riparazione. Nessuna modifica eseguita.' }
if (-not (Test-Path -LiteralPath $recordFile -PathType Leaf)) { throw 'Installazione non registrata: nessuna modifica eseguita.' }
$record=Get-Content -LiteralPath $recordFile -Raw | ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($record.root -cne $Root -or $record.userSid -cne $sid) { throw 'Installazione non riconosciuta per questo utente.' }
if ($record.chromeShadow -and $record.chromeShadow -cne $shadowName) { throw 'Copia Chrome non riconosciuta.' }
if (-not (Test-Path -LiteralPath $profile -PathType Leaf)) { throw 'Profilo Chrome Default non trovato.' }

$manifest=Get-Content -LiteralPath (Join-Path $Root 'manifest.json') -Raw | ConvertFrom-Json
if ([version]$manifest.version -lt $repairVersion) { throw 'Aggiorna prima la release con l updater ufficiale.' }
$keyBytes=[Convert]::FromBase64String($manifest.key)
$hash=[Security.Cryptography.SHA256]::Create().ComputeHash($keyBytes)
$calculatedId=-join ($hash[0..15] | ForEach-Object { ('{0:x2}' -f $_).ToCharArray() | ForEach-Object { [char]([int][char]'a'+[Convert]::ToInt32([string]$_,16)) } })
if ($calculatedId -cne $expectedId) { throw 'Identita dell estensione inattesa: nessuna modifica eseguita.' }

$prefs=Get-Content -LiteralPath $profile -Raw | ConvertFrom-Json
$legacy=@($prefs.extensions.settings.PSObject.Properties | Where-Object {
    $_.Name -cne $expectedId -and $_.Value.location -eq 4 -and
    $_.Value.path -ieq $Root
})
if (-not $legacy.Count) { Write-Host 'Nessuna registrazione Chrome obsoleta per questa cartella. Nessuna modifica.'; return }

$extensionFixed=@('manifest.json','segretario.js','background.js','lab_catalog.json','paddle_sandbox.html','paddle_sandbox.js','README.txt','VERIFICA_PADDLEOCR_BROWSER.ps1')
$releasePaths=@($record.files | Where-Object {
    $_ -in $extensionFixed -or $_ -match '^(vendor|PaddleOCR_Browser)/[A-Za-z0-9_./-]+$'
} | Sort-Object -Unique)
if ('manifest.json' -notin $releasePaths -or 'segretario.js' -notin $releasePaths -or 'background.js' -notin $releasePaths) {
    throw 'Inventario installato incompleto.'
}
Get-OwnedFilePaths -Root $Root -RelativePaths $releasePaths | Out-Null
Assert-NoReparsePoint $shadowRoot
if (Test-Path -LiteralPath (Join-Path $shadowRoot 'manifest.json')) {
    $existing=Get-Content -LiteralPath (Join-Path $shadowRoot 'manifest.json') -Raw | ConvertFrom-Json
    if ($existing.key -cne $manifest.key) { throw 'La cartella Chrome contiene un altra estensione.' }
}

Write-Host ('Registrazione obsoleta: '+($legacy.Name -join ', '))
Write-Host ('Cartella Chrome proposta: '+$shadowRoot)
Write-Host ('File della release da copiare: '+$releasePaths.Count)
Write-Host 'L updater locale sara aggiornato per mantenere la copia Chrome nelle release successive.'
if (-not $Apply) { Write-Host 'Solo verifica. Usa -Apply per preparare la cartella Chrome.'; return }

$mutex=New-Object Threading.Mutex($false,'Local\SegretarioMMGUpdate')
if (-not $mutex.WaitOne(0)) { $mutex.Dispose(); throw 'Un aggiornamento e gia in corso.' }
try {
    if (Get-Process chrome -ErrorAction SilentlyContinue) { throw 'Chrome riaperto: nessuna modifica eseguita.' }
    $backup=Join-Path $State ('backups/chrome-registration-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))
    $changed=@()
    try {
        foreach($runtimeFile in @('Update.ps1','Uninstall.Helpers.ps1','Repair.ChromeRegistration.ps1')) {
            $source=Join-Path $PSScriptRoot $runtimeFile
            $dest=Join-Path $Root ('installer/runtime/'+$runtimeFile)
            Assert-NoReparsePoint $dest
            if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw ('Script di riparazione incompleto: '+$runtimeFile) }
            if ([IO.Path]::GetFullPath($source) -ieq [IO.Path]::GetFullPath($dest)) { continue }
            $old=Join-Path $backup ('runtime/'+$runtimeFile)
            $existed=Test-Path -LiteralPath $dest
            if ($existed) { New-Item -ItemType Directory -Force (Split-Path $old) | Out-Null; Copy-Item -LiteralPath $dest -Destination $old }
            $changed+=@{dest=$dest;old=$old;existed=$existed}
            New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
            Copy-Item -LiteralPath $source -Destination $dest -Force
            if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -cne (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash) {
                throw ('Script non verificato: '+$runtimeFile)
            }
        }
        foreach($relative in $releasePaths) {
            if (Get-Process chrome -ErrorAction SilentlyContinue) { throw 'Chrome riaperto: copia interrotta.' }
            $source=Join-Path $Root $relative
            if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw ('File installato assente: '+$relative) }
            $dest=Join-Path $shadowRoot $relative
            Assert-NoReparsePoint $dest
            $old=Join-Path $backup $relative
            $existed=Test-Path -LiteralPath $dest
            if ($existed) { New-Item -ItemType Directory -Force (Split-Path $old) | Out-Null; Copy-Item -LiteralPath $dest -Destination $old }
            $changed+=@{dest=$dest;old=$old;existed=$existed}
            New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
            Copy-Item -LiteralPath $source -Destination $dest -Force
            if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -cne (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash) {
                throw ('Copia non verificata: '+$relative)
            }
        }
        $runtimePaths=@('Update.ps1','Uninstall.Helpers.ps1','Repair.ChromeRegistration.ps1')|ForEach-Object { 'installer/runtime/'+$_ }
        $record.files=@(@($record.files)+@($releasePaths|ForEach-Object { $shadowName+'/'+$_ })+$runtimePaths|Sort-Object -Unique)
        if ($record.PSObject.Properties.Name -contains 'chromeShadow') { $record.chromeShadow=$shadowName }
        else { $record | Add-Member -NotePropertyName chromeShadow -NotePropertyValue $shadowName }
        $record | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 ($recordFile+'.tmp')
        Move-Item -LiteralPath ($recordFile+'.tmp') -Destination $recordFile -Force
    } catch {
        foreach($item in $changed) {
            if($item.existed){Copy-Item -LiteralPath $item.old -Destination $item.dest -Force}
            else{Remove-Item -LiteralPath $item.dest -ErrorAction SilentlyContinue}
        }
        throw
    }
    Write-Host ('Cartella pronta. In Chrome carica come estensione non pacchettizzata: '+$shadowRoot)
    Write-Host 'La vecchia registrazione nel profilo Chrome non e stata modificata.'
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
