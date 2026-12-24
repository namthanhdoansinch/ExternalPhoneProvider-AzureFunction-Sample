#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('sinch-engage', 'sinch-build')]
    [string]$Provider,

    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$providerManifest = @{
    'sinch-engage' = @{
        AdapterFile = 'src/functions/providers/sinch-engage.js'
        ExportName  = 'sinchEngage'
    }
    'sinch-build' = @{
        AdapterFile = 'src/functions/providers/sinch-build.js'
        ExportName  = 'sinchBuild'
    }
}

$spec = $providerManifest[$Provider]
$source = Join-Path $PSScriptRoot 'javascript'
$adapterSource = Join-Path $source $spec.AdapterFile
if (-not (Test-Path -LiteralPath $adapterSource -PathType Leaf)) {
    throw "Provider adapter not found for '$Provider': $adapterSource"
}

if (-not $OutputDirectory) {
    $OutputDirectory = Join-Path $PSScriptRoot "artifacts/$Provider"
}
$resolvedOutDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$archive = Join-Path $resolvedOutDir 'released-package.zip'
$checksumFile = Join-Path $resolvedOutDir 'SHA256SUMS.txt'
if (Test-Path -LiteralPath $archive) {
    throw "Output already exists: $archive. Remove it or choose another -OutputDirectory."
}

$npm = (Get-Command $(if ($IsWindows) { 'npm.cmd' } else { 'npm' }) -ErrorAction Stop).Source
$temporary = Join-Path ([IO.Path]::GetTempPath()) ("epp-$Provider-" + [guid]::NewGuid().ToString('N'))
$stage = Join-Path $temporary 'app'

try {
    New-Item -ItemType Directory -Path $stage -Force | Out-Null

    foreach ($name in @('host.json', 'package.json', 'package-lock.json')) {
        Copy-Item -LiteralPath (Join-Path $source $name) -Destination $stage
    }

    # Copy Microsoft's shared top-level runtime files (no other provider adapters).
    $functionsDir = Join-Path $source 'src/functions'
    $stageFunctionsDir = Join-Path $stage 'src/functions'
    New-Item -ItemType Directory -Path $stageFunctionsDir -Force | Out-Null
    foreach ($file in Get-ChildItem -LiteralPath $functionsDir -File -Filter '*.js') {
        if ($file.Name -match '\.(test|spec)\.js$') { continue }
        Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $stageFunctionsDir $file.Name)
    }

    # Copy shared Sinch foundation helpers.
    $sinchDir = Join-Path $functionsDir 'providers/sinch'
    $stageSinchDir = Join-Path $stageFunctionsDir 'providers/sinch'
    New-Item -ItemType Directory -Path $stageSinchDir -Force | Out-Null
    foreach ($file in Get-ChildItem -LiteralPath $sinchDir -Recurse -File -Filter '*.js') {
        if ($file.Name -match '\.(test|spec)\.js$') { continue }
        $relative = [IO.Path]::GetRelativePath($sinchDir, $file.FullName)
        $dest = Join-Path $stageSinchDir $relative
        New-Item -ItemType Directory -Path (Split-Path $dest) -Force | Out-Null
        Copy-Item -LiteralPath $file.FullName -Destination $dest
    }

    # Copy ONLY the requested provider adapter and write a provider-scoped index.js.
    $stageProvidersDir = Join-Path $stageFunctionsDir 'providers'
    $adapterLeaf = Split-Path -Leaf $spec.AdapterFile
    $adapterRequire = './' + [IO.Path]::GetFileNameWithoutExtension($adapterLeaf)
    Copy-Item -LiteralPath $adapterSource -Destination (Join-Path $stageProvidersDir $adapterLeaf)

    $providerIndex = @"
'use strict';

const $($spec.ExportName) = require('$adapterRequire');

function selectProvider(name) {
    return String(name || '').trim().toLowerCase() === '$Provider' ? $($spec.ExportName) : null;
}

module.exports = { selectProvider, $($spec.ExportName) };
"@
    Set-Content -LiteralPath (Join-Path $stageProvidersDir 'index.js') -Value $providerIndex -Encoding utf8NoBOM

    if (-not (Test-Path -LiteralPath (Join-Path $stage 'src/functions/SendOtp.js'))) {
        throw 'Missing JavaScript function entry point.'
    }

    Push-Location $stage
    try {
        & $npm ci --omit=dev --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Production dependency installation failed; no ZIP created.' }
    } finally {
        Pop-Location
    }

    if (-not (Test-Path -LiteralPath (Join-Path $stage 'node_modules/@azure/functions/package.json'))) {
        throw 'Missing Azure Functions runtime dependency.'
    }

    $zip = Join-Path $temporary 'app.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip)

    # Validate the ZIP using Microsoft's Assert-EppArchive plus provider isolation checks.
    $module = Import-Module (Join-Path $PSScriptRoot 'setup/support/Epp.Setup.psm1') -Force -PassThru
    try {
        & $module { param($Path); Assert-EppArchive -Path $Path -Language javascript -Kind ready } $zip
    } finally {
        Remove-Module -ModuleInfo $module -Force
    }

    $opened = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $entries = @($opened.Entries.FullName)
        foreach ($required in @('host.json', 'package.json', 'src/functions/SendOtp.js', 'src/functions/providers/index.js', 'src/functions/providers/sinch/index.js', $spec.AdapterFile)) {
            if ($required -notin $entries) { throw "Missing required archive entry: $required" }
        }
        foreach ($forbidden in @('infobip.js', 'soprano.js', 'telesign.js')) {
            if ($entries -contains "src/functions/providers/$forbidden") {
                throw "Unrelated provider leaked into $Provider package: $forbidden"
            }
        }
        foreach ($otherProvider in ($providerManifest.Keys | Where-Object { $_ -cne $Provider })) {
            $otherFile = $providerManifest[$otherProvider].AdapterFile
            if ($entries -contains $otherFile) {
                throw "Other Sinch provider leaked into $Provider package: $otherFile"
            }
        }
        if ($entries -match '(^|/)(tests?|local\.settings[^/]*|\.env[^/]*|\.git)(/|$)|\.(test|spec)\.js$|\.(pem|pfx|p12|key|publishsettings|pubxml)$') {
            throw "Private or test files leaked into $Provider package."
        }
    } finally {
        $opened.Dispose()
    }

    New-Item -ItemType Directory -Path $resolvedOutDir -Force | Out-Null
    [IO.File]::Move($zip, $archive)
    $sha256 = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath $checksumFile -Value ("$sha256  released-package.zip") -Encoding utf8NoBOM

    [PSCustomObject]@{
        Provider     = $Provider
        ArchivePath  = $archive
        ChecksumPath = $checksumFile
        Sha256       = $sha256
        Length       = (Get-Item -LiteralPath $archive).Length
    }
} finally {
    if (Test-Path -LiteralPath $temporary) {
        Remove-Item -LiteralPath $temporary -Recurse -Force
    }
}
