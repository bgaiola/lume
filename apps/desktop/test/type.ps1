# Writes with the keyboard, for whoever has it, and with {ENTER} for that key: type.ps1 <text>
param([string] $Text)
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($Text)
