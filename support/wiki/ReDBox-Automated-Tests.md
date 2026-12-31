# ReDBox Automated Tests


Source and image integration suites use the production Fastify composition.
Docker Compose supplies disposable services for Mocha, Bruno and Playwright.

## Test Suites

| Command | Type | Description |
|---|---|---|
| `npm run test:mocha` | Backend Unit/Integration | Runs Mocha tests for the backend in a Docker container. |
| `npm run test:bruno:general` | API / Integration | Runs the REST, AJAX, OpenID Connect and general folders (1–4). |
| `npm run test:bruno:oidc` | API / Auth | Checks denied and allowed sign-ins with the OIDC profile (5–6). |
| `npm run test:bruno:s3` | API / Storage | Exercises S3 attachment storage against S3Mock (7). |
| `npm run test:angular` | Frontend Unit | Runs Angular unit tests using `testDevAngular.sh`. |
| `npm run test:sails-ng-common` | Package Unit | Runs tests for the `sails-ng-common` package. |
| `cd packages/redbox-core && npm test` | Package Unit | Runs core domain, native Fastify HTTP, contract and tooling tests. |
| `npm --workspace packages/redbox-core run test:http-integrations:fastify` | HTTP Integration | Includes email templates and saved grids. Set `HTTP_PILOT_TEST_MONGO_URL` ending in `/sr_p4_http` and `HTTP_READ_SOLR_PORT` for disposable MongoDB and Solr services. |

## Running Tests

The Mocha and Bruno commands above use the `:mount` variants, which bind your local source into the portal container. CircleCI runs the corresponding `:ci` scripts with the built test image.

### 1. Preparation: Compile All Packages

Before running any tests, ensure all local packages and the TypeScript backend are compiled. This is critical as tests rely on the built artifacts of `redbox-core` and `sails-ng-common`.

```bash
# Installs dependencies and compiles all local packages + backend typescript
npm ci
npm run compile:all
```

If you only changed backend code in `packages/redbox-core`, `npm run compile:core` is the minimum rebuild step. This matters for mounted Bruno runs because the portal loads `@researchdatabox/redbox-core` from its built `dist` output.

### 2. Backend Unit/Integration Tests (`test:mocha`)

These tests initialize the actual selected Fastify application in Docker with real MongoDB and providers.

- **Command**: `npm run test:mocha`
- **Details**:
    - Spins up a `redboxportal` container defined in `support/integration-testing/docker-compose.mocha.yml`.
    - Always includes the bootstrap test (`test/fastify.bootstrap.test.cjs`).
    - Builds the TypeScript integration project with `tsc -b` and runs Mocha against the JavaScript under `.tmp/integration-tests`. CLI selections and `RBPORTAL_MOCHA_TEST_PATHS` still accept source paths.
    - Live external-network integration tests are disabled by default. Enable them with `RUN_LIVE_INTEGRATION_TESTS=true` when you want to verify real downstream services from a dev environment.
    - DOI live tests use `datacite_username`, `datacite_password`, `datacite_doiPrefix`, and optional `datacite_baseUrl` when you need to point at a different Datacite host.
    - **Fast Mode**: Use `npm run test:mocha:mount` to mount your local source into the container for dev and avoid image rebuilds.
    - **CI Mode**: `npm run test:mocha` runs against the locally built image (the CircleCI path).
    - **Custom Paths**: Provide additional test globs via CLI args or the `RBPORTAL_MOCHA_TEST_PATHS` env var (newline-delimited). Both are combined.
      - Example (Bash/Zsh): `RBPORTAL_MOCHA_TEST_PATHS=$'test/integration/services/CacheService.test.ts\ntest/integration/services/BrandingService.test.ts' npm run test:mocha`
      - Example live run: `RUN_LIVE_INTEGRATION_TESTS=true RBPORTAL_MOCHA_TEST_PATHS="test/integration/services/FormVocabularyService.test.ts" npm run test:mocha:mount`

