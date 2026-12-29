#!/usr/bin/env bash
set -euo pipefail

cd /opt/redbox-portal
node support/integration-testing/playwright-host.cjs
[[ "$NODE_ENV" == integrationtest && "$RBPORTAL_PLAYWRIGHT_MODE" == image ]]
[[ "$RBPORTAL_PLAYWRIGHT_SCENARIOS" == true && "$RBPORTAL_MCP_ENABLED" == true ]]
[[ "$REDBOX_PUBLIC_URL" == "http://localhost:$REDBOX_PORT" && "$PORT" == "$REDBOX_PORT" ]]
[[ "${REDBOX_PORTAL_APP_URL:-$REDBOX_PUBLIC_URL}" == "$REDBOX_PUBLIC_URL" ]]
unset REDBOX_PORTAL_APP_URL

# Keep the image checks in sync with run-playwright-redbox.sh. Its final
# executable is deliberately Express-only, so dispatch via the selector here.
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

verify_bundles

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
  node app.integrationtest.js
