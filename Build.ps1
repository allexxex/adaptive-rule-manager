#Requires -Version 7.0
param(
    [string]$Go = 'go.exe',
    [string]$Windres = 'windres.exe',
    [string]$Version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim(),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot 'build')
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'Build on Windows x64 with PowerShell 7.'
}
if ($Version -notmatch '^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$') { throw 'Invalid version.' }
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$null = New-Item -ItemType Directory -Path $out -Force
$goPath = (Get-Command $Go -CommandType Application | Select-Object -First 1).Source
$resPath = (Get-Command $Windres -CommandType Application | Select-Object -First 1).Source
$prev = @{}
foreach ($key in 'CGO_ENABLED','GOOS','GOARCH','GOMAXPROCS','GOMEMLIMIT') { $prev[$key] = [Environment]::GetEnvironmentVariable($key) }
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:CGO_ENABLED = '0'
    $env:GOOS = 'windows'
    $env:GOARCH = 'amd64'
    $env:GOMAXPROCS = '2'
    $env:GOMEMLIMIT = '512MiB'
    & "$PSScriptRoot/resources/Make-Icon.ps1" -Windres $resPath
    & $goPath test -mod=readonly -p 2 ./...
    if ($LASTEXITCODE) { throw 'Manager tests failed' }
    & $goPath build -mod=readonly -p 2 -buildvcs=false -trimpath -ldflags="-s -w -H=windowsgui -X main.version=$Version" -o (Join-Path $out 'manager.exe') .
    if ($LASTEXITCODE) { throw 'Manager build failed' }
    Write-Host "Built Adaptive Rule Manager $Version in $out"
} finally {
    Pop-Location
    foreach ($key in $prev.Keys) { [Environment]::SetEnvironmentVariable($key, $prev[$key]) }
}
