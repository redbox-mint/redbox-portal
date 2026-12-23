#!/usr/bin/env bash
# Supply local client repositories in any order. The working trees are never used.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
number=0
while read -r revision; do
  number=$((number + 1))
  destination=$(printf '%s/%02d' "$scratch" "$number")
  for repo in "$@"; do
    if git -C "$repo" cat-file -e "$revision^{commit}" 2>/dev/null; then
      mkdir "$destination"
      git -C "$repo" archive "$revision" | tar -xf - -C "$destination"
      break
    fi
  done
  if [[ ! -d "$destination" ]]; then
    echo "Missing local revision $revision" >&2
    exit 1
  fi
done < "$here/revisions.txt"
node "$here/../../bin/cli.js" migrate-audit --redact "$scratch"/[0-9][0-9] --output-json "$scratch/result.json"
diff -u "$here/baseline.json" "$scratch/result.json"
echo "Reproduced the migration audit for $number hook snapshots."
