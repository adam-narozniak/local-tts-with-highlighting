#!/usr/bin/env bash
set -euo pipefail

# Publish only the unpacked extension, leaving source files and other dist
# artifacts in the primary checkout alone.
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"
common_dir="$(git -C "$repo_root" rev-parse --git-common-dir)"
case "$common_dir" in
  /*) ;;
  *) common_dir="$repo_root/$common_dir" ;;
esac
common_dir="$(cd "$common_dir" && pwd -P)"

if [[ "$(basename "$common_dir")" != ".git" ]]; then
  echo "Cannot infer the primary checkout from Git common directory: $common_dir" >&2
  exit 1
fi
primary_root="$(dirname "$common_dir")"
extension_path="$(node "$script_dir/extension-paths.js")"
source_dist="$repo_root/$extension_path"
target_dist="$primary_root/$extension_path"

if [[ ! -f "$source_dist/manifest.json" ]]; then
  echo "Extension build is missing: $source_dist. Run npm run build:extension first." >&2
  exit 1
fi

if [[ "$repo_root" == "$primary_root" ]]; then
  echo "Already built in the primary checkout: $source_dist"
  exit 0
fi

if ! command -v rsync >/dev/null 2>&1; then
  echo "rsync is required to sync the extension." >&2
  exit 1
fi

# Do not let a symlink redirect --delete outside the generated extension.
if [[ -L "$primary_root/dist" || -L "$target_dist" ]]; then
  echo "Refusing to sync into a symlinked destination: $target_dist" >&2
  exit 1
fi
mkdir -p "$target_dist"
rsync -a --delete --checksum --exclude ".DS_Store" "$source_dist/" "$target_dist/"
echo "Synced extension to $target_dist"
echo "Reload the extension at chrome://extensions, then refresh the reader page."
