#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_SRC="${REPO_ROOT}/plugin"
PLUGIN_DST="${HOME}/.gemini/config/plugins/colabwithgemini"

echo "[colabwithgemini] Installing Antigravity plugin to ${PLUGIN_DST}..."
rm -rf "${PLUGIN_DST}"
mkdir -p "$(dirname "${PLUGIN_DST}")"
cp -R "${PLUGIN_SRC}" "${PLUGIN_DST}"

if command -v agy >/dev/null 2>&1; then
  echo "[colabwithgemini] Validating & enabling plugin via agy..."
  agy plugin validate "${PLUGIN_DST}" --strict
  agy plugin enable colabwithgemini
else
  echo "[colabwithgemini] Warning: 'agy' CLI not found on PATH; copied plugin files."
fi

VSIX="${REPO_ROOT}/ui-extension/colabwithgemini-ui-2.0.0.vsix"
if [[ -f "${VSIX}" ]] && command -v code >/dev/null 2>&1; then
  echo "[colabwithgemini] Installing VS Code sidebar extension..."
  code --install-extension "${VSIX}" --force
fi

echo "[colabwithgemini] Done! Restart/reload Antigravity to load the updated plugin."
