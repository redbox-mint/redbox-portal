#!/usr/bin/env bash

set -euo pipefail
set -o xtrace

if [[ "$0" == /mnt/source/* ]]; then
  source_tools=/mnt/source/support/integration-testing
  work=$(node "$source_tools/playwright-build-state.cjs" stage mocha)
  [[ "$work" =~ ^/tmp/redbox-portal-[[:alnum:]]+$ && -d "$work" && ! -L "$work" ]]
  node "$source_tools/comparison.cjs" prepare "$work"
  cd "$work"
  ln -s /mnt/source/support/resources/development/bootstrap-data bootstrap-data
  mkdir -p .tmp/junit
  ln -s /mnt/junit .tmp/junit/backend-mocha
else
  cd "$(dirname "$0")/../.."
fi
export NODE_OPTIONS="${NODE_OPTIONS:-} --no-experimental-strip-types"

export RBPORTAL_COVERAGE_DIR=${RBPORTAL_COVERAGE_DIR:-/tmp/coverage/mocha}
report=.tmp/junit/backend-mocha/backend-mocha.xml
mkdir -p "$RBPORTAL_COVERAGE_DIR"
rm -f "$RBPORTAL_COVERAGE_DIR/lcov.info"
if [[ ${CI:-false} == true ]]; then
  mkdir -p "$(dirname "$report")"
  rm -f "$report"
  node support/integration-testing/verify-mocha-reports.cjs preflight
fi

node_cmd=(node --no-experimental-strip-types -r ts-node/register)
export TS_NODE_PROJECT="$PWD/tsconfig.json"
export TS_NODE_TRANSPILE_ONLY=true
export TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","moduleResolution":"node","esModuleInterop":true}'

# Ensure coverage output is writable in CI containers
export RBPORTAL_COVERAGE_DIR=${RBPORTAL_COVERAGE_DIR:-/tmp/coverage/mocha}
mkdir -p "$RBPORTAL_COVERAGE_DIR"
chmod 777 "$RBPORTAL_COVERAGE_DIR" || true

# Ensure nyc writes to a writable directory in CI containers
export NYC_OUTPUT=${NYC_OUTPUT:-/tmp/nyc_output}
mkdir -p "$NYC_OUTPUT"
chmod 777 "$NYC_OUTPUT" || true

test_args=()
if [[ -n "${RBPORTAL_MOCHA_TEST_PATHS:-}" ]]; then
  mapfile -t env_test_args <<< "${RBPORTAL_MOCHA_TEST_PATHS}"
  test_args+=("${env_test_args[@]}")
fi

if [[ ${#@} -gt 0 ]]; then
  test_args+=("$@")
fi

if [[ ${#test_args[@]} -eq 0 ]]; then
  test_args=('test/integration/**/*.test.ts')
fi

# Use only the test image dependency graph, including in the staged mount.
[[ -f node_modules/.redbox-test-image && ! -L node_modules ]]
[[ -x node_modules/.bin/mocha && -x node_modules/.bin/nyc ]]
node -e '
  const assert = require("node:assert/strict");
  const pin = require("./package.json").devDependencies.redoc;
  assert.match(pin, /^\d+\.\d+\.\d+$/);
  assert.equal(require("redoc/package.json").version, pin);
  require.resolve("ts-node/register");
'
npm run webpack

# Keep browser-only packages out of Sails module discovery until exit.
hidden=$(mktemp -d node_modules/.webpack-only.XXXXXXXX)
restore_packages() {
  local status=$? restore_status=0 name
  for name in redoc should; do
    if [[ -e "$hidden/$name" ]]; then
      mv -T "$hidden/$name" "node_modules/$name" || restore_status=$?
    fi
  done
  rmdir "$hidden" || restore_status=$?
  if (( status )); then exit "$status"; fi
  exit "$restore_status"
}
trap restore_packages EXIT
for name in redoc should; do
  if [[ -e node_modules/$name ]]; then
    mv "node_modules/$name" "$hidden/"
  fi
done
# Run the redbox-core loader to generate shims before tests start
# This is crucial because test files require services/models at top-level
echo "Generating shims via redbox-core loader..."
node --no-experimental-strip-types -r ts-node/register -e "
  const { generateAllShims } = require('@researchdatabox/redbox-core');
  generateAllShims(process.cwd(), {
    forceRegenerate: true,
    verbose: true
  }).catch(err => {
    console.error('Shim generation failed:', err);
    process.exit(1);
  });
"

node support/integration-testing/comparison.cjs install
npm run test:named-query:types

bootstrap_test=test/bootstrap.test.ts

mocha_cmd=(node_modules/mocha/bin/mocha.js)
nyc_cmd=(node_modules/.bin/nyc)
if [[ -n "${RBPORTAL_REMOTE_DEBUG:-}" ]]; then
  node_cmd+=(--inspect="${RBPORTAL_REMOTE_DEBUG}")
fi

final_args=("${node_cmd[@]}" "${mocha_cmd[@]}")

mocha_config_args=()
if [[ -f test/integration/.mocharc.js ]]; then
  mocha_config_args+=(--config test/integration/.mocharc.js)
else
  mocha_config_args+=(
    --require ts-node/register
    --require chai
    --extension "ts,js"
    --recursive
    --timeout 30s
    --ui bdd
  )
  if [[ "${CI:-false}" == "true" ]]; then
    mocha_config_args+=(--reporter xunit --reporter-option output=./.tmp/junit/backend-mocha/backend-mocha.xml)
  else
    mocha_config_args+=(--reporter spec)
  fi
fi

"${nyc_cmd[@]}" \
  --temp-dir "$NYC_OUTPUT" \
  --report-dir "$RBPORTAL_COVERAGE_DIR" \
  --reporter=lcov --exclude-after-remap=false \
  "${final_args[@]}" \
  \
  "${mocha_config_args[@]}" \
  --require ./support/integration-testing/comparison.cjs \
  --fail-zero --exit "${bootstrap_test}" "${test_args[@]}"

if [[ ${CI:-false} == true ]]; then
  node support/integration-testing/verify-mocha-reports.cjs verify
fi
