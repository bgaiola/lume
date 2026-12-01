param([ValidateSet('Join','Choose','Share','Wait','Press','Type','Snapshot','Foreground')][string]$Action,[string]$Name)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class CustomerUiWindows {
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
    if ([CustomerUiWindows]::GetForegroundWindow() -ne $proc.MainWindowHandle) {throw 'Windows did not place the attended app in foreground'}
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
        Enter-CustomerText $field 'QA234'
        Press (Lookup 'Entrar')
    }
    'Choose' {
        $selector=Lookup 'share-window' 'Id'
        $selector.SetFocus()
        Foreground
        [System.Windows.Forms.SendKeys]::SendWait('{HOME}{DOWN}')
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
