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
    # Simulate the shared cache left by a previous module installation.
    # No real model, patient, system registry, Chrome, or network is accessed.
    $package=Join-Path $root 'package'
    $state=Join-Path $root 'state'
    $models=Join-Path $state 'models'
    New-Item -ItemType Directory -Path $package,$models -Force|Out-Null
    $manifest=@{schema=1;files=@()}
    foreach($role in 'asr','diarization'){
        $filename='synthetic-'+$role+'.gguf'
        $model=Join-Path $models $filename
        [IO.File]::WriteAllText($model,'fake-model')
        $manifest.files+=@{role=$role;filename=$filename;repo='example/mock';revision=('a'*40);sha256=(Get-FileHash $model).Hash.ToLowerInvariant();size=(Get-Item $model).Length;license='test'}
    }
    $manifest|ConvertTo-Json -Depth 4|Set-Content -LiteralPath (Join-Path $package 'model_manifest.json')
    $previousProxy=[Net.WebRequest]::DefaultWebProxy
    $previousProtocol=[Net.ServicePointManager]::SecurityProtocol
    try {
        # An accidental download must fail at this process-local loopback proxy.
        [Net.WebRequest]::DefaultWebProxy=New-Object Net.WebProxy('http://127.0.0.1:1')
        $before=@(Get-ChildItem -LiteralPath $models -File|Sort-Object Name|ForEach-Object LastWriteTimeUtc)
        Install-TranscriptionModels $package $state
        $after=@(Get-ChildItem -LiteralPath $models -File|Sort-Object Name|ForEach-Object LastWriteTimeUtc)
        if(Compare-Object $before $after){throw 'Cache was rewritten unexpectedly'}
        $changed=Join-Path $models 'synthetic-asr.gguf'
        [IO.File]::WriteAllText($changed,'evil-model') # same length, different SHA256
        $expectedHash=(Get-FileHash $changed).Hash
        $rejected=$false
        try {Install-TranscriptionModels $package $state}
        catch {
            if($_.Exception.Message -notlike 'Modello locale non verificato*'){throw}
            $rejected=$true
        }
        if(-not $rejected -or (Get-FileHash $changed).Hash -ne $expectedHash){throw 'Tampered cache must be rejected, not replaced'}
        if(@(Get-ChildItem -LiteralPath $models -File -Force).Count -ne 2){throw 'Unexpected partial/cache file'}
    } finally {
        [Net.WebRequest]::DefaultWebProxy=$previousProxy
        [Net.ServicePointManager]::SecurityProtocol=$previousProtocol
    }
    # Both provisioning paths must be opt-in; regular updater remains download-only.
    $setup=Get-Content -LiteralPath (Join-Path $PSScriptRoot '../installer/Setup.ps1') -Raw
    $bootstrap=Get-Content -LiteralPath (Join-Path $PSScriptRoot '../installer/runtime/Install-Transcription.ps1') -Raw
    if(-not $setup.Contains('$transcription.Checked=$false') -or
       -not $setup.Contains('if($transcription.Checked)') -or
       -not $setup.Contains("Join-Path " + '$PackageRoot' + " 'transcription'") -or
       -not $bootstrap.Contains("Read-Host 'Hai verificato SHA256") -or
       -not $bootstrap.Contains('Install-TranscriptionModule -PackageRoot $PSScriptRoot')){
        throw 'Missing explicit clean/existing installation path'
    }
    # Parse all scripts without executing registry or network operations.
    foreach($name in 'Install-Transcription.ps1','Remove-Transcription.ps1','Transcription.Helpers.ps1'){
        $tokens=$null;$errors=$null
        [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot ('../installer/runtime/'+$name)),[ref]$tokens,[ref]$errors)|Out-Null
        if($errors.Count){throw ($errors|Out-String)}
    }
    Write-Host 'Synthetic package inventory, hash, cache reuse, tampered cache, opt-in and parse checks passed.'
}finally{Remove-Item -LiteralPath $root -Recurse -Force}
