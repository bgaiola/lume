param([int]$AppProcess)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class PilotDesktop {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$app = Get-Process -Id $AppProcess
$keys = New-Object -ComObject WScript.Shell
if (!$keys.AppActivate($AppProcess)) { throw 'Cannot focus LUME' }
Start-Sleep -Milliseconds 350
if ([PilotDesktop]::GetForegroundWindow() -ne $app.MainWindowHandle) {throw 'LUME is not the Windows foreground window'}
$keys.SendKeys(' ')
Write-Host 'Windows confirmed LUME was in the foreground for the local Space key.'
