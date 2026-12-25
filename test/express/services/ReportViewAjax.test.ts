import { expect } from 'chai';
const { current: portal, service } = require('../../helpers/portalFixture.cjs');
async function release(...steps: Array<() => Promise<unknown>>) {
  let failed = 0;
  for (const step of steps) {
    try { await step(); } catch { failed++; }
  }
  if (failed) throw new Error('Reporting fixture cleanup failures: ' + failed);
}
const sessions = new Set<supertest.Agent>();
async function csrfToken(agent: supertest.Agent): Promise<string> {
  const response = await agent.get('/csrfToken').query({ branding: 'default', portal: 'rdmp' }).expect(200);
  const token = response.body._csrf;
  if (typeof token !== 'string' || !token) throw new Error('Session CSRF unavailable');
  return token;
}
async function signIn(agent: supertest.Agent, username = 'admin', password = 'rbadmin') {
  const token = await csrfToken(agent);
  sessions.add(agent);
  const response = await agent.post('/user/login_local').set('X-CSRF-Token', token)
    .set('X-Source', 'jsclient').send({ username, password, branding: 'default', portal: 'rdmp' }).expect(200);
  if (response.body.user?.username !== username) throw new Error('Wrong session identity');
}
async function closeSessions() {
  await release(...Array.from(sessions, agent => async () => {
    const token = await csrfToken(agent);
    await agent.post('/default/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
    sessions.delete(agent);
  }));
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
import supertest from 'supertest';
import axios from 'axios';
import { firstValueFrom } from 'rxjs';
import { ReportSource } from '@researchdatabox/redbox-core/dist/model/config/ReportConfig';

/** Real Mongo/Solr pagination through the authenticated report-view HTTP endpoints. */
describe('Report view AJAX sorting', function () {
  this.timeout(60_000);
  const prefix = `report-sort-${Date.now()}`;
  let brand: any;
  let collection: any;
  let agent: supertest.Agent;
  let solrUrl: string;
  async function updateSolr(url: string, data: unknown) {
    try { await axios.post(url, data, { timeout: 15000 }); }
    catch { throw new Error('Reporting fixture Solr update failed'); }
  }
  const names = [`${prefix}-database`, `${prefix}-solr`];
  const ids = [0, 1, 2].map(index => `${prefix}-${index}`);

  before(async () => {
    brand = service('BrandingService').getDefault();
    collection = (await mongoDatabase(portal().owner, 'redboxStorage')).collection('record');
    await collection.insertMany(
      ['Bravo', 'Zulu', 'Alpha'].map((title, index) => ({
        redboxOid: ids[index],
        metadata: { title },
        metaMetadata: { brandId: brand.id, type: prefix },
        dateCreated: `2026-01-0${index + 1}T00:00:00.000Z`,
        lastSaveDate: '2026-01-01T00:00:00.000Z',
      }))
    );
    await service('NamedQueryService').create(brand, prefix, {
      collectionName: 'record',
      brandIdFieldPath: 'metaMetadata.brandId',
      mongoQuery: { 'metaMetadata.type': prefix },
      queryParams: {},
      resultObjectMapping: { alias: '{{record.metadata.title}}' },
      sort: [{ dateCreated: 'DESC' }],
    });
    await firstValueFrom(
      service('ReportsService').create(brand, names[0], {
        title: 'Sorting database fixture',
        reportSource: ReportSource.database,
        databaseQuery: { queryName: prefix },
        solrQuery: null,
        filter: [],
        columns: [{ label: 'Title', property: 'title', hide: false, template: '', exportTemplate: '' }],
      })
    );
    const options = portal().config.solr.cores.default.options;
    solrUrl = `${options.https ? 'https' : 'http'}://${options.host}:${options.port}/solr/${options.core}/update?commit=true`;
    await updateSolr(
      solrUrl,
      ids.map((id, index) => ({
        id,
        metaMetadata_brandId: brand.id,
        date_report_sort: `2026-01-0${index + 1}T00:00:00Z`,
      }))
    );
    await firstValueFrom(
      service('ReportsService').create(brand, names[1], {
        title: 'Sorting Solr fixture',
        reportSource: ReportSource.solr,
        databaseQuery: null,
        solrQuery: { baseQuery: `q=id:(${ids.join(' OR ')})`, searchCore: 'default' },
        filter: [],
        columns: [{ label: 'Created', property: 'date_report_sort', hide: false, template: '', exportTemplate: '' }],
      })
    );
    agent = supertest.agent(portal().server);
    await signIn(agent);
  });

  after(async () => {
    // Every fixture is scoped to a unique prefix; never change existing records/configuration.
    await release(closeSessions,
      async () => collection && collection.deleteMany({ redboxOid: { $in: ids } }),
      async () => brand && fixtureRemove('RBReport', { branding: brand.id, name: names }),
      async () => brand && fixtureRemove('NamedQuery', { branding: brand.id, name: prefix }),
      async () => solrUrl && axios.post(solrUrl, { delete: ids.map(id => ({ id })) }));
  });

  for (const [index, field, ascending] of [
    [0, 'title', ['Alpha', 'Bravo', 'Zulu']],
    [1, 'date_report_sort', ['2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z']],
  ] as const) {
    it(`sorts ${index === 0 ? 'database' : 'Solr'} results across pages and matches CSV`, async () => {
      const base = '/default/rdmp/admin';
      const metadata = await agent
        .get(`${base}/getReport`)
        .set('X-Source', 'jsclient')
        .query({ name: names[index] })
        .expect(200);
      expect(metadata.body.reportSource).to.equal(index === 0 ? 'database' : 'solr');
      expect(metadata.body.columns[0].sortable).to.equal(true);
      expect('solrQuery' in metadata.body).to.equal(false);
      expect(metadata.body.databaseQuery).to.deep.equal(index === 0 ? { queryName: prefix } : null);
      for (const sortDirection of ['asc', 'desc']) {
        const expected = sortDirection === 'asc' ? [...ascending] : [...ascending].reverse();
        for (let start = 0; start < 3; start++) {
          const response = await agent
            .get(`${base}/getReportResults`)
            .set('X-Source', 'jsclient')
            .query({ name: names[index], sortField: field, sortDirection, start, rows: 1 })
            .expect(200);
          expect(response.body.total).to.equal(3);
          expect(response.body.records[0][field]).to.equal(expected[start]);
        }
        const csv = await agent
          .get(`${base}/downloadReportCSV`)
          .set('X-Source', 'jsclient')
          .query({ name: names[index], sortField: field, sortDirection })
          .expect(200);
        expect(csv.text.trim().split('\n').slice(1)).to.deep.equal(expected);
      }
      const baseline = await agent
        .get(`${base}/getReportResults`)
        .set('X-Source', 'jsclient')
        .query({ name: names[index] })
        .expect(200);
      const invalid = await agent
        .get(`${base}/getReportResults`)
        .set('X-Source', 'jsclient')
        .query({ name: names[index], sortField: 'title desc,id', sortDirection: 'asc' })
        .expect(200);
      expect(invalid.body.records).to.deep.equal(baseline.body.records);
    });
  }

  it('does not disclose reports to an unauthenticated caller', async () => {
    const response = await supertest(portal().server)
      .get('/default/rdmp/admin/getReport')
      .set('X-Source', 'jsclient')
      .query({ name: names[0] });
    expect(response.status).to.equal(401);
    expect(response.headers['www-authenticate']).to.equal('Bearer');
    expect('columns' in response.body).to.equal(false);
  });
});
