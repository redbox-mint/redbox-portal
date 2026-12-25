#!/usr/bin/env bash
# Run the migrated integration suites against the production Express
# composition. Its explicit test config must select disposable prepared databases.
set -euo pipefail
if [[ "$0" == /mnt/source/* ]]; then
  export RBPORTAL_MOCHA_LAYOUT=mount
  state=/mnt/source/support/integration-testing/playwright-build-state.cjs
  work=$(node "$state" stage mocha)
  [[ "$work" =~ ^/tmp/redbox-portal-[[:alnum:]]+$ && -d "$work" && ! -L "$work" ]]
  cd "$work"
  export REDBOX_APPLICATION_CONFIG="$PWD/support/integration-testing/express-integration.config.cjs"
  ln -s /mnt/source/support/resources/development/bootstrap-data bootstrap-data
  mkdir -p .tmp/junit
  ln -s /mnt/junit .tmp/junit/backend-mocha
else
  [[ ${RBPORTAL_MOCHA_LAYOUT:-image} == image ]]
  cd "$(dirname "$0")/../.."
fi
export NODE_ENV=integrationtest TS_NODE_PROJECT=tsconfig.json TS_NODE_TRANSPILE_ONLY=true
export TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","moduleResolution":"node","esModuleInterop":true}'
export RBPORTAL_COVERAGE_DIR=${RBPORTAL_COVERAGE_DIR:-/tmp/coverage/mocha}
report=.tmp/junit/backend-mocha/backend-mocha.xml
mkdir -p "$RBPORTAL_COVERAGE_DIR"
rm -f "$RBPORTAL_COVERAGE_DIR/lcov.info"
if [[ ${CI:-false} == true ]]; then
  mkdir -p "$(dirname "$report")"
  rm -f "$report"
fi
# Explicit arguments take precedence over the environment for targeted work.
# A full run requires a distinct migrated suite at every relative legacy path.
if [[ $# == 0 ]]; then
  if [[ -n ${RBPORTAL_MOCHA_TEST_PATHS:-} ]]; then
    read -r -a selected_test_paths <<< "${RBPORTAL_MOCHA_TEST_PATHS//$'\n'/ }"
    (( ${#selected_test_paths[@]} )) || exit 1
    set -- "${selected_test_paths[@]}"
  else
    (
      unset GLOBIGNORE
      shopt -s globstar nullglob dotglob
      for entry in test test/integration test/express test/{integration,express}/**/*; do
        [[ ! -L "$entry" ]] || { echo "Linked suite path $entry" >&2; exit 1; }
      done
      legacy=(test/integration/**/*.test.ts)
      migrated=(test/express/**/*.test.ts)
      (( ${#legacy[@]} > 0 )) || { echo 'No comparison suites' >&2; exit 1; }
      lookup=services/PortalLookupScope.test.ts
      [[ ! -e "test/integration/$lookup" ]] || { echo 'Lookup must be Express-only' >&2; exit 1; }
      for file in "${legacy[@]}" "${migrated[@]}"; do
        [[ -f "$file" && ! -L "$file" ]] || { echo "Invalid suite $file" >&2; exit 1; }
      done
      # Reject hard links even when the other name lies outside the suite trees.
      links=$(stat -c '%h' -- "${legacy[@]}" "${migrated[@]}") || exit 1
      while IFS= read -r count; do
        [[ "$count" == 1 ]] || { echo 'Aliased Mocha suite' >&2; exit 1; }
      done <<< "$links"
      expected=("test/express/$lookup")
      for file in "${legacy[@]}"; do
        expected+=("test/express/${file#test/integration/}")
      done
      for target in "${expected[@]}"; do
        [[ -f "$target" && ! -L "$target" ]] || {
          echo "Missing independent migrated suite $target" >&2
          exit 1
        }
      done
      (( ${#expected[@]} == ${#migrated[@]} )) || { echo 'Unexpected Express suites' >&2; exit 1; }
    )
    set -- 'test/express/**/*.test.ts'
  fi
fi
if [[ ${RBPORTAL_MOCHA_LAYOUT:-image} == mount ]]; then
  (
    # Compilers need more heap than the running portal. Keep its runtime limit.
    export NODE_OPTIONS=--max-old-space-size=4096
    npm ci --include=dev --ignore-scripts --strict-peer-deps --no-audit
    # Install the shared compiler config and toolchain before any workspace build.
    # The tools themselves import Core declarations and must compile after Core.
    workspaces=(redbox-dev-tools agenda-sqs-backend raido rva-registry sails-ng-common redbox-core redbox-mcp sails-hook-redbox-storage-mongo redbox-hook-dev sails-hook-redbox-pdfgen)
    for workspace in "${workspaces[@]}"; do
      (
        cd "packages/$workspace"
        npm ci --include=dev --ignore-scripts --strict-peer-deps --no-audit
      )
    done
    [[ -f packages/redbox-dev-tools/config/tsconfig.base.json ]]
    [[ -f packages/redbox-dev-tools/node_modules/@tsconfig/node24/tsconfig.json ]]
    prepare_package() (
      cd "packages/$1"
      rm -rf dist
      npm run "$2"
    )
    prepare_package agenda-sqs-backend build
    prepare_package raido build
    prepare_package rva-registry build
    prepare_package sails-ng-common compile
    (cd packages/redbox-core && npm run check:prisma)
    prepare_package redbox-core build
    [[ -s packages/redbox-core/dist/index.d.ts && -s packages/redbox-core/dist/index.js ]]
    prepare_package redbox-mcp build
    prepare_package redbox-dev-tools build
    [[ -s packages/redbox-dev-tools/dist/bin/run-hook-tsc.js ]]
    prepare_package sails-hook-redbox-storage-mongo build
    prepare_package redbox-hook-dev build
    prepare_package sails-hook-redbox-pdfgen compile
    node_modules/.bin/tsc -p tsconfig.json
    # The test image omits these workspace copies so the portal shares driver types.
    # Move only the disposable stage's copies after compiling standalone packages.
    [[ "$PWD" == "$work" && "$work" == /tmp/redbox-portal-* ]]
    for workspace in redbox-core redbox-mcp sails-hook-redbox-storage-mongo; do
      for module in mongodb bson; do
        local_module="packages/$workspace/node_modules/$module"
        if [[ -e "$local_module" ]]; then
          mv "$local_module" ".standalone-$workspace-$module"
        fi
      done
    done
    node -e '
      const { createRequire } = require("node:module");
      const { resolve } = require("node:path");
      const assert = require("node:assert/strict");
      for (const name of ["redbox-core", "redbox-mcp", "sails-hook-redbox-storage-mongo"]) {
        const local = createRequire(resolve("packages", name, "package.json"));
        for (const driver of ["mongodb", "bson"]) assert.equal(local.resolve(driver), require.resolve(driver));
      }
      for (const pkg of ["@researchdatabox/redbox-core/portal", "@researchdatabox/sails-ng-common",
          "redoc/package.json", "ts-node/register", "saxes", "mocha", "nyc"]) require.resolve(pkg);
    '
    npm run webpack
  )
fi
if [[ ${CI:-false} == true ]]; then
  node support/integration-testing/verify-mocha-reports.cjs preflight
fi
npm run test:named-query:types
node app.express.cjs --maintenance=indexes:ensure
coverage_dir="${RBPORTAL_COVERAGE_DIR:-/tmp/coverage/mocha}"
nyc_output="${NYC_OUTPUT:-/tmp/nyc_output_mocha}"
mkdir -p "$coverage_dir" "$nyc_output"
debug=()
if [[ -n ${RBPORTAL_REMOTE_DEBUG:-} ]]; then
  debug+=("--inspect=${RBPORTAL_REMOTE_DEBUG}")
fi
node_modules/.bin/nyc \
  --temp-dir "$nyc_output" --cache-dir "$nyc_output/cache" --report-dir "$coverage_dir" \
  --reporter=lcov --exclude-after-remap=false \
  node "${debug[@]}" --no-experimental-strip-types -r ts-node/register -r ./test/helpers/compiledCore.cjs \
  node_modules/mocha/bin/mocha.js --fail-zero --config test/integration/.mocharc.js \
  test/express.bootstrap.test.cjs "$@"


if [[ ${CI:-false} == true ]]; then
  node support/integration-testing/verify-mocha-reports.cjs verify
fi
