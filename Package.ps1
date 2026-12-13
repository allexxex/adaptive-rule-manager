#Requires -Version 7.0
param(
    [string]$Go = 'go.exe',
    [string]$Windres = 'windres.exe',
    [string]$Node = 'node.exe',
    [string]$Core,
    [string]$OutputDirectory = (Join-Path $PSScriptRoot 'build')
)
$ErrorActionPreference = 'Stop'
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim()
if ($version -notmatch '^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$') { throw 'Invalid VERSION.' }
$name = "Adaptive-Rule-Manager_${version}_windows-x64-portable"
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$zip = Join-Path $out "$name.zip"
if ((Test-Path -LiteralPath $zip) -or (Test-Path -LiteralPath "$zip.sha256")) {
    throw "Package already exists. Use a different -OutputDirectory to keep the previous package."
}
$null = New-Item -ItemType Directory -Path $out -Force
$stage = Join-Path $out ("package-" + [Guid]::NewGuid().ToString('N'))
$folder = Join-Path $stage $name
$null = New-Item -ItemType Directory -Path (Join-Path $folder 'licenses') -Force
& "$PSScriptRoot/Build.ps1" -Go $Go -Windres $Windres -Version $version -OutputDirectory $stage
$exe = Join-Path $folder '自适应规则管理器.exe'
Copy-Item -LiteralPath (Join-Path $stage 'manager.exe') -Destination $exe
if ((Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -cne $version) { throw 'Windows resource version mismatch' }
foreach ($file in 'README.md','使用说明.txt','LICENSE','SOURCE.md','VERSION','licenses/Go.txt','licenses/go-sys.txt','licenses/go-winio.txt') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $folder $file)
}
$names = [string[]]@(Get-ChildItem -LiteralPath $folder -File -Recurse | ForEach-Object {
    [IO.Path]::GetRelativePath($folder, $_.FullName).Replace('\','/')
})
[Array]::Sort($names, [StringComparer]::Ordinal)
$hashes = foreach ($relative in $names) {
    (Get-FileHash -LiteralPath (Join-Path $folder $relative) -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + $relative
}
[IO.File]::WriteAllLines((Join-Path $folder 'SHA256SUMS.txt'), $hashes, [Text.UTF8Encoding]::new($false))
$draft = Join-Path $stage "$name.zip"
$archive = [IO.Compression.ZipFile]::Open($draft, [IO.Compression.ZipArchiveMode]::Create, [Text.Encoding]::UTF8)
try {
    foreach ($relative in $names + 'SHA256SUMS.txt') {
        $member = $archive.CreateEntry("$name/$relative", [IO.Compression.CompressionLevel]::Optimal)
        $member.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
        $source = [IO.File]::OpenRead((Join-Path $folder $relative))
        try {
            $stream = $member.Open()
            try { $source.CopyTo($stream) } finally { $stream.Dispose() }
        } finally { $source.Dispose() }
    }
} finally { $archive.Dispose() }
$check = Join-Path $stage 'unpacked'
[IO.Compression.ZipFile]::ExtractToDirectory($draft, $check)
$unpacked = Join-Path $check $name
foreach ($relative in $names + 'SHA256SUMS.txt') {
    if ((Get-FileHash -LiteralPath (Join-Path $folder $relative)).Hash -ne (Get-FileHash -LiteralPath (Join-Path $unpacked $relative)).Hash) {
        throw "Archive validation failed for $relative"
    }
}
& "$PSScriptRoot/Test.ps1" -Go $Go -Node $Node -Core $Core -Manager (Join-Path $unpacked '自适应规则管理器.exe')
[IO.File]::Copy($draft, $zip, $false)
$zipHash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText((Join-Path $out "$name.zip.sha256"), "$zipHash  $name.zip`n", [Text.UTF8Encoding]::new($false))
Write-Host "Packaged $zip"
