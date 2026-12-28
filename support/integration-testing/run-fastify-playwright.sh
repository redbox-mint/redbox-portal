#!/usr/bin/env bash
set -euo pipefail

# Use only an already prepared image project. The lifecycle owner retains it.
cd "$(dirname "$0")/../.."
: "${RBPORTAL_IMAGE:?Select the prepared test image}"
: "${COMPOSE_PROJECT_NAME:?Select the dedicated redbox-playwright project}"
[[ "$COMPOSE_PROJECT_NAME" =~ ^redbox-playwright-[a-z0-9][a-z0-9_-]*$ ]]
export RBPORTAL_PLAYWRIGHT_HOST="${RBPORTAL_PLAYWRIGHT_HOST-fastify}"
node support/integration-testing/playwright-host.cjs
port="${RBPORTAL_PLAYWRIGHT_PORT:-1500}"
published="${PLAYWRIGHT_BASE_URL:-http://localhost:$port}"
[[ "${REDBOX_PORTAL_APP_URL:-$published}" == "$published" ]]
[[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] && ((port <= 65535)) || {
  echo 'Invalid Playwright publication port.' >&2
  exit 2
}
if [[ "$published" != "http://localhost:$port" && "$published" != "http://127.0.0.1:$port" ]]; then
  echo 'Playwright publication must use HTTP on localhost or 127.0.0.1 with the configured port.' >&2
  exit 2
fi
compose=(docker compose -p "$COMPOSE_PROJECT_NAME"
  -f support/integration-testing/docker-compose.playwright.yml
  -f support/integration-testing/docker-compose.fastify-browser.yml --profile ci)
container="$("${compose[@]}" ps -q redboxportal)"
[[ -n "$container" && "$container" != *$'\n'* ]]
[[ "$(docker inspect --format '{{.State.Running}} {{.State.Health.Status}}' "$container")" == 'true healthy' ]]
[[ "$(docker inspect --format '{{.Image}}' "$container")" == "$(docker image inspect --format '{{.Id}}' "$RBPORTAL_IMAGE")" ]]
mkdir -p .tmp/playwright/logs
rm -f .tmp/playwright/logs/observed-host.json
docker logs "$container" 2>&1 | node support/integration-testing/playwright-host.cjs --assert-started

# Probe only the Compose loopback publication. Ignore curl configuration,
# proxies and DNS, and never follow redirects to a different destination.
curl --disable --noproxy '*' --fail --silent --show-error --max-time 20 \
  --resolve "localhost:$port:127.0.0.1" "$published/default/rdmp/home" >/dev/null

# CI's unfiltered runner performs the real collection, every harness probe and
# complete one-worker, zero-retry suite with the service DNS and Mongo inputs.
# Never pass a synthetic CLI flag that would turn off its no-argument probes.
if (($#)); then
  echo 'Full acceptance takes no filters. Run isolated visual checks separately.' >&2
  exit 2
fi
exec "${compose[@]}" run --rm --no-deps playwright
