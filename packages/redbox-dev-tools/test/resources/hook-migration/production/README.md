# Two-step production smoke test

Use a matching released CLI, core and portal image. Run from this directory
after installing the CLI on PATH. The test uses only synthetic fixtures.
Do not attach existing databases or deployment volumes.

```sh
work=$(mktemp -d)
redbox-dev-tools init @org/client --directory "$work/hook" --hook-name client
redbox-dev-tools migrate-hook plan --from ../two-step/old --v4-base ../two-step/base --to "$work/hook" --out "$work/review"
redbox-dev-tools migrate-hook apply --plan "$work/review/plan.json"
(cd "$work/hook" && npm install --ignore-scripts)
redbox-dev-tools migrate-hook verify --plan "$work/review/plan.json"
docker build -t redbox-migration-t2:test "$work/hook"
export COMPOSE_PROJECT_NAME="hook-test-$$"
docker compose run --rm portal
docker compose run --rm portal
docker compose down -v
```

Both runs must skip shim regeneration. The first lift seeds the empty database.
The second uses the existing rows. Each creates a draft, attempts a forbidden
transition and a submission missing the required title, and then persists a
valid transition. The harness disables network vocabulary imports and uses
an isolated session secret. It does not exercise an upgrade from v4 data.