Relevant current coverage includes `test/integration/services/AdminUserManagementAjax.test.ts`, which verifies the CSRF-backed admin user-management AJAX routes for link-candidate search, linking, linked-account retrieval, disable/enable, and user-audit retrieval.

### 3. API Integration Tests (`test:bruno`)

Run the three Bruno commands above separately. The unsplit `npm run test:bruno`
mounts all seven folders against the general portal. The OIDC and S3 folders
need their dedicated profiles. Use a dedicated `COMPOSE_PROJECT_NAME` for these
disposable services and keep it set for cleanup.

| Suite | Image run with `RBPORTAL_IMAGE` set to the test image | Cleanup |
|---|---|---|
| General | `npm run test:bruno:general:ci` | `npm run test:bruno:general:clean` |
| OIDC | `npm run test:bruno:oidc:ci` | `npm run test:bruno:oidc:clean` |
| S3 | `npm run test:bruno:s3:ci` | `npm run test:bruno:s3:clean` |

The general runner accepts request or folder paths. Inside the general test
container, run `bash /opt/bruno-tests/run-bruno-general.sh "2 - AJAX calls/5 - Email Template Admin"`
to focus on email templates. Omit the path for the entire general collection.
The [native email template lifecycle and session checks](../../packages/redbox-core/test/http/fastify/EmailTemplateAdminMongo.test.ts)
also run in the Fastify HTTP suite above. The core workspace script
`test:http-notifications:mongo` is an alias for that same suite.

The general suite covers user management through both APIs.

- The REST folder includes user-management requests under `test/bruno/1 - REST API/2 - User Management/`, including create-secondary-user, search-link-candidates, get-user-links, and link-accounts flows for the legacy webservice `/api/users/*` routes.
- The AJAX folder includes browser-admin user-management coverage under `test/bruno/2 - AJAX calls/1 - Admin User Tests/`, including:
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

### Compact test fixtures

Keep the Fastify HTTP expectations independent of the running portal. The
[fixture reader](../../packages/redbox-core/test/http/fastify/packedFixtures.ts)
checks the compressed bytes, original size and original SHA-256 when opening
a packed baseline. To inspect the original files, run the following from
the repository root with Node 26 and a fresh output directory.

```bash
scratch=$(mktemp -d)
node packages/redbox-core/test/http/fastify/packedFixtures.ts --unpack "$scratch/http"
node support/tooling/fixture-history.cjs verify
```

The [migration archive](../specs/fixture-history/README.md) contains the
historical reports, screenshots and configuration baselines. Current CI
reports still come from running the tests on the candidate commit.

## Continuous Integration
Tests are automatically run in CircleCI on every push. API route validation and OpenAPI generation now run in a dedicated `generate-api-docs` job that builds redbox-core first, while the main build job stays focused on linting and runtime image packaging. See `.circleci/config.yml` for the full pipeline definition.

CircleCI splits the core Mocha suite between two jobs. `test-redbox-core-http-contracts`
runs the compiler, routing and server lifecycle tests listed in
[`.mocharc.ci.cjs`](../../packages/redbox-core/.mocharc.ci.cjs). `test-redbox-core`
runs the remaining tests and the database checks. Both jobs upload coverage and
send separate results to `check-authorization-coverage`. Local `npm test` uses
the original selection in [`.mocharc.cjs`](../../packages/redbox-core/.mocharc.cjs).

The separate `test-redbox-core-http-controllers` job runs the full Fastify
controller suite on four workers. Each worker starts its own MongoDB and Solr
and runs every fourth batch of eight files. The runner resolves priority files
and removes duplicates before distributing batches. Outside CircleCI,
`npm --workspace packages/redbox-core run test:http-controllers` runs all batches
serially. It requires disposable MongoDB and Solr services configured via
`HTTP_PILOT_TEST_MONGO_URL` and `HTTP_READ_SOLR_PORT`, plus the Bruno dependencies
installed with `npm --prefix test/bruno ci --ignore-scripts`.
To include the shutdown and session tests, set `FM012_TEST_MONGO_URL` and
`FM014_TEST_MONGO_URL` to disposable databases named `fm012_close` and
`fm014_sessions` respectively. The session fault tests require a test-only
MongoDB instance started with `--setParameter enableTestCommands=1`.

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

