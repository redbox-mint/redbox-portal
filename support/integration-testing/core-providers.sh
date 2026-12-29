#!/usr/bin/env bash
# Run on the disposable CircleCI machine from packages/redbox-core.
set -euo pipefail
umask 077
set +x
test "$CI" = true
test "$(node -v)" = "v$(cat ../../.nvmrc)"
node ../../support/integration-testing/core-discovery.cjs
test -s ../../test/bruno/node_modules/@usebruno/cli/bin/bru.js
# The native MCP differential suite consumes the installed sibling. Keep it
# separate from the optional extension set in the packed FM-019 consumer.
test -s ../redbox-mcp/package-lock.json
test -s ../redbox-mcp/dist/index.js
test -s ../redbox-mcp/dist/extension.js
test -s ../redbox-mcp/dist/extension.d.ts
test -s dist/application/portal/mcpContract.d.ts
node <<'NODE'
const assert = require('node:assert/strict');
const { realpathSync } = require('node:fs');
const { createRequire } = require('node:module');
const entry = require.resolve('@researchdatabox/redbox-mcp/extension');
assert.equal(realpathSync(entry), realpathSync('../redbox-mcp/dist/extension.js'));
assert.equal(realpathSync(createRequire(entry).resolve('@researchdatabox/redbox-core')), realpathSync('dist/index.js'));
NODE
# FM-019 packs these six compiled packages before adding three author archives.
for package in redbox-core agenda-sqs-backend raido rva-registry sails-hook-redbox-storage-mongo; do
  test -s "../$package/dist/index.js"
done
test -s ../sails-ng-common/dist/src/index.js
for package in redbox-core sails-ng-common agenda-sqs-backend sails-hook-redbox-storage-mongo; do
  test -s "../$package/package-lock.json"
