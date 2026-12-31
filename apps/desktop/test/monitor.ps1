# Prepares Windows to have a monitor that does not exist, which monitor.cpp plugs:
#   monitor.ps1 -Build <folder of IndirectDisplay> <where to leave it>, where the kit for drivers is
#   monitor.ps1 -Trust <where it was left>, in each computer
# It is the sample driver of Microsoft, with one monitor instead of three. Windows only takes a driver signed by
# somebody it trusts, so the computer signs it and trusts itself: only for computers that are thrown away.
param([string] $Build, [string] $Trust, [Parameter(Position = 0)] [string] $Folder)
$ErrorActionPreference = 'Stop'
$kits = "${env:ProgramFiles(x86)}\Windows Kits\10"

if ($Trust) {
  $me = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Lume test monitor' -CertStoreLocation Cert:\LocalMachine\My
  $file = Join-Path $Trust me.cer
  Export-Certificate -Cert $me -FilePath $file | Out-Null
  foreach ($store in 'Root', 'TrustedPublisher') { Import-Certificate -FilePath $file -CertStoreLocation Cert:\LocalMachine\$store | Out-Null }
  $sign = Get-ChildItem "$kits\bin\*\x64\signtool.exe" | Select-Object -Last 1
  & $sign sign /sm /sha1 $me.Thumbprint /fd sha256 (Join-Path $Trust iddsampledriver.cat)
  if ($LASTEXITCODE) { throw 'It cannot be signed' }
  pnputil /add-driver (Join-Path $Trust IddSampleDriver.inf) /install
  # 259: there is no monitor yet to use it.
  if ($LASTEXITCODE -notin 0, 259) { throw 'Windows does not take it' }
  exit 0
}

# Small and with many pixels, as in a laptop: 1920 x 1080 in 24 x 14 cm. Windows makes everything larger there.
$monitor = @'
    {
        {
            0x00,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0x00,0x32,0xAD,0x01,0x00,0x01,0x00,0x00,0x00,
            0x01,0x24,0x01,0x04,0xA5,0x18,0x0E,0x78,0x06,0xEE,0x91,0xA3,0x54,0x4C,0x99,0x26,
            0x0F,0x50,0x54,0x00,0x00,0x00,0x01,0x01,0x01,0x01,0x01,0x01,0x01,0x01,0x01,0x01,
            0x01,0x01,0x01,0x01,0x01,0x01,0x02,0x3A,0x80,0x18,0x71,0x38,0x2D,0x40,0x58,0x2C,
            0x45,0x00,0xF0,0x87,0x00,0x00,0x00,0x1A,0x00,0x00,0x00,0xFC,0x00,0x4C,0x75,0x6D,
            0x65,0x20,0x74,0x65,0x73,0x74,0x0A,0x20,0x20,0x20,0x00,0x00,0x00,0xFE,0x00,0x4E,
            0x6F,0x74,0x20,0x72,0x65,0x61,0x6C,0x0A,0x20,0x20,0x20,0x20,0x00,0x00,0x00,0xFD,
            0x00,0x28,0x4B,0x1E,0x5A,0x11,0x00,0x0A,0x20,0x20,0x20,0x20,0x20,0x20,0x00,0x11
        },
        {
            { 1920, 1080, 60 },
            { 1600,  900, 60 },
            { 1024,  768, 60 },
        },
        0
    },
'@
function Edit([string] $File, [string] $Old, [string] $New) {
  $path = Join-Path $Build $File
  $text = [IO.File]::ReadAllText($path)
  if (([regex] $Old).Matches($text).Count -ne 1) { throw "$File has changed: $Old" }
  [IO.File]::WriteAllText($path, ([regex] $Old).Replace($text, $New.Replace('$', '$$')))
}
Edit IddSampleDriver/Driver.cpp 'IDD_SAMPLE_MONITOR_COUNT = 3' 'IDD_SAMPLE_MONITOR_COUNT = 1'
Edit IddSampleDriver/Driver.cpp '(?<=s_SampleMonitors\[\] =\s+\{\r?\n)' "$monitor`n"
# Windows Server 2022 is older than what the sample asks for.
$inf = Join-Path $Build IddSampleDriver/IddSampleDriver.inf
[IO.File]::WriteAllText($inf, [IO.File]::ReadAllText($inf).Replace('10.0...22000', '10.0...17763'))

# The compiler warns about the sample, and there a warning is an error.
$project = Join-Path $Build IddSampleDriver/IddSampleDriver.vcxproj
[IO.File]::WriteAllText($project, [IO.File]::ReadAllText($project).Replace('<EnablePREfast>true', '<EnablePREfast>false'))

$studio = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -property installationPath
& "$studio\MSBuild\Current\Bin\amd64\MSBuild.exe" "$Build\IddSampleDriver\IddSampleDriver.vcxproj" /nologo /v:minimal /p:Configuration=Release /p:Platform=x64 /p:RunCodeAnalysis=false /p:SignMode=Off
if ($LASTEXITCODE) { throw 'The driver does not compile' }
New-Item -ItemType Directory -Force $Folder | Out-Null
Copy-Item "$Build\IddSampleDriver\x64\Release\IddSampleDriver\*" $Folder

$source = Join-Path $PSScriptRoot monitor.cpp
$compile = "cl /nologo /std:c++17 /EHsc /W4 /WX /MT /DUNICODE `"$source`" /Fo`"$Folder\monitor.obj`" /Fe`"$Folder\monitor.exe`" onecoreuap.lib swdevice.lib user32.lib shcore.lib"
cmd /c "call `"$studio\VC\Auxiliary\Build\vcvars64.bat`" && $compile"
if ($LASTEXITCODE) { throw 'The program does not compile' }
Remove-Item "$Folder\monitor.obj"