For direct Compose runs, prepare the stack with `npm run test:playwright:up`.
If you start the stack yourself, run `mkdir -p .tmp/playwright-harness` in the
checkout as your host user before starting the runner. For an unfiltered run,
run `npm run build:playwright-harness` on the host first.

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

## Fastify candidate qualification

Qualify the baked production `runtime` target with `node app.mjs` and its
production dependency graph and `node` user. The development `test` target
reuses the builder toolchain for mounted CI workflows. The PDF rehearsal uses
its explicit fixture configuration and optional renderer dependencies.

Use `npm run test:packed:fastify` to generate a v6 API2 hook and controller
with the packed CLI. The flow strictly compiles and packs the hook, installs it
in a second isolated consumer, and verifies persisted writes, restart and drain
through the production bootstrap.

Use fresh disposable services, matching the engine/FCV and topology recorded by
the relevant gate. MongoDB containers in the deployment matrix used
`nofile=64000:64000`. The staging volume needs free space above the upload
length plus `record.diskSpaceThreshold` (default 10 GiB). Run the provider
profiles explicitly and account for every pending or skipped case.
[Revision 5 gate matrix and receipts](../specs/fastify-migration/evidence/FM-048.md#g7-exit-matrix)

## Historical P8 and subsequent retirement qualification

For the selected Fastify runtime, see [revision 5 qualification](../specs/fastify-migration/evidence/FM-048.md).

P8 reran every existing core/root Mocha suite, full Playwright, general/OIDC/S3
and native PDF Bruno, packed consumers and MongoDB 8/9 standalone and independent
replica-set matrix against clean application commit `5088f4a7a`. All local final
gates pass, including runtime-default fresh/restart/stop and complete released-v5
stand-in recovery. Institution acceptance remains undesignated under SR-005/045/049
and SR-055's inherited institution criterion. Baseline pending cases remain visible;
missing-provider skips never qualify a path. Mongo containers require the recorded
`nofile=64000:64000` limit. The attachment staging filesystem must have more
free space than the upload length plus `record.diskSpaceThreshold` (default
10 GiB). Use a sufficiently sized disposable volume; a low-space refusal is not
a passing upload check. Qualification scripts are under
`support/integration-testing/qualify-sails-retirement-*.sh`; commands, exact image
IDs, counts and failures belong in [P8 evidence](../specs/sails-retirement/evidence-summary.md).
Historical P7 results are not proof of the P8 artifact. Subsequent runtime/test
fixes and the latest completed source/compiled-tree qualification are recorded in
[R16](../specs/sails-retirement/evidence-summary.md), at runtime/test
revision `4bf60062fd2a9d1cf387d3ac993cf531c1b6032b`. Those results include 5,631 core
passes with seven unchanged pending cases, 224 real-service core passes, and 135
focused Angular passes. They do not claim replacement immutable images or a newly
repeated topology matrix; see [current task status](../specs/sails-retirement/tasks.md).
[R17 confirmation](../specs/sails-retirement/evidence-summary.md) found
zero class-(A) P1/P2 issues with no runtime/test change. R16 remains the latest
full qualification; R17 records fresh focused regression and recovery checks.

The old `support/acceptance-testing` DLCF/Selenium deployment predates v5. Its
Compose entry now includes the maintained Playwright stack; the old deployment
is retained only as historical retirement evidence. The full current Playwright
collection and assertions remain unchanged. PDF integration/development profiles
load explicit fixture configuration and the locally built `rehearsal` image;
they prepare disposable indexes before starting the default Fastify executable.
