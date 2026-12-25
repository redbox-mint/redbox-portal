import { expect } from 'chai';
const { current: portal, service } = require('../../helpers/portalFixture.cjs');
async function release(...steps: Array<() => Promise<unknown>>) {
  let failed = 0;
  for (const step of steps) {
    try { await step(); } catch { failed++; }
  }
  if (failed) throw new Error('Reporting fixture cleanup failures: ' + failed);
}
import { escapeRegExp } from 'lodash';
const { getIdentityRepositories, getBrandingRepository, getReferenceRepositories, prismaDatabase, mongoDatabase, mongoResourceDatabase } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = name === 'Record';
  const client = storage ? await prismaDatabase(portal().owner, 'redboxStorage') : await prismaDatabase(portal().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'NamedQuery') return getReferenceRepositories(portal().owner).namedQueries.createDefinition(values);
  if (name === 'RBReport') return getReferenceRepositories(portal().owner).reports.createDefinition(values);
  if (name === 'BrandingConfig') return getBrandingRepository(portal().owner).createBrand(values);
  const { id, ...data } = values;
  return snapshot(
    await (
      await model(name)
    ).create({
      ...data,
      ...(id ? { _id: id } : {}),
      createdAt: data.createdAt ?? new Date().toISOString(),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
  );
}
async function fixturePatch(name: string, where: any, values: any): Promise<any[]> {
  const rows = await fixtureRows(name, where);
  if (name === 'BrandingConfig')
    return Promise.all(rows.map(row => getBrandingRepository(portal().owner).reviseBrand(row.id, values)));
  const entity = await model(name),
    result = [];
  for (const row of rows) result.push(snapshot(await entity.where(prismaModelFilter({ _id: row.id })).update(values)));
  return result;
}
async function fixturePatchOne(name: string, where: any, values: any): Promise<any> {
  return (await fixturePatch(name, where, values))[0] ?? null;
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await release(...rows.map(row => async () => {
    const remove = async () => entity.where(prismaModelFilter({ _id: row.id })).delete();
    if (name === 'User') await release(
      async () => getIdentityRepositories(portal().owner).replaceMemberships('user', row.id, []),
      async () => fixtureRemove('UserAudit', { 'user.id': row.id }),
      async () => fixtureRemove('UserAudit', { 'user.username': row.username }),
      remove);
    else await remove();
  }));
  return rows;
}

const dashboardMigration = require('@researchdatabox/redbox-core/dist/dashboards/DashboardConfig.js');

/**
 * Exercises revision-conditioned writes against the real datastore. Mock-only
 * concurrency tests cannot show that two writers based on the same revision
 * cannot both succeed.
 */
describe('DashboardConfigService (datastore)', function () {
  const target = { kind: 'workflow', recordType: 'rdmp', stage: 'draft' };
  let brand: any;
  let original: any;
  after(async () => {
    if (original) {
      const { id, ...values } = original;
      await fixturePatchOne('DashboardConfiguration', { id }, values);
    }
  });

  before(async function () {
    brand = service('BrandingService').getDefault();
    original = await fixtureRow('DashboardConfiguration', { branding: String(brand.id) });
    expect(original).to.exist;
    expect(service('DashboardConfigService').isReady()).to.equal(true);
  });

  async function current() {
    return service('DashboardConfigService').getTargetSettings(brand, target);
  }

  function withTitle(settings: any, title: string) {
    const next = JSON.parse(JSON.stringify(settings));
    next.tableConfig.rowConfig = [{ title, variable: 'metadata.title', template: '{{metadata.title}}' }];
    return next;
  }

  it('keeps exactly one brand document behind a unique index', async function () {
    const docs = await fixtureRows("DashboardConfiguration", { branding: String(brand.id) });
    expect(docs).to.have.length(1);
    let duplicateId: string | undefined;
    let duplicateRejected = false;
    try {
      const accidental = await fixtureCreate("DashboardConfiguration", { branding: String(brand.id), revision: 1, configData: docs[0].configData });
      duplicateId = accidental.id;
    } catch (error) {
      duplicateRejected = true;
    }
    if (duplicateId) await fixtureRemove('DashboardConfiguration', { id: duplicateId });
    expect(duplicateRejected).to.equal(true);
  });

  it('lets only one of two concurrent saves based on the same revision succeed', async function () {
    const base = await current();
    const results = await Promise.allSettled([
      service('DashboardConfigService').saveTargetSettings(brand, target, { expectedRevision: base.revision, settings: withTitle(base.settings, 'Writer A') }),
      service('DashboardConfigService').saveTargetSettings(brand, target, { expectedRevision: base.revision, settings: withTitle(base.settings, 'Writer B') }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).to.have.length(1);
    expect(rejected).to.have.length(1);
    expect(rejected[0].reason.code).to.equal('stale-revision');

    const after = await current();
    expect(after.revision).to.equal(base.revision + 1);
    expect(['Writer A', 'Writer B']).to.include(after.settings.tableConfig.rowConfig[0].title);
  });

  it('applies a copy to every destination in one revision or to none', async function () {
    const destinations = [
      { kind: 'workflow', recordType: 'dataRecord', stage: 'draft' },
      { kind: 'workflow', recordType: 'dataPublication', stage: 'draft' },
    ];
    const preview = await service('DashboardConfigService').previewCopy(brand, { source: target, destinations, groups: ['columnsAndActions'] });
    const acknowledgedWarningIds = preview.warnings.map((w: any) => w.id);
    const result = await service('DashboardConfigService').applyCopy(brand, { ...preview, groups: ['columnsAndActions'], acknowledgedWarningIds });
    expect(result.updated).to.equal(2);
    expect(result.revision).to.equal(preview.expectedRevision + 1);

    // Replaying the same reviewed preview is stale and changes nothing.
    let code = '';
    try {
      await service('DashboardConfigService').applyCopy(brand, { ...preview, groups: ['columnsAndActions'], acknowledgedWarningIds });
    } catch (error: any) {
      code = error.code;
    }
    expect(code).to.equal('stale-preview');
    expect((await current()).revision).to.equal(result.revision);
  });

  it('creates one migrated document and preserves the first recovery snapshot on rerun', async function () {
    const suffix = Date.now().toString();
    const createdBrand = await fixtureCreate("BrandingConfig", { name: `dashboard-migration-${suffix}`, variables: {} });
    const brandId = String(createdBrand.id);
    const previousDashboardViews = service('DashboardConfigService').input.config.dashboardview;
    const previousDashboardTypes = service('DashboardConfigService').input.config.dashboardtype;
    let legacyOverride: any;

    try {
      // Keep this test focused on persistence: the new brand has no workflow
      // stages, views or profiles to migrate, but it has legacy AppConfig data.
      service('DashboardConfigService').input.config.dashboardview = {};
      service('DashboardConfigService').input.config.dashboardtype = {};
      legacyOverride = await fixtureCreate("AppConfig", {
        branding: brandId,
        configKey: dashboardMigration.DASHBOARD_LEGACY_OVERRIDE_KEY,
        configData: { recordTypes: {}, views: {} },
      });

      await service('DashboardConfigService').migrateLegacyConfiguration();

      const docs = await fixtureRows("DashboardConfiguration", { branding: brandId });
      expect(docs).to.have.length(1);
      expect(docs[0].revision).to.equal(1);
      const snapshots = await fixtureRows("AppConfig", {
        branding: brandId,
        configKey: dashboardMigration.DASHBOARD_LEGACY_SNAPSHOT_KEY,
      });
      expect(snapshots).to.have.length(1);
      const firstSnapshot = JSON.parse(JSON.stringify(snapshots[0].configData));
      expect(firstSnapshot.appConfigDashboardTableConfigRows).to.have.length(1);
      expect(firstSnapshot.appConfigDashboardTableConfigRows[0].configData).to.deep.equal({ recordTypes: {}, views: {} });

      await fixturePatchOne("AppConfig", { id: legacyOverride.id }, {
        configData: { recordTypes: { changedAfterMigration: {} }, views: {} },
      });
      await service('DashboardConfigService').migrateLegacyConfiguration();

      const rerunDocs = await fixtureRows("DashboardConfiguration", { branding: brandId });
      const rerunSnapshots = await fixtureRows("AppConfig", {
        branding: brandId,
        configKey: dashboardMigration.DASHBOARD_LEGACY_SNAPSHOT_KEY,
      });
      expect(rerunDocs).to.have.length(1);
      expect(rerunDocs[0].revision).to.equal(1);
      expect(rerunSnapshots).to.have.length(1);
      expect(rerunSnapshots[0].configData).to.deep.equal(firstSnapshot);
    } finally {
      service('DashboardConfigService').input.config.dashboardview = previousDashboardViews;
      service('DashboardConfigService').input.config.dashboardtype = previousDashboardTypes;
      await release(
        async () => fixtureRemove('DashboardConfiguration', { branding: brandId }),
        async () => fixtureRemove('AppConfig', { branding: brandId }),
        async () => fixtureRemove('BrandingConfig', { id: brandId }));
    }
  });
});
