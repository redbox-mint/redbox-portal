'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const browser = require('./reconcile-FM-030.cjs');
function reconcile(installation, runtime) {
  const result = browser.reconcile(installation, runtime);
  const assets = result.rows.filter(row => row.originalOwner === 'FM-031');
  assert.equal(assets.length, 15);
  assert(assets.every(row => row.classification === 'migrated' && row.owner === 'FM-031'));
  assert.deepEqual(result.counts, { browserAndIntegration: 220, migrated: 220, intentionalOverrides: 0, expressOnly: 0, later: 0 });
  const inventory = require('./FM-002.inventory.json');
  const core = path.resolve(__dirname, '../../../../packages/redbox-core/src/http/fastify');
  const { StaticOwnershipTable } = require(path.join(core, 'staticOwnership'));
  const { coreRouteName } = require(path.join(core, 'routes'));
  const { ownership, routePlan } = installation;
  const owners = new Set(ownership.declarations.map(({ route }) => coreRouteName(route.method, route.path)));
  const table = new StaticOwnershipTable(ownership.declarations, ownership.configuration, '/portal', routePlan, []);
  const entries = new Map(table.snapshot().map(entry => [entry.name, entry]));
  for (const row of inventory.routes) {
    assert(owners.has(row.name), 'Missing pre-static declaration: ' + row.name);
    const entry = entries.get(row.name);
    assert(entry && entry.phase === 'before-static', 'Missing pre-static owner: ' + row.name);
    assert.equal(entry.selected, Boolean(row.nativeBinding), row.name);
    if (['FM-033', 'FM-034', 'FM-035'].includes(row.ownerTask)) {
      assert(entry.selected, row.name);
      assert.deepEqual(entry.policies, row.access.effectivePolicies, row.name);
      assert.equal(entry.csrf, row.nativeBinding.effectiveCsrf, row.name);
      const download = row.source.export === 'datastreamReadRoutes' && row.action === 'doAttachment';
      assert.equal(entry.headFallsThrough, download, row.name);
      if (download) {
        const url = '/portal' + row.path.replace(/:\w+/g, 'sample');
        const select = method => table.select({ method, raw: { url } }).map(item =>
          [item.binding.route.declaration.name, item.selected, item.fallsThrough]);
        assert.deepEqual(select('GET'), [[row.name, true, false]]);
        assert.deepEqual(select('HEAD'), [[row.name, true, true], [row.head.explicitTarget, true, false]]);
        for (const method of ['PATCH', 'OPTIONS'])
          assert.deepEqual(select(method), [[row.head.explicitTarget, true, false]]);
      }
    }
  }
  const editors = result.rows.filter(row => ['emailTemplateRoutes', 'savedGridRoutes'].includes(row.source.export));
  assert.equal(editors.length, 24);
  for (const row of editors) {
    const entry = entries.get(row.name);
    assert(entry.selected && entry.phase === 'before-static', 'Editor static ownership: ' + row.name);
    assert.deepEqual(entry.policies, row.runtime.policies, row.name);
    assert.equal(entry.csrf, row.runtime.csrf, row.name);
    assert(entry.methods.includes(row.method.toUpperCase()), row.name);
    if (row.method === 'get') assert(entry.methods.includes('HEAD'), row.name);
  }
  const staticBoundaries = result.boundaries.filter(row => row.name === 'core-static-artifacts' && row.owner === 'FM-031');
  assert.equal(staticBoundaries.length, 1);
  return {
    ...result,
    assetCounts: { declarations: assets.length, migrated: assets.length, staticBoundaries: staticBoundaries.length, laterAssetEntries: 0 },
  };
}
async function main() {
  const f = await browser.offlineApplication();
  try {
    const report = reconcile(f.portal.installation);
    const file = path.join(__dirname, 'FM-031.reconciliation.json');
    const contents = JSON.stringify(report, null, 2) + '\n';
    if (process.argv.includes('--check'))
      assert.equal(await fs.readFile(file, 'utf8'), contents, 'Asset reconciliation drift');
    else await fs.writeFile(file, contents);
    console.log(JSON.stringify({ counts: report.counts, assetCounts: report.assetCounts }));
  } finally {
    await f.close();
  }
}
module.exports = { ...browser, reconcile };
if (require.main === module)
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
