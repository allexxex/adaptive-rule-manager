#Requires -Version 7.0
param(
    [string]$Node = 'node.exe',
    [string]$Go = 'go.exe',
    [Parameter(Mandatory)][string]$Core,
    [string]$Manager = (Join-Path $PSScriptRoot '../build/manager.exe')
)
$ErrorActionPreference = 'Stop'
$nodeExe = (Get-Command $Node -CommandType Application | Select-Object -First 1).Source
$goExe = (Get-Command $Go -CommandType Application | Select-Object -First 1).Source
$coreExe = (Resolve-Path -LiteralPath $Core).Path
$managerExe = (Resolve-Path -LiteralPath $Manager).Path
Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
$previousHold = $env:MANAGER_HOLD_FILE
$previousGo = $env:MANAGER_GO
$fixture = $null
try {
    $null = New-Item -ItemType Directory -Path build -Force
    $env:MANAGER_GO = $goExe
    $ready = Join-Path (Get-Location) ("build/test-core-" + [Guid]::NewGuid().ToString('N') + '.json')
    $env:MANAGER_HOLD_FILE = $ready
    $fixture = Start-Process -FilePath $nodeExe -ArgumentList 'test/integration.mjs',('"' + $coreExe + '"') -WorkingDirectory (Get-Location).Path -PassThru -WindowStyle Hidden -RedirectStandardOutput "$ready.stdout" -RedirectStandardError "$ready.stderr"
    $deadline = [DateTime]::UtcNow.AddSeconds(180)
    while (!(Test-Path -LiteralPath $ready)) {
        if ($fixture.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw "Core fixture unavailable. Inspect $ready.stderr" }
        Start-Sleep -Milliseconds 100
    }
    & $nodeExe test/bridge.mjs $ready $managerExe
    if ($LASTEXITCODE) { throw 'Desktop bridge test failed' }
} finally {
    if ($fixture) {
        $null = New-Item -ItemType File -Path "$ready.continue"
        $finished = $fixture.WaitForExit(45000)
        if (!$finished -and !$fixture.HasExited) {
            $fixture.Kill($true)
            $fixture.WaitForExit()
        }
        Get-Content -LiteralPath "$ready.stdout"
        Get-Content -LiteralPath "$ready.stderr"
    }
    $env:MANAGER_HOLD_FILE = $previousHold
    $env:MANAGER_GO = $previousGo
    Pop-Location
}
if (!$finished -or $fixture.ExitCode) { throw 'Core integration tests failed' }
