#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_SRC="${REPO_ROOT}/plugin"
INSTALLER_PY="${PLUGIN_SRC}/scripts/install_plugin.py"
PLUGIN_DST="${HOME}/.gemini/config/plugins/colabwithgemini"

PY_BIN=""
for cand in python3 python; do
  if command -v "${cand}" >/dev/null 2>&1 && "${cand}" --version >/dev/null 2>&1; then
    PY_BIN="${cand}"
    break
  fi
done

if [[ -n "${PY_BIN}" && -f "${INSTALLER_PY}" ]]; then
  echo "[colabwithgemini] Installing via ${PY_BIN} (${INSTALLER_PY})..."
  "${PY_BIN}" "${INSTALLER_PY}" --workspace "${REPO_ROOT}"
else
  echo "[colabwithgemini] Installing Antigravity plugin to ${PLUGIN_DST}..."
  mkdir -p "$(dirname "${PLUGIN_DST}")"
  cp -R "${PLUGIN_SRC}" "${PLUGIN_DST}"
  if command -v agy >/dev/null 2>&1; then
    agy plugin validate "${PLUGIN_DST}" --strict
    agy plugin enable colabwithgemini
  fi
fi

VSIX="${REPO_ROOT}/ui-extension/colabwithgemini-ui-2.0.0.vsix"
if [[ -f "${VSIX}" ]] && command -v code >/dev/null 2>&1; then
  echo "[colabwithgemini] Installing VS Code sidebar extension..."
  code --install-extension "${VSIX}" --force
fi

echo "[colabwithgemini] Done! Restart/reload Antigravity to load the updated plugin."
