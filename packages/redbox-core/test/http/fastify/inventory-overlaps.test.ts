import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { composeRoutes, coreRoutePrecedence, translateRoutePath } from '../../../dist/http/fastify/routes';
import { inventory, inventoryRegistration, productionInventoryOrder } from './inventory-fixture';

const registrations = productionInventoryOrder().map(inventoryRegistration);
const policies = [
  ...new Set(
    registrations.flatMap(route => route.effectivePolicies ?? []).filter((name): name is string => name !== false)
  ),
];
const pairKey = (first: string, second: string) => JSON.stringify([first, second].sort());
interface Pair {
  name: string;
  reason: string;
  winner: string;
  over: string;
  firstMethod: string;
  secondMethod: string;
  firstPath: string;
  secondPath: string;
  witness: string;
  disposition: 'declared' | 'FM-034';
}
const report: Pair[] = JSON.parse(
  readFileSync(
    path.resolve(__dirname, '../../../../../support/specs/fastify-migration/evidence/FM-010.overlaps.json'),
    'utf8'
  )
);

const splitIds = ['394ddcf5e5780223', '2f0b097b7c4390c0'];
const splits = new Set(splitIds.map(id => pairKey('core-http-get-' + id, 'core-http-all-' + id)));
const positions = new Map(registrations.map(({ declaration }, index) => [declaration.name, index]));

async function checkUnresolved(rootContext: string, legacyOrder: boolean, reviewed: boolean) {
  const expected = new Map(report.filter(row => !reviewed || row.disposition === 'FM-034')
    .map(row => [pairKey(row.winner, row.over), rootContext + row.witness]));
  assert.equal(expected.size, reviewed ? 2 : 250);
  await assert.rejects(composeRoutes(registrations, {
    policyNames: policies, rootContext, legacyOrder,
    ...(reviewed ? { precedence: coreRoutePrecedence.filter(edge => !splits.has(pairKey(edge.winner, edge.over))) } : {}),
  }), (error: unknown) => {
    assert(error instanceof Error && error.name === 'ExtensionError');
    const prefix = 'Extension host: ';
    assert(error.message.startsWith(prefix), error.message);
    const actual = new Map<string, string>();
    for (const line of error.message.slice(prefix.length).split('\n')) {
      const parts = /^route overlap at (\S+): (\S+) \/ (\S+) requires named precedence with a reason$/.exec(line);
      assert(parts, line);
      const key = pairKey(parts[2], parts[3]);
      assert(!actual.has(key), 'Duplicate diagnostic ' + key);
      actual.set(key, parts[1]);
    }
    assert.deepEqual(actual, expected);
    return true;
  });
}

