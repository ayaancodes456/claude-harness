#requires -Version 5.1
<#
.SYNOPSIS
Fix a Docker Desktop that crashes at start on old socket files that Windows cannot open.

.DESCRIPTION
Without -Apply the script shows its plan and changes nothing.
With -Apply it quits Docker Desktop, runs `wsl --shutdown`, renames the socket folders aside
and starts Docker Desktop. It renames only. It does not touch volumes, images or Docker\wsl.
`wsl --shutdown` also stops every other WSL distribution.
#>
param(
  [switch]$Apply,
  [string]$LocalAppData = $env:LOCALAPPDATA,
  [int]$TimeoutSec = 180
)
$ErrorActionPreference = 'Stop'

function Test-DockerAnswer {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = 'docker'
  $info.Arguments = 'info'
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  try { $p = [System.Diagnostics.Process]::Start($info) } catch { return $false }
  [void]$p.StandardOutput.ReadToEndAsync()
  [void]$p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit(10000)) { $p.Kill(); return $false }
  return $p.ExitCode -eq 0
}

# GetFileSystemEntries lists names only. Opening a stale socket file fails.
function Get-StaleFolder([string]$Folder) {
  if (-not [System.IO.Directory]::Exists($Folder)) { return }
  if (-not ([System.IO.Directory]::GetFileSystemEntries($Folder) | Where-Object { $_ -like '*.sock' })) { return }
  $stamp = Get-Date -Format 'yyyyMMdd'
  $target = "$Folder.stale-$stamp"
  for ($n = 2; [System.IO.Directory]::Exists($target); $n++) { $target = "$Folder.stale-$stamp-$n" }
  New-Object PSObject -Property @{ From = $Folder; To = $target }
}

$folders = @(
  Get-StaleFolder (Join-Path $LocalAppData 'Docker\run')
  Get-StaleFolder (Join-Path $LocalAppData 'docker-secrets-engine')
)
if ($folders.Count -eq 0) {
  Write-Output "No .sock files under $LocalAppData. Nothing to fix."
  exit 0
}

$desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
Write-Output 'Plan:'
$steps = @('Quit Docker Desktop.', 'Run: wsl --shutdown (this stops every WSL distribution).') +
  @($folders | ForEach-Object { "Rename $($_.From) to $($_.To)" }) +
  @("Start $desktop", "Wait up to $TimeoutSec seconds for docker info to answer.")
for ($i = 0; $i -lt $steps.Count; $i++) { Write-Output "  $($i + 1). $($steps[$i])" }

if (-not $Apply) {
  Write-Output 'Nothing changed. Run again with -Apply to do these steps.'
  exit 0
}
if (Test-DockerAnswer) {
  Write-Output 'Docker answers now. Nothing changed, because a restart would stop running containers.'
  exit 0
}
if (-not (Test-Path -LiteralPath $desktop)) {
  Write-Output "Docker Desktop is not at $desktop. Nothing changed."
  exit 1
}

Get-Process -Name 'Docker Desktop', 'com.docker.backend', 'com.docker.build' -ErrorAction SilentlyContinue |
  Stop-Process -Force -ErrorAction SilentlyContinue
wsl.exe --shutdown
Start-Sleep -Seconds 3

$failed = $false
foreach ($f in $folders) {
  try {
    [System.IO.Directory]::Move($f.From, $f.To)
    Write-Output "Renamed $($f.From) to $($f.To)"
  } catch {
    $failed = $true
    Write-Output "Could not rename $($f.From): $($_.Exception.Message)"
  }
}

Start-Process -FilePath $desktop
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-Date) -lt $deadline) {
  if (Test-DockerAnswer) {
    Write-Output 'Result: Docker answers.'
    if ($failed) { exit 1 }
    exit 0
  }
  Start-Sleep -Seconds 5
}
Write-Output "Result: Docker does not answer after $TimeoutSec seconds."
exit 1
