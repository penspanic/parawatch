# The Windows half of install-main.sh, which copies this file, the installer and the packed command
# line into one folder and runs it over ssh. A program started over ssh has no desktop to show on, so
# the work is done by a scheduled task that runs once, as the signed-in user and without a console
# window, while this waits for its result. The folder is removed at the end.
param([Parameter(Mandatory)][string]$Version, [switch]$InSession)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$dir = $PSScriptRoot
$result = Join-Path $dir "result.txt"
$exe = Join-Path $env:LOCALAPPDATA "Programs\parawatch\Parawatch.exe"

function Get-App { Get-Process Parawatch -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } }

if ($InSession) {
  try {
    $npm = & cmd.exe /d /c "npm install -g --no-fund --no-audit `"$dir\parawatch-$Version.tgz`" 2>&1"
    if ($LASTEXITCODE) { throw "npm could not install the command line: $($npm | Select-Object -Last 5)" }
    $shown = [bool](Get-App | Where-Object { $_.MainWindowHandle -ne 0 })
    # the installer closes the running app itself
    $setup = Start-Process "$dir\Parawatch-Setup-$Version.exe" -ArgumentList "/S" -Wait -PassThru
    if ($setup.ExitCode) { throw "the installer ended with $($setup.ExitCode)" }
    # back as it was: in its window, or in the tray only
    if ($shown) { Start-Process $exe } else { Start-Process $exe -ArgumentList "--hidden" }
    Start-Sleep 4
    if (-not (Get-App)) { throw "Parawatch did not start" }
    $app = & cmd.exe /d /c "parawatch doctor" | Select-String "Parawatch (\S+) is running"
    if (-not $app) { throw "Parawatch started but does not answer" }
    $cli = & cmd.exe /d /c "parawatch --version"
    "app $($app.Matches[0].Groups[1].Value), command line $cli" | Set-Content $result
  } catch {
    "failed: $_" | Set-Content $result
  }
  exit
}

$task = "parawatch-install"
$arguments = "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Version $Version -InSession"
Remove-Item $result -ErrorAction SilentlyContinue
$who = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask $task -Action (New-ScheduledTaskAction -Execute conhost.exe -Argument $arguments) -Principal $who -Settings $settings -Force | Out-Null
try {
  Start-ScheduledTask $task
  for ($i = 0; $i -lt 300 -and -not (Test-Path $result); $i++) { Start-Sleep 1 }
  Start-Sleep 1
  $said = if (Test-Path $result) { Get-Content $result } else { "failed: no result after 5 minutes; is someone signed in?" }
} finally {
  Unregister-ScheduledTask $task -Confirm:$false
}
Set-Location $env:USERPROFILE
Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
$said
if ("$said".StartsWith("failed")) { exit 1 }
