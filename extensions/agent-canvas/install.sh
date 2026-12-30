#!/usr/bin/env bash
#
# install.sh
# Install the Agent Canvas VS Code extension from its GitHub release, or build it from source.
# AGENT_CANVAS_INSTALL: auto (default) and 1 use the release for this package version and fall back to a
# source build when none exists; source always builds locally; 0 skips. 1 fails instead of skipping.

set -euo pipefail

extension_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mode="${AGENT_CANVAS_INSTALL:-auto}"
cli="${AGENT_CANVAS_VSCODE_CLI:-code}"
repo="${AGENT_CANVAS_REPO:-lsiddiquee/dotfiles}"
version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "${extension_dir}/package.json")"
installed=""

log() { echo "==> agent canvas: $*"; }

unavailable() {
  log "$1; Markdown/chat review remains available."
  echo "    Retry: bash ${extension_dir}/install.sh"
  if [[ "${mode}" == 1 ]]; then exit 1; fi
  exit 0
}

install_vsix() {
  # The renamed predecessor registers the same legacy tool name, so both cannot stay installed.
  if grep -q '^lsiddiquee\.model-review@' <<< "${installed}"; then
    log "replacing the earlier lsiddiquee.model-review extension"
    "${cli}" --uninstall-extension lsiddiquee.model-review
  fi
  "${cli}" --install-extension "$1" --force
  log "installed ${version}. Reload VS Code, then run 'Agent Canvas: Open Review Example'."
}

install_release() {
  local tag="agent-canvas-v${version}" asset="agent-canvas-${version}.vsix" download
  local base="https://github.com/${repo}/releases/download/${tag}"
  command -v curl >/dev/null 2>&1 || return 1
  download="$(mktemp -d)"
  trap "rm -rf '${download}'" EXIT
  if ! curl -fsSL -o "${download}/${asset}" "${base}/${asset}" ||
     ! curl -fsSL -o "${download}/${asset}.sha256" "${base}/${asset}.sha256"; then
    return 1
  fi
  if ! (cd "${download}" && sha256sum --check --status "${asset}.sha256"); then
    echo "ERROR: checksum mismatch for ${base}/${asset}" >&2
    exit 1
  fi
  log "installing release ${tag}"
  install_vsix "${download}/${asset}"
}

install_source() {
  local executable fingerprint host_id stamp
  for executable in node npm; do
    command -v "${executable}" >/dev/null 2>&1 || unavailable "'${executable}' unavailable for a source build"
  done
  if [[ "$(node -p "Number(process.versions.node.split('.')[0]) >= 22")" != true ]]; then
    unavailable "Node 22+ required for a source build"
  fi
  cd "${extension_dir}"
  fingerprint="$(find src examples package.json package-lock.json build.mjs .vscodeignore README.md install.sh -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum)"
  host_id="$(printf '%s\n' "$(command -v "${cli}")" "$("${cli}" --version)" | sha256sum)"
  stamp="${XDG_CACHE_HOME:-${HOME}/.cache}/agent-canvas/${host_id%% *}"
  if [[ -f "${stamp}" && "$(<"${stamp}")" == "${fingerprint}" ]] &&
     grep -qx "lsiddiquee\.agent-canvas@${version}" <<< "${installed}"; then
    log "installed source is unchanged (${version})"
    return
  fi
  log "building and installing ${version} from source"
  npm ci --ignore-scripts --no-audit --no-fund
  npm test
  npm run package
  install_vsix "${extension_dir}/agent-canvas.vsix"
  mkdir -p "$(dirname "${stamp}")"
  printf '%s\n' "${fingerprint}" > "${stamp}"
}

main() {
  case "${mode}" in
    0) log "disabled by AGENT_CANVAS_INSTALL=0"; exit 0 ;;
    auto|1|source) ;;
    *) echo "ERROR: AGENT_CANVAS_INSTALL must be auto, 1, source or 0" >&2; exit 1 ;;
  esac
  [[ -n "${version}" ]] || { echo "ERROR: cannot read version from ${extension_dir}/package.json" >&2; exit 1; }
  command -v "${cli}" >/dev/null 2>&1 || unavailable "VS Code CLI '${cli}' unavailable"
  installed="$("${cli}" --list-extensions --show-versions)"
  if [[ "${mode}" != source ]]; then
    if grep -qx "lsiddiquee\.agent-canvas@${version}" <<< "${installed}"; then
      log "${version} is already installed"
      exit 0
    fi
    if install_release; then exit 0; fi
    log "no downloadable release for ${version}; building from source"
  fi
  install_source
}

main "$@"
