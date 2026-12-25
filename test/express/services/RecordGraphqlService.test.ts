const { current: nativeFixture, service } = require('../../helpers/portalFixture.cjs');
import { prismaDatabase, getIdentityRepositories, getBrandingRepository } from '@researchdatabox/redbox-core/dist/persistence/runtime.js';
import { prismaModelFilter } from '@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js';
import { recordGraphql } from '@researchdatabox/redbox-core/dist/config/recordGraphql.config.js';
import { escapeRegExp } from 'lodash';

async function release(...tasks: Array<() => Promise<unknown>>) {
  let failures = 0;
  for (const task of tasks) {
    try { await task(); } catch { failures++; }
  }
  if (failures) throw new Error('GraphQL fixture cleanup failures: ' + failures);
}

// The selected graph reads two closed-over configuration values. Keep the
// actual provider lookup, type/workflow checks and execution binding intact.
let restoreGraph: (() => void) | undefined;
function configureGraph() {
  const config = nativeFixture().config;
  const previous = config.recordGraphql;
  const ports = service('RecordGraphqlService').dependencies;
  const { getConfig, getGridEnvironment } = ports;
  restoreGraph = () => {
    ports.getConfig = getConfig;
    ports.getGridEnvironment = getGridEnvironment;
    config.recordGraphql = previous;
  };
  ports.getConfig = () => config.recordGraphql;
  ports.getGridEnvironment = async (...args: unknown[]) => ({
    ...await getGridEnvironment.apply(ports, args),
    cursorSecret: config.recordGraphql.cursorSecret,
  });
}
const identity = () => getIdentityRepositories(nativeFixture().owner);
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = [
    'IntegrationAudit',
    'BrandingConfigHistory',
    'RecordAudit',
    'Record',
    'DeletedRecord',
    'RecordSchemaArtifact',
    'RecordSchemaReference',
  ].includes(name);
  const client = storage ? await prismaDatabase(nativeFixture().owner, 'redboxStorage') : await prismaDatabase(nativeFixture().owner, 'mongodb');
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
function order(value: any): any {
  if (!value) return undefined;
  const parts =
    typeof value === 'string'
      ? value.split(',').map((v: string) => {
          const [field, direction = 'ASC'] = v.trim().split(/\s+/);
          return { [field]: direction };
        })
      : Array.isArray(value)
        ? value
        : [value];
  return Object.assign(
    {},
    ...parts.map((part: any) =>
      Object.fromEntries(
        Object.entries(part).map(([k, v]) => [k === 'id' ? '_id' : k, v === 'DESC' || v === -1 ? -1 : 1])
      )
    )
  );
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return identity().list(collection(name) as any, where, { populate: [options.populate] });
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCount(name: string, where: any = {}): Promise<number> {
  return (await fixtureRows(name, where)).length;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'Role' || name === 'PathRule')
    return identity().create(name === 'Role' ? 'role' : 'pathrule', values);
  if (name === 'User') return identity().create('user', values);
  if (name === 'BrandingConfig') return getBrandingRepository(nativeFixture().owner).createBrand(values);
  if (name === 'BrandingConfigHistory') return getBrandingRepository(nativeFixture().owner).insertHistory(values);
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
    return Promise.all(rows.map(row => getBrandingRepository(nativeFixture().owner).reviseBrand(row.id, values)));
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
    if (name === 'User' || name === 'Role') {
      await release(
        async () => identity().replaceMemberships(name === 'User' ? 'user' : 'role', row.id, []),
        async () => name === 'User' && row.username && fixtureRemove('UserAudit', { 'user.username': row.username }),
        remove);
    } else await remove();
  }));
  return rows;
}
async function fixtureCreateMany(name: string, rows: readonly object[]): Promise<void> {
  for (const row of rows) await fixtureCreate(name, row);
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { firstValueFrom } from 'rxjs';
import sinon from 'sinon';
import supertest from 'supertest';


describe('Record GraphQL through the portal', function () {
  this.timeout(60_000);
  const suffix = randomUUID();
  const username = `graphql-viewer-${suffix}`;
  const token = randomUUID();
  const path = '/default/rdmp/api/graphql';
  const oids = ['draft', 'queued', 'published', 'denied', 'foreign'].map(stage => `graphql-${stage}-${suffix}`);
  let app: Parameters<typeof supertest>[0];
  let userId: string;
  let pathRuleId: string;

  let caller;
  let formBefore;
  let formId: string;
  let graphql;

  async function request(query: string, bearer = token) {
    return supertest(app)
      .post(path)
      .set('Authorization', `Bearer ${bearer}`)
      .set('Accept', 'application/graphql-response+json')
      .send({ query });
  }
  function member(sdl: string, stage: string): string {
    const name = new RegExp(`type (M_dataPublication_${stage}_[a-f0-9]+)`).exec(sdl)?.[1];
    assert.ok(name, sdl);
    return name;
  }
  before(async () => {
    app = nativeFixture().server;
    configureGraph();

    nativeFixture().config.recordGraphql = { ...recordGraphql, enabled: true };
    graphql = service('recordgraphqlservice');
    assert.equal(typeof graphql.execute, 'function');
    const brand = service('BrandingService').getDefault();
    const role = service('RolesService').getRole(brand, 'Researcher');
    assert.ok(role?.id, 'Researcher role must exist on this brand');
    const user = await firstValueFrom<any>(
      service('UsersService').addLocalUser(username, 'GraphQL viewer', `${username}@example.edu.au`, 'V9!a' + randomUUID())
    );
    userId = String(user.id);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(user.id, [role.id]));
    await firstValueFrom<any>(service('UsersService').setUserKey(user.id, token));
    caller = { brand, portal: 'rdmp', user: { ...user, roles: [role] }, roles: [role] };
    const rule = await fixtureCreate('PathRule', { path, role: role.id, branding: brand.id, can_read: true });
    pathRuleId = String(rule.id);
    await service('PathRulesService').loadRules();
    for (const [index, stage] of ['draft', 'queued', 'published', 'denied', 'foreign'].entries()) {
      await fixtureCreate('Record', {
        redboxOid: oids[index],
        metadata: { title: `Stored ${stage}`, legacy: 'Retained REST data' },
        metaMetadata: {
          brandId: stage === 'foreign' ? 'other-brand' : brand.id,
          type: 'dataPublication',
          form: `dataPublication-1.0-${index < 3 ? stage : 'draft'}`,
        },
        workflow: { stage: index < 3 ? stage : 'draft' },
        authorization: {
          view: stage === 'denied' ? [] : [username],
          edit: [],
          viewRoles: [],
          editRoles: [],
          editPending: [],
          viewPending: [],
        },
      });
    }
  });
  afterEach(() => sinon.restore());
  after(async () => {
    await release(
      async () => formId && formBefore && fixturePatchOne('Form', { id: formId }, { configuration: formBefore }),
      async () => restoreGraph?.(),
      async () => fixtureRemove('Record', { redboxOid: oids }),
      async () => userId && fixtureRemove('User', { id: userId }),
      async () => pathRuleId && fixtureRemove('PathRule', { id: pathRuleId }),
      async () => service('PathRulesService').loadRules());
  });

  for (const [index, stage] of ['draft', 'queued', 'published'].entries())
    it(`reads the checked-in ${stage} publication form with a real bearer viewer`, async () => {
      // Checked-in publication forms are title-only stubs, not institution fixtures.
      const type = member(await graphql.describeReadSchema(caller), stage);
      const result = await request(
        `{ record(oid:"${oids[index]}") { oid recordType workflowStep form metadata { ... on ${type} { title } } } }`
      );
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.errors, undefined);
      assert.deepEqual(result.body.data.record.metadata, { title: `Stored ${stage}` });
      assert.equal(result.headers['content-type'].split(';')[0], 'application/graphql-response+json');
      assert.equal(result.headers['cache-control'], 'private, no-store');
    });
  it('rejects absent and invalid bearer authentication', async () => {
    const body = { query: `{ record(oid:"${oids[0]}") { oid } }` };
    for (const bearer of ['', 'invalid']) {
      const req = supertest(app).post(path).send(body);
      if (bearer) req.set('Authorization', `Bearer ${bearer}`);
      const result = await req;
      assert.equal(result.status, 401, JSON.stringify(result.body));
      assert.equal(result.body.errors[0].extensions.code, 'UNAUTHENTICATED');
    }
  });
  it('requires an explicit matching read rule even when a caller can view the record', async () => {
    const original = service('PathRulesService').getRulesFromPath.bind(service('PathRulesService'));
    sinon
      .stub(service('PathRulesService'), 'getRulesFromPath')
      .callsFake((target, brand) => (target === path ? null : original(target, brand)));
    const result = await request(`{ record(oid:"${oids[0]}") { oid } }`);
    assert.equal(result.status, 403);
    assert.equal(result.body.errors[0].extensions.code, 'FORBIDDEN');
  });
  it('denies records and conceals foreign-brand and missing records', async () => {
    for (const [oid, code] of [
      [oids[3], 'FORBIDDEN'],
      [oids[4], 'NOT_FOUND'],
      [`missing-${suffix}`, 'NOT_FOUND'],
    ]) {
      const result = await request(`{ record(oid:"${oid}") { oid } }`);
      assert.equal(result.status, 200);
      assert.equal(result.body.data.record, null);
      assert.equal(result.body.errors[0].extensions.code, code);
    }
  });
  it('uses the runtime RecordsService read override and one read for repeated aliases', async () => {
    const records = service('RecordsService');
    const getMeta = sinon.spy(records, 'getMeta');
    const view = sinon.spy(records, 'hasViewAccess');
    const result = await request(
      `{ first: record(oid:"${oids[0]}") { oid } second: record(oid:"${oids[0]}") { oid } }`
    );
    assert.equal(result.status, 200);
    assert.equal(getMeta.callCount, 1);
    assert.equal(view.callCount, 1);
    view.restore();
    sinon.stub(records, 'hasViewAccess').returns(false);
    const denied = await request(`{ record(oid:"${oids[0]}") { oid } }`);
    assert.equal(denied.body.errors[0].extensions.code, 'FORBIDDEN');
  });
  it('rejects excessive aliases, introspection, mutations and batches before reading storage', async () => {
    const reads = sinon.spy(service('RecordsService'), 'getMeta');
    for (const query of [
      `{ ${Array.from({ length: 6 }, (_, i) => `r${i}: record(oid:"${oids[0]}") { oid }`).join(' ')} }`,
      '{ __schema { queryType { name } } }',
      `mutation { record(oid:"${oids[0]}") { oid } }`,
    ]) {
      const result = await request(query);
      assert.equal(result.status, 400);
      assert.ok(result.body.errors);
    }
    const batch = await supertest(app)
      .post(path)
      .set('Authorization', `Bearer ${token}`)
      .send([{ query: '{ __typename }' }]);
    assert.equal(batch.status, 400);
    assert.equal(reads.callCount, 0);
  });
  it('rebuilds types after a persisted form edit and preserves REST defaults', async () => {
    const brand = service('BrandingService').getDefault();
    const form = await firstValueFrom<any>(service('FormsService').getFormByName('dataPublication-1.0-draft', true, brand.id));
    assert.ok(form?.configuration);
    formId = String(form.id);
    formBefore = form.configuration;
    const before = await graphql.describeReadSchema(caller);
    const type = member(before, 'draft');
    await fixturePatchOne('Form', { id: formId }, {
      configuration: {
        ...form.configuration,
        componentDefinitions: [
          ...form.configuration.componentDefinitions,
          {
            name: 'synthetic_added',
            component: { class: 'SimpleInputComponent' },
            model: { class: 'SimpleInputModel', config: {} },
          },
        ],
      },
    });
    const after = await graphql.describeReadSchema(caller);
    assert.ok(after.includes(type));
    assert.ok(after.includes('synthetic_added: String'));
    const result = await request(
      `{ record(oid:"${oids[0]}") { metadata { ... on ${type} { title synthetic_added } } } }`
    );
    assert.deepEqual(result.body.data.record.metadata, { title: 'Stored draft', synthetic_added: null });
    // Grant REST route access separately, then verify unprojected metadata still includes legacy fields.
    const role = service('RolesService').getRole(brand, 'Researcher');
    assert.ok(role?.id, 'Researcher role must exist on this brand');
    const rule = await fixtureCreate('PathRule', {
      path: '/default/rdmp/api/records/metadata/:oid',
      role: role.id,
      branding: brand.id,
      can_read: true,
    });
    try {
      await service('PathRulesService').loadRules();
      const rest = await supertest(app)
        .get(`/default/rdmp/api/records/metadata/${oids[0]}`)
        .set('Authorization', `Bearer ${token}`);
      assert.equal(rest.status, 200, JSON.stringify(rest.body));
      assert.ok(JSON.stringify(rest.body).includes('Retained REST data'));
    } finally {
      await release(async () => fixtureRemove('PathRule', { id: rule.id }),
        async () => service('PathRulesService').loadRules());
    }
  });
  it('returns a raw GraphQL response independent of REST API version and fails closed when disabled', async () => {
    const result = await supertest(app)
      .post(path)
      .set('Authorization', `Bearer ${token}`)
      .set('X-API-Version', '2.0')
      .send({ query: `{ record(oid:"${oids[0]}") { oid } }` });
    assert.equal(result.status, 200);
    assert.equal(result.body.meta, undefined);
    assert.ok(result.body.data.record);
    nativeFixture().config.recordGraphql = { ...recordGraphql, enabled: false };
    try {
      assert.equal((await request(`{ record(oid:"${oids[0]}") { oid } }`)).status, 503);
    } finally {
      nativeFixture().config.recordGraphql = { ...recordGraphql, enabled: true };
    }
  });
});
