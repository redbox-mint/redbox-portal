import { createRuleLedger } from '../services/testHelper';
import assert from 'node:assert/strict';
import { probes, runtimePatterns } from '../../src/services/pathRuleProbes';
import { uncoveredCorePaths, newlyProtectedPaths, normalizeRulePath, auth, emitMigration, migrationHelperSource } from '../../src';

const legacy: { path: string; role: string }[] = require('../../../redbox-dev-tools/test/resources/hook-migration/v4.6.1-auth-rules.json');
function seed(roles: { id: string; name: string; branding: string }[]) {
  return roles.flatMap(role => legacy.filter((rule, i) => rule.role === role.name &&
    legacy.findIndex(other => other.path === rule.path && other.role === rule.role) === i)
    .map(rule => ({ ...rule, role: role.id, branding: role.branding })));
}

const brandingconfig = { find: async () => ['a', 'b'].map(id => ({ id, name: id })) };
const migration = require('../../../../api/migrations/20261224T000000-core-path-rules');

describe('core migration prerequisites', () => {
  it('never seeds covered paths even when a restriction is narrower or belongs to another role', () => {
    const paths = uncoveredCorePaths(['/:branding/:portal/app/i18n/limited', '/:branding/:portal/generation/*']);
    assert.equal(newlyProtectedPaths.length, 17);
    assert(!paths.has('/:branding/:portal/app/i18n(/*)'));
    assert(!paths.has('/:branding/:portal/generation(/*)'));
    assert(!paths.has('/:branding/:portal/recordmeta(/*)'));
    assert(!paths.has('/:branding/:portal/api/users/:id/links'));
    assert(paths.has('/:branding/:portal/app/branding(/*)'));
  });

  it('fixes the brand while varying portal names and descendants', () => {
    const patterns = [
      '/:branding/:portal/app/branding(/*)',
      '/default/rdmp/app/branding/draft',
      '/second/other/app/branding/preview',
    ].flatMap(runtimePatterns);
    const paths = probes(patterns, 'Default');
    assert([...paths].every(path => path.startsWith('/default/')));
    assert(paths.has('/default/rdmp/app/branding/draft'));
    assert(paths.has('/default/probe/app/branding/probe'));
    assert(!paths.has('/default/other/app/branding/preview'));
    const update = '/:branding/:portal/user/update';
    const literal = ['/default/:portal/user/update'];
    assert(!uncoveredCorePaths(literal, 'default').has(update));
    assert(uncoveredCorePaths(literal, 'second').has(update));
  });

  it('distinguishes mandatory tails and expands optional embedded parameters', () => {
    const mandatory = probes(runtimePatterns('/report/*'));
    assert(!mandatory.has('/report'));
    assert(mandatory.has('/report/probe'));
    assert(probes(runtimePatterns('/report(/*)')).has('/report'));
    const embedded = probes(runtimePatterns('/report(/item-:id)'));
    assert(embedded.has('/report') && embedded.has('/report/item-probe'));
  });

  it('probes every protected boundary beyond overlapping finite routes and named character classes', () => {
    const patterns = [...newlyProtectedPaths, '/:branding/:portal/query/vocab(/:queryId)',
      '/:branding/:portal/app/data-grids/:id/:scope/:key/:more'].flatMap(runtimePatterns);
    const paths = probes(patterns, 'second');
    for (const pattern of newlyProtectedPaths) {
      const base = pattern.replace(':branding', 'second').replace('(/*)', '').replace(/:\w+/g, 'probe');
      for (const suffix of ['', '/probe', '/party.v1', '/with-hyphen', '/a%2Fb', '//probe'])
        assert(paths.has(base + suffix), base + suffix);
      assert([...paths].some(path => path.startsWith(base + '/') && path.split('/').length > 9), base);
    }
    assert(paths.has('/second/probe/query/vocab/party.v1'));
    assert(paths.has('/second/probe/app/data-grids/probe/probe'));
  });

  it('exports the emitter and shared source', () => {
    assert.equal(typeof emitMigration, 'function');
    assert.match(migrationHelperSource, /visibilityExpression/);
  });

  it('leaves empty databases to bootstrap and fills gaps once per brand and role', async () => {
    const rows: Array<Record<string, unknown>> = [];
    const roles = ['a', 'b'].map(branding => ({ branding, name: 'Admin', id: branding + '-admin' }));
    const models = {
      migration: createRuleLedger(),
      brandingconfig,
      role: { find: async () => roles },
      pathrule: { find: async () => rows, create: async (row: Record<string, unknown>) => rows.push(row) },
    };
    const run = () => migration.up({ context: { models } });
    await run();
    assert.equal(rows.length, 0);
    const paths = new Set([...legacy, ...auth.rules.filter(r => newlyProtectedPaths.includes(r.path))]
      .filter(rule => rule.role === 'Admin').map(rule => rule.path));
    const custom = { branding: 'a', role: 'a-admin', path: '/:branding/:portal/APP/BRANDING(/*)/', can_update: false };
    rows.push({ ...custom }, ...seed(roles));
    await run();
    await run();
    assert.deepEqual(rows[0], custom);
    assert.equal(rows.length, paths.size * 2);
    for (const role of roles) {
      assert.deepEqual(new Set(rows.filter(row => row.role === role.id && row.branding === role.branding).map(row => normalizeRulePath(String(row.path)))), new Set([...paths].map(normalizeRulePath)));
    }
    rows.splice(rows.findIndex(row => row.branding === 'b' && row.seedMigration), 1);
    const withdrawn = rows.slice();
    await run();
    await require('../../../../api/migrations/20261226T010000-complete-core-path-rules')
      .up({ context: { models, config: { appmode: { portalUpgrade: true } } } });
    assert.deepEqual(rows, withdrawn);
  });

  it('resumes before each backfill grant and its final ledger write', async function() {
    this.timeout(30000);
    const roles = auth.roles.map(({ name }) => ({ name, branding: 'a', id: 'a' + name }));
    const initial = seed(roles);
    const expected = auth.rules.filter(rule => newlyProtectedPaths.includes(rule.path));
    for (let cut = 0; cut <= expected.length; cut++) {
      const rows: Array<Record<string, unknown>> = initial.slice();
      const ledger = createRuleLedger();
      let writes = 0;
      const stop = () => { if (writes++ === cut) throw Error('interrupted'); };
      const models = {
        brandingconfig: { find: async () => [{ name: 'a', id: 'a' }] },
        role: { find: async () => roles },
        migration: { ...ledger, create: async (entry: { name: string }) => {
          stop();
          return ledger.create(entry);
        } },
        pathrule: { find: async () => rows, create: async (row: Record<string, unknown>) => {
          stop();
          rows.push(row);
        } },
      };
      const run = () => migration.up({ context: { models } });
      await assert.rejects(run(), /interrupted/);
      await run();
      await run();
      assert.equal(rows.length, initial.length + expected.length);
      assert.equal(writes, expected.length + 2);
    }
  });

  it('resumes after a partial write without changing covered paths for either brand', async () => {
    const complete = require('../../../../api/migrations/20261226T010000-complete-core-path-rules');
    const roles = ['a', 'b'].flatMap(branding => auth.roles.map(({ name }) => ({ name, branding, id: branding + name })));
    const custom = { branding: 'b', role: 'bLibrarians', path: '/:branding/:portal/RECORDMETA(/*)/', can_update: false };
    const rows: Array<Record<string, unknown>> = [{ ...custom }, ...seed(roles)];
    const initial = rows.slice();
    let interrupt = true;
    const ledger = createRuleLedger();
    const run = (portalUpgrade = true) => complete.up({ context: { config: { appmode: { portalUpgrade } }, models: {
      migration: ledger,
      brandingconfig,
      role: { find: async () => roles },
      pathrule: {
        find: async () => rows,
        create: async (row: Record<string, unknown>) => {
          rows.push(row);
          if (interrupt && rows.length === initial.length + 12) throw Error('interrupted');
        },
      },
    } } });
    await run(false);
    assert.deepEqual(rows, initial);
    await assert.rejects(run(), /interrupted/);
    interrupt = false;
    await run();
    await run();
    assert.deepEqual(rows[0], custom);
    for (const role of roles) {
      const expected = new Set([
        ...initial.filter(r => r.role === role.id).map(r => normalizeRulePath(String(r.path))),
        ...auth.rules.filter(r => r.role === role.name && newlyProtectedPaths.includes(r.path)).map(r => normalizeRulePath(r.path)),
      ]);
      const actual = rows.filter(r => r.role === role.id && r.branding === role.branding);
      assert.equal(actual.length, expected.size);
      assert.deepEqual(new Set(actual.map(r => normalizeRulePath(String(r.path)))), expected);
    }
  });
});
