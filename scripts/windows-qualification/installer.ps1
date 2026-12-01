param([string]$Candidate, [switch]$Upgrade)
$ErrorActionPreference = 'Stop'
Write-Host (Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, OSArchitecture | Out-String)
function Run-Msi($Action, $Path) {
    $log = Join-Path $env:RUNNER_TEMP ("lume-" + [Guid]::NewGuid().ToString() + ".log")
    $process = Start-Process msiexec -ArgumentList "$Action `"$Path`" /qn /norestart /l*v `"$log`"" -Wait -PassThru
    if ($process.ExitCode -notin @(0,3010)) {
        Select-String -Path $log -Pattern 'Return value 3|error [0-9]{4}' -Context 1,1 | Select-Object -First 4
        throw "MSI returned $($process.ExitCode)"
    }
}
function Installed($Version) {
    $entries = @(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object DisplayName -eq 'Lume')
    if (!$Version) {
        if ($entries.Count -ne 0) { throw 'Lume still registered after removal' }
        return
    }
    if ($entries.Count -ne 1 -or $entries[0].DisplayVersion -notmatch ('^' + [regex]::Escape($Version) + '(\.0)?$')) {
        throw "Expected one registered copy of $Version, found [$($entries.DisplayVersion -join ',')]"
    }
}
function Open-Lume {
    $exe = Get-ChildItem "$env:ProgramFiles/Lume" -Filter '*.exe' | Select-Object -First 1
    if (!$exe) { throw 'Installed EXE missing' }
    $app = Start-Process $exe.FullName -PassThru
    try {
        Add-Type -AssemblyName UIAutomationTypes
        Add-Type -AssemblyName UIAutomationClient
        $automation = [System.Windows.Automation.AutomationElement]
        $condition = New-Object System.Windows.Automation.PropertyCondition($automation::NameProperty, 'Entrar')
        $deadline = (Get-Date).AddSeconds(80)
        while ((Get-Date) -lt $deadline) {
            $app.Refresh()
            if ($app.HasExited) { throw 'App exited during startup' }
            if ($app.MainWindowHandle -ne 0) {
                $window = $automation::FromHandle($app.MainWindowHandle)
                if ($window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
                    Write-Host "Customer can enter a session. EXE signature $((Get-AuthenticodeSignature $exe.FullName).Status)"
                    return
                }
            }
            Start-Sleep 1
        }
        throw 'Spanish entry screen missing'
    } finally {
        if (!$app.HasExited) { [void]$app.CloseMainWindow(); if (!$app.WaitForExit(5000)) { $app.Kill() } }
    }
}
if ($Upgrade) {
    $old = Join-Path $env:RUNNER_TEMP 'site.msi'
    curl.exe --fail --location --max-time 60 --silent --show-error https://api.lumeapp.es/v1/downloads/desktop/windows-x64 -o $old
    if ($LASTEXITCODE -ne 0) { throw 'Public installer download failed' }
    if ((Get-FileHash $old).Hash -ne '4712d347028dba4b8e7284b0b9fdf0a1a4c146cddab63f8ac4255ba6752262b2') { throw 'Public baseline changed' }
    Run-Msi '/i' $old
    Installed '0.3.1'
    Open-Lume
    Write-Host 'Public 0.3.1 started'
}
Write-Host "Candidate SHA256 $((Get-FileHash $Candidate).Hash), signature $((Get-AuthenticodeSignature $Candidate).Status)"
Run-Msi '/i' $Candidate
Installed '0.3.5'
Open-Lume
Run-Msi '/x' $Candidate
Installed ''
if (Get-ChildItem "$env:ProgramFiles/Lume/*.exe" -ErrorAction SilentlyContinue) { throw 'Executable left after uninstall' }
Write-Host 'Installation, launch, registration and removal passed'
