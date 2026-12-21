param([Parameter(Mandatory)][string]$UpdateZip,[Parameter(Mandatory)][string]$PreviousManifest,[string]$ExpectedVersion='0.16.84')
$ErrorActionPreference='Stop'
if($env:OS -ne 'Windows_NT'){throw 'Windows required.'}
$UpdateZip=(Resolve-Path -LiteralPath $UpdateZip).ProviderPath
$PreviousManifest=(Resolve-Path -LiteralPath $PreviousManifest).ProviderPath
$old=Get-Content -LiteralPath $PreviousManifest -Raw|ConvertFrom-Json
if($old.version -cne '0.16.83' -or -not $old.key){throw 'Provide the original .83 manifest.'}
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('segretario-updater-test-'+[guid]::NewGuid().ToString('N'))
$scriptRoot=Join-Path $fixture 'script'
$extension=Join-Path $fixture 'extension'
$shadow=Join-Path $extension 'Chrome-Extension'
$state=Join-Path $fixture 'appdata\SegretarioMMG'
$runtime=(Resolve-Path (Join-Path $PSScriptRoot '../installer/runtime')).ProviderPath
try {
    New-Item -ItemType Directory -Path $scriptRoot,$extension,$shadow,$state -Force|Out-Null
    foreach($path in @($extension,$shadow)){
        Copy-Item -LiteralPath $PreviousManifest -Destination (Join-Path $path 'manifest.json')
    }
    @{root=$extension;chromeShadow='Chrome-Extension';version=$old.version;files=@('manifest.json','Chrome-Extension/manifest.json')}|
        ConvertTo-Json|Set-Content -LiteralPath (Join-Path $state 'installation.json') -Encoding UTF8
    foreach($name in @('Download.Helpers.ps1','Update.Console.Helpers.ps1','Uninstall.Helpers.ps1','settings.json')){
        Copy-Item -LiteralPath (Join-Path $runtime $name) -Destination (Join-Path $scriptRoot $name)
    }
    $patches=@(
        @('$Root=''C:\AI\segretario-mmg-extension''','$Root=$env:MMG_FIXTURE_ROOT',1),
        @('New-Object Threading.Mutex($false,''Local\SegretarioMMGUpdate'')','New-Object Threading.Mutex($false,$env:MMG_FIXTURE_MUTEX)',1),
        @('Invoke-RestMethod (','Get-FixtureRelease (',1),
        @('Receive-FileWithProgress -Uri','Receive-FixtureZip -Uri',1),
        @('Get-Process chrome -ErrorAction SilentlyContinue','Test-FixtureChrome',3)
    )
    $source=Get-Content -LiteralPath (Join-Path $runtime 'Update.ps1') -Raw
    foreach($pair in $patches){
        if([regex]::Matches($source,[regex]::Escape($pair[0])).Count -ne $pair[2]){
            throw ('Updater boundary changed: '+$pair[0])
        }
        $source=$source.Replace($pair[0],$pair[1])
    }
    if($source -match 'Invoke-WebRequest|Invoke-RestMethod|Receive-FileWithProgress|Start-Process|Get-Process'){
        throw 'Unexpected network or process entry in the isolated updater.'
    }
    Set-Content -LiteralPath (Join-Path $scriptRoot 'Update.Isolated.ps1') -Value $source -Encoding UTF8
    @'
param($Root,$StateParent,$Zip,$Version,$Mutex)
$ErrorActionPreference='Stop'
$env:LOCALAPPDATA=$StateParent
$env:MMG_FIXTURE_ROOT=$Root
$env:MMG_FIXTURE_MUTEX=$Mutex
$env:MMG_FIXTURE_SOURCE_ZIP=$Zip
function Get-FixtureRelease($Uri,$Headers,$TimeoutSec){
    if($Uri -cne 'https://api.github.com/repos/1702micky/segretariommg/releases/latest'){throw 'Unexpected API endpoint.'}
    $digest=(Get-FileHash -LiteralPath $env:MMG_FIXTURE_SOURCE_ZIP -Algorithm SHA256).Hash.ToLowerInvariant()
    @{
        tag_name=('v'+$Version);prerelease=$false;draft=$false
        assets=@(@{
            name='segretario-mmg-update.zip';digest=('sha256:'+$digest)
            browser_download_url=('https://github.com/1702micky/segretariommg/releases/download/v'+$Version+'/segretario-mmg-update.zip')
        })
    }
}
function Receive-FixtureZip($Uri,$OutFile,$Activity,$TimeoutSeconds,[switch]$ConsoleProgress){
    if($Uri.AbsoluteUri -cne ('https://github.com/1702micky/segretariommg/releases/download/v'+$Version+'/segretario-mmg-update.zip')){throw 'Unexpected download endpoint.'}
    Copy-Item -LiteralPath $env:MMG_FIXTURE_SOURCE_ZIP -Destination $OutFile
}
function Test-FixtureChrome{return $false}
& (Join-Path $PSScriptRoot 'Update.Isolated.ps1')
exit $LASTEXITCODE
'@|Set-Content -LiteralPath (Join-Path $scriptRoot 'Fixture.ps1') -Encoding UTF8
    $windowsPS=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    & $windowsPS -NoLogo -NoProfile -NonInteractive -File (Join-Path $scriptRoot 'Fixture.ps1') $extension (Split-Path $state) $UpdateZip $ExpectedVersion ('Local\SegretarioMMGFixture-'+[guid]::NewGuid())
    if($LASTEXITCODE -ne 0){throw "Updater fixture exited $LASTEXITCODE."}
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=[IO.Compression.ZipFile]::OpenRead($UpdateZip)
    try{
        $reader=[IO.StreamReader]::new($archive.GetEntry('inventory.json').Open())
        try{$inventory=$reader.ReadToEnd()|ConvertFrom-Json}finally{$reader.Dispose()}
    }finally{$archive.Dispose()}
    if($inventory.version -cne $ExpectedVersion){throw 'Inventory version mismatch.'}
    $oldHash=(Get-FileHash -LiteralPath $PreviousManifest).Hash
    $backup=@(Get-ChildItem -LiteralPath (Join-Path $state backups) -Directory)
    if($backup.Count -ne 1){throw 'Expected exactly one backup directory.'}
    foreach($subdir in @('','Chrome-Extension')){
        $root=if($subdir){$shadow}else{$extension}
        $bak=if($subdir){Join-Path $backup[0].FullName $subdir}else{$backup[0].FullName}
        if((Get-FileHash -LiteralPath (Join-Path $bak 'manifest.json')).Hash -cne $oldHash){throw 'Backup manifest is not the previous manifest.'}
        $actual=Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw|ConvertFrom-Json
        if($actual.version -cne $ExpectedVersion -or $actual.key -cne $old.key){throw 'Installed identity/version mismatch.'}
        foreach($file in $inventory.files){
            if((Get-FileHash -LiteralPath (Join-Path $root $file.path)).Hash -ine $file.sha256){throw ('Installed file mismatch: '+$file.path)}
        }
        foreach($entry in $actual.content_scripts){foreach($script in $entry.js){
            if(-not (Test-Path -LiteralPath (Join-Path $root $script) -PathType Leaf)){throw ('Missing manifest script: '+$script)}
        }}
    }
    $record=Get-Content -LiteralPath (Join-Path $state 'installation.json') -Raw|ConvertFrom-Json
    if($record.version -cne $ExpectedVersion -or $record.root -cne $extension -or $record.chromeShadow -cne 'Chrome-Extension'){
        throw 'Installation state mismatch.'
    }
    Write-Host ('Isolated update .83 -> '+$ExpectedVersion+': package, root, Chrome shadow, inventory and previous manifests verified.')
}finally{
    if(Test-Path -LiteralPath $fixture){Remove-Item -LiteralPath $fixture -Force -Recurse}
}

