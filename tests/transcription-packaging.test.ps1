$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../installer/runtime/Transcription.Helpers.ps1')
$root=Join-Path ([IO.Path]::GetTempPath()) ('MMG-Packaging-Test-'+[guid]::NewGuid().ToString('N'))
function MustReject([scriptblock]$Action){
    $rejected=$false
    try{& $Action}catch{$rejected=$true}
    if(-not $rejected){throw 'Expected validation failure'}
}
try {
    New-Item -ItemType Directory -Path (Join-Path $root 'host') -Force|Out-Null
    $exe=Join-Path $root 'host/segretario-transcribe-host.exe'
    [IO.File]::WriteAllText($exe,'synthetic-not-executable')
    $file=@{path='host/segretario-transcribe-host.exe';size=(Get-Item $exe).Length;sha256=(Get-FileHash $exe).Hash.ToLowerInvariant()}
    $inventory=@{version='0.16.119';files=@($file)}
    Assert-TranscriptionFiles $root $inventory
    $file.sha256='0'*64
    MustReject {Assert-TranscriptionFiles $root $inventory}
    $file.sha256=(Get-FileHash $exe).Hash.ToLowerInvariant()
    $file.path='host/../external.exe'
    MustReject {Assert-TranscriptionFiles $root $inventory}
    $file.path='host/segretario-transcribe-host.exe'
    [IO.File]::WriteAllText((Join-Path $root 'host/extra.dll'),'synthetic')
    MustReject {Assert-TranscriptionFiles $root $inventory}
    # Parse all scripts without executing registry or network operations.
    foreach($name in 'Install-Transcription.ps1','Remove-Transcription.ps1','Transcription.Helpers.ps1'){
        $tokens=$null;$errors=$null
        [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot ('../installer/runtime/'+$name)),[ref]$tokens,[ref]$errors)|Out-Null
        if($errors.Count){throw ($errors|Out-String)}
    }
    Write-Host 'Synthetic package inventory, hash, extra files and parse checks passed.'
}finally{Remove-Item -LiteralPath $root -Recurse -Force}
