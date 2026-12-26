// Run after portal-proof.cjs, passing its disposable portal-* directory.
// The fixture is deliberately too small to authorise a customer cutover.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { generateHookArchetype } = require('../../dist/templates/hook-archetype');
// Model an installed release, as in the packed CLI test. Workspace core uses a placeholder.
const registryVersion = '5.1.2';
const { deployment } = require('../../dist/hook-migration/deployment');
const root = path.resolve(process.argv[2]);
const load = name => JSON.parse(fs.readFileSync(path.join(root, name)));
const before = load('before.json');
const after = load('1.post.json');
const cwd = fs.mkdtempSync(path.join(root, 'rehearsal-'));
const file = name => path.join(cwd, name);
fs.cpSync(path.join(__dirname, '../resources/hook-migration/two-step'), cwd, { recursive: true });
generateHookArchetype({
  cwd: file('new'),
  packageName: '@org/client',
  hookName: 'client',
  coreVersion: registryVersion,
  recordStarter: true,
});
const core = require.resolve('@researchdatabox/redbox-core/package.json');
const deps = 'new/node_modules/@researchdatabox/';
fs.mkdirSync(file(deps + 'redbox-core'), { recursive: true });
fs.writeFileSync(
  file(deps + 'redbox-core/package.json'),
  JSON.stringify({ ...require(core), version: registryVersion })
);
fs.symlinkSync(path.join(path.dirname(core), 'dist'), file(deps + 'redbox-core/dist'), 'dir');
fs.symlinkSync(path.resolve(__dirname, '../..'), file(deps + 'redbox-dev-tools'), 'dir');
fs.symlinkSync(
  path.dirname(path.dirname(require.resolve('@types/node/package.json'))),
  file('new/node_modules/@types'),
  'dir'
);
fs.writeFileSync(
  file('release.cjs'),
  'require(' + JSON.stringify(require.resolve('../../dist/hook-migration/discovery')) + ').registryVersion="5.1.2";'
);
fs.writeFileSync(file('names'), '');
function cli(expected, ...args) {
  const result = spawnSync(
    process.execPath,
    ['-r', file('release.cjs'), path.resolve(__dirname, '../../dist/cli.js'), 'migrate-hook', ...args],
    {
      cwd,
      encoding: 'utf8',
      timeout: 120000,
    }
  );
  assert.equal(result.status, expected, args[0] + ' failed');
  return result.stdout;
}
cli(
  0,
  'plan',
  '--from',
  'old',
  '--to',
  'new',
  '--out',
  'review',
  '--v4-base',
  'base',
  '--env-names',
  'names',
  '--live-inventory',
  '../before.json'
);
cli(0, 'apply', '--plan', 'review/plan.json');
fs.mkdirSync(file('samples'));
fs.writeFileSync(
  file('samples/record.json'),
  JSON.stringify({
    metaMetadata: { type: 'rdmp' },
    workflow: { stage: 'draft' },
    metadata: { title: 'sample' },
  })
);
const result = cli(2, 'verify', '--plan', 'review/plan.json', '--records', 'samples', '--json');
fs.writeFileSync(file('1.verify.json'), result);
assert.equal(JSON.parse(result).structural.passed, 1);
assert.equal(JSON.parse(result).receipt.data, false);
assert.equal(JSON.parse(result).receipt.publicationHash, null);
const run = {
  startedAt: before.capturedAt,
  finishedAt: new Date().toISOString(),
  fullSizeRestored: false,
  outboundBlocked: false,
  manualFixes: null,
  migrationSeconds: null,
  reindexSeconds: null,
  restoreSeconds: null,
  outageSeconds: null,
  restart: 'untested',
  v4Restore: 'untested',
  solrBefore: null,
  solrAfter: null,
  environmentReviewed: false,
  secretsConfigured: false,
  definitionsAllBrands: false,
  attachmentsVerified: false,
  reindexComplete: false,
  dataVerified: false,
  portalVerified: false,
  portalUpgrade: true,
  refreshConfiguredDefinitions: true,
  bootstrapAlways: false,
  anonymous: true,
  researcher: true,
  administrator: true,
  allRolePaths: true,
  adminCustomisations: true,
  dashboardPreflight: true,
  samples: [],
  indexes: [{collection:'storage.record',name:'redboxOid_1',decision:'replace',replacement:'redboxOid_1',
    approved:true,reproduced:true,rollbackTested:true,rollback:'restore-v4-backup'}, { name: 'legacy_name', decision: 'remove', approved: true, reproduced: true, rollbackTested: true }],
};
const issues = deployment(before, after, run);
for (const patch of [{approved:false},{rollbackTested:false},{rollback:undefined},{collection:undefined},
  {reproduced:false},{decision:'retain'},{replacement:'other'}]) {
  const indexes = [{...run.indexes[0],...patch},run.indexes[1]];
  assert(deployment(before,after,{...run,indexes}).includes('INDEX_DECISIONS'));
}
for (const duplicateOidGroups of [undefined,1])
  assert(deployment({...before,duplicateOidGroups},after,run).includes('INDEX_DECISIONS'));
