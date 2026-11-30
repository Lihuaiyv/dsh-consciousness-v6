# Xiaoxi auto backup: runs at logon, snapshots the DB into OneDrive every 12 hours.
# ASCII-only on purpose: Windows PowerShell 5.1 reads .ps1 as ANSI, so avoid non-ASCII here.
# Log: %TEMP%\xiaoxi-backup-loop.log
param([switch]$Once, [switch]$Install)

$repo = Split-Path -Parent $PSScriptRoot
$node = 'D:\tools\nodejs\node.exe' # check-paths:allow portable node install path
if (-not (Test-Path $node)) {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { $node = $cmd.Source }
}
$log  = Join-Path $env:TEMP 'xiaoxi-backup-loop.log'
$everyHours = 12

function Write-Log([string]$msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  Add-Content -Path $log -Value $line -Encoding UTF8
  if ((Get-Item $log).Length -gt 65536) {
    $tail = Get-Content $log -Tail 200 -Encoding UTF8
    Set-Content -Path $log -Value $tail -Encoding UTF8
  }
}

if ($Install) {
  # Startup .cmd/.vbs are deleted in seconds. schtasks.exe itself is Access denied.
  # Register-ScheduledTask sticks. Do not also write HKCU\...\Run or the loop starts twice.
  $ps1 = Join-Path $PSScriptRoot 'backup-loop.ps1'
  $arg = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $ps1 + '"'
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  Register-ScheduledTask -TaskName 'XiaoxiBackup' -Action $action -Trigger $trigger -Force | Out-Null
  Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'XiaoxiBackup' -ErrorAction SilentlyContinue
  Write-Log 'installed task XiaoxiBackup'
  Write-Output 'XiaoxiBackup'
  exit 0
}

$script:backupMutex = New-Object System.Threading.Mutex($false, 'Local\xiaoxi-backup-loop')
if (-not $script:backupMutex.WaitOne(0)) {
  Write-Log 'already running'
  exit 0
}

Write-Log ('loop start; once=' + $Once + '; every=' + $everyHours + 'h')

do {
  try {
    if (-not (Test-Path $node)) { Write-Log 'node not found: ' + $node; break }
    $script = Join-Path $repo 'scripts\backup-cloud.mjs'
    $out = & $node $script 2>&1 | Out-String
    $hits = ($out -split "`r?`n") | Where-Object { $_ -match 'OK backup ok|verify failed|Error|UserFolder' } | Select-Object -Last 2
    if (-not $hits) { $hits = ($out -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 1) }
    Write-Log ('result: ' + (($hits -join ' | ').Trim()))
  } catch {
    Write-Log ('failed: ' + $_.Exception.Message)
  }
  if ($Once) { break }
  Start-Sleep -Seconds ($everyHours * 3600)
} while ($true)

Write-Log 'loop end'
