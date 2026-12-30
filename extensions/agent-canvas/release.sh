#!/usr/bin/env bash
#
# release.sh
# Build, test and publish the Agent Canvas VSIX as a GitHub release asset.
# Run locally with gh authenticated, or from the release workflow on an agent-canvas-v* tag.

set -euo pipefail

main() {
  local extension_dir version tag asset
  extension_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  cd "${extension_dir}"
  version="$(node -p "require('./package.json').version")"
  tag="agent-canvas-v${version}"
  asset="agent-canvas-${version}.vsix"

  command -v gh >/dev/null 2>&1 || { echo "ERROR: gh CLI is required" >&2; exit 1; }
  if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
    if [[ "${GITHUB_REF_NAME:-}" != "${tag}" ]]; then
      echo "ERROR: tag ${GITHUB_REF_NAME:-<none>} does not match package version ${version} (${tag})" >&2
      exit 1
    fi
  else
    if [[ -n "$(git status --porcelain -- .)" ]]; then
      echo "ERROR: commit extension changes before releasing" >&2
      exit 1
    fi
    git fetch --quiet origin
    if [[ -z "$(git branch -r --contains HEAD)" ]]; then
      echo "ERROR: push HEAD before releasing; the release tag must point at a published commit" >&2
      exit 1
    fi
    if gh release view "${tag}" >/dev/null 2>&1; then
      echo "ERROR: release ${tag} already exists; bump the version in package.json" >&2
      exit 1
    fi
  fi

  echo "==> agent canvas release: building ${version}"
  npm ci --ignore-scripts --no-audit --no-fund
  npm test
  npm run test:ui
  npm run package
  rm -rf release
  mkdir release
  cp agent-canvas.vsix "release/${asset}"
  (cd release && sha256sum "${asset}" > "${asset}.sha256")

  if gh release view "${tag}" >/dev/null 2>&1; then
    gh release upload "${tag}" "release/${asset}" "release/${asset}.sha256" --clobber
  else
    gh release create "${tag}" "release/${asset}" "release/${asset}.sha256" \
      --target "$(git rev-parse HEAD)" --title "Agent Canvas ${version}" \
      --notes "Install: bash extensions/agent-canvas/install.sh, or download ${asset} and run: code --install-extension ${asset}"
  fi
  echo "==> agent canvas release: published ${tag}"
}

main "$@"