const oid = data => data.collections.find(c=>c.store==='storage'&&c.name==='record').indexes.find(i=>i.name==='redboxOid_1');
for (const patch of [{unique:false},{sparse:true},{hidden:true},{definitionHash:'a'.repeat(64)}]) {
  const modified = structuredClone(after);
  Object.assign(oid(modified),patch);
  assert(deployment(before,modified,run).includes('INDEX_DECISIONS'));
}
const customOid = structuredClone(before);
oid(customOid).sparse = true;
assert(deployment(customOid,after,run).includes('INDEX_LOSS'));
const changed = structuredClone(after);
const custom = changed.grants.find(r => r.brand === 'default' && r.path.endsWith('/workspaces(/*)') && !r.can_update);
assert(custom);
custom.can_update = true;
assert(deployment(before, changed, run).includes('CUSTOM_RULES'));
const missing = structuredClone(after);
const retained = new Set(before.grants.map(r => r.fingerprint));
const added = missing.grants.findIndex(r => !retained.has(r.fingerprint) && r.path.includes('/app/branding'));
assert(added >= 0);
missing.grants.splice(added, 1);
missing.rules.splice(added, 1);
missing.collections.find(c => c.name === 'pathrule').count--;
assert(deployment(before, missing, run).includes('ACCESS'));
const unexpected = structuredClone(after);
const lookup = unexpected.collections.find(c => c.name === 'cacheentry').indexes.find(i => i.partial);
lookup.filterHash = '0'.repeat(64);
fs.writeFileSync(file('unexpected.json'), JSON.stringify(unexpected));
const { liveEvidence } = require('../../dist/hook-migration/live-inventory');
assert(liveEvidence(file('unexpected.json'), before.sourceVersion).issues.includes('INCOMPLETE_INVENTORY'));
assert.deepEqual(issues.sort(), ['ATTACHMENTS', 'DASHBOARDS_OR_EDITS', 'DATA_CHECKS', 'PORTAL_SETTINGS', 'QUEUE_OR_REINDEX', 'STAGE_SAMPLES']);
fs.writeFileSync(file('trials.json'), JSON.stringify({ windowSeconds: null, runs: [run] }));
fs.copyFileSync(path.join(root, '1.post.json'), file('1.post.json'));
const report = cli(2, 'cutover', '--plan', 'review/plan.json', '--evidence', 'trials.json');
const [trial] = JSON.parse(fs.readFileSync(file('review/cutover.json'))).evidence.results;
assert.deepEqual(trial.issues.sort(), [...issues, 'HOOK_VERIFY', 'REHEARSAL_CONDITIONS', 'ENFORCED_RECORD_VERIFY'].sort());
assert(report.includes('rdmp / draft') && report.includes('legacy_name') && report.includes('Cutover — blocked'));
assert(report.includes('storage.record.redboxOid_1') && report.includes('Duplicate OID groups 0'));
assert(!report.includes('private-value'));
console.log('Offline fixture verified. Expected deployment blockers confirmed. Live cutover remains blocked.');
