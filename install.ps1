# Install or upgrade Colab With Gemini (Windows PowerShell)
$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$PluginSrc = Join-Path $RepoRoot "plugin"
$PluginDst = Join-Path $env:USERPROFILE ".gemini\config\plugins\colabwithgemini"

Write-Host "[colabwithgemini] Installing Antigravity plugin to $PluginDst..."
if (Test-Path $PluginDst) {
    Remove-Item -Recurse -Force $PluginDst
}
New-Item -ItemType Directory -Path (Split-Path -Parent $PluginDst) -Force | Out-Null
Copy-Item -Recurse -Force $PluginSrc $PluginDst

if (Get-Command agy -ErrorAction SilentlyContinue) {
    Write-Host "[colabwithgemini] Validating & enabling plugin via agy..."
    agy plugin validate $PluginDst --strict | Out-Host
    agy plugin enable colabwithgemini | Out-Host
} else {
    Write-Warning "'agy' CLI not found on PATH; copied plugin files, enable manually inside Antigravity."
}

$Vsix = Join-Path $RepoRoot "ui-extension\colabwithgemini-ui-2.0.0.vsix"
if ((Test-Path $Vsix) -and (Get-Command code -ErrorAction SilentlyContinue)) {
    Write-Host "[colabwithgemini] Installing VS Code sidebar extension..."
    code --install-extension $Vsix --force | Out-Host
}

Write-Host "[colabwithgemini] Done! Restart/reload Antigravity to load the updated plugin."
