param(
  [switch]$KeepData
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$UninstallMjs = Join-Path $ScriptDir "uninstall.mjs"

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error "Node.js is required to run uninstall.mjs."
  exit 1
}

if ($KeepData) {
  & $nodeCmd.Source $UninstallMjs --keep-data
} else {
  & $nodeCmd.Source $UninstallMjs
}
exit $LASTEXITCODE
