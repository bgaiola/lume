param([ValidateSet('Join','Choose','Share','Wait','Press','Type','Snapshot','Foreground')][string]$Action,[string]$Name)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class CustomerUiWindows {
    [StructLayout(LayoutKind.Sequential)] public struct Point {public int x;public int y;public Point(int a,int b){x=a;y=b;}}
    [StructLayout(LayoutKind.Sequential)] public struct Rect {public int l,t,r,b;}
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPhysicalPoint(Point p);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flag);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr pos,int x,int y,int w,int ht,uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect rect);
    [DllImport("user32.dll")] public static extern bool SetPhysicalCursorPos(int x,int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
}
'@
$proc=Get-Process -Id ([int]$env:QA_APP_PID)
if ($proc.ProcessName -ne 'lume-desktop') {throw 'Unexpected QA client process'}
$automation=[Windows.Automation.AutomationElement]
$scope=[Windows.Automation.TreeScope]::Descendants
function Root { $proc.Refresh(); if ($proc.MainWindowHandle -ne 0) {return $automation::FromHandle($proc.MainWindowHandle)} }
function Lookup($label,$prop='Name') {
    $id=if ($prop -eq 'Id') {$automation::AutomationIdProperty} else {$automation::NameProperty}
    $condition=New-Object Windows.Automation.PropertyCondition($id,$label)
    $end=(Get-Date).AddSeconds(22)
    do {
        $root=Root
        if ($root) {
            $matches=$root.FindAll($scope,$condition)
            foreach($item in $matches) {if ($item.Current.IsEnabled -and ($Action -eq 'Wait' -or $item.Current.ControlType.ProgrammaticName -ne 'ControlType.Text')) {return $item}}
        }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $end)
    throw "Control missing or disabled: $label"
}
function Foreground {
    $root=Root
    if (!$root) { throw 'Customer window missing' }
    [void][CustomerUiWindows]::SetForegroundWindow($proc.MainWindowHandle)
    [void](New-Object -ComObject WScript.Shell).AppActivate($proc.Id)
    Start-Sleep -Milliseconds 150
    if ([CustomerUiWindows]::GetForegroundWindow() -eq $proc.MainWindowHandle) {return}
    # Position only this disposable QA window. Verify the exact title-bar owner before a local click.
    [void][CustomerUiWindows]::SetWindowPos($proc.MainWindowHandle,[IntPtr]::Zero,350,20,640,650,0x10)
    Start-Sleep -Milliseconds 250
    $rect=New-Object 'CustomerUiWindows+Rect'
    [void][CustomerUiWindows]::GetWindowRect($proc.MainWindowHandle,[ref]$rect)
    $point=New-Object 'CustomerUiWindows+Point' (($rect.l+95),($rect.t+15))
    $hit=[CustomerUiWindows]::GetAncestor([CustomerUiWindows]::WindowFromPhysicalPoint($point),2)
    if ($hit -eq $proc.MainWindowHandle) {
        [void][CustomerUiWindows]::SetPhysicalCursorPos($point.x,$point.y)
        [CustomerUiWindows]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
        [CustomerUiWindows]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
        Start-Sleep -Milliseconds 250
    }
    $front=[CustomerUiWindows]::GetForegroundWindow()
    if ($front -ne $proc.MainWindowHandle) {
        [uint32]$frontPid=0; [void][CustomerUiWindows]::GetWindowThreadProcessId($front,[ref]$frontPid)
        $frontName=if ($frontPid) {(Get-Process -Id $frontPid -ErrorAction SilentlyContinue).ProcessName} else {'none'}
        throw "Attended foreground is unavailable; current process $frontName, foreground $front, QA $($proc.MainWindowHandle), visible target $hit, rectangle $($rect.l),$($rect.t)"
    }
}
function Press($item) {
    $pattern=$null
    if (!$item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {throw "Cannot invoke $($item.Current.Name)"}
    $pattern.Invoke()
}
function Enter-CustomerText($item,$value) {
    $item.SetFocus()
    Foreground
    [System.Windows.Forms.SendKeys]::SendWait($value)
}
switch ($Action) {
    'Foreground' {Foreground}
    'Join' {
        $field=Lookup 'session-code' 'Id'
        $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue('QA234')
        Press (Lookup 'Entrar')
    }
    'Choose' {
        $selector=Lookup 'share-window' 'Id'
        $dropdown=$selector.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
        $dropdown.Expand()
        Start-Sleep -Milliseconds 250
        $options=(Root).FindAll($scope,[Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -like 'Pantalla completa*' }
        $picked=$false
        foreach ($option in $options) {
            $pattern=$null
            if ($option.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pattern)) {
                $pattern.Select(); $picked=$true;break
            }
        }
        try {$dropdown.Collapse()} catch {}
        if (!$picked) {
            Foreground
            $selector.SetFocus()
            [System.Windows.Forms.SendKeys]::SendWait('{HOME}{DOWN}')
        }
        Start-Sleep -Milliseconds 300
        $end=(Get-Date).AddSeconds(6)
        do {
            $selected=(Root).FindAll($scope,[Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -like 'El técnico verá todo lo que aparezca en este monitor*' } | Select-Object -First 1
            if ($selected) {break}
            Start-Sleep -Milliseconds 200
        } while ((Get-Date) -lt $end)
        if (!$selected) {throw 'Expected customer confirmation for full monitor selection'}
        Write-Host 'Customer selected the full monitor.'
    }
    'Share' {Foreground; Press (Lookup 'Compartir pantalla')}
    'Wait' {[void](Lookup $Name)}
    'Press' {Foreground; Press (Lookup $Name)}
    'Type' {Enter-CustomerText (Lookup 'Mensaje') $Name}
    'Snapshot' {
        $root=Root
        foreach ($el in $root.FindAll($scope,[Windows.Automation.Condition]::TrueCondition)) {
            if ($el.Current.Name) {Write-Host $el.Current.ControlType.ProgrammaticName $el.Current.Name}
        }
        Write-Host "Foreground is the attended app: $([CustomerUiWindows]::GetForegroundWindow() -eq $proc.MainWindowHandle)"
    }
}
