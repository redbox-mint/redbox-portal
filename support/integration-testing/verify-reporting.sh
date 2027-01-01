#!/usr/bin/env bash
# Run the native reporting and MCP suites from a built v6 checkout.
set -euo pipefail
cd "$(dirname "$0")/../.."

core=packages/redbox-core
tests=()
for source in "$core"/test/reporting/*.test.ts; do
  compiled="dist-test/redbox-core/test/reporting/$(basename "$source" .ts).js"
  if [[ ! -f "$core/$compiled" ]]; then
    echo "Compile core tests first with npm --workspace packages/redbox-core run test:compile" >&2
    exit 1
  fi
  tests+=("$compiled")
done

mongo=
output=$(mktemp -d "$PWD/packages/redbox-mcp/.reporting-tests.XXXXXXXX")
cleanup() {
  rm -rf -- "$output"
  if [[ -n "$mongo" ]]; then docker rm -fv "$mongo" >/dev/null; fi
}
trap cleanup EXIT

# Each workspace resolves its own Mocha version. Keep this build separate from
# the workspace test command so an interrupted run cannot leave stale tests.
(
  cd packages/redbox-mcp
  node "$(node -p "require.resolve('typescript/bin/tsc')")" -p tsconfig.test.json --outDir "$output"
)
if [[ -z "${REDBOX_REPORTING_MONGO_URL:-}" ]]; then
  mongo=$(docker run -d -p 127.0.0.1::27017 --memory 1536m \
    mongo:9.0.4@sha256:dc28ed5a9d0fc616903c3f463bb1e53b92b49f441721b91926e87d90bf957ce8 \
    --bind_ip_all --wiredTigerCacheSizeGB 0.25)
  for attempt in {1..40}; do
    if docker exec "$mongo" mongosh --quiet --eval 'quit(db.runCommand({ping:1}).ok?0:1)' >/dev/null 2>&1; then break; fi
    if [[ "$attempt" == 40 ]]; then echo 'MongoDB did not become ready' >&2; exit 1; fi
    sleep 1
  done
  export REDBOX_REPORTING_MONGO_URL="mongodb://$(docker port "$mongo" 27017/tcp)"
fi

(
  cd "$core"
  # The PostgreSQL conformance case has its own migration and teardown runner.
  node "$(node -p "require.resolve('mocha/bin/mocha.js')")" --no-config --fail-zero --forbid-pending \
    --require chai --require ./dist-test/redbox-core/test/setup.js --timeout 30000 \
    --grep '^Portal reporting with PostgreSQL storage ' --invert "${tests[@]}"
)
(
  cd packages/redbox-mcp
  REDBOX_REQUIRED_SUITES=mcp node "$(node -p "require.resolve('mocha/bin/mocha.js')")" \
    --no-config --fail-zero --forbid-pending --timeout 10000 --require ../../support/build/required-suites.cjs \
    "$output"/test/*.test.js
)
