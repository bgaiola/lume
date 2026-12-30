# Waits for a program to ask something in a message, writes what it asked and says yes: agree.ps1 <process>
param([int] $Process)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Lume -Name Message -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetDlgItemText(IntPtr message, int part, System.Text.StringBuilder text, int size);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr message, uint what, IntPtr part, IntPtr more);
'@
for ($left = 100; ($message = (Get-Process -Id $Process).MainWindowHandle) -eq 0; $left -= 1) {
  if (!$left) { throw 'It asked nothing' }
  Start-Sleep -Milliseconds 200
}
# The numbers that Windows gives, in any language, to the text and to the button that says yes.
$text = New-Object System.Text.StringBuilder 500
[void] [Lume.Message]::GetDlgItemText($message, 0xFFFF, $text, $text.Capacity)
$text.ToString()
[void] [Lume.Message]::PostMessage($message, 0x111, 6, 0)
