# Builds Tansu Island (Atoll, in island/) into island/publish: self-contained
# win-x64, one folder, shipped by electron-builder as resources/island.
# Needs the .NET 10 SDK. Windows only.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$project = Join-Path $root 'island\DynamicIsland.csproj'
$out = Join-Path $root 'island\publish'

if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) { throw 'dotnet not found: install the .NET 10 SDK' }

if (Test-Path $out) { Remove-Item -Recurse -Force $out }
dotnet publish $project -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false -o $out --nologo
if ($LASTEXITCODE) { exit $LASTEXITCODE }

# Debug symbols of the NuGet packages are not needed at run time.
Get-ChildItem $out -Filter *.pdb | Remove-Item -Force

# Atoll's licence and Poppins' travel with the build.
Copy-Item (Join-Path $root 'island\LICENSE') (Join-Path $out 'LICENSE-Atoll.txt')
Copy-Item (Join-Path $root 'island\Assets\fonts\OFL.txt') (Join-Path $out 'LICENSE-Poppins.txt')
if (-not (Test-Path (Join-Path $out 'DynamicIsland.exe'))) { throw 'DynamicIsland.exe missing from the build' }
$size = (Get-ChildItem $out -Recurse | Measure-Object Length -Sum).Sum / 1MB
Write-Host ("Tansu Island built: {0} ({1:N0} MB)" -f $out, $size)
