$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'Transcription.Helpers.ps1')
if(Get-Process chrome -ErrorAction SilentlyContinue){throw 'Chiudi completamente Chrome e riprova.'}
if((Read-Host 'Deregistrare il modulo? I modelli resteranno disponibili. Scrivi SI') -cne 'SI'){return}
$mutex=New-Object Threading.Mutex($false,'Local\SegretarioMMGUpdate')
$locked=$false
try {
    $locked=$mutex.WaitOne(0)
    if(-not $locked){throw 'Aggiornamento in corso.'}
    if(Get-Process chrome -ErrorAction SilentlyContinue){throw 'Chrome e stato aperto.'}
    Remove-TranscriptionRegistration
}finally{if($locked){$mutex.ReleaseMutex()};$mutex.Dispose()}
