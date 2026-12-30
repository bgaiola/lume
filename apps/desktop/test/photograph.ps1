# Leaves in a file what the screen of Windows shows: photograph.ps1 <file>
param([string] $File)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$picture = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
[System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $screen.Size)
New-Item -ItemType Directory -Force (Split-Path $File) | Out-Null
$picture.Save($File)
