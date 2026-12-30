# Takes away from Windows what shows the page of Lume, which old computers do not have. Windows 11 does not let it go.
$setup = Get-Item "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application\*\Installer\setup.exe"
$options = '--uninstall', '--msedgewebview', '--system-level', '--force-uninstall'
Start-Process $setup[-1].FullName -Wait -ArgumentList $options
if (Test-Path "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe") { exit 1 }
