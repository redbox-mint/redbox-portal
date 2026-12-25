const authenticated = new Set<supertest.Agent>();
async function closeSessions() {
  const errors: unknown[] = [];
  for (const agent of [...authenticated].reverse()) {
    try {
      const token = await agent.get('/csrfToken?branding=default&portal=rdmp').expect(200);
      if (!token.body._csrf) throw new Error('Missing logout CSRF token');
      await agent.post('/default/rdmp/user/logout').set('X-CSRF-Token', token.body._csrf).send({}).expect(302);
      authenticated.delete(agent);
    } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'Authenticated session cleanup failed');
}

const { current: activePortal, service: selectedDomain } = require('../../helpers/portalFixture.cjs');
const compiled = (name: string) => require(require('node:path').join(
  require('node:path').dirname(require.resolve('@researchdatabox/redbox-core/package.json')), 'dist', name + '.js'
));
import { escapeRegExp } from 'lodash';
const { prismaDatabase, getIdentityRepositories, getReferenceRepositories, getBrandingRepository } = compiled('persistence/runtime');
const { prismaModelFilter } = compiled('persistence/prisma/modelFilter');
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
  const client = storage ? await prismaDatabase(activePortal().owner, 'redboxStorage') : await prismaDatabase(activePortal().owner, 'mongodb');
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
    return getIdentityRepositories(activePortal().owner).list(collection(name) as any, where, { populate: [options.populate] });
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureCount(name: string, where: any = {}): Promise<number> {
  return (await fixtureRows(name, where)).length;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'NamedQuery') return getReferenceRepositories(activePortal().owner).namedQueries.createDefinition(values);
  if (name === 'RBReport') return getReferenceRepositories(activePortal().owner).reports.createDefinition(values);
  if (name === 'Role' || name === 'PathRule')
    return getIdentityRepositories(activePortal().owner).create(name === 'Role' ? 'role' : 'pathrule', values);
  if (name === 'User') return getIdentityRepositories(activePortal().owner).create('user', values);
  if (name === 'BrandingConfig') return getBrandingRepository(activePortal().owner).createBrand(values);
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
  for (const row of rows) {
    if (name === 'User' || name === 'Role')
      await getIdentityRepositories(activePortal().owner).replaceMemberships(name === 'User' ? 'user' : 'role', row.id, []);
    await entity.where(prismaModelFilter({ _id: row.id })).delete();
  }
  return rows;
}
async function releaseAll(...steps: Array<() => unknown>) {
  const failures: unknown[] = [];
  for (const step of steps) {
    try { await step(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Query fixture cleanup failed');
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { firstValueFrom } from 'rxjs';

/** Real route/policy/database coverage, including session-backed CSRF enforcement. */
describe('Schema-assisted query and report release contracts', function () {
  this.timeout(60_000);
  const suffix = randomUUID().replace(/-/g, '');
  const name = `assist_${suffix}`;
  const prefix = '/default/rdmp/api';
  const definition = {
    name,
    collectionName: 'record',
    mongoQuery: { 'metadata.releaseFixture': suffix },
    queryParams: {},
    resultObjectMapping: { projectTitle: 'record.metadata.title' },
  };
  const report = {
    name,
    title: 'Release verification',
    reportSource: 'database',
    databaseQuery: { queryName: name },
    solrQuery: null,
    filter: [],
    columns: [{ label: 'Project', property: 'metadata.projectTitle', exportTemplate: '{{recordTableMeta.val}}' }],
  };
  let admin: supertest.Agent;
  let author: supertest.Agent;
  let anonymous: supertest.Agent;
  let csrf: string;
  let authorCsrf: string;
  let userId: string;
  let brand: any;
  let role: any;
  let pathRule: any;

  async function login(agent: supertest.Agent, username: string, password: string): Promise<string> {
    const token = (await agent.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
    await agent
      .post('/user/login_local')
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', token ?? '')
      .send({ username, password, branding: 'default', portal: 'rdmp' })
      .expect(200);
    authenticated.add(agent);
    return (await agent.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
  }
  function request(agent: supertest.Agent, method: string, path: string, token?: string) {
    const req = agent[method](`${prefix}${path}`).set('X-Source', 'jsclient').set('Accept', 'application/json');
    if (token) req.set('X-CSRF-Token', token);
    return req;
  }
  const post = (path: string, data: unknown) => request(admin, 'post', path, csrf).send(data);

  before(async function () {
    const app = activePortal().server;
    admin = supertest.agent(app);
    author = supertest.agent(app);
    anonymous = supertest.agent(app);
    csrf = await login(admin, 'admin', 'rbadmin');
    brand = selectedDomain('BrandingService').getDefault();
    role = await fixtureCreate('Role', { name: `ReportAuthor_${suffix}`, branding: brand.id });
    pathRule = await fixtureCreate('PathRule', {
      path: '/:branding/:portal/api/report-config(/*)',
      branding: brand.id,
      role: role.id,
      can_read: true,
      can_update: true,
    });
    await selectedDomain('PathRulesService').loadRules();
    const username = `assist${suffix}`;
    const user = await firstValueFrom(
      selectedDomain('UsersService').addLocalUser(username, 'Report Author', `${username}@example.test`, 'RBTest123!')
    );
    userId = String(user.id);
    await firstValueFrom(selectedDomain('UsersService').updateUserRoles(user.id, [role.id]));
    authorCsrf = await login(author, username, 'RBTest123!');
    await selectedDomain('NamedQueryService').create(brand, name, definition);
    // More than a sample window, including an inaccessible ACL: administrative saved-query semantics.
    for (let index = 0; index < 103; index++) {
      await fixtureCreate('Record', {
        redboxOid: `${name}_${index}`,
        metadata: { title: `Project ${index}`, releaseFixture: suffix },
        metaMetadata: { brandId: index === 102 ? 'foreign-brand' : brand.id, type: 'rdmp' },
        authorization: { view: [], edit: [], viewRoles: [], editRoles: [] },
      });
    }
  });

  after(async function () {
    await releaseAll(
      closeSessions,
      () => fixtureRemove('NamedQuery', { name: name + '_csrf' }),
      async () => { await fixtureRemove('Record', { redboxOid: { startsWith: name } }); },
      async () => { if (brand) await fixtureRemove('NamedQuery', { name, branding: brand.id }); },
      async () => { if (brand) await fixtureRemove('RBReport', { name, branding: brand.id }); },
      async () => { await fixtureRemove('User', userId ? { id: userId } : { username: `assist${suffix}` }); },
      async () => { if (pathRule) await fixtureRemove('PathRule', { id: pathRule.id }); },
      async () => { if (role) await fixtureRemove('Role', { id: role.id }); },
      async () => { await selectedDomain('PathRulesService').loadRules(); },
    );
  });

  it('discovers fields and describes draft/saved output without executing or saving', async function () {
    await request(admin, 'get', '/named-query/editor/schema-targets').expect(200);
    const fields = await request(
      admin,
      'get',
      '/named-query/editor/fields?collectionName=record&recordType=rdmp'
    ).expect(200);
    assert.ok(fields.body.fields.length > 0);
    assert.ok(fields.body.envelopeFields.some(field => field.path === 'redboxOid'));
    const described = await post('/named-query/editor/describe', { definition }).expect(200);
    assert.match(JSON.stringify(described.body), /metadata\.projectTitle/);
    await request(admin, 'get', `/named-query/${name}/description`).expect(200);
    const output = await request(author, 'get', `/report-config/named-query/${name}/description`).expect(200);
    assert.ok(output.body.templateContexts.display);
    assert.ok(output.body.templateContexts.csv);
    assert.equal(await fixtureCount('NamedQuery', { name, branding: brand.id }), 1);
  });

  it('separates query administration, report authoring and anonymous access', async function () {
    const routes = [
      ['get', '/named-query/editor/schema-targets'],
      ['get', '/named-query/editor/fields'],
      ['get', `/named-query/${name}/description`],
      ...['validate', 'describe', 'preview'].map(operation => ['post', `/named-query/editor/${operation}`]),
    ];
    for (const [method, path] of routes)
      await request(author, method, path, authorCsrf).send({ definition }).expect(403);
    for (const [method, path] of [
      ...routes,
      ['get', `/report-config/named-query/${name}/description`],
      ['post', '/report-config/validate'],
      ['post', '/report-config/preview'],
    ]) {
      const token = (await anonymous.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
      const response = await request(anonymous, method, path, token).send({ definition });
      assert.equal(response.status, 401, `${method} ${path}: ${response.status}`);
      assert.equal(response.headers['www-authenticate'], 'Bearer');
    }
    await request(author, 'post', '/report-config/validate', authorCsrf).send(report).expect(200);
    const sample = await request(author, 'post', '/report-config/preview', authorCsrf).send(report).expect(200);
    assert.equal(sample.body.deadlineEnforced, true);
  });

  it('requires CSRF on every draft POST and session-backed mutation', async function () {
    for (const path of [
      '/named-query/editor/validate',
      '/named-query/editor/describe',
      '/named-query/editor/preview',
      '/report-config/validate',
      '/report-config/preview',
    ])
      await request(admin, 'post', path)
        .send(path.includes('named-query') ? { definition } : report)
        .expect(403);
    // Require the native session mutation refusal code on every write.
      for (const [method, path, body] of [
        ['post', '/named-query', { ...definition, name: `${name}_csrf` }],
        ['put', `/named-query/${name}`, definition],
        ['delete', `/named-query/${name}`, undefined],
        ['post', '/report-config', report],
      ] as const) {
        const result = await request(admin, method, path).send(body).expect(403);
        assert.equal(result.body.error?.code, 'CSRF_MISMATCH');
      }
    assert.equal(await fixtureCount('NamedQuery', { name, branding: brand.id }), 1);
  });

  it('rejects malformed drafts and server-owned size/complexity limits without persistence', async function () {
    const invalid = await post('/named-query/editor/validate', { definition: [] }).expect(200);
    assert.equal(invalid.body.valid, false);
    const malformed = await post('/named-query/editor/preview', {
      definition: { ...definition, mongoQuery: [] },
    }).expect(200);
    assert.equal(malformed.body.valid, false);
    const reportErrors = await post('/report-config/validate', { ...report, columns: [{}] }).expect(200);
    assert.equal(reportErrors.body.valid, false);
    await post('/named-query/editor/preview', { definition, parameters: { huge: 'x'.repeat(132000) } }).expect(413);
    let nested: any = {};
    for (let i = 0; i < 30; i++) nested = { child: nested };
    await post('/report-config/validate', { ...report, custom: nested }).expect(413);
    assert.equal(await fixtureCount('RBReport', { name, branding: brand.id }), 0);
  });

  it('enforces record brand scoping and row limits despite caller-supplied scope and limits', async function () {
    const result = await post('/named-query/editor/preview', {
      definition: { ...definition, brandIdFieldPath: 'metadata.releaseFixture' },
      brandId: 'foreign-brand',
      limits: { rows: 10000, timeMs: 999999 },
    }).expect(200);
    assert.equal(result.body.valid, true);
    assert.equal(result.body.summary.numFound, 102);
    assert.equal(result.body.records.length, 100);
    assert.equal(result.body.truncated, true);
    assert.ok(result.body.truncationReasons.includes('rows'));
    assert.equal(result.body.limits.rows, 100);
    assert.ok(result.body.records.every(row => row.oid !== `${name}_102`));
    const sample = await post('/report-config/preview', report).expect(200);
    assert.equal(sample.body.total, 102);
    assert.equal(sample.body.records.length, 100);
    assert.equal(sample.body.deadlineEnforced, true);
    assert.equal(sample.body.renderedRows[0].cells[0].export, sample.body.records[0].metadata.projectTitle);
  });

  it('bounds response bytes while preserving an explicit truncation signal', async function () {
    const oid = `${name}_large`;
    await fixtureCreate('Record', {
      redboxOid: oid,
      metadata: { title: 'L'.repeat(300000), releaseFixture: suffix },
      metaMetadata: { brandId: brand.id, type: 'rdmp' },
    });
    try {
      const sample = await post('/named-query/editor/preview', {
        definition: { ...definition, mongoQuery: { redboxOid: oid } },
      }).expect(200);
      assert.equal(sample.body.truncated, true);
      assert.ok(sample.body.truncationReasons.includes('bytes'));
      assert.ok(Buffer.byteLength(sample.text) <= sample.body.limits.responseBytes);
    } finally {
      await fixtureRemove('Record', { redboxOid: oid });
    }
  });

  it('refuses uncancellable draft queries but preserves saved user-query previews with deadlineEnforced=false', async function () {
    const userDefinition = {
      ...definition,
      name: `${name}_users`,
      collectionName: 'user',
      mongoQuery: { username: 'admin' },
      resultObjectMapping: { projectTitle: 'record.username' },
    };
    const refused = await post('/named-query/editor/preview', { definition: userDefinition }).expect(200);
    assert.equal(refused.body.valid, false);
    assert.ok(refused.body.diagnostics.some(item => item.code === 'PREVIEW_DEADLINE_UNSUPPORTED'));
    await selectedDomain('NamedQueryService').create(brand, userDefinition.name, userDefinition);
    try {
      const sample = await post('/report-config/preview', {
        ...report,
        databaseQuery: { queryName: userDefinition.name },
      }).expect(200);
      assert.equal(sample.body.success, true);
      assert.equal(sample.body.deadlineEnforced, false);
      assert.equal(sample.body.records[0].metadata.projectTitle, 'admin');
    } finally {
      await selectedDomain('NamedQueryService').delete(brand, userDefinition.name);
    }
  });
});
