param([ValidateSet('Lume','Document')][string]$Role)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class PilotWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(System.Drawing.Point pt);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int height,bool repaint);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
}
'@ -ReferencedAssemblies System.Drawing
$fixture = Get-Process -Id ([int]$env:LUME_TEST_DOC_PID)
if ($fixture.ProcessName -ne 'lume-test-document') {throw 'Unexpected test document'}
$lume = Get-Process -Id ([int]$env:LUME_TEST_APP_PID)
if ($lume.MainWindowTitle -notmatch 'Lume') {throw 'Unexpected customer window'}
[void][PilotWindow]::MoveWindow($lume.MainWindowHandle,420,35,680,650,$true)
[void][PilotWindow]::MoveWindow($fixture.MainWindowHandle,12,45,385,340,$true)
Start-Sleep -Milliseconds 200
if ($Role -eq 'Lume') {
    $target = $lume
    $point = New-Object System.Drawing.Point(570,50)
} else {
    $target = $fixture
    $point = New-Object System.Drawing.Point(130,60)
}
if ([PilotWindow]::GetAncestor([PilotWindow]::WindowFromPoint($point),2) -ne $target.MainWindowHandle) {throw "$Role title bar is not visible"}
[void][PilotWindow]::SetCursorPos($point.X,$point.Y)
[PilotWindow]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
[PilotWindow]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 250
if ([PilotWindow]::GetForegroundWindow() -ne $target.MainWindowHandle) {throw "$Role is not in foreground after local title click"}
Write-Host "Verified Windows foreground: $Role."
