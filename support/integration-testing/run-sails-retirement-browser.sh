#!/usr/bin/env bash
set -euo pipefail
cd /opt/redbox-portal
export NODE_ENV=test
export TS_NODE_PROJECT=packages/redbox-core/test/tsconfig.json
[[ -f packages/sails-hook-redbox-pdfgen/dist/extension.js && -d .tmp/public && -d views ]]
[[ -x node_modules/.bin/playwright && -f packages/redbox-core/test/http/browserPagesHost.ts ]]
[[ "$HTTP_PILOT_TEST_MONGO_URL" == mongodb://127.0.0.1:34903/sr_p4_http ]]
[[ "$HTTP_READ_SOLR_PORT" == 34904 && "$OIDC_TEST_ISSUER" == http://127.0.0.1:18080/realms/redbox ]]
export PUPPETEER_EXECUTABLE_PATH
PUPPETEER_EXECUTABLE_PATH=$(find /ms-playwright -path '*/chrome-linux*/chrome' -type f -print -quit)
[[ -n "$PUPPETEER_EXECUTABLE_PATH" && -x "$PUPPETEER_EXECUTABLE_PATH" ]]
mkdir -p .tmp/playwright/logs
rm -f .tmp/playwright/sr-pages-host.json .tmp/playwright/logs/run-metadata.json
node packages/redbox-core/scripts/package-pages.cjs views .tmp/public .tmp/playwright/installed-pages
node --no-experimental-strip-types -r ts-node/register/transpile-only packages/redbox-core/test/http/browserPagesHost.ts > .tmp/playwright/logs/sr-pages-host.log 2>&1 &
fixture_pid=$!
cleanup() { kill -TERM "$fixture_pid" 2>/dev/null || true; wait "$fixture_pid" || true; }
trap cleanup EXIT
for ((attempt=0;attempt<90;attempt++)); do
  if [[ -f .tmp/playwright/sr-pages-host.json ]]; then break; fi
  if ! kill -0 "$fixture_pid" 2>/dev/null; then cat .tmp/playwright/logs/sr-pages-host.log; exit 1; fi
  sleep 1
done
test -f .tmp/playwright/sr-pages-host.json
bash support/integration-testing/run-playwright.sh --config support/integration-testing/playwright.sails-retirement.config.ts "$@"
