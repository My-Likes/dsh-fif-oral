# Windows entry point. Node handles junctions, backups and the shared toggle block.
param(
  [string]$ProfileRoot = "",
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$action = if ($Uninstall) { "uninstall" } else { "install" }
& node (Join-Path $PSScriptRoot "install.mjs") $action $ProfileRoot
if ($LASTEXITCODE -ne 0) { throw "fif-oral $action failed" }
