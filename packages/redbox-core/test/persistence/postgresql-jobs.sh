#!/usr/bin/env bash
# Run after test:compile. The container owns all data used by the retention sweep.
set -euo pipefail
cd "$(dirname "$0")/../.."
container="redbox-prisma-jobs-$$"
password="$(node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))")"
trap 'timeout 60 docker rm -fv "$container" >/dev/null 2>&1 || true' EXIT
timeout 120 docker run -d --name "$container" --memory=1024m -p 127.0.0.1::5432 \
  -e POSTGRES_DB=redbox_prisma_test -e POSTGRES_PASSWORD="$password" \
  postgres:17.7-alpine@sha256:bb377b7239d2774ac8cc76f481596ce96c5a6b5e9d141f6d0a0ee371a6e7c0f2 >/dev/null
for attempt in {1..60}; do
  if timeout 5 docker exec "$container" pg_isready -h localhost -U postgres -d redbox_prisma_test >/dev/null; then break; fi
  if [[ "$attempt" == 60 ]]; then exit 1; fi
  sleep 1
done
run_sql() {
  timeout 60 docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d redbox_prisma_test
}
for migration in ../redbox-prisma-postgres/migrations/*.sql; do
  run_sql < "$migration"
  if [[ "$migration" == */018-record-harvest-source.sql ]]; then
    # Exercise 019 on an existing deployment with history and summary counters.
    run_sql <<'SQL'
INSERT INTO redbox.harvestrun (_id, "sourceRunId", "brandId", "recordType", "sourceName", "totalProcessed")
VALUES ('000000000000000000000019', 'before-019', 'existing', 'data', 'migration', 42);
SQL
  fi
done
run_sql <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM redbox.harvestrun WHERE "sourceRunId" = 'before-019'
    AND "totalProcessed" = 42 AND "activeSubmissions" = 0 AND "historyRetention" IS NULL) THEN
    RAISE EXCEPTION 'Harvest migration did not preserve the existing run';
  END IF;
END $$;
DELETE FROM redbox.harvestrun WHERE "sourceRunId" = 'before-019';
SQL

port=$(docker port "$container" 5432/tcp | cut -d: -f2)
export REDBOX_PRISMA_POSTGRESQL_TEST_URL="postgresql://postgres:${password}@127.0.0.1:${port}/redbox_prisma_test"
unset HARVEST_MONGO_TEST_URL HTTP_PILOT_TEST_MONGO_URL REDBOX_REPORTING_MONGO_URL
export REDBOX_REQUIRED_SUITES=postgresql
timeout 180s ../../node_modules/.bin/mocha --no-config --fail-zero --exit --require chai \
  --require ./dist-test/redbox-core/test/setup.js \
  --require ../../support/build/required-suites.cjs \
  dist-test/redbox-core/test/reporting/ReportingPersistence.test.js \
  dist-test/redbox-core/test/integration/HarvestHistoryRetention.test.js \
  dist-test/redbox-core/test/integration/ExportJobs.test.js \
  dist-test/redbox-core/test/integration/GenerationPersistence.test.js dist-test/redbox-core/test/integration/NamedQueryStorage.test.js dist-test/redbox-core/test/integration/ConfiguredDefinitions.test.js dist-test/redbox-core/test/integration/RecordCollectionStorage.test.js \
  dist-test/redbox-core/test/integration/PostgresqlPrismaPersistence.test.js
