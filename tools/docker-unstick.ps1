#requires -Version 5.1
<#
.SYNOPSIS
Fix a Docker Desktop that crashes at start on old socket files that Windows cannot open.

.DESCRIPTION
Without -Apply the script shows its plan and changes nothing.
With -Apply it stops Docker Desktop, runs `wsl --shutdown`, renames both socket folders aside,
starts Docker Desktop and waits for the server version.
It does nothing when Docker already answers. It only renames. It deletes nothing and it does not
touch volumes, images or Docker\wsl. `wsl --shutdown` also stops every other WSL distribution.
#>
param(
  [switch]$Apply,
  [string]$LocalAppData = $env:LOCALAPPDATA,
  [int]$TimeoutSec = 180
)
$ErrorActionPreference = 'Stop'

$docker = Get-Command docker -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1

# The server version, or $null when the engine does not answer in 10 seconds.
function Get-ServerVersion {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $docker.Source
  $info.Arguments = 'version --format {{.Server.Version}}'
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $p = [System.Diagnostics.Process]::Start($info)
  $out = $p.StandardOutput.ReadToEndAsync()
  [void]$p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit(10000)) { $p.Kill(); return $null }
  if ($p.ExitCode -ne 0) { return $null }
  $version = $out.Result.Trim()
  if ($version) { return $version }
  return $null
}

if (-not $docker) {
  Write-Output 'The docker command is not found. Nothing changed.'
  exit 1
}
$version = Get-ServerVersion
if ($version) {
  Write-Output "Docker answers (server $version). Nothing to do."
  exit 0
}

$stamp = Get-Date -Format 'yyyyMMddHHmmss'
$folders = @(
  foreach ($name in 'Docker\run', 'docker-secrets-engine') {
    $from = Join-Path $LocalAppData $name
    if (-not [System.IO.Directory]::Exists($from)) { continue }
    $to = "$from.stale-$stamp"
    for ($n = 2; [System.IO.Directory]::Exists($to); $n++) { $to = "$from.stale-$stamp-$n" }
    New-Object PSObject -Property @{ From = $from; To = $to }
  }
)

$desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
Write-Output 'Docker does not answer. Plan:'
$steps = @('Stop the Docker Desktop and com.docker.backend processes.', 'Run: wsl --shutdown (this stops every WSL distribution).') +
  @($folders | ForEach-Object { "Rename $($_.From) to $($_.To)" }) +
  @("Start $desktop", "Wait up to $TimeoutSec seconds for docker version to show a server version.")
for ($i = 0; $i -lt $steps.Count; $i++) { Write-Output "  $($i + 1). $($steps[$i])" }

if (-not $Apply) {
  Write-Output 'Nothing changed. Run again with -Apply to do these steps.'
  exit 0
}
if (-not (Test-Path -LiteralPath $desktop)) {
  Write-Output "Docker Desktop is not at $desktop. Nothing changed."
  exit 1
}

Write-Output 'Stopping the Docker Desktop and com.docker.backend processes.'
Get-Process -Name 'Docker Desktop', 'com.docker.backend' -ErrorAction SilentlyContinue |
  Stop-Process -Force -ErrorAction SilentlyContinue
Write-Output 'Running wsl --shutdown.'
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
# A start with one old folder in place fails and leaves new unreadable sockets in the other one.
if ($failed) {
  Write-Output 'Result: failed. Docker Desktop was not started. Close the program that holds the folder, then run again.'
  exit 1
}

Write-Output "Starting $desktop."
Start-Process -FilePath $desktop
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-Date) -lt $deadline) {
  $version = Get-ServerVersion
  if ($version) {
    Write-Output "Result: Docker answers (server $version)."
    exit 0
  }
  Start-Sleep -Seconds 2
}
Write-Output "Result: failed. Docker does not answer after $TimeoutSec seconds."
exit 1
