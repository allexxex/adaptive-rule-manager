#Requires -Version 7.0
param(
    [string]$Core = (Join-Path $PSScriptRoot '../mihomo-locality'),
    [string]$Go = 'go.exe',
    [string]$Windres = 'windres.exe',
    [switch]$ManagerOnly
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'Run in PowerShell 7 on Windows x64' }
$out = Join-Path $PSScriptRoot 'build'
$null = New-Item -ItemType Directory -Path $out -Force
$goPath = (Get-Command $Go -CommandType Application).Source
$resPath = (Get-Command $Windres -CommandType Application).Source
$prev = @{}
foreach ($key in 'CGO_ENABLED','GOOS','GOARCH') { $prev[$key] = [Environment]::GetEnvironmentVariable($key) }
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:CGO_ENABLED = '0'
    $env:GOOS = 'windows'
    $env:GOARCH = 'amd64'
    & "$PSScriptRoot/resources/Make-Icon.ps1" -Windres $resPath
    & $goPath test -mod=readonly ./...
    if ($LASTEXITCODE) { throw 'Manager tests failed' }
    & $goPath build -mod=readonly -trimpath -ldflags='-s -w -H=windowsgui' -o "$out/manager.exe" .
    if ($LASTEXITCODE) { throw 'Manager build failed' }
    if (!$ManagerOnly) {
        Set-Location -LiteralPath $Core
        & $goPath test -mod=readonly -tags with_gvisor ./component/adaptivemanager ./component/routesync
        if ($LASTEXITCODE) { throw 'Core tests failed' }
        & $goPath build -mod=readonly -tags with_gvisor -trimpath -ldflags='-s -w' -o "$out/verge-mihomo-adaptive.exe" .
        if ($LASTEXITCODE) { throw 'Core build failed' }
    }
    Write-Host "Built in $out"
} finally {
    Pop-Location
    foreach ($key in $prev.Keys) { [Environment]::SetEnvironmentVariable($key, $prev[$key]) }
}
