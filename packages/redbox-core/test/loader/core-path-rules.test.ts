import assert from 'node:assert/strict';
import { normalizeRulePath, auth, emitMigration, migrationHelperSource } from '../../src';

const migration = require('../../../../api/migrations/20261224T000000-core-path-rules');

describe('core migration prerequisites', () => {
  it('exports the emitter and shared source', () => {
    assert.equal(typeof emitMigration, 'function');
    assert.match(migrationHelperSource, /visibilityExpression/);
  });

  it('leaves empty databases to bootstrap and fills gaps once per brand and role', async () => {
    const rows: Array<Record<string, unknown>> = [];
    const roles = ['a', 'b'].map(branding => ({ branding, name: 'Admin', id: branding + '-admin' }));
    const models = {
      role: { find: async () => roles },
      pathrule: { find: async () => rows, create: async (row: Record<string, unknown>) => rows.push(row) },
    };
    const run = () => migration.up({ context: { models } });
    await run();
    assert.equal(rows.length, 0);
    const paths = new Set(auth.rules.filter(rule => rule.role === 'Admin').map(rule => rule.path));
    const custom = { branding: 'a', role: 'a-admin', path: '/:branding/:portal/APP/BRANDING(/*)/', can_update: false };
    rows.push({ ...custom });
    await run();
    await run();
    assert.deepEqual(rows[0], custom);
    assert.equal(rows.length, paths.size * 2);
    for (const role of roles) {
      assert.deepEqual(new Set(rows.filter(row => row.role === role.id && row.branding === role.branding).map(row => normalizeRulePath(String(row.path)))), new Set([...paths].map(normalizeRulePath)));
    }
  });

  it('resumes after a partial write and includes record and metadata grants for both brands', async () => {
    const complete = require('../../../../api/migrations/20261226T010000-complete-core-path-rules');
    const roles = ['a', 'b'].flatMap(branding => auth.roles.map(({ name }) => ({ name, branding, id: branding + name })));
    const custom = { branding: 'b', role: 'bLibrarians', path: '/:branding/:portal/RECORDMETA(/*)/', can_update: false };
    const rows: Array<Record<string, unknown>> = [{ ...custom }];
    let interrupt = true;
    const run = (portalUpgrade = true) => complete.up({ context: { config: { appmode: { portalUpgrade } }, models: {
      role: { find: async () => roles },
      pathrule: {
        find: async () => rows,
        create: async (row: Record<string, unknown>) => {
          rows.push(row);
          if (interrupt && rows.length === 12) throw Error('interrupted');
        },
      },
    } } });
    await run(false);
    assert.deepEqual(rows, [custom]);
    await assert.rejects(run(), /interrupted/);
    interrupt = false;
    await run();
    await run();
    assert.deepEqual(rows[0], custom);
    for (const role of roles) {
      const expected = new Set(auth.rules.filter(r => r.role === role.name).map(r => normalizeRulePath(r.path)));
      const actual = rows.filter(r => r.role === role.id && r.branding === role.branding);
      assert.equal(actual.length, expected.size);
      assert.deepEqual(new Set(actual.map(r => normalizeRulePath(String(r.path)))), expected);
    }
  });
});
