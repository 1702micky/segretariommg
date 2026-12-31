# Native messaging registration for this user only. Never starts the host.
$script:TranscriptionHost='it.segretariommg.transcribe'
$script:TranscriptionOrigin='chrome-extension://nmhikenlhbfgbohbfbjamjmhcfmeclfa/'
function Assert-TranscriptionPath([string]$Path) {
    $current=[IO.Path]::GetFullPath($Path)
    while($current) {
        if(Test-Path -LiteralPath $current) {
            if((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Percorso con collegamento o junction non consentito.'}
        }
        $parent=[IO.Path]::GetDirectoryName($current)
        if($parent -eq $current){break}
        $current=$parent
    }
}
function Assert-TranscriptionFiles([string]$Root,$Inventory) {
    $prefix=[IO.Path]::GetFullPath($Root).TrimEnd('\')+'\'
    $expected=@{}
    foreach($file in $Inventory.files) {
        if($file.path -notmatch '^host/[a-zA-Z0-9_ .()+@,-]+(/[a-zA-Z0-9_ .()+@,-]+)*$' -or
           $file.path -match '(^|/)\.{1,2}(/|$)' -or $file.path -match '(?i)\.(gguf|wav|log)$' -or
           $file.sha256 -notmatch '^[a-f0-9]{64}$' -or $file.size -lt 0 -or $expected.ContainsKey($file.path)) {throw 'Inventario trascrizione non valido.'}
        $path=[IO.Path]::GetFullPath((Join-Path $Root $file.path))
        if(-not $path.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)){throw 'Percorso fuori dal pacchetto.'}
        Assert-TranscriptionPath $path
        if(-not (Test-Path -LiteralPath $path -PathType Leaf) -or
           (Get-Item -LiteralPath $path).Length -ne $file.size -or
           (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ine $file.sha256){throw ('File non verificato: '+$file.path)}
        $expected[$file.path]=$true
    }
    if(-not $expected.ContainsKey('host/segretario-transcribe-host.exe')){throw 'Host mancante.'}
    foreach($actual in Get-ChildItem (Join-Path $Root 'host') -File -Recurse -Force) {
        $name=$actual.FullName.Substring($prefix.Length).Replace('\','/')
        if(-not $expected.ContainsKey($name)){throw 'File extra nel modulo trascrizione.'}
    }
}
function Install-TranscriptionModels([string]$PackageRoot,[string]$State) {
    [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
    $manifest=Get-Content -LiteralPath (Join-Path $PackageRoot 'model_manifest.json') -Raw | ConvertFrom-Json
    $models=Join-Path $State 'models'
    Assert-TranscriptionPath $models
    New-Item -ItemType Directory -Force $models | Out-Null
    if(@($manifest.files).Count -ne 2){throw 'Manifest modelli imprevisto.'}
    foreach($file in $manifest.files) {
        if($file.role -notin 'asr','diarization' -or $file.filename -notmatch '^[A-Za-z0-9_.-]+\.gguf$' -or
           $file.repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' -or
           $file.revision -notmatch '^[a-f0-9]{40}$' -or $file.sha256 -notmatch '^[a-f0-9]{64}$' -or
           $file.size -lt 1 -or $file.size -gt 1GB){throw 'Manifest modello non valido.'}
        $dest=Join-Path $models $file.filename
        Assert-TranscriptionPath $dest
        if(Test-Path -LiteralPath $dest) {
            if((Get-Item -LiteralPath $dest).Length -ne $file.size -or (Get-FileHash -LiteralPath $dest).Hash -ine $file.sha256){
                throw ('Modello locale non verificato; spostalo manualmente e riprova: '+$dest)
            }
            continue
        }
        $part=$dest+'.'+[guid]::NewGuid().ToString('N')+'.part'
        try {
            $uri=[uri]('https://huggingface.co/'+$file.repo+'/resolve/'+$file.revision+'/'+$file.filename)
            $request=[Net.HttpWebRequest]::Create($uri)
            $request.Timeout=30000;$request.ReadWriteTimeout=30000
            $response=$null;$inputStream=$null;$outputStream=$null
            try {
                $response=$request.GetResponse()
                if($response.ResponseUri.Scheme -ne 'https' -or ($response.ContentLength -ge 0 -and $response.ContentLength -ne $file.size)){throw 'Dimensione o URL modello inattesa.'}
                $inputStream=$response.GetResponseStream();$outputStream=[IO.File]::Open($part,[IO.FileMode]::CreateNew)
                $timer=[Diagnostics.Stopwatch]::StartNew();$lastUpdate=-1000
                [long]$received=0;$buffer=New-Object byte[] 131072
                while(($count=$inputStream.Read($buffer,0,$buffer.Length)) -gt 0) {
                    $received += $count
                    if($timer.Elapsed.TotalSeconds -gt 7200){throw 'Tempo massimo download superato.'}
                    if($received -gt $file.size){throw 'Download oltre dimensione attesa.'}
                    $outputStream.Write($buffer,0,$count)
                    if($timer.ElapsedMilliseconds-$lastUpdate -ge 500) {
                        Write-Progress -Activity 'Scarica modello di trascrizione' -Status $file.filename -PercentComplete ([int](100*$received/$file.size))
                        if(Get-Command Publish-SetupProgress -ErrorAction SilentlyContinue){Publish-SetupProgress 'Trascrizione opzionale' ('Modello: '+$file.filename) ([int](100*$received/$file.size))}
                        $lastUpdate=$timer.ElapsedMilliseconds
                    }
                }
            } finally {
                if($outputStream){$outputStream.Dispose()}
                if($inputStream){$inputStream.Dispose()}
                if($response){$response.Dispose()}
                $request.Abort()
                Write-Progress -Activity 'Scarica modello di trascrizione' -Completed
            }
            if($received -ne $file.size -or (Get-FileHash -LiteralPath $part).Hash -ine $file.sha256){throw 'Checksum del modello non valido.'}
            [IO.File]::Move($part,$dest)
        } finally { if(Test-Path -LiteralPath $part){Remove-Item -LiteralPath $part -Force} }
    }
}
function Open-TranscriptionRegistry {
    [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser,[Microsoft.Win32.RegistryView]::Registry64)
}
function Install-TranscriptionModule([string]$PackageRoot,[switch]$DownloadModels) {
    if(-not [Environment]::Is64BitOperatingSystem){throw 'Occorre Windows x64.'}
    $state=Join-Path $env:LOCALAPPDATA 'SegretarioMMG'
    $base=Join-Path $state 'transcription'
    $hostManifest=Join-Path $base 'host.json'
    $registryPath='Software\Google\Chrome\NativeMessagingHosts\'+$script:TranscriptionHost
    $mutex=New-Object Threading.Mutex($false,'Local\SegretarioMMGUpdate')
    $locked=$false;$registry=$null;$key=$null;$stage=$null
    try {
        $locked=$mutex.WaitOne(0)
        if(-not $locked){throw 'Aggiornamento in corso. Riprova piu tardi.'}
        if(Get-Process chrome -ErrorAction SilentlyContinue){throw 'Chiudi completamente Chrome e riprova. Nessuna modifica.'}
        Assert-TranscriptionPath $base
        $inventory=Get-Content -LiteralPath (Join-Path $PackageRoot 'transcription-inventory.json') -Raw | ConvertFrom-Json
        if($inventory.version -notmatch '^\d+\.\d+\.\d+$'){throw 'Versione modulo non valida.'}
        Assert-TranscriptionFiles $PackageRoot $inventory
        $frozenManifest=Join-Path $PackageRoot 'host\_internal\model_manifest.json'
        if((Get-FileHash -LiteralPath $frozenManifest).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PackageRoot 'model_manifest.json')).Hash){throw 'Manifest modelli non allineati.'}
        $registry=Open-TranscriptionRegistry
        $previousKey=$registry.OpenSubKey($registryPath)
        $previousRegistration=$null
        if($previousKey) {
            try {
                $previousRegistration=$previousKey.GetValue('')
                if($previousRegistration -ne $hostManifest -or @($previousKey.GetValueNames() | Where-Object {$_ -ne ''}).Count -or $previousKey.SubKeyCount){throw 'Registrazione nativa non riconosciuta. Nessuna modifica.'}
            } finally {$previousKey.Dispose()}
        }
        Assert-TranscriptionPath $hostManifest
        $previousManifest=$null
        if(Test-Path -LiteralPath $hostManifest) {
            $previousManifest=[IO.File]::ReadAllBytes($hostManifest)
            $old=Get-Content -LiteralPath $hostManifest -Raw | ConvertFrom-Json
            if($old.name -ne $script:TranscriptionHost -or $old.type -ne 'stdio' -or @($old.allowed_origins).Count -ne 1 -or $old.allowed_origins[0] -ne $script:TranscriptionOrigin -or
               -not $old.path.StartsWith((Join-Path $base 'versions')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Manifest nativo non riconosciuto.'}
            if($old.path -match '\\versions\\(\d+\.\d+\.\d+)\\' -and [version]$Matches[1] -gt [version]$inventory.version){throw 'Non e consentito installare un modulo piu vecchio.'}
        }
        $versions=Join-Path $base 'versions'; Assert-TranscriptionPath $versions
        New-Item -ItemType Directory -Force $versions | Out-Null
        $dest=Join-Path $versions $inventory.version
        Assert-TranscriptionPath $dest
        if(Test-Path -LiteralPath $dest){Assert-TranscriptionFiles $dest $inventory}
        else {
            $stage=Join-Path $versions ('.stage-'+[guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory $stage|Out-Null
            Copy-Item -LiteralPath (Join-Path $PackageRoot 'host') -Destination $stage -Recurse
            Assert-TranscriptionFiles $stage $inventory
            [IO.Directory]::Move($stage,$dest);$stage=$null
        }
        if($DownloadModels){Install-TranscriptionModels $PackageRoot $state}
        if(Get-Process chrome -ErrorAction SilentlyContinue){throw 'Chrome e stato aperto. Chiudilo e riprova; il download resta disponibile.'}
        $newManifest=@{name=$script:TranscriptionHost;description='Segretario MMG - trascrizione locale';path=(Join-Path $dest 'host\segretario-transcribe-host.exe');type='stdio';allowed_origins=@($script:TranscriptionOrigin)}
        $tmpManifest=$hostManifest+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
        try {
            [IO.File]::WriteAllText($tmpManifest,($newManifest|ConvertTo-Json -Compress),(New-Object Text.UTF8Encoding($false)))
            if($previousManifest){[IO.File]::Replace($tmpManifest,$hostManifest,$null)}
            else{[IO.File]::Move($tmpManifest,$hostManifest)}
            $key=$registry.CreateSubKey($registryPath)
            $key.SetValue('',$hostManifest,[Microsoft.Win32.RegistryValueKind]::String)
        } catch {
            if($key){$key.Dispose();$key=$null}
            if($previousManifest){[IO.File]::WriteAllBytes($hostManifest,$previousManifest)}
            elseif(Test-Path -LiteralPath $hostManifest){Remove-Item -LiteralPath $hostManifest -Force}
            if($previousRegistration){$rollback=$registry.CreateSubKey($registryPath);try{$rollback.SetValue('',$previousRegistration)}finally{$rollback.Dispose()}}
            else{$registry.DeleteSubKey($registryPath,$false)}
            throw
        } finally {if(Test-Path -LiteralPath $tmpManifest){Remove-Item -LiteralPath $tmpManifest -Force}}
        Write-Host ('Modulo trascrizione registrato: '+$inventory.version+'. Nessun microfono avviato.')
    } finally {
        if($key){$key.Dispose()}
        if($registry){$registry.Dispose()}
        if($stage -and (Test-Path -LiteralPath $stage)){Remove-Item -LiteralPath $stage -Recurse -Force}
        if($locked){$mutex.ReleaseMutex()};$mutex.Dispose()
    }
}
function Remove-TranscriptionRegistration {
    $base=Join-Path $env:LOCALAPPDATA 'SegretarioMMG\transcription'
    $hostManifest=Join-Path $base 'host.json'
    $registryPath='Software\Google\Chrome\NativeMessagingHosts\'+$script:TranscriptionHost
    Assert-TranscriptionPath $hostManifest
    $registry=Open-TranscriptionRegistry
    try {
        $key=$registry.OpenSubKey($registryPath)
        if(-not $key){return}
        try{
            if($key.GetValue('') -ne $hostManifest -or @($key.GetValueNames() | Where-Object {$_ -ne ''}).Count -or $key.SubKeyCount){throw 'Registrazione non riconosciuta: nessuna rimozione.'}
        }finally{$key.Dispose()}
        $registry.DeleteSubKey($registryPath,$false)
        Write-Host 'Modulo deregistrato. Versioni e modelli locali conservati.'
    }finally{$registry.Dispose()}
}
