#!/usr/bin/env bash
# Run the complete packed consumer over a clean committed build without
# exporting the builder's large development dependency tree as a Docker image.
set -euo pipefail
cd "$(dirname "$0")/../.."
node --eval 'require("node:assert/strict").equal(process.version, "v26.15.1")'
task_context=${SR_P7_CLEAN_CONTEXT:?Set the clean git-archive build context}
task_output=${SR_P7_PACKED_OUTPUT:?Set a new output directory for packed qualification}
[[ -f "$task_context/Dockerfile" && -f "$task_context/package-lock.json" ]]
[[ ! -e "$task_output" && ! -L "$task_output" ]]
task_output="$(realpath -m "$task_output")"
task_context="$(realpath "$task_context")"
[[ "$task_output" != "$task_context" && "$task_output" != "$task_context/"* ]]
task_temporary=$(mktemp -d)
trap 'rm -rf "$task_temporary"' EXIT
cat "$task_context/Dockerfile" > "$task_temporary/Dockerfile"
cat >> "$task_temporary/Dockerfile" <<'DOCKERFILE'

FROM builder AS packed_qualification
ENV npm_config_strict_peer_deps=true npm_config_legacy_peer_deps=false
RUN node packages/redbox-core/test/extensions/run-packed.cjs

FROM scratch AS packed_results
COPY --from=packed_qualification /opt/redbox-portal/.tmp/sails-retirement/p2-pack/ /
DOCKERFILE
docker build --no-cache --network host --progress plain --file "$task_temporary/Dockerfile" \
  --target packed_results --output "type=local,dest=$task_output" "$task_context"
node - "$task_output" <<'NODE'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = process.argv[2];
const summary = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
assert.equal(summary.node, process.version);
assert.equal(summary.npm, '11.20.0');
const expected = ["@researchdatabox/agenda-sqs-backend", "@researchdatabox/raido-openapi-generated-node", "@researchdatabox/redbox-core", "@researchdatabox/redbox-dev-tools", "@researchdatabox/redbox-mcp", "@researchdatabox/rva-registry-openapi-generated-node", "@researchdatabox/sails-hook-redbox-pdfgen", "@researchdatabox/sails-hook-redbox-storage-mongo", "@researchdatabox/sails-ng-common", "redbox-hook-dev", "sr-commonjs-hook", "sr-esm-hook", "sr-esm-only"];
assert.deepEqual(summary.artifacts.map(item => item.name).sort(), expected);
for (const item of summary.artifacts) {
  assert(item.files > 0 && item.filename === path.basename(item.filename) && item.filename.endsWith('.tgz'));
  const file = path.join(root, item.filename);
  assert(fs.lstatSync(file).isFile());
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), item.sha256);
}
assert.equal(summary.result.checks, 20);
assert.deepEqual(summary.result.completed, ["no-global", "installed-roots", "esm", "storage", "pdf", "demo", "trigger-export", "composed-config", "scenarios-off", "scenarios-on", "scaffold-build", "offline-registration", "migration-bootstrap", "module-lifetime", "package-boundaries", "public-resolution", "offline-imports", "independent-applications", "unready", "active-and-stopped"]);
for (const key of ['esmOnly','topLevelAwait','offline','isolated','expressHost','development','compiledScaffold','installedMcp','maintenanceEntry'])
  assert.equal(summary.result[key], true, key);
console.log(JSON.stringify(summary));
NODE
