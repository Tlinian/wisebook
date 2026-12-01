param(
    [string]$Server = $env:WISEBOOK_TUNNEL_HOST,
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$SshUser = 'root',
    [ValidateRange(1,65535)][int]$LocalPort = 3000,
    [ValidateRange(1,65535)][int]$RemotePort = 13300,
    [string]$KeyFile = (Join-Path $env:USERPROFILE '.ssh/id_ed25519')
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$logDirectory = Join-Path $projectRoot '.local/tunnel'
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
$serverConfig = Join-Path $logDirectory 'server.txt'
if (!$Server -and (Test-Path -LiteralPath $serverConfig)) {
    $Server = (Get-Content -LiteralPath $serverConfig -Raw).Trim()
}
if (!$Server -or $Server -notmatch '^[a-zA-Z0-9.-]+$') {
    throw 'Set WISEBOOK_TUNNEL_HOST or configure .local/tunnel/server.txt with the SSH server host'
}
$logFile = Join-Path $logDirectory 'ssh.log'
if (!(Test-Path -LiteralPath $KeyFile)) { throw 'SSH private key file does not exist' }
$mutex = New-Object System.Threading.Mutex($false, 'Local\WisebookReverseTunnel')
if (!$mutex.WaitOne(0)) { $mutex.Dispose(); exit 0 }
try {
    while ($true) {
        Add-Content -LiteralPath $logFile -Value ((Get-Date -Format o) + ' Connecting reverse tunnel')
        try { & "$env:SystemRoot/System32/OpenSSH/ssh.exe" -N -T `
            -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 `
            -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 `
            -i $KeyFile -R "127.0.0.1:${RemotePort}:127.0.0.1:${LocalPort}" "${SshUser}@${Server}" 2>> $logFile
        } catch {
            Add-Content -LiteralPath $logFile -Value ((Get-Date -Format o) + ' SSH process ended; retrying')
        }
        Add-Content -LiteralPath $logFile -Value ((Get-Date -Format o) + ' Disconnected; reconnecting in 10 seconds')
        Start-Sleep -Seconds 10
    }
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
