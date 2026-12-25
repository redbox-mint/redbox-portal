#!/usr/bin/env bash

set -euo pipefail
set -o xtrace

cd /opt/bruno-tests

# Install dependencies for running bruno
rm -f /opt/junit/backend-bruno/backend-bruno-general.xml
npm ci --ignore-scripts --strict-peer-deps --no-audit --no-fund

# Validate the bru syntax
find . \
  -type d \( -name node_modules -o -name environments \) -prune -o \
  -type f -name '*.bru' \
  -exec node validate-bruno-files.js '{}' +

node validate-bruno-files.js --report general - 0 "$@"
tmp=$(mktemp -d /opt/junit/backend-bruno/.bru.XXXXXXXX)
trap 'rm -f "$tmp/report.xml"; rmdir "$tmp" || :' EXIT
rc=0
node_modules/.bin/bru run "$@" \
  --disable-cookies --env int-test --sandbox developer --format junit --bail \
  --output "$tmp/report.xml" || rc=$?
if ! node validate-bruno-files.js --report general "$tmp/report.xml" "$rc" "$@" ||
   ! mv -T "$tmp/report.xml" /opt/junit/backend-bruno/backend-bruno-general.xml; then
  [ "$rc" -ne 0 ] || exit 1
fi
[ "$rc" -eq 0 ] || exit "$rc"
sleep "${BRUNO_POST_SLEEP_SECONDS:-30}"
