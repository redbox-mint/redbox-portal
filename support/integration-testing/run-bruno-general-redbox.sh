#!/usr/bin/env bash

set -euo pipefail
set -o xtrace

cd /opt/redbox-portal

# Install dependencies when running against a mounted writable checkout.
if [[ -f packages/redbox-core/scripts/prisma-contract.cjs ]]; then
  npm run compile:server
fi

# Remove the output from any previous tests
rm -rf /opt/redbox-portal/coverage/bruno-general/* || true

# Start redbox with code coverage
node_cmd=(node)
if [[ -n "${RBPORTAL_REMOTE_DEBUG:-}" ]]; then
  node_cmd+=(--inspect=0.0.0.0:9876)
fi

# Disposable integration configuration only: prepare indexes explicitly before serving.
node app.express.cjs --maintenance=indexes:ensure

exec node_modules/.bin/nyc --no-clean \
  --report-dir /opt/redbox-portal/coverage/bruno-general \
  --reporter=lcov --exclude-after-remap=false \
  "${node_cmd[@]}" app.integrationtest.js
