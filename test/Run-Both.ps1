#Requires -Version 7.0
param([string]$Node = 'node.exe')
$ErrorActionPreference = 'Stop'
$nodeExe = (Get-Command $Node -CommandType Application).Source
Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
$previousHold = $env:MANAGER_HOLD_FILE
$previousGo = $env:MANAGER_GO
$fixture = $null
try {
    if (!(Test-Path build/manager.exe) -or !(Test-Path build/verge-mihomo-adaptive.exe)) { throw 'Run Build.ps1 first' }
    if (!$env:MANAGER_GO) { $env:MANAGER_GO = (Get-Command go.exe).Source }
    $ready = Join-Path (Get-Location) ("build/test-core-" + [Guid]::NewGuid().ToString('N') + '.json')
    $env:MANAGER_HOLD_FILE = $ready
    $fixture = Start-Process -FilePath $nodeExe -ArgumentList 'test/integration.mjs','build/verge-mihomo-adaptive.exe' -WorkingDirectory (Get-Location).Path -PassThru -WindowStyle Hidden -RedirectStandardOutput "$ready.stdout" -RedirectStandardError "$ready.stderr"
    $deadline = [DateTime]::UtcNow.AddSeconds(120)
    while (!(Test-Path -LiteralPath $ready)) {
        if ($fixture.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw "Core fixture unavailable. Inspect $ready.stderr" }
        Start-Sleep -Milliseconds 100
    }
    & $nodeExe test/bridge.mjs $ready
    if ($LASTEXITCODE) { throw 'Desktop bridge test failed' }
} finally {
    if ($fixture) {
        $null = New-Item -ItemType File -Path "$ready.continue"
        $finished = $fixture.WaitForExit(45000)
        Get-Content -LiteralPath "$ready.stdout"
        Get-Content -LiteralPath "$ready.stderr"
    }
    $env:MANAGER_HOLD_FILE = $previousHold
    $env:MANAGER_GO = $previousGo
    Pop-Location
}
if (!$finished -or $fixture.ExitCode) { throw 'Core integration tests failed' }
