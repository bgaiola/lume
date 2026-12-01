param([ValidateSet('Lume','Document','Other')][string]$Role)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class PilotWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(System.Drawing.Point pt);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int height,bool repaint);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
}
'@ -ReferencedAssemblies System.Drawing
$fixture = Get-Process -Id ([int]$env:QA_WINDOW_PID)
if ($fixture.ProcessName -ne 'lume-test-document') {throw 'Unexpected test document'}
$lume = Get-Process -Id ([int]$env:QA_APP_PID)
if ($lume.MainWindowTitle -notmatch 'Lume') {throw 'Unexpected customer window'}
$other = $null
if ($env:QA_SECOND_PID) {
    $other = Get-Process -Id ([int]$env:QA_SECOND_PID)
    if ($other.ProcessName -ne 'lume-test-document') { throw 'Unexpected second fixture' }
    [void][PilotWindow]::MoveWindow($other.MainWindowHandle,170,45,380,340,$true)
}
[void][PilotWindow]::MoveWindow($lume.MainWindowHandle,560,35,680,650,$true)
[void][PilotWindow]::MoveWindow($fixture.MainWindowHandle,12,45,385,340,$true)
Start-Sleep -Milliseconds 200
if ($Role -eq 'Lume') {
    $target = $lume
    $point = New-Object System.Drawing.Point(650,50)
} elseif ($Role -eq 'Other') {
    $target = $other
    $point = New-Object System.Drawing.Point(455,60)
} else {
    $target = $fixture
    $point = New-Object System.Drawing.Point(130,60)
}
if ([PilotWindow]::GetAncestor([PilotWindow]::WindowFromPoint($point),2) -ne $target.MainWindowHandle) {
    if ([PilotWindow]::IsIconic($target.MainWindowHandle)) { [void][PilotWindow]::ShowWindow($target.MainWindowHandle,9) }
    [void][PilotWindow]::SetForegroundWindow($target.MainWindowHandle)
    [void](New-Object -ComObject WScript.Shell).AppActivate($target.Id)
    Start-Sleep -Milliseconds 250
    if ([PilotWindow]::GetAncestor([PilotWindow]::WindowFromPoint($point),2) -ne $target.MainWindowHandle) {throw "$Role title bar is not visible"}
}
[void][PilotWindow]::SetCursorPos($point.X,$point.Y)
[PilotWindow]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
[PilotWindow]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 250
if ([PilotWindow]::GetForegroundWindow() -ne $target.MainWindowHandle) {throw "$Role is not in foreground after local title click"}
Write-Host "Verified Windows foreground: $Role."
