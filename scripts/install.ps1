param(
  [string]$NodePath = ""
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallMjs = Join-Path $ScriptDir "install.mjs"

if (-not $NodePath) {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if ($nodeCmd) {
    $NodePath = $nodeCmd.Source
  }
}

if (-not $NodePath) {
  Write-Error "Node.js >= 22.13 is required. Please install Node.js or pass -NodePath <path-to-node.exe>."
  exit 1
}

& $NodePath $InstallMjs
exit $LASTEXITCODE
