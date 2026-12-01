$script:SegretarioUpdateProtocol = 'Software\Classes\segretariommg-update'

function Get-SegretarioUpdateProtocolCommand {
    param([Parameter(Mandatory=$true)][string]$UpdatePath)
    if ($UpdatePath -match '["\r\n]' -or -not [IO.Path]::IsPathRooted($UpdatePath)) {
        throw 'Percorso updater non valido.'
    }
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    # Il browser puo aprire la console. L'indirizzo ricevuto non diventa un argomento.
    return ('"{0}" -NoProfile -ExecutionPolicy Bypass -File "{1}" -Interactive -FromBrowser' -f $powershell,$UpdatePath)
}

function Register-SegretarioUpdateProtocol {
    param([Parameter(Mandatory=$true)][string]$UpdatePath)
    $command = Get-SegretarioUpdateProtocolCommand $UpdatePath
    if (-not (Test-Path -LiteralPath $UpdatePath -PathType Leaf)) { throw 'Updater locale assente.' }
    $registry = [Microsoft.Win32.Registry]::CurrentUser
    $existing = $registry.OpenSubKey($script:SegretarioUpdateProtocol)
    if ($existing) {
        try {
            if ($existing.GetValue('SegretarioUpdaterPath') -ne $UpdatePath) {
                throw 'Il collegamento di aggiornamento risulta assegnato a un altro programma.'
            }
        } finally { $existing.Dispose() }
    }
    $key = $registry.CreateSubKey($script:SegretarioUpdateProtocol)
    try {
        $key.SetValue('', 'URL:Aggiorna Segretario MMG')
        $key.SetValue('URL Protocol', '')
        $key.SetValue('SegretarioUpdaterPath', $UpdatePath)
        $open = $key.CreateSubKey('shell\open\command')
        try { $open.SetValue('', $command) }
        finally { $open.Dispose() }
    } finally { $key.Dispose() }
}

function Remove-SegretarioUpdateProtocol {
    param([Parameter(Mandatory=$true)][string]$UpdatePath)
    $registry = [Microsoft.Win32.Registry]::CurrentUser
    $key = $registry.OpenSubKey($script:SegretarioUpdateProtocol)
    if (-not $key) { return }
    $owned = $false
    try {
        $command = $key.OpenSubKey('shell\open\command')
        if ($command) {
            try {
                $owned = ($key.GetValue('SegretarioUpdaterPath') -eq $UpdatePath -and
                    $command.GetValue('') -ceq (Get-SegretarioUpdateProtocolCommand $UpdatePath))
            } finally { $command.Dispose() }
        }
    } finally { $key.Dispose() }
    if ($owned) { $registry.DeleteSubKeyTree($script:SegretarioUpdateProtocol, $false) }
}
