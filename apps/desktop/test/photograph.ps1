# Leaves in a file what the monitors of Windows show: photograph.ps1 <file>
param([string] $File)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
$picture = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
[System.Drawing.Graphics]::FromImage($picture).CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
New-Item -ItemType Directory -Force (Split-Path $File) | Out-Null
$picture.Save($File)
