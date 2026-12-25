# ReDBox Automated Tests

This repository uses a mix of testing strategies including unit, integration, and API tests, largely orchestrated via Docker Compose.

## Test Suites

| Command | Type | Description |
|---|---|---|
| `npm run test:mocha` | Backend Unit/Integration | Runs Mocha tests for the backend in a Docker container. |
| `npm run test:bruno` | API / Integration | Runs the core Bruno API collection against the `rbportal` container. |
| `npm run test:bruno:general` | API / Integration | Runs the general Bruno API collection against the `rbportal` container. |
| `npm run test:bruno:oidc` | API / Auth | Specialized Bruno tests for OIDC flows. |
| `npm run test:angular` | Frontend Unit | Runs Angular unit tests using `testDevAngular.sh`. |
| `npm run test:sails-ng-common` | Package Unit | Runs tests for the `sails-ng-common` package. |
| `cd packages/redbox-core && npm test` | Package Unit | Runs core domain, HTTP, contract and tooling tests. |
| `node --test packages/redbox-core/test/qualification/integration-notifications.cjs` | Mongo Integration | Use only a disposable loopback MongoDB with `SR_NOTIFICATIONS_MONGO_URL=mongodb://127.0.0.1:27017/sr_p7_notifications`. Do not supply URL options. |

## Running Tests

For Mocha, both `test:mocha` and `test:mocha:mount` use a staged copy of the
mounted source. The launcher scopes Compose by project prefix and checkout path.
Use disposable test resources. Bruno cleanup can remove volumes.

### 1. Preparation: Compile All Packages

Before running any tests, ensure all local packages and the TypeScript backend are compiled. This is critical as tests rely on the built artifacts of `redbox-core` and `sails-ng-common`.

```bash
# Installs dependencies and compiles all local packages + backend typescript
npm ci --ignore-scripts --strict-peer-deps
npm run compile:all
```

If you only changed backend code in `packages/redbox-core`, `npm run compile:core` is the minimum rebuild step. This matters for mounted Bruno runs because the portal loads `@researchdatabox/redbox-core` from its built `dist` output.

### 2. Backend Unit/Integration Tests (`test:mocha`)

These tests initialize the actual selected Express application in Docker with real MongoDB and providers.

- **Command**: `npm run test:mocha`
- **Details**:
    - `support/integration-testing/mocha-compose.cjs` selects `docker-compose.mocha.express.yml` and the mount service `redboxportal-mount`. The runner loads `test/express.bootstrap.test.cjs` before the TypeScript suites.
    - For a full image run use `npm run test:mocha:ci` with the built test image. Leave filters unset for CI and qualification.
    - For a local selection set `RBPORTAL_MOCHA_TEST_PATHS` to space- or newline-separated `test/express/...test.ts` paths or globs. The npm launcher rejects positional test arguments.
    - Example in Bash or Zsh: `RBPORTAL_MOCHA_TEST_PATHS=$'test/express/services/CacheService.test.ts\ntest/express/services/BrandingService.test.ts' npm run test:mocha:mount`
    - Live network tests are opt-in. Use `RUN_LIVE_INTEGRATION_TESTS=true RBPORTAL_MOCHA_TEST_PATHS=test/express/services/FormVocabularyService.test.ts npm run test:mocha:mount` only with approved endpoints. Supply disposable DOI credentials through `datacite_username`, `datacite_password` and `datacite_doiPrefix`.

Relevant current coverage includes `test/express/services/AdminUserManagementAjax.test.ts`, which verifies the CSRF-backed admin user-management AJAX routes for link-candidate search, linking, linked-account retrieval, disable/enable, and user-audit retrieval.

### 3. API Integration Tests (`test:bruno`)

These tests use **Bruno** to make actual HTTP requests against a running instance of the portal.

- **Commands**: `npm run test:bruno`, `npm run test:bruno:general`, `npm run test:bruno:oidc`
- **Details**:
    - Starts the full application stack (Portal + MongoDB + dependencies).
    - `test:bruno` runs the core Bruno collection.
    - `test:bruno:general` runs the general Bruno collection.
    - `test:bruno:oidc` runs the OIDC authentication flows.
    - Dev mount variants: `test:bruno:general:mount`, `test:bruno:oidc:mount`.
    - Cleanup commands: `test:bruno:clean`, `test:bruno:general:clean`, `test:bruno:oidc:clean`.
    - The core Bruno collection includes user-management requests under `test/bruno/1 - REST API/2 - User Management/`, including create-secondary-user, search-link-candidates, get-user-links, and link-accounts flows for the legacy webservice `/api/users/*` routes.
    - The general/AJAX Bruno collection includes browser-admin user-management coverage under `test/bruno/2 - AJAX calls/1 - Admin User Tests/`, including:
      - create-secondary-user for account linking
      - search-link-candidates
      - link-accounts
      - get-linked-accounts
      - disable-user
      - enable-user
      - get-user-audit

### 4. Frontend Unit Tests (`test:angular`)

Runs standard Angular unit tests (Jasmine/Karma).

- **Command**: `npm run test:angular`
- **Details**:
    - Executes `support/unit-testing/angular/testDevAngular.sh`.
    - Uses ChromeHeadless for browser environment.
    - Generates code coverage reports.

### 5. Package-Specific Tests

Some packages have their own independent test suites.