describe('FM-010 complete inventory grammar and universal overlap audit', function () {
  this.timeout(120_000);
  it('accepts every live inventory pattern and declares each legitimate overlap individually', () => {
    assert.equal(registrations.length, 450);
    for (const row of inventory.routes) assert(translateRoutePath(row.original.path).length);
    assert.equal(positions.size, 450);
    assert.equal(report.length, 250);
    assert.equal(new Set(report.map(row => pairKey(row.winner, row.over))).size, 250);
    assert.deepEqual(new Set(report.filter(row => row.disposition === 'FM-034')
      .map(row => pairKey(row.winner, row.over))), splits);
    for (const row of report) {
      const first = positions.get(row.winner);
      const second = positions.get(row.over);
      assert(first !== undefined && second !== undefined && first < second, row.name);
      assert.equal(row.name, 'legacy.' + row.winner + '.over.' + row.over);
      assert(row.reason.trim(), row.name);
      assert.equal(row.firstPath, registrations[first].declaration.path, row.name);
      assert.equal(row.secondPath, registrations[second].declaration.path, row.name);
      assert.equal(row.firstMethod, registrations[first].declaration.method, row.name);
      assert.equal(row.secondMethod, registrations[second].declaration.method, row.name);
    }
    assert.equal(coreRoutePrecedence.length, 250);
    assert.equal(report.filter((entry: { disposition: string }) => entry.disposition === 'FM-034').length, 2);
    assert.deepEqual(
      report
        .filter((entry: { disposition: string }) => entry.disposition === 'declared')
        .map(({ name, reason, winner, over }: { name: string; reason: string; winner: string; over: string }) => ({
          name,
          reason,
          winner,
          over,
        })),
      coreRoutePrecedence.filter(edge => !splits.has(pairKey(edge.winner, edge.over)))
    );
    for (const row of report.filter(item => item.disposition === 'FM-034')) {
      const edge = coreRoutePrecedence.find(item => item.name === row.name);
      assert(edge);
      assert.equal(edge.winner, row.winner);
      assert.equal(edge.over, row.over);
      assert.match(edge.reason, /GET.*TUS.*HEAD/);
    }
    assert.equal(new Set(coreRoutePrecedence.map(entry => entry.name)).size, 250);
  });
  for (const rootContext of ['', '/research/v6'])
    for (const legacyOrder of [false, true]) {
      it(`rejects every undeclared overlap in all 450 sources, legacy=${legacyOrder}, root=${rootContext || '/'}`, async () => {
        await checkUnresolved(rootContext, legacyOrder, false);
      });
      it(`rejects exactly both attachment splits without their named precedence, legacy=${legacyOrder}, root=${rootContext || '/'}`, async () => {
        await checkUnresolved(rootContext, legacyOrder, true);
      });
      it(`audits the effective table with real metadata, legacy=${legacyOrder}, root=${rootContext || '/'}`, async () => {
        const fallthrough = new Set(
          inventory.routes.filter(row => row.head.behavior.includes('falls through')).map(row => row.name)
        );
        assert.deepEqual(fallthrough, new Set(splitIds.map(id => 'core-http-get-' + id)));
        for (const id of splitIds) {
          const download = inventory.routes.find(row => row.name === 'core-http-get-' + id);
          const upload = inventory.routes.find(row => row.name === 'core-http-all-' + id);
          assert(download && upload);
          assert.equal(download.action, 'doAttachment');
          assert.equal(download.head.explicitTarget, upload.name);
          assert.equal(upload.source.export, 'resumableUploadRoutes');
          assert.equal(download.path, upload.path);
        }
        const effective = registrations.map(route => fallthrough.has(route.declaration.name)
          ? { ...route, declaration: { ...route.declaration, head: { kind: 'none' as const } } }
          : route);
        const names = new Set(effective.map(route => route.declaration.name));
        const precedence = coreRoutePrecedence.filter(entry => names.has(entry.winner) && names.has(entry.over));
        assert.equal(effective.length, 450);
        assert.equal(precedence.length, 250);
        const run = composeRoutes(effective, { policyNames: policies, rootContext, legacyOrder, precedence });
        if (!legacyOrder) {
          await assert.rejects(run, /cannot retain winner/);
          return;
        }
        const composition = await run;
        for (const id of splitIds) {
          const download = 'core-http-get-' + id;
          const tus = 'core-http-all-' + id;
          const actions = composition.bindings.filter(binding =>
            [download, tus].includes(binding.route.declaration.name));
          for (const method of ['GET', 'HEAD', 'OPTIONS', 'PATCH']) {
            const matches = actions.filter(binding => binding.method === method);
            assert.deepEqual(matches.map(binding => [binding.route.declaration.name, binding.kind]),
              [[method === 'GET' ? download : tus, 'action']]);
          }
        }
        const real = composition.overlaps.filter(
          overlap => ![overlap.first, overlap.second].includes('portal.automatic-options')
        );
        assert.equal(real.length, 250);
        const automatic = composition.overlaps.filter(overlap =>
          [overlap.first, overlap.second].includes('portal.automatic-options'));
        assert.equal(automatic.length, 450);
        assert.deepEqual(new Set(automatic.map(overlap => overlap.precedence?.winner)), names);
        for (const overlap of automatic) assert.equal(overlap.precedence?.over, 'portal.automatic-options');
        assert(real.every(overlap => overlap.precedence?.reason));
        assert.deepEqual(
          new Set(real.map(overlap => pairKey(overlap.first, overlap.second))),
          new Set(precedence.map(entry => pairKey(entry.winner, entry.over)))
        );
        process.stdout.write(
          `FM-010 universal inventory: ${real.length} declared source pairs, ${composition.overlaps.length - real.length} named synthetic fallback pairs; root=${rootContext || '/'}.\n`
        );
      });
    }
});
