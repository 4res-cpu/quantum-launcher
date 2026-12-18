# Comprobación de Authenticode para los artefactos de Windows de Quantum Launcher.
# Ejecutar en Windows DESPUÉS de firmar y ANTES de publicar. No firma ni altera archivos.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$ExpectedPublisher,
    [string]$DistributionDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist'),
    [string]$AppExecutable
)
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($ExpectedPublisher)) {
    throw 'Se requiere el nombre verificado del publicador.'
}
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if ([string]::IsNullOrWhiteSpace($version)) { throw 'No se pudo leer la versión del launcher.' }
if (-not $AppExecutable) {
    $AppExecutable = Join-Path $DistributionDirectory 'win-unpacked/Quantum Launcher.exe'
}
$files = @(
    $AppExecutable
    (Join-Path $DistributionDirectory "Quantum-Launcher-Setup-${version}.exe")
    (Join-Path $DistributionDirectory "Quantum-Launcher-Portable-${version}.exe")
)
foreach ($file in $files) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw "Falta un artefacto obligatorio: $file"
    }
    $sig = Get-AuthenticodeSignature -LiteralPath $file
    if ($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate) {
        throw "Firma de Authenticode no válida: $file ($($sig.Status))"
    }
    $publisher = $sig.SignerCertificate.GetNameInfo(
        [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if ($publisher -cne $ExpectedPublisher) {
        throw "Publicador inesperado en $file. Esperado: $ExpectedPublisher; recibido: $publisher"
    }
    if ($null -eq $sig.TimeStamperCertificate) {
        throw "Falta el sello de tiempo en $file"
    }
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    Write-Output "OK | $([IO.Path]::GetFileName($file)) | $publisher | SHA256: $hash"
}
Write-Output 'Los tres artefactos tienen firma válida, publicador esperado y sello de tiempo.'
