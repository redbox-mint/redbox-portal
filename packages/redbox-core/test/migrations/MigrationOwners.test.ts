import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';

interface Migration {
  up(input: { context: object }): Promise<void>;
}

const load = createRequire(__filename);
const dashboard = load('../../../../api/migrations/20260925T000000-dashboard-stage-configuration.js') as Migration;
const typeface = load('../../../../api/migrations/20260904000000-branding-typeface-backfill.js') as Migration;
const sidebar = load('../../../../api/migrations/20261014T000000-admin-sidebar-text-color.js') as Migration;
const runtime = load('@researchdatabox/redbox-core/dist/persistence/branding/runtime');

describe('Historical migration owners', () => {
  for (const explicit of [false, true]) {
    it(`preserves the ${explicit ? 'explicit' : 'Sails'} dashboard receiver and propagates failure for retry`, async () => {
      const failure = new Error('conversion paused');
      let attempts = 0;
      const service = {
        async migrateLegacyConfiguration() {
          assert.equal(this, service);
          if (++attempts === 1) throw failure;
        },
      };
      const context = {
        dashboardConfig: explicit ? service : undefined,
        services: { dashboardconfigservice: explicit ? { migrateLegacyConfiguration: assert.fail } : service },
      };
      await assert.rejects(dashboard.up({ context }), error => error === failure);
      await dashboard.up({ context });
      assert.equal(attempts, 2);
    });
  }

  it('resolves each repository at invocation and logs safe retention for unreadable config', async () => {
    const log = { info: sinon.spy() };
    const first = {
      log,
      get config(): never {
        throw new Error('unavailable');
      },
    };
    const second = { log };
    const lookup = sinon.stub(runtime, 'getBrandingRepository');
    try {
      lookup.withArgs(sinon.match.same(first)).returns({ listBrands: async () => [] });
      lookup.withArgs(sinon.match.same(second)).returns({ migrateAdminSidebarTextColor: async () => 2 });
      await typeface.up({ context: first });
      await sidebar.up({ context: second });
      assert.deepEqual(log.info.args.flat(), [
        'Branding typeface backfill: Invalid historyMaxVersions; using safe default 3.',
        'Branding typeface backfill complete: brands=0, preserved=0, pruned=0, retain=3.',
        'Admin sidebar text colour: migrated 2 branding and history settings.',
      ]);
    } finally {
      lookup.restore();
    }
  });

  for (const field of ['css', 'hash', 'matching']) {
    it(
      field === 'matching'
        ? 'accepts a matching concurrent publish before pruning'
        : `rejects a same-version ${field} conflict before pruning and retries after convergence`,
      async () => {
        const brand = { id: 'brand', css: ':root { --rb-primary: #abc; }', hash: 'published', version: 1 };
        const rows = [{ ...brand, id: 'old', version: 2, hash: 'old' }];
        const removeHistory = sinon.spy();
        const repository = {
          listBrands: async () => [{ ...brand }],
          listHistories: async (_id: string, order: string) => (order === 'DESC' ? [...rows].reverse() : [...rows]),
          backfillBrandTypeface: sinon.spy(),
          backfillHistoryTypeface: sinon.spy(),
          insertHistory: async (row: typeof brand) => {
            rows.push({ ...row, id: 'winner' });
            throw Object.assign(new Error('concurrent insert'), { code: 'E_UNIQUE' });
          },
          getHistory: async () => rows.at(-1),
          publishBrand: async () => null,
          getBrand: async () => ({ ...brand, version: 3, [field]: 'different' }),
          removeHistory,
        };
        const context = {
          config: { branding: { historyMaxVersions: 1 } },
          log: { info: sinon.spy(), verbose: sinon.spy() },
        };
        const lookup = sinon.stub(runtime, 'getBrandingRepository').returns(repository);
        try {
          if (field !== 'matching') {
            await assert.rejects(typeface.up({ context }), /concurrent brand update conflict/);
            assert.equal(removeHistory.callCount, 0);
            brand.version = 3;
          }
          await typeface.up({ context });
          assert.deepEqual(removeHistory.args, [['old']]);
        } finally {
          lookup.restore();
        }
      }
    );
  }
});
