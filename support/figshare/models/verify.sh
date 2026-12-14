#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
quint=./node_modules/.bin/quint
java -version
"$quint" --version
"$quint" run Recovery.qnt --backend=typescript --seed=1234 --invariant=safe --max-samples=500 --verbosity=1
log=$(mktemp)
trap 'rm -f "$log"' EXIT
verify() {
  timeout 180 "$quint" verify Recovery.qnt --backend=tlc --apalache-version=0.62.4 "$@" 2>&1 | tee "$log"
}
verify --invariant=safe --temporal=progress
grep -q 'Model checking completed. No error has been found' "$log"
grep -q 'Finished checking temporal properties' "$log"
grep -q '0 states left on queue' "$log"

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
