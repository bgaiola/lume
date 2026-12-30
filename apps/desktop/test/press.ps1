# Clicks on the title of a window, like somebody who wants it in front: press.ps1 <process>
param([int] $Process)
Add-Type -Namespace Lume -Name Hand -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, [Out] int[] place);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint what, uint x, uint y, uint data, UIntPtr more);
'@
$place = New-Object int[] 4
[void] [Lume.Hand]::GetWindowRect((Get-Process -Id $Process).MainWindowHandle, $place)
[void] [Lume.Hand]::SetCursorPos(($place[0] + $place[2]) / 2, $place[1] + 14)
# Down, and up.
foreach ($what in 2, 4) { [Lume.Hand]::mouse_event($what, 0, 0, 0, [UIntPtr]::Zero) }
