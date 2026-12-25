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
import { firstValueFrom } from 'rxjs';

describe('ReportsService report configuration integration', function () {
  const mutableReportName = 'report-config-' + require('node:crypto').randomUUID();
  const solrReportName = mutableReportName + '-solr';

  let brand: any;

  const cleanupReports = async () => {
    if (!brand) {
      return;
    }
    await fixtureRemove("RBReport", {
      branding: brand.id,
      name: [mutableReportName, solrReportName],
    });
  };

  const createConfig = (overrides: Record<string, unknown> = {}) => ({
    name: mutableReportName,
    title: 'Integration report config',
    reportSource: 'database',
    databaseQuery: { queryName: 'listRDMPRecords' },
    solrQuery: null,
    filter: [
      {
        type: 'date-range',
        paramName: 'modified',
        message: 'Modified range',
        property: 'dateModified',
        database: {
          fromProperty: 'dateModifiedAfter',
          toProperty: 'dateModifiedBefore',
        },
      },
      {
        type: 'text',
        paramName: 'title',
        message: 'Title',
        property: 'title',
      },
    ],
    columns: [
      { label: 'Title', property: 'title' },
      { label: 'Date Modified', property: 'dateModified' },
    ],
    ...overrides,
  });

  before(async function () {
    brand = service('BrandingService').getBrand('default');
    await cleanupReports();
  });

  afterEach(async function () {
    await cleanupReports();
  });

  it('creates, reads, lists, updates, and deletes mutable database report configs in RBReport', async function () {
    const created = await service('ReportsService').createConfig(brand, createConfig());

    expect(created).to.include({
      name: mutableReportName,
      title: 'Integration report config',
      reportSource: 'database',
      readOnly: false,
      canEdit: true,
      canDelete: true,
      canPreview: true,
    });

    const persisted = await fixtureRow("RBReport", { key: `${brand.id}_${mutableReportName}` });
    expect(persisted).to.exist;
    expect(persisted).to.include({
      name: mutableReportName,
      title: 'Integration report config',
      branding: brand.id,
      reportSource: 'database',
    });
    expect(persisted.databaseQuery).to.deep.equal({ queryName: 'listRDMPRecords' });
    expect(persisted.columns).to.deep.equal([
      { label: 'Title', property: 'title', hide: false, exportTemplate: '', template: '', multivalue: false },
      { label: 'Date Modified', property: 'dateModified', hide: false, exportTemplate: '', template: '', multivalue: false },
    ]);

    const fetched = await service('ReportsService').getConfig(brand, mutableReportName);
    expect(fetched).to.include({ name: mutableReportName, title: 'Integration report config' });

    const listed = await service('ReportsService').listConfigs(brand);
    expect(listed.map((report: any) => report.name)).to.include(mutableReportName);

    const updated = await service('ReportsService').updateConfig(brand, mutableReportName, createConfig({
      title: 'Updated integration report config',
      columns: [{ label: 'Record OID', property: 'oid' }],
    }));
    expect(updated).to.include({ name: mutableReportName, title: 'Updated integration report config' });
    expect(updated.columns).to.deep.equal([
      { label: 'Record OID', property: 'oid', hide: false, exportTemplate: '', template: '', multivalue: false },
    ]);

    const persistedUpdate = await fixtureRow("RBReport", { key: `${brand.id}_${mutableReportName}` });
    expect(persistedUpdate.title).to.equal('Updated integration report config');
    expect(persistedUpdate.columns).to.deep.equal([
      { label: 'Record OID', property: 'oid', hide: false, exportTemplate: '', template: '', multivalue: false },
    ]);

    const deleted = await service('ReportsService').deleteConfig(brand, mutableReportName);
    expect(deleted).to.deep.equal({ deleted: true });
    expect(await fixtureRow("RBReport", { key: `${brand.id}_${mutableReportName}` })).to.not.exist;
  });

  it('previews a draft database report through the named-query execution path', async function () {
    const req = {
      param(name: string) {
        const values: Record<string, string> = {
          modified_fromDate: '2000-01-01T00:00:00.000Z',
          modified_toDate: '2999-12-31T23:59:59.999Z',
          title: '',
        };
        return values[name];
      },
    };

    const result = await service('ReportsService').previewConfig(brand, createConfig(), req, {
      portal: 'rdmp',
      caller: { brand, user: await firstValueFrom(service('UsersService').getUserWithUsername('admin')) },
    });

    expect(result).to.include({ success: true });
    expect(result.total).to.be.a('number');
    expect(result.records).to.be.an('array');
  });

  it('rejects invalid configs before writing to RBReport', async function () {
    try {
      await service('ReportsService').createConfig(brand, createConfig({ name: 'not url safe' }));
      expect.fail('Expected invalid name to throw');
    } catch (error: any) {
      expect(error.status).to.equal(400);
    }

    try {
      await service('ReportsService').createConfig(brand, createConfig({ databaseQuery: { queryName: 'does-not-exist' } }));
      expect.fail('Expected missing named query to throw');
    } catch (error: any) {
      expect(error.status).to.equal(400);
      expect(error.message).to.include("Named query 'does-not-exist' not found");
    }

    expect(await fixtureRow("RBReport", { key: `${brand.id}_${mutableReportName}` })).to.not.exist;
  });

  it('keeps solr report configs read-only for mutation APIs', async function () {
    await fixtureCreate("RBReport", {
      name: solrReportName,
      key: `${brand.id}_${solrReportName}`,
      branding: brand.id,
      title: 'Read-only solr integration report',
      reportSource: 'solr',
      solrQuery: { baseQuery: 'q=*:*', searchCore: 'record' },
      databaseQuery: null,
      filter: [],
      columns: [{ label: 'Title', property: 'title' }],
    });

    const report = await service('ReportsService').getConfig(brand, solrReportName);
    expect(report).to.include({
      name: solrReportName,
      readOnly: true,
      canEdit: false,
      canDelete: false,
      canPreview: false,
    });

    try {
      await service('ReportsService').updateConfig(brand, solrReportName, createConfig({ name: solrReportName }));
      expect.fail('Expected solr update to throw');
    } catch (error: any) {
      expect(error.status).to.equal(403);
    }

    try {
      await service('ReportsService').deleteConfig(brand, solrReportName);
      expect.fail('Expected solr delete to throw');
    } catch (error: any) {
      expect(error.status).to.equal(403);
    }

    expect(await fixtureRow("RBReport", { key: `${brand.id}_${solrReportName}` })).to.exist;
  });
});
