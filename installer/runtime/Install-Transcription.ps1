param([switch]$DownloadModels)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'Transcription.Helpers.ps1')
if((Read-Host 'Hai verificato SHA256 del pacchetto ufficiale e chiuso Chrome? Scrivi SI per installare') -cne 'SI'){return}
if($DownloadModels -or (Read-Host 'Scaricare i due modelli locali (circa 444 MB) da Hugging Face? Scrivi SI') -ceq 'SI'){
    Install-TranscriptionModule -PackageRoot $PSScriptRoot -DownloadModels
}else{Install-TranscriptionModule -PackageRoot $PSScriptRoot}
