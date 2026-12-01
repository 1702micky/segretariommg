$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../installer/runtime/Update.Protocol.Helpers.ps1')
$path=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../installer/runtime/Update.ps1'))
$expected=Get-SegretarioUpdateProtocolCommand $path
if($expected -notmatch 'powershell\.exe" -NoProfile' -or
   $expected -notmatch [regex]::Escape('-File "'+$path+'" -Interactive -FromBrowser') -or
   $expected -match '%[1*]'){throw 'Comando dal browser non vincolato al programma installato.'}
$script:SegretarioUpdateProtocol='Software\SegretarioMMG-ProtocolTest-'+[guid]::NewGuid().ToString()
$registry=[Microsoft.Win32.Registry]::CurrentUser
try {
    Register-SegretarioUpdateProtocol $path
    Register-SegretarioUpdateProtocol $path
    $read=$registry.OpenSubKey($script:SegretarioUpdateProtocol+'\shell\open\command')
    try { if($read.GetValue('') -cne $expected){throw 'Comando registrato diverso da quello atteso.'} }
    finally { $read.Dispose() }
    Remove-SegretarioUpdateProtocol ($path+'.altro')
    $read=$registry.OpenSubKey($script:SegretarioUpdateProtocol)
    if(-not $read){throw 'E stata rimossa una registrazione di un altro programma.'}
    $read.Dispose()
    Remove-SegretarioUpdateProtocol $path
    if($registry.OpenSubKey($script:SegretarioUpdateProtocol)){throw 'Registrazione propria non rimossa.'}
} finally {
    $registry.DeleteSubKeyTree($script:SegretarioUpdateProtocol,$false)
}
Write-Host 'Protocollo: comando fisso, reinstallazione e rimozione limitata verificati.'
