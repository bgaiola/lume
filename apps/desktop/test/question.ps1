# Makes Windows ask the person for permission, on the screen that no program sees nor touches, as before
# installing something. With -No, says no: question.ps1 [-No]
#
# The one who uses the computers of GitHub is never asked, so somebody else wants to do it in their desktop.
param([switch] $No)
$ErrorActionPreference = 'Stop'
$name = 'lume-prueba'
if ($No) {
  taskkill /F /IM consent.exe
  $code = $LASTEXITCODE
  Remove-LocalUser $name
  exit $code
}
$rules = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
if (!(Get-ItemProperty $rules).ConsentPromptBehaviorAdmin) {
  Set-ItemProperty $rules ConsentPromptBehaviorAdmin 2
}
$word = ConvertTo-SecureString "Lume-$(New-Guid)" -AsPlainText -Force
$who = New-LocalUser $name -Password $word
Add-LocalGroupMember -SID S-1-5-32-544 -Member $who
$login = New-Object System.Management.Automation.PSCredential $name, $word
$order = 'Start-Process -Verb RunAs cmd -ArgumentList /c, exit'
Start-Process powershell -Credential $login -WindowStyle Hidden -WorkingDirectory C:\ -ArgumentList '-Command', $order
