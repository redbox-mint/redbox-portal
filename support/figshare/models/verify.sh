#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
quint=./node_modules/.bin/quint
java -version
"$quint" --version
"$quint" run Recovery.qnt --backend=typescript --seed=1234 --invariant=safe --max-samples=500 --verbosity=1
# Cache only the release archive. Verify it on every run before unpacking into
# a private Quint home, including when CircleCI restored a shared cache.
version=0.62.4
sha256=8ac8488422c30d552735bae11b92a2d014d8e02e8608702acc08f9a2d8a9abb2
cache=${XDG_CACHE_HOME:-"$HOME/.cache"}/figshare-model
archive="$cache/apalache-$version.tgz"
work=$(mktemp -d)
if [[ -z "${FIGSHARE_MODEL_KEEP_WORK:-}" ]]; then
  trap 'rm -rf "$work"' EXIT
fi
export QUINT_HOME="$work/quint"
dist="$QUINT_HOME/apalache-dist-$version"
mkdir -p "$cache" "$dist"
if [[ ! -f "$archive" ]]; then
  curl -fsSL --retry 3 --max-time 120 "https://github.com/apalache-mc/apalache/releases/download/v$version/apalache.tgz" -o "$work/download"
  mv "$work/download" "$archive"
fi
echo "$sha256  $archive" | sha256sum -c -
tar -xzf "$archive" -C "$dist"
test -x "$dist/apalache/bin/apalache-mc"
log="$work/verify.log"
verify() {
  echo "Checking $model.qnt $*"
  timeout 180 "$quint" verify "$model.qnt" --backend=tlc --apalache-version="$version" "$@" 2>&1 | tee "$log"
}
model=Recovery
checkSafety() {
  verify --invariant=safe "$@"
  grep -q 'Model checking completed. No error has been found' "$log"
  grep -q '0 states left on queue' "$log"
}
checkSafety --temporal=progress
grep -q 'Finished checking temporal properties' "$log"

# A failed tool, timeout or unrelated counterexample is never a witness.
witness() {
  local invariant=$1
  shift
  if verify --invariant="$invariant" "$@"; then
    echo "Expected a counterexample to $invariant" >&2
    exit 1
  fi
  grep -q 'Error: Invariant .* is violated' "$log"
  grep -q 'error: found a counterexample' "$log"
}
witness noDuplicates --step=unsafeStep
grep -q '<abandon ' "$log"
grep -Eq 'drafts = \{1, 2\}' "$log"
witness neverRecovered
witness neverStuck

checkModel() {
  local model=$1 property
  "$quint" test "$model.qnt" --backend=typescript --seed=1234
  checkSafety
  shift
  for property in "$@"; do
    witness "$property" --step=unsafeStep
  done
}
checkModel Publish atomicPublication noFalseConfirmation noDuplicateReset
checkModel Handover metadataCurrent filePresent
checkModel Cleanup preserveSelection
checkModel Preview atMostOnce noInvalidatedWrite
