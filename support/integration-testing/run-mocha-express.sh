#!/usr/bin/env bash
# Run the migrated integration suites against the production Express
# composition. Its explicit test config must select disposable prepared databases.
set -euo pipefail
# Frozen #5077 (60c3dd3f8741723796f2626d4b06150f66fa7071), sorted relative suite names.
# Keep this inventory independent of the candidate. Tooling pins its SHA-256.
verify_suites() (
  cd "$1"
  unset GLOBIGNORE
  shopt -s globstar nullglob dotglob
  for entry in test test/express test/express/**/*; do
    [[ ! -L "$entry" ]] || { echo "Linked suite path $entry" >&2; exit 1; }
  done
  mapfile -t required <<'FROZEN_SUITES'
models/BrandingConfig.test.ts
models/I18nTranslation.test.ts
models/Vocabulary.test.ts
persistence/ConfigurationRepositories.test.ts
persistence/FigshareRepository.test.ts
persistence/HarvestRepositories.test.ts
persistence/IndexOptions.test.ts
persistence/MigrationLedger.test.ts
persistence/ProgressRepositories.test.ts
persistence/ReferenceDefinitions.test.ts
persistence/SiemRepositories.test.ts
persistence/StorageRepository.test.ts
services/AdminDeletedRecordsAjax.test.ts
services/AdminUserManagementAjax.test.ts
services/AdminUsersRolesDeferred.test.ts
services/AgendaService.test.ts
services/ApiKeyRevocation.test.ts
services/AppConfigDictionaryApi.test.ts
services/AppConfigResetApi.test.ts
services/AppConfigService.test.ts
services/AttachmentMetadataService.test.ts
services/AuthorizedEmailSaveApi.test.ts
services/AuthorizedEmailTesterApi.test.ts
services/BrandingFaviconService.test.ts
services/BrandingImageDraftLifecycle.test.ts
services/BrandingLogoService.test.ts
services/BrandingService.test.ts
services/BrandingTypefaceLifecycle.test.ts
services/CachePersistence.test.ts
services/CacheService.test.ts
services/CheckboxDetailsRecords.test.ts
services/ConfigService.test.ts
services/ContrastService.test.ts
services/CoreService.test.ts
services/DOIService.test.ts
services/DashboardConfigService.test.ts
services/DashboardPageSizeApi.test.ts
services/DashboardRecordFilterApi.test.ts
services/DashboardTypesService.test.ts
services/DomSanitizerService.test.ts
services/EmailService.test.ts
services/EmailTemplateService.test.ts
services/ExportService.test.ts
services/FieldDescriptionsService.test.ts
services/FigshareAdminApi.test.ts
services/FigshareAdminPage.test.ts
services/FigshareQueued.test.ts
services/FigshareSourceUpdateApi.test.ts
services/FigshareVocabularyBootstrapData.test.ts
services/FormRecordConsistencyService.test.ts
services/FormVocabularyService.test.ts
services/FormVocabularyServiceLookupAjax.test.ts
services/FormsService.test.ts
services/GenerationService.test.ts
services/HarvestRunStatisticsApi.test.ts
services/I18nEntriesService.test.ts
services/IntegrationAuditService.test.ts
services/IntegrationConnectionApi.test.ts
services/MongoDriverIdentity.test.ts
services/MongoSharedClients.test.ts
services/MongoStorageConcurrency.test.ts
services/NamedQueryAdministration.test.ts
services/NamedQueryColdBootstrap.test.ts
services/NamedQueryExecution.test.ts
services/NamedQueryNotificationApi.test.ts
services/NamedQueryPromotion.test.ts
services/NamedQueryService.test.ts
services/NamedQuerySourcesApi.test.ts
services/NamedQueryUsageApi.test.ts
services/NavigationService.test.ts
services/PartyImportApi.test.ts
services/PathRulesService.test.ts
services/RDMPService.test.ts
services/RecordFinaliseAjax.test.ts
services/RecordGraphqlGrid.test.ts
services/RecordGraphqlMongo.test.ts
services/RecordGraphqlService.test.ts
services/RecordSchemaService.test.ts
services/RecordsService.test.ts
services/RelatedRecordResolution.test.ts
services/ReportViewAjax.test.ts
services/ReportsService.test.ts
services/RequestChronicle.test.ts
services/RestUserListing.test.ts
services/RolesService.test.ts
services/RouteRecordAccess.test.ts
services/RvaImportService.test.ts
services/SassCompilerService.test.ts
services/SavedGridService.test.ts
services/SchemaAssistedEditors.test.ts
services/SecurityEventService.test.ts
services/SiemApi.test.ts
services/SiemForwardingService.test.ts
services/SolrSearchService.test.ts
services/StandardDatastreamService.test.ts
services/StorageManagerService.test.ts
services/TemplateService.test.ts
services/TranslationAdminApi.test.ts
services/TriggerService.test.ts
services/UsersService.test.ts
services/VocabularyAdminListing.test.ts
services/VocabularyAdminSecurity.test.ts
services/VocabularyBootstrapData.test.ts
services/VocabularyLastSyncedApi.test.ts
services/VocabularyService.test.ts
services/WorkflowStepsService.test.ts
services/logs.test.ts
FROZEN_SUITES
  required+=(services/PortalLookupScope.test.ts)
  actual=(test/express/**/*.test.ts)
  (( ${#required[@]} == 108 && ${#actual[@]} == 108 )) || { echo 'Unexpected Express suite count' >&2; exit 1; }
  for relative in "${required[@]}"; do
    file="test/express/$relative"
    [[ -f "$file" && ! -L "$file" ]] || { echo "Missing independent suite $file" >&2; exit 1; }
  done
  links=$(stat -c '%h' -- "${actual[@]}") || exit 1
  while IFS= read -r count; do
    [[ "$count" == 1 ]] || { echo 'Aliased Mocha suite' >&2; exit 1; }
  done <<< "$links"
)

if [[ "$0" == /mnt/source/* ]]; then
  export RBPORTAL_MOCHA_LAYOUT=mount
  state=/mnt/source/support/integration-testing/playwright-build-state.cjs
  # Staging copies regular files and skips links, so check source identities first.
  if [[ $# == 0 && -z ${RBPORTAL_MOCHA_TEST_PATHS:-} ]]; then
    verify_suites /mnt/source
  fi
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
# A full run requires a distinct migrated suite at every pinned path.
if [[ $# == 0 ]]; then
  if [[ -n ${RBPORTAL_MOCHA_TEST_PATHS:-} ]]; then
    read -r -a selected_test_paths <<< "${RBPORTAL_MOCHA_TEST_PATHS//$'\n'/ }"
    (( ${#selected_test_paths[@]} )) || exit 1
    for target in "${selected_test_paths[@]}"; do
      if [[ ! "$target" =~ ^test/express/([A-Za-z0-9_*-][A-Za-z0-9_.*-]*/)*[A-Za-z0-9_*-][A-Za-z0-9_.*-]*\.test\.ts$ ]]; then
        echo 'Expected test/express/...test.ts filters' >&2
        exit 1
      fi
    done
    set -- "${selected_test_paths[@]}"
  else
    verify_suites "$PWD"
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
