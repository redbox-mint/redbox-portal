#!/usr/bin/env bash
set -euo pipefail

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/npm-publish-backend-packages.sh"

assert_equal() {
  local expected="$1"
  local actual="$2"
  local description="$3"

  if [[ "$actual" != "$expected" ]]; then
    printf 'FAIL: %s (expected %s, got %s)\n' "$description" "$expected" "$actual" >&2
    exit 1
  fi
}

assert_validates() {
  local release_kind="$1"
  local tag="$2"
  local dist_tag="$3"

  env \
    NPM_RELEASE_KIND="$release_kind" \
    CIRCLE_TAG="$tag" \
    NPM_DIST_TAG="$dist_tag" \
    NPM_PUBLISH_DRY_RUN=true \
    bash -c 'source "$1"; validate_inputs' bash "$SCRIPT_PATH"
}

assert_rejects() {
  local release_kind="$1"
  local tag="$2"
  local dist_tag="$3"

  if assert_validates "$release_kind" "$tag" "$dist_tag" 2>/dev/null; then
    printf 'FAIL: expected validation to reject %s\n' "$tag" >&2
    exit 1
  fi
}

rc_version="$({
  env \
    NPM_RELEASE_KIND=rc \
    CIRCLE_TAG=v5.0.0-RC1 \
    NPM_DIST_TAG=next \
    NPM_PUBLISH_DRY_RUN=true \
    bash -c 'source "$1"; final_version' bash "$SCRIPT_PATH"
})"
assert_equal "5.0.0-RC1" "$rc_version" "RC tag is converted to the npm package version"

stable_version="$({
  env \
    NPM_RELEASE_KIND=release \
    CIRCLE_TAG=v5.0.0 \
    NPM_DIST_TAG=latest \
    NPM_PUBLISH_DRY_RUN=true \
    bash -c 'source "$1"; final_version' bash "$SCRIPT_PATH"
})"
assert_equal "5.0.0" "$stable_version" "stable tag keeps the stable package version"

assert_validates rc v5.0.0-RC1 next
assert_validates release v5.0.0 latest
assert_rejects rc v5.0-RC1 next
assert_rejects rc v5.0.0-RC1 latest
assert_rejects release v5.0.0-RC1 latest

fixture="$(mktemp -d)"
(
  cd "$fixture"
  export NPM_PUBLISH_STAGING_ROOT="$fixture/staged"
  source "$SCRIPT_PATH"
  for package_path in "${PACKAGE_PATHS[@]}"; do
    mkdir -p "$package_path/node_modules"
    printf '{"name":"%s","version":"0.0.1"}\n' "${package_path#packages/}" > "$package_path/package.json"
  done
  cat > packages/redbox-core/package.json <<'JSON'
{
  "name": "@researchdatabox/redbox-core",
  "version": "0.0.1",
  "dependencies": {"@researchdatabox/sails-ng-common": "workspace:*", "fastify": "5.12.8"},
  "devDependencies": {"@researchdatabox/redbox-dev-tools": "file:../redbox-dev-tools"},
  "peerDependencies": {"@researchdatabox/sails-hook-redbox-storage-mongo": "1.5.3"},
  "optionalDependencies": {"@researchdatabox/agenda-sqs-backend": "../agenda-sqs-backend"}
}
JSON
  stage_packages 5.0.0-RC1
  node <<'NODE'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const core = require('./staged/packages/redbox-core/package.json');
const types = require('./staged/packages/redbox-core-types/package.json');
assert.equal(core.version, '5.0.0-RC1');
assert.equal(core.dependencies['@researchdatabox/sails-ng-common'], core.version);
assert.equal(core.dependencies.fastify, '5.12.8');
assert.equal(core.devDependencies['@researchdatabox/redbox-dev-tools'], core.version);
assert.equal(core.peerDependencies['@researchdatabox/sails-hook-redbox-storage-mongo'], core.version);
assert.equal(core.optionalDependencies['@researchdatabox/agenda-sqs-backend'], core.version);
assert.equal(types.name, '@researchdatabox/redbox-core-types');
assert.equal(types.devDependencies, undefined);
assert.deepEqual(types.dependencies, {...core.dependencies, ...core.devDependencies});
assert.equal(fs.existsSync('./staged/packages/redbox-core/node_modules'), false);
assert.equal(require('./packages/redbox-core/package.json').version, '0.0.1');
NODE
  printf '{"name":"raido","dependencies":{"unpublished":"workspace:*"}}\n' > packages/raido/package.json
  if bash -e -c 'source "$1"; stage_packages 5.0.0' bash "$SCRIPT_PATH" 2>/dev/null; then
    printf 'FAIL: expected staging to reject an unpublished workspace dependency\n' >&2
    exit 1
  fi
)
node -e 'require("node:fs").rmSync(process.argv[1], { recursive: true, force: true })' "$fixture"
printf 'npm publish version and staged manifest tests passed.\n'
