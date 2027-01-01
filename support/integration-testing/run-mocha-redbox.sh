#!/usr/bin/env bash
# Run the existing application integration suite against the production Fastify
# composition. Its explicit test config must select disposable prepared databases.
set -euo pipefail
cd "$(dirname "$0")/../.."
export NODE_ENV=integrationtest
npm run test:mocha:compile
if [[ $# == 0 ]]; then
  if [[ -n ${RBPORTAL_MOCHA_TEST_PATHS:-} ]]; then
    read -r -a selected_test_paths <<< "${RBPORTAL_MOCHA_TEST_PATHS//$'\n'/ }"
    set -- "${selected_test_paths[@]}"
  else
    set -- 'test/integration/**/*.test.ts'
  fi
fi
# Expand each selector using Mocha's file discovery before choosing its emit.
selection="$(node support/integration-testing/mocha-compiled-selectors.cjs "$@")"
mapfile -t compiled_tests <<< "$selection"
node app.mjs --maintenance=indexes:ensure
coverage_dir="${RBPORTAL_COVERAGE_DIR:-/tmp/coverage/mocha}"
nyc_output="${NYC_OUTPUT:-/tmp/nyc_output_mocha}"
mkdir -p "$coverage_dir" "$nyc_output"
exec node_modules/.bin/nyc --no-clean \
  --temp-dir "$nyc_output" --cache-dir "$nyc_output/cache" --report-dir "$coverage_dir" \
  --reporter=lcov --exclude-after-remap=false \
  node --enable-source-maps \
  node_modules/mocha/bin/mocha.js --config test/integration/.mocharc.js \
  .tmp/integration-tests/test/fastify.bootstrap.test.cjs "${compiled_tests[@]}"
