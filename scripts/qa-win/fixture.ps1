param([switch]$Second)
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$form = New-Object Windows.Forms.Form
$form.Text = 'Attended QA fixture'
if ($Second) { $form.Text = 'Attended QA second window' }
if ($env:QA_MODE -eq 'display') { $form.WindowState = 'Maximized' }
$form.StartPosition = 'Manual' 
$form.Location = New-Object Drawing.Point(60,70)
$form.Size = New-Object Drawing.Size(540,370)
$field = New-Object Windows.Forms.TextBox
$field.Dock = 'Fill'
$field.Multiline = $true
$field.ForeColor = 'White'
$field.BackColor = [Drawing.Color]::FromArgb(200,40,40)
$form.Controls.Add($field)
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 900
$timer.Add_Tick({
  if ($Second) { $field.BackColor = [Drawing.Color]::FromArgb(30,40,220) }
  elseif ($field.BackColor.R -gt 100) { $field.BackColor = [Drawing.Color]::FromArgb(32,185,66) }
  else { $field.BackColor = [Drawing.Color]::FromArgb(200,40,40) }
})
$field.Add_TextChanged({ [IO.File]::WriteAllText("$env:RUNNER_TEMP/qa-field.txt",$field.Text) })
$field.Add_MouseDown({ [IO.File]::WriteAllText("$env:RUNNER_TEMP/qa-click.txt",'clicked') })
$form.Add_Shown({ $field.Focus(); $timer.Start(); if(!$Second){[IO.File]::WriteAllText("$env:RUNNER_TEMP/qa-fixture.txt",'ready')} })
[void]$form.ShowDialog()