- **Redbox Core Types**:
  ```bash
  cd packages/redbox-core
  npm test
  ```
  Runs core domain and HTTP tests, including the user-management controller and service coverage for linking, disable/enable logic, and user audit retrieval.

- **Sails-NG-Common**:
  ```bash
  npm run test:sails-ng-common
  ```
  Runs Mocha tests specifically for the shared models package.

## Continuous Integration
Tests are automatically run in CircleCI on every push. API route validation and OpenAPI generation now run in a dedicated `generate-api-docs` job that builds redbox-core first, while the main build job stays focused on linting and runtime image packaging. See `.circleci/config.yml` for the full pipeline definition.

The owned multipart parser waits for all fields and staged writes before
finalization. Optimistic-concurrency text fields such as `expectedDraftRevision`
may appear before or after the file part. The real-HTTP
`StreamingMultipart.test.ts` suite verifies fields on both sides of a file,
backpressure, cancellation and cleanup.

### 6. Playwright regression suite

The Playwright acceptance suite runs Chromium with one worker, zero retries,
locale `en-AU`, and timezone `Australia/Brisbane`. It uses disposable MongoDB,
Solr, Mailpit and a local HTTP stub service. Scenario forms are opt in:
`RBPORTAL_PLAYWRIGHT_SCENARIOS=true` is accepted only in `development` and
`integrationtest` environments.

```bash
# Disposable mounted run (rebuilds current packages and Angular bundles)
npm run test:playwright -- test/playwright/forms/initialisation.spec.ts

# Keep a disposable stack running for manual debugging
npm run test:playwright:up
npm run test:playwright:scenarios
npm run test:playwright:run -- test/playwright/forms/behaviours.spec.ts --grep 'logical row'
npm run test:playwright:clean

# Tested image mode (used by CI)
npm run test:playwright:ci
npm run test:playwright:check-coverage
```

Run `npx playwright install chromium` when running against a persistent host
stack. Reports, traces, screenshots, videos, browser diagnostics and portal /
stub logs are written below `.tmp/playwright`; authentication state is never
saved there. `test:playwright:clean` removes only the Playwright project and
its `.tmp/playwright/attachments` and `.tmp/playwright/email` bind data. A
disposable database reset also removes append-only harvest/audit history and
previously bootstrapped scenario configuration; unsetting the opt-in flag on a
persistent database does not remove those records.

To add a scenario, define a pure entry in
`packages/redbox-hook-dev/src/playwright/catalogue.ts`. The v6 extension declaration then
registers its generated `e2e-` record type, workflow and form. Use the composed
fixtures in `test/playwright/fixtures` and assert visible, persisted behaviour.
When a test fails, inspect the generated `browser-diagnostics.json` and use
`node_modules/.bin/playwright show-trace <trace.zip>` or
`node_modules/.bin/playwright show-report .tmp/playwright/report`.

## Qualification safeguards

Check [historical evidence](../specs/sails-retirement/evidence-summary.md) separately.
Repeat release gates on the exact artifact. Missing-provider skips cannot qualify
a path. Set MongoDB nofile to 64000:64000. Keep staging capacity above the upload
length plus `record.diskSpaceThreshold` (default 10 GiB). A low-space refusal
does not demonstrate a successful upload.

## Documentation checks

From the root run `node --test test/tooling/retirement-docs.test.cjs` before compilation.
After building core and Mongo storage, run `node --test test/docs/retirement-docs.compiled.cjs`.
The latter uses installed local packages, TypeScript and Docker Compose config
validation. No running services or registry access are needed by these examples.

The old `support/acceptance-testing` DLCF/Selenium deployment predates v5. Its
Compose entry now includes the maintained Playwright stack; the old deployment
is retained only as historical retirement evidence. The full current Playwright
collection and assertions remain unchanged. PDF integration/development profiles
load explicit fixture configuration and the locally built `rehearsal` image;
they prepare disposable indexes before starting the sole Express executable.

A freshly generated hook is also exercised in the production portal composition
by `packages/redbox-core/test/qualification/generated-institution.cjs`. Run it
inside the clean test image with a real disposable
`SR_GENERATED_APP_MONGO_URL` ending in `/sr_p8_generated_institution` and a running
Solr selected by `SR_PORTAL_SOLR_PORT`:

```sh
node --test --test-force-exit packages/redbox-core/test/qualification/generated-institution.cjs
```

The check compiles/packs the generated hook, binds concrete module/HTTP/repository
operations, verifies persisted migration/bootstrap writes, serves its public route,
then restarts and checks drain/zero pools. The production-host qualifiers
use `--test-force-exit` as a test-runner policy. All owned shutdown assertions
must still pass. Companion’s daily cleanup timer remains scheduled after stop
but is unreferenced and does not keep Node running. This check uses a synthetic
institution application and does not fill the representative-institution gap.

The Docker `test` stage extends `runtime` with test fixtures and tools.
Qualify startup, health, restart and stop separately on the exact production image.

## Email template tests

The Express session tests in `test/express/services/EmailTemplateService.test.ts` fetch and send CSRF tokens.

The Bruno general runner accepts optional positional request/folder paths (passed to `bru run`), for example `bash support/integration-testing/run-bruno-general.sh "2 - AJAX calls/5 - Email Template Admin"` from the repository root in a prepared container with the collection at `/opt/bruno-tests`. Omit arguments to run the existing full collection.
