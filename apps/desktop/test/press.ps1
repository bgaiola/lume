# Clicks on the title of a window, like somebody who wants it in front, or on a point of what it shows:
# press.ps1 <process> [<x> <y>]
param([int] $Process, [int] $X = -1, [int] $Y = -1)
Add-Type -Namespace Lume -Name Hand -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, [Out] int[] place);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint how);
[DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, [In, Out] int[] point);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint what, uint x, uint y, uint data, UIntPtr more);
'@
$window = (Get-Process -Id $Process).MainWindowHandle
if ($X -lt 0) {
  # Whatever was open can cover it. Over everything, and then only over what is like it, without moving it.
  foreach ($after in -1, -2) { [void] [Lume.Hand]::SetWindowPos($window, $after, 0, 0, 0, 0, 0x13) }
  $place = New-Object int[] 4
  [void] [Lume.Hand]::GetWindowRect($window, $place)
  $point = [int[]] ((($place[0] + $place[2]) / 2), ($place[1] + 14))
} else {
  $point = [int[]] ($X, $Y)
  [void] [Lume.Hand]::ClientToScreen($window, $point)
}
[void] [Lume.Hand]::SetCursorPos($point[0], $point[1])
Start-Sleep -Milliseconds 80
# Down, and up.
foreach ($what in 2, 4) { [Lume.Hand]::mouse_event($what, 0, 0, 0, [UIntPtr]::Zero) }
