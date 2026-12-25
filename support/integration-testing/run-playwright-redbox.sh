#!/usr/bin/env bash

set -euo pipefail
set -o xtrace

mode="${RBPORTAL_PLAYWRIGHT_MODE:-image}"
if [[ "$0" == /mnt/source/* ]]; then
  mode=mount
  rm -f /mnt/results/build-stamp
  state=/mnt/source/support/integration-testing/playwright-build-state.cjs
  work=$(node "$state" stage playwright)
  [[ "$work" =~ ^/tmp/redbox-portal-[[:alnum:]]+$ && -d "$work" && ! -L "$work" ]]
  cd "$work"
  export REDBOX_APPLICATION_CONFIG="$PWD/support/integration-testing/express-integration.config.cjs"
  ln -s /mnt/source/support/resources/development/bootstrap-data bootstrap-data
  ln -s /mnt/bundles.json playwright-application-bundles.json
  mkdir -p /mnt/results/logs .tmp/playwright
  ln -s /mnt/results/logs .tmp/playwright/logs
else
  [[ "$mode" == image ]]
  cd /opt/redbox-portal
fi

workspace_bundle_directories() {
  node - <<'NODE'
const fs = require('node:fs');
const manifest = JSON.parse(fs.readFileSync('playwright-application-bundles.json', 'utf8'));
if (!Array.isArray(manifest) || manifest.some(app => !app.name || typeof app.directory !== 'string' ||
    !app.directory.startsWith('assets/angular/') || app.directory.split('/').includes('..')) ||
    !manifest.length || new Set(manifest.map(app => app.name)).size !== manifest.length) {
  throw new Error('Invalid Angular application bundle manifest.');
}
for (const app of manifest) process.stdout.write(`${app.directory}\n`);
NODE
}

verify_bundles() {
  local missing=()
  local bundle_directories
  bundle_directories="$(workspace_bundle_directories)" || return 1
  while IFS= read -r bundle_directory; do
    [[ -z "$bundle_directory" ]] && continue
    if ! find "$bundle_directory" -maxdepth 1 -type f -name 'main*.js' -print -quit 2>/dev/null | grep -q .; then
      missing+=("$bundle_directory")
    fi
  done <<< "$bundle_directories"
  if [[ ! -f assets/js/index.bundle.js && ! -f .tmp/public/js/index.bundle.js && ! -f .tmp/public/default/default/js/index.bundle.js ]]; then
    missing+=("webpack:index.bundle.js")
  fi
  for shared_asset in css js/jquery.min.js js/bootstrap.bundle.min.js js/redoc.standalone.js; do
    case "$shared_asset" in
      css)
        candidates=(
          assets/styles/theme.css
          .tmp/public/styles/theme.css
          assets/default/default/styles/style.min.css
          .tmp/public/default/default/styles/style.min.css
        )
        label=styles/theme.css
        ;;
      *)
        candidates=("assets/$shared_asset" ".tmp/public/$shared_asset" "assets/default/default/$shared_asset" ".tmp/public/default/default/$shared_asset")
        label=$shared_asset
        ;;
    esac
    found=false
    for candidate in "${candidates[@]}"; do
      if [[ -f "$candidate" ]]; then found=true; break; fi
    done
    if [[ "$found" != true ]]; then missing+=("webpack:$label"); fi
  done
  if ((${#missing[@]})); then
    printf 'Missing required production bundle(s): %s\n' "${missing[*]}" >&2
    return 1
  fi
}

if [[ "$mode" == "mount" ]]; then (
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
  (
      angular_node_version="$(cat .nvmrc)"
      if [[ -x "/opt/redbox-build-node/v${angular_node_version}/bin/node" ]]; then
        export PATH="/opt/redbox-build-node/v${angular_node_version}/bin:$PATH"
      elif [[ -s "$HOME/.nvm/nvm.sh" ]]; then
        source "$HOME/.nvm/nvm.sh"
        nvm use "$angular_node_version"
      fi
      if [[ "$(node --version)" != "v${angular_node_version}" ]]; then
        echo "Mounted Angular preparation needs Node ${angular_node_version}. Build and use the Docker test target from this checkout." >&2
        exit 1
      fi
      cd angular
      npm ci --include=dev --ignore-scripts --strict-peer-deps --no-audit
      # Applications import these workspace libraries; build them first so
      # Angular resolves the same generated entry points as the release build.
      node_modules/.bin/ng build --configuration=development @researchdatabox/portal-ng-common
      node_modules/.bin/ng build --configuration=development @researchdatabox/portal-ng-form-custom
      while IFS= read -r project; do
        [[ -z "$project" ]] && continue
        node_modules/.bin/ng build --configuration=development "$project"
      done < <(node -e "const w=require('./angular.json'); for (const [name,p] of Object.entries(w.projects||{})) if (p.projectType==='application') console.log(name)")
  )
  rm -rf .tmp/public
  npm run webpack
  verify_bundles
  node "$state" publish "$PWD" /mnt/results
)
else
  verify_bundles
fi

export RBPORTAL_COVERAGE_DIR="${RBPORTAL_COVERAGE_DIR:-/tmp/coverage/playwright}"
export NYC_OUTPUT="${NYC_OUTPUT:-/tmp/nyc_output_playwright}"
mkdir -p "$RBPORTAL_COVERAGE_DIR" "$NYC_OUTPUT" .tmp/playwright/logs
chmod 777 "$RBPORTAL_COVERAGE_DIR" "$NYC_OUTPUT" .tmp/playwright/logs || true

# Disposable integration configuration only: prepare indexes explicitly before serving.
# Keep Redoc installed for extension discovery in both image and mount runs.
node -e "require('node:assert/strict').equal(require('redoc/package.json').version, require('./package.json').devDependencies.redoc)"
node app.express.cjs --maintenance=indexes:ensure

exec node_modules/.bin/nyc --no-clean \
  --temp-dir "$NYC_OUTPUT" \
  --report-dir "$RBPORTAL_COVERAGE_DIR" \
  --reporter=lcov --exclude-after-remap=false \
  node app.express.cjs
