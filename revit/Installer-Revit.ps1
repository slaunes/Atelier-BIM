param(
    [ValidateSet('2025', '2026', '2027')]
    [string]$Year,
    [string]$RevitDir,
    [ValidateSet(0, 8, 10)]
    [int]$DotNetMajor = 0,
    [switch]$FromSource
)

$ErrorActionPreference = 'Stop'
$programFiles = [Environment]::GetFolderPath('ProgramFiles')

function DefaultInstallPath($version) {
    Join-Path $programFiles "Autodesk\Revit $version"
}

if (-not $Year) {
    if ($RevitDir) {
        throw 'Indiquez -Year avec -RevitDir pour une installation personnalisée.'
    }
    $Year = @('2027', '2026', '2025') | Where-Object {
        Test-Path -LiteralPath (Join-Path (DefaultInstallPath $_) 'Revit.exe') -PathType Leaf
    } | Select-Object -First 1
    if (-not $Year) {
        throw 'Revit 2025, 2026 ou 2027 est requis. Pour un autre dossier, indiquez -Year et -RevitDir.'
    }
}
if (-not $RevitDir) {
    $RevitDir = DefaultInstallPath $Year
}
$revitExe = Get-Item -LiteralPath (Join-Path $RevitDir 'Revit.exe')
$revitApi = Get-Item -LiteralPath (Join-Path $RevitDir 'RevitAPI.dll')

if ($DotNetMajor -eq 0) {
    $runtimeConfig = Join-Path $RevitDir 'Revit.runtimeconfig.json'
    if (Test-Path -LiteralPath $runtimeConfig -PathType Leaf) {
        $runtimeOptions = (Get-Content -LiteralPath $runtimeConfig -Raw | ConvertFrom-Json).runtimeOptions
        if ($runtimeOptions.tfm -match '^net(8|10)\.') {
            $DotNetMajor = [int]$Matches[1]
        }
    }
    if ($DotNetMajor -eq 0) {
        $DotNetMajor = 8
        if ($Year -eq '2027' -or $revitExe.VersionInfo.FileMinorPart -ge 5 -or $revitApi.VersionInfo.FileMinorPart -ge 5) {
            $DotNetMajor = 10
        }
    }
}
if ($Year -eq '2027' -and $DotNetMajor -ne 10) {
    throw 'Revit 2027 requiert la version .NET 10 du module.'
}

$dllName = 'AtelierBim.Revit.dll'
$dll = Join-Path $PSScriptRoot "binaries\$Year-net$DotNetMajor\$dllName"
$buildDir = $null
try {
    if ($FromSource) {
        $buildDir = Join-Path ([System.IO.Path]::GetTempPath()) ('AtelierBIM-' + [guid]::NewGuid().ToString('N'))
        $project = Join-Path $PSScriptRoot 'AtelierBim.Revit.csproj'
        & dotnet build $project -c Release --nologo --artifacts-path $buildDir "-p:RevitYear=$Year" "-p:RevitDotNet=$DotNetMajor" "-p:RevitDir=$RevitDir"
        if ($LASTEXITCODE -ne 0) {
            throw 'La compilation du module Revit a échoué.'
        }
        $dll = Join-Path $buildDir "bin\AtelierBim.Revit\release\$dllName"
    }
    if (-not (Test-Path -LiteralPath $dll -PathType Leaf)) {
        throw "Module absent pour Revit $Year en .NET $DotNetMajor. Utilisez -FromSource avec le SDK .NET approprié."
    }

    $appData = [Environment]::GetFolderPath('ApplicationData')
    $addIns = Join-Path $appData "Autodesk\Revit\Addins\$Year"
    $moduleDirectory = Join-Path $addIns 'AtelierBIM'
    New-Item -ItemType Directory -Path $moduleDirectory -Force | Out-Null
    $installedDll = Join-Path $moduleDirectory $dllName
    Copy-Item -LiteralPath $dll -Destination $installedDll -Force
    $assemblyXml = [System.Security.SecurityElement]::Escape($installedDll)
    $manifest = @"
<?xml version="1.0" encoding="utf-8"?>
<RevitAddIns>
  <AddIn Type="Command">
    <Text>Atelier BIM - Créer une famille</Text>
    <Description>Ouvre un paquet Atelier BIM et enregistre une famille Revit.</Description>
    <Assembly>$assemblyXml</Assembly>
    <AddInId>6151684b-c3f1-4f49-bf6b-414df47b8f3f</AddInId>
    <FullClassName>AtelierBim.Revit.ImportFamily</FullClassName>
    <AvailabilityClassName>AtelierBim.Revit.ImportAvailability</AvailabilityClassName>
    <VendorId>ATBM</VendorId>
    <VendorDescription>Atelier BIM</VendorDescription>
  </AddIn>
  <AddIn Type="Command">
    <Text>Atelier BIM - Exporter une famille</Text>
    <Description>Lit une famille Revit et enregistre sa géométrie et ses propriétés dans un paquet Atelier BIM.</Description>
    <Assembly>$assemblyXml</Assembly>
    <AddInId>7ab17edd-eea6-4587-9320-e1c16a0352c1</AddInId>
    <FullClassName>AtelierBim.Revit.ExportFamily</FullClassName>
    <AvailabilityClassName>AtelierBim.Revit.ImportAvailability</AvailabilityClassName>
    <VendorId>ATBM</VendorId>
    <VendorDescription>Atelier BIM</VendorDescription>
  </AddIn>
</RevitAddIns>
"@
    Set-Content -LiteralPath (Join-Path $addIns 'AtelierBIM.addin') -Value $manifest -Encoding UTF8
    Write-Host "Atelier BIM installé pour Revit $Year (.NET $DotNetMajor)."
    Write-Host 'Ouvrez Revit et allez dans Compléments > Outils externes.'
}
finally {
    if ($buildDir -and (Test-Path -LiteralPath $buildDir)) {
        Remove-Item -LiteralPath $buildDir -Recurse -Force
    }
}
