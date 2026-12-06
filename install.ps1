# Install or upgrade Colab With Gemini (Windows PowerShell)
$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$PluginSrc = Join-Path $RepoRoot "plugin"
$InstallerPy = Join-Path $PluginSrc "scripts\install_plugin.py"
$PluginDst = Join-Path $env:USERPROFILE ".gemini\config\plugins\colabwithgemini"

function Find-WorkingPython {
    foreach ($cand in @("python", "python3")) {
        $cmd = Get-Command $cand -ErrorAction SilentlyContinue
        if ($cmd) {
            try {
                $ver = & $cmd.Source --version 2>&1
                if ($LASTEXITCODE -eq 0 -and ($ver -match "^Python\s")) {
                    return $cmd.Source
                }
            } catch {
                continue
            }
        }
    }
    return $null
}

$PyExe = Find-WorkingPython
if ($PyExe -and (Test-Path $InstallerPy)) {
    Write-Host "[colabwithgemini] Installing via $PyExe ($InstallerPy)..."
    & $PyExe $InstallerPy --workspace $RepoRoot
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    Write-Host "[colabwithgemini] Installing Antigravity plugin to $PluginDst..."
    New-Item -ItemType Directory -Path (Split-Path -Parent $PluginDst) -Force | Out-Null
    Copy-Item -Recurse -Force $PluginSrc $PluginDst
    if (Get-Command agy -ErrorAction SilentlyContinue) {
        agy plugin validate $PluginDst --strict | Out-Host
        agy plugin enable colabwithgemini | Out-Host
    }
}

$Vsix = Join-Path $RepoRoot "ui-extension\colabwithgemini-ui-2.0.0.vsix"
if ((Test-Path $Vsix) -and (Get-Command code -ErrorAction SilentlyContinue)) {
    Write-Host "[colabwithgemini] Installing VS Code sidebar extension..."
    code --install-extension $Vsix --force | Out-Host
}

Write-Host "[colabwithgemini] Done! Restart/reload Antigravity to load the updated plugin."
