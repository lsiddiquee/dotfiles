#!/usr/bin/env bash
set -euo pipefail

mode="${AGENT_CANVAS_INSTALL:-auto}"
case "${mode}" in
  0) echo "==> agent canvas: disabled by AGENT_CANVAS_INSTALL=0"; exit 0 ;;
  auto|1) ;;
  *) echo "ERROR: AGENT_CANVAS_INSTALL must be auto, 1 or 0" >&2; exit 1 ;;
esac

extension_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cli="${AGENT_CANVAS_VSCODE_CLI:-code}"
for executable in node npm "${cli}"; do
  if ! command -v "${executable}" >/dev/null 2>&1; then
    echo "==> agent canvas: '${executable}' unavailable; Markdown/chat review remains available."
    echo "    Retry: bash ${extension_dir}/install.sh (Node 22+, npm and VS Code CLI required)."
    if [[ "${mode}" == 1 ]]; then exit 1; fi
    exit 0
  fi
done
if [[ "$(node -p "Number(process.versions.node.split('.')[0]) >= 22")" != true ]]; then
  echo "==> agent canvas: Node 22+ required; Markdown/chat review remains available."
  if [[ "${mode}" == 1 ]]; then exit 1; fi
  exit 0
fi

cd "${extension_dir}"
version="$(node -p "require('./package.json').version")"
fingerprint="$(find src examples package.json package-lock.json build.mjs .vscodeignore README.md install.sh -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum)"
host_id="$(printf '%s\n' "$(command -v "${cli}")" "$("${cli}" --version)" | sha256sum)"
stamp="${XDG_CACHE_HOME:-${HOME}/.cache}/agent-canvas/${host_id%% *}"
installed="$("${cli}" --list-extensions --show-versions)"
if [[ -f "${stamp}" && "$(<"${stamp}")" == "${fingerprint}" ]]; then
  while IFS= read -r entry; do
    if [[ "${entry}" == "lsiddiquee.agent-canvas@${version}" ]]; then
      echo "==> agent canvas: installed source is unchanged (${version})"
      exit 0
    fi
  done <<< "${installed}"
fi

echo "==> agent canvas: building and installing ${version}"
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run package
# The renamed predecessor registers the same legacy tool name, so both cannot stay installed.
if grep -q '^lsiddiquee\.model-review@' <<< "${installed}"; then
  echo "==> agent canvas: replacing the earlier lsiddiquee.model-review extension"
  "${cli}" --uninstall-extension lsiddiquee.model-review
fi
"${cli}" --install-extension "${extension_dir}/agent-canvas.vsix" --force
mkdir -p "$(dirname "${stamp}")"
printf '%s\n' "${fingerprint}" > "${stamp}"
echo "==> agent canvas: installed. Reload VS Code, then run 'Agent Canvas: Open Review Example'."
