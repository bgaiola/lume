Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = 'LUME QA blank test document'
$form.Width = 650
$form.Height = 420
$form.StartPosition = 'CenterScreen'
$field = New-Object System.Windows.Forms.TextBox
$field.Multiline = $true
$field.Dock = 'Fill'
$field.BackColor = [Drawing.Color]::FromArgb(24,152,91)
$form.Controls.Add($field)
$field.Add_MouseDown({ [IO.File]::WriteAllText("$env:RUNNER_TEMP/lume-test-click", 'click') })
$field.Add_TextChanged({ [IO.File]::WriteAllText("$env:RUNNER_TEMP/lume-test-text", $field.Text) })
[void]$form.ShowDialog()
