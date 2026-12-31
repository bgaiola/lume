# Prepares Windows to have a monitor that does not exist: monitor.ps1 <folder of IndirectDisplay> <where to leave it>
# It is the sample driver of Microsoft, with one monitor instead of three. Windows only takes a driver that
# somebody it trusts has signed, so this computer signs it and trusts itself: only for computers that are thrown
# away afterwards.
param([string] $Sample, [string] $Folder)
$ErrorActionPreference = 'Stop'

# Small and with many pixels, as in a laptop: 1920 x 1200 in 26 x 16 cm. Windows makes everything larger there.
$monitor = @'
    {
        {
        0x00,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0x00,0x32,0xAD,0x01,0x00,0x01,0x00,0x00,0x00,
        0x01,0x24,0x01,0x04,0xA5,0x1A,0x10,0x78,0x06,0xEE,0x91,0xA3,0x54,0x4C,0x99,0x26,
        0x0F,0x50,0x54,0x00,0x00,0x00,0x01,0x01,0x01,0x01,0x01,0x01,0x01,0x01,0x01,0x01,
        0x01,0x01,0x01,0x01,0x01,0x01,0x28,0x3C,0x80,0xA0,0x70,0xB0,0x23,0x40,0x30,0x20,
        0x36,0x00,0x04,0xA3,0x10,0x00,0x00,0x1A,0x00,0x00,0x00,0xFC,0x00,0x4C,0x75,0x6D,
        0x65,0x20,0x74,0x65,0x73,0x74,0x0A,0x20,0x20,0x20,0x00,0x00,0x00,0xFE,0x00,0x4E,
        0x6F,0x74,0x20,0x72,0x65,0x61,0x6C,0x0A,0x20,0x20,0x20,0x20,0x00,0x00,0x00,0xFD,
        0x00,0x28,0x4B,0x1E,0x5A,0x11,0x00,0x0A,0x20,0x20,0x20,0x20,0x20,0x20,0x00,0xF3
        },
        {
            { 1920, 1200, 60 },
            { 1600,  900, 60 },
            { 1024,  768, 60 },
        },
        0
    },
'@
function Edit([string] $File, [string] $Old, [string] $New) {
  $path = Join-Path $Sample $File
  $text = [IO.File]::ReadAllText($path)
  if (([regex] $Old).Matches($text).Count -ne 1) { throw "$File has changed: $Old" }
  [IO.File]::WriteAllText($path, ([regex] $Old).Replace($text, $New.Replace('$', '$$')))
}
Edit IddSampleDriver/Driver.cpp 'IDD_SAMPLE_MONITOR_COUNT = 3' 'IDD_SAMPLE_MONITOR_COUNT = 1'
Edit IddSampleDriver/Driver.cpp '(?<=s_SampleMonitors\[\] =\s+\{\r?\n)' "$monitor`n"
# Windows Server 2022 is older than what the sample asks for.
$inf = Join-Path $Sample IddSampleDriver/IddSampleDriver.inf
[IO.File]::WriteAllText($inf, [IO.File]::ReadAllText($inf).Replace('10.0...22000', '10.0...17763'))

# The compiler warns about the sample, and there a warning is an error.
$project = Join-Path $Sample IddSampleDriver/IddSampleDriver.vcxproj
[IO.File]::WriteAllText($project, [IO.File]::ReadAllText($project).Replace('<EnablePREfast>true', '<EnablePREfast>false'))

$studio = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -property installationPath
$kits = "${env:ProgramFiles(x86)}\Windows Kits\10"
Get-Content "$kits\build\10.0.26100.0\WindowsDriver.common.targets" | Select-Object -Skip 660 -First 60
& "$studio\MSBuild\Current\Bin\amd64\MSBuild.exe" "$Sample\IddSampleDriver\IddSampleDriver.vcxproj" /nologo /v:minimal /p:Configuration=Release /p:Platform=x64 /p:RunCodeAnalysis=false /p:SignMode=Off /p:EnableInfVerif=false
$code = $LASTEXITCODE
New-Item -ItemType Directory -Force $Folder | Out-Null
Get-ChildItem -Recurse $Sample -Include *.dll, *.inf, *.cat, *.sys | ForEach-Object { "$($_.FullName) $($_.Length)" }
if ($code) { throw 'It does not compile' }