done
test -s ../sails-hook-redbox-storage-mongo/dist/persistence/preflight.js
[[ $(timeout --version) == *"GNU coreutils"* ]]
test -s ../sails-hook-redbox-storage-mongo/dist/persistence/PrismaStorage.js
realm="$PWD/../../support/integration-testing/keycloakdb/import"
test -s "$realm/redbox-realm.json"
test -s "$realm/redbox-users-0.json"
node -e "const fs = require('node:fs'); const realm = JSON.parse(fs.readFileSync(process.argv[1])); if (realm.realm !== 'redbox' || !realm.clients.some(c => c.clientId === 'redbox' && c.secret)) process.exit(1)" "$realm/redbox-realm.json"
test -s ../../test/bruno/bruno-helpers.js
test -s test/http/fixtures/bruno-query-reads/bruno.json
test -s test/http/fixtures/bruno-record-reads/bruno.json
test -s test/http/fixtures/bruno-security/bruno.json
test -s test/http/fixtures/bruno-metadata-writes/bruno.json
node <<'NODE'
const assert = require('node:assert/strict');
const { destination } = require('../../test/bruno/bruno-helpers.js');
const base = 'http://127.0.0.1:31415/portal';
const fixture = { interpolate: () => base, getProcessEnv: key => key === 'REDBOX_NATIVE_BRUNO_BASE' ? base : undefined };
assert.equal(destination(fixture, base + '/probe'), base + '/probe');
assert.throws(() => destination({ interpolate: () => base }, base));
assert.throws(() => destination(fixture, 'http://127.0.0.1:31416/probe'));
assert.throws(() => destination({ ...fixture, interpolate: () => 'http://127.0.0.1:31416' }, 'http://127.0.0.1:31416/'));
const native = require('./test/http/nativeBruno.cjs');
for (const prefix of ['', '/portal']) {
  const value = 'http://127.0.0.1:31415' + prefix;
  const child = native(value, prefix);
  const bru = { interpolate: () => value, getProcessEnv: name => child.env[name] };
  assert.equal(destination(bru, value + '/probe'), value + '/probe');
  for (const invalid of ['http://localhost:1500', 'http://127.0.0.1:22', value + '?x', value + '#x', value + '/x']) {
    assert.throws(() => native(invalid, prefix));
  }
}
for (const path of ['/portal2', '/portal/../outside', '/csrfToken']) {
  assert.throws(() => destination(fixture, 'http://127.0.0.1:31415' + path));
}
NODE
scratch=$(mktemp -d)
label="redbox-core-provider=${scratch##*/}"
mapped=false
passed=false
cleanup() {
  local rc=$? ids
  trap - EXIT INT TERM
  set +e
  if ! $passed; then rm -f support/junit/mocha.xml || rc=1; fi
  if $mapped; then sudo sed -i "\\|# $label$|d" /etc/hosts || rc=1; fi
  ids=$(docker ps -aq --filter "label=$label") || rc=1
  if [[ -n $ids ]]; then docker rm -fv $ids >/dev/null || rc=1; fi
  rm -rf -- "$scratch" || rc=1
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Resolve the install cache before clearing the environment. Give offline npm
# a private copy of only its content and index, never the install HOME or logs.
stage_npm_cache() {
  local cache part
  cache=$(npm --offline --no-update-notifier config get cache) || return 1
  [[ $cache == /* && $cache != *$'\n'* ]] || return 1
  mkdir -p "$scratch/.npm/_cacache" || return 1
  for part in content-v2 index-v5; do
    test -d "$cache/_cacache/$part" || return 1
    cp -R --reflink=auto -- "$cache/_cacache/$part" "$scratch/.npm/_cacache/" || return 1
  done
}
if ! stage_npm_cache >"$scratch/cache.log" 2>&1; then
  echo 'Core offline npm cache staging failed.' >&2
  exit 1
fi
start() {
  docker run -d --label "$label" -p "127.0.0.1:$1" "${@:2}"
}
ready() {
  for attempt in {1..90}; do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "Provider readiness failed ($1)" >&2
  return 1
}
probe() { curl --noproxy '*' --max-time 4 -fsS "$1"; }
mongo=mongo:9.0.4@sha256:452bdaf2127b8ff851e31410a267809b9829eded219979f2210e7c7efb85a058
solr=solr:latest@sha256:f396e075c4a09e1ec5009fa736792b80e5886319804817e7e334d1c8f05e9c58
kc=quay.io/keycloak/keycloak@sha256:95de2c5998d1992acdaea863aa4c71054cce7ee2e07db80936c8785564308c4e
# Bruno checks the literal issuer origin. Never resolve it outside this machine.
if getent hosts keycloak >/dev/null; then exit 1; fi
mapped=true
echo "127.0.0.1 keycloak # $label" | sudo tee -a /etc/hosts >/dev/null
test "$(getent ahosts keycloak | awk '{print $1}' | sort -u)" = 127.0.0.1
start 8080:8080 -v "$realm:/opt/keycloak/data/import:ro" "$kc" start-dev --import-realm --hostname=http://keycloak:8080
foundation=$(start 27029:27017 -e MONGO_INITDB_ROOT_USERNAME=p1_fixture -e MONGO_INITDB_ROOT_PASSWORD=p1-only "$mongo" --wiredTigerCacheSizeGB 0.25)
queries=$(start 27030:27017 "$mongo" --wiredTigerCacheSizeGB 0.25 --setParameter enableTestCommands=1)
# Session failCommand rules affect the whole mongod, including other databases.
sessions=$(start 27031:27017 "$mongo" --wiredTigerCacheSizeGB 0.25 --setParameter enableTestCommands=1)
start 19090:9090 adobe/s3mock@sha256:ab01a6946750f451ca215a47e91030695b260e4003b8a5a6201d25029b8fca92
for entry in 18983:redbox 18984:search_live 18985:vocab_literal; do
  start "${entry%:*}:8983" -e SOLR_HEAP=512m "$solr" solr-precreate "${entry#*:}"
done
ready docker exec "$foundation" sh -c 'test "$(cat /proc/1/comm)" = mongod'
ready docker exec "$foundation" mongosh --host 127.0.0.1 --quiet --username p1_fixture --password p1-only --authenticationDatabase admin --eval 'quit(db.version()==="9.0.4"?0:1)'
ready docker exec "$queries" mongosh --quiet --eval 'quit(db.adminCommand({configureFailPoint:"maxTimeAlwaysTimeOut",mode:"off"}).ok?0:1)'
ready docker exec "$sessions" mongosh --quiet --eval 'quit(db.version()==="9.0.4" && db.adminCommand({configureFailPoint:"failCommand",mode:"off"}).ok===1?0:1)'
ready probe http://127.0.0.1:19090/
for entry in 18983:redbox 18984:search_live 18985:vocab_literal; do
  ready probe "http://127.0.0.1:${entry%:*}/solr/${entry#*:}/select?q=*:*&rows=0"
done
issuer=http://keycloak:8080/realms/redbox
discovery="$issuer/.well-known/openid-configuration"
ready probe "$discovery"
probe "$discovery" | python3 -I -c 'import sys,json; sys.exit(json.load(sys.stdin)["issuer"] != sys.argv[1])' "$issuer"
mkdir -p support/junit
report=support/junit/mocha.xml
rm -f "$report"
# Do not expose child request output or failed assertion payloads in CI.
optional=()
angular=../../assets/angular/local-auth/browser
if [[ -v REDBOX_ANGULAR_BROWSER_OUTPUT || -e "$angular" ]]; then
  angular=$(realpath -e -- "${REDBOX_ANGULAR_BROWSER_OUTPUT-$angular}")
  test -s "$angular/index.html"
  optional+=("REDBOX_ANGULAR_BROWSER_OUTPUT=$angular")
fi
if [[ -v SCU_EMAIL_REPO || -v SCU_EMAIL_FIXTURE ]]; then
  test -n "$SCU_EMAIL_REPO" && test -n "$SCU_EMAIL_FIXTURE" || exit 1
  test -s "$SCU_EMAIL_REPO/src/config/emailnotification.ts"
  test -s "$SCU_EMAIL_FIXTURE"
  optional+=("SCU_EMAIL_REPO=$(realpath -e -- "$SCU_EMAIL_REPO")" "SCU_EMAIL_FIXTURE=$(realpath -e -- "$SCU_EMAIL_FIXTURE")")
fi
if env -i "${optional[@]}" PATH="$PATH" HOME="$scratch" CI=true FIGSHARE_SUITE=core \
  npm_config_cache="$scratch/.npm" npm_config_offline=true \
  NO_PROXY=localhost,127.0.0.1,keycloak AWS_EC2_METADATA_DISABLED=true \
  P1_MONGO_URL='mongodb://p1_fixture:p1-only@127.0.0.1:27029/wr_p1_core?authSource=admin' \
  NAMED_QUERY_TEST_MONGO_URL=mongodb://127.0.0.1:27030 NAMED_QUERY_TEST_MONGO_FAILPOINTS=true \
  HTTP_PILOT_TEST_MONGO_URL=mongodb://127.0.0.1:27028/sr_p4_http \
  FM012_TEST_MONGO_URL=mongodb://127.0.0.1:27028/fm012_close \
  FM014_TEST_MONGO_URL=mongodb://127.0.0.1:27031/fm014_sessions \
  REDBOX_REPORTING_MONGO_URL=mongodb://127.0.0.1:27028 \
  ONI_TEST_S3_ENDPOINT=http://127.0.0.1:19090 OIDC_TEST_ISSUER="$issuer" \
  HTTP_READ_SOLR_PORT=18983 SOLR_TEST_URL=http://127.0.0.1:18984/solr/search_live \
  VOCAB_SOLR_TEST_URL=http://127.0.0.1:18985/solr/vocab_literal \
  MONGO_TEST_URL=mongodb://127.0.0.1:27028 \
  FIGSHARE_TEST_MONGO_URI=mongodb://127.0.0.1:27028 \
  SIEM_TEST_MONGO_URL=mongodb://127.0.0.1:27028 \
  RECORD_DEFINITION_TEST_MONGO_URL=mongodb://127.0.0.1:27028 \
  HARVEST_MONGO_TEST_URL=mongodb://127.0.0.1:27028 \
  KNOWLEDGE_TEST_MONGO_URL=mongodb://127.0.0.1:27028 \
  GENERATION_PROFILE_TEST_MONGO_URL=mongodb://127.0.0.1:27028 \
  GENERATION_RUN_TEST_MONGO_URL=mongodb://127.0.0.1:27028 \
  GENERATION_PROVENANCE_TEST_MONGO_URL=mongodb://127.0.0.1:27028 \
  node_modules/.bin/nyc --no-clean --report-dir ./coverage/redbox-core --reporter=lcov --exclude-after-remap=false \
  node_modules/.bin/mocha --config .mocharc.js --require ../../support/figshare/required-suites.cjs \
    --require ../../support/integration-testing/core-discovery.cjs --forbid-only --fail-zero --exit \
    >"$scratch/private.log" 2>&1; then
  test -s "$report"
  test -s coverage/redbox-core/lcov.info
  passed=true
else
  status=$?
  echo "Core provider suite exited with status $status. Reproduce privately with the same disposable providers." >&2
  node ../../support/integration-testing/core-failures.cjs "$report" || true
  exit "$status"
fi
