#!/usr/bin/env bash
set -euo pipefail

shared_source="${1:?Usage: install-brain-shared.sh BUNDLED_SHARED_DIR BRAIN_DIR}"
brain_dir="${2:?Usage: install-brain-shared.sh BUNDLED_SHARED_DIR BRAIN_DIR}"
test -s "$shared_source/package.json"
test -s "$shared_source/dist/index.js"
test -s "$shared_source/dist/index.d.ts"

scope="$brain_dir/node_modules/@my-agent"
target="$scope/shared"
mkdir -p "$scope"
staging=$(mktemp -d "$scope/.shared-install.XXXXXX")
trap 'rm -rf -- "$staging"' EXIT
mkdir "$staging/new"
cp -R -- "$shared_source/package.json" "$shared_source/dist" "$staging/new/"

if [[ -e "$target" || -L "$target" ]]; then
  mv -T -- "$target" "$staging/previous"
fi
if ! mv -T -- "$staging/new" "$target"; then
  if [[ -e "$staging/previous" || -L "$staging/previous" ]]; then
    mv -T -- "$staging/previous" "$target" || trap - EXIT
  fi
  exit 1
fi
