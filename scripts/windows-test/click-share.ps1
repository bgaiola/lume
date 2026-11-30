param([int]$AppProcess)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class PilotDesktop {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(System.Drawing.Point p);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
}
'@ -ReferencedAssemblies System.Drawing
$app = Get-Process -Id $AppProcess
$root = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
$names = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Compartir pantalla')
$kind = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$condition = New-Object System.Windows.Automation.AndCondition($names, $kind)
$button = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
if (!$button) {throw 'Share button unavailable in the LUME window'}
$s = New-Object -ComObject WScript.Shell
if (!$s.AppActivate($AppProcess)) {throw 'Cannot focus LUME'}
Start-Sleep -Milliseconds 350
$active = [PilotDesktop]::GetForegroundWindow()
if ($active -ne $app.MainWindowHandle) {throw 'LUME is not the Windows foreground window'}
$point = $button.GetClickablePoint()
$p = New-Object System.Drawing.Point([int]$point.X, [int]$point.Y)
if ([PilotDesktop]::GetAncestor([PilotDesktop]::WindowFromPoint($p), 2) -ne $active) { throw 'Another window covers the LUME share button' }
[System.Windows.Forms.Cursor]::Position = $p
[PilotDesktop]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
[PilotDesktop]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
Write-Host 'Windows foreground window and on-screen share button verified at the click.'
