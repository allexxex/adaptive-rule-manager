#Requires -Version 7.0
param(
    [string]$Go = 'go.exe',
    [string]$Node = 'node.exe',
    [string]$Core,
    [string]$Manager = (Join-Path $PSScriptRoot 'build/manager.exe')
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'The manager and its named-pipe tests require Windows.' }
$goPath = (Get-Command $Go -CommandType Application | Select-Object -First 1).Source
$nodePath = (Get-Command $Node -CommandType Application | Select-Object -First 1).Source
if ($Core) { $Core = (Resolve-Path -LiteralPath $Core).Path }
if ($Core -or $PSBoundParameters.ContainsKey('Manager') -or (Test-Path -LiteralPath $Manager -PathType Leaf)) {
    $Manager = (Resolve-Path -LiteralPath $Manager).Path
} else { $Manager = $null }
$previous = @{}
foreach ($key in 'GOMAXPROCS','GOMEMLIMIT') { $previous[$key] = [Environment]::GetEnvironmentVariable($key) }
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:GOMAXPROCS = '2'
    $env:GOMEMLIMIT = '512MiB'
    & $goPath test -mod=readonly -p 2 ./...
    if ($LASTEXITCODE) { throw 'Manager unit tests failed.' }
    & $nodePath --test --test-concurrency=1 test/rules.test.mjs test/form.test.mjs
    if ($LASTEXITCODE) { throw 'Rule policy tests failed.' }
    & $goPath vet -mod=readonly -p 2 ./...
    if ($LASTEXITCODE) { throw 'Manager vet failed.' }
    foreach ($scriptFile in 'web/session.js','web/app.js','web/rules.js','test/integration.mjs','test/bridge.mjs','test/publisher.mjs','test/standalone.mjs') {
        & $nodePath --check $scriptFile
        if ($LASTEXITCODE) { throw "Syntax error in $scriptFile" }
    }
    if ($Manager) {
        & $nodePath test/standalone.mjs $Manager
        if ($LASTEXITCODE) { throw 'Packaged manager smoke test failed.' }
    }
    if ($Core) {
        & "$PSScriptRoot/test/Run-Both.ps1" -Node $nodePath -Go $goPath -Core $Core -Manager $Manager
    }
} finally {
    Pop-Location
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key]) }
}
