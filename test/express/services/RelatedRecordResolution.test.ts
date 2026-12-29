const { current: portal, service: domain } = require('../../helpers/portalFixture.cjs');
import supertest from 'supertest';
type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  const failures: unknown[] = [];
  for (const task of tasks) {
    try { await task(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Fixture cleanup failed');
}
const observed = new WeakMap<supertest.Agent, string>();
function sessionField(response: supertest.Response) {
  const prefix = (portal().config.redboxSession.name ?? 'redbox.v6.sid') + '=';
  const matches = ([] as string[]).concat(response.headers['set-cookie'] ?? [])
    .filter(field => field.startsWith(prefix));
  if (matches.length > 1) throw new Error('Ambiguous session cookie');
  return matches[0];
}
function remember(agent: supertest.Agent, response: supertest.Response) {
  const field = sessionField(response);
  if (field !== undefined) {
    const pair = field.split(';', 1)[0];
    if (pair.indexOf('=') === pair.length - 1) throw new Error('Unexpected empty session cookie');
    observed.set(agent, pair);
    return pair;
  }
  return undefined;
}
const sessions = new Map<supertest.Agent, string>();
async function csrfToken(agent: supertest.Agent, branding = sessions.get(agent) ?? 'default') {
  const response = await agent.get('/csrfToken').query({ branding, portal: 'rdmp' }).expect(200).catch(() => { throw new Error('CSRF handshake failed'); });
  remember(agent, response);
  const value = response.body._csrf;
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing session CSRF token');
  expect(value).to.be.a('string').and.not.be.empty;
  return value;
}
type Account = { username: string; password: string; role: 'Admin' | 'Researcher'; id: string };
const identities = new WeakMap<supertest.Agent, Pick<Account, 'id' | 'username' | 'role'>>();
function selectedAdmin() {
  const defaults = portal().config.brandingConfigurationDefaults.auth.local.default;
  const username = process.env.REDBOX_ADMIN_USER ?? defaults.adminUser;
  const password = process.env.REDBOX_ADMIN_PASSWORD ?? defaults.adminPw;
  if (!username?.trim() || !password) throw new Error('Missing local administrator settings');
  return { username, password, role: 'Admin' as const };
}
function verifyProfile(profile: any, account: Pick<Account, 'id' | 'username' | 'role'>) {
  if (!account.id || profile?.id !== account.id || profile.username !== account.username)
    throw new Error('Unexpected session identity');
  const brand = domain('BrandingService').getBrand('default');
  if (brand.id !== domain('BrandingService').getDefault().id) throw new Error('Unexpected default tenant');
  const roles = profile.roles.filter((role: any) => String(role.branding?.id ?? role.branding) === String(brand.id));
  const ids = domain('RolesService').getRoleIds(brand.roles, [account.role]);
  expect(roles.some((role: any) => role.name === account.role && ids.includes(role.id))).to.equal(true);
  if (account.role === 'Researcher') expect(roles.some((role: any) => role.name === 'Admin')).to.equal(false);
}
async function authenticate(agent: supertest.Agent, account: Account) {
  const { username, password, role, id } = account;
  const branding = 'default';
  const local = (portal().config.brandingAware('default').auth ?? portal().config.brandingConfigurationDefaults.auth).local;
  const body = { branding, portal: 'rdmp' };
  _.set(body, local.usernameField ?? 'username', username);
  _.set(body, local.passwordField ?? 'password', password);
  identities.set(agent, { username, role, id });
  const token = await csrfToken(agent, branding);
  const anonymous = observed.get(agent);
  if (!anonymous) throw new Error('Missing anonymous session handshake');
  sessions.set(agent, branding);
  const response = await agent.post('/user/login_local').set('X-Source', 'jsclient')
    .set('X-CSRF-Token', token).send(body).expect(200).catch(() => { throw new Error('Login request failed'); });
  const authenticated = remember(agent, response);
  if (!authenticated || authenticated === anonymous) throw new Error('Login did not rotate the session cookie');
  verifyProfile(response.body.user, account);
  const profile = (await agent.get('/default/rdmp/user/info').expect(200)).body.user;
  verifyProfile(profile, account);
  return profile;
}
async function closeSessions() {
  await release(...Array.from(sessions, ([agent, branding]) => async () => {
    const token = await csrfToken(agent);
    const previous = observed.get(agent);
    // Confirm the exact cookie under test worked before the logout request.
    let recognized = false;
    if (previous) {
      try {
        const profile = await supertest(portal().server).get('/' + branding + '/rdmp/user/info')
          .set('Cookie', previous).expect(200);
        verifyProfile(profile.body.user, identities.get(agent)!);
        recognized = true;
      } catch { /* Still attempt logout. */ }
    }
    const logout = await agent.post('/' + branding + '/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
    const cleared = sessionField(logout);
    const expires = cleared?.match(/;\s*expires=([^;]+)/i)?.[1];
    if (!cleared || cleared.split(';', 1)[0] !== (portal().config.redboxSession.name ?? 'redbox.v6.sid') + '=' || !expires || !(Date.parse(expires) <= Date.now()))
      throw new Error('Logout did not expire the session cookie');
    if (!previous) throw new Error('Missing previous cookie');
    try {
      const denied = await supertest(portal().server).get('/' + branding + '/rdmp/user/info')
        .set('Cookie', previous).expect(403);
      if (denied.body.message !== 'error-please-login') throw new Error('Unexpected logout denial');
    } catch {
      throw new Error('Logged-out session did not receive the expected authentication denial');
    }
    if (!recognized) throw new Error('Missing authenticated session control');
    observed.delete(agent);
    sessions.delete(agent);
  }).reverse());
}

async function administrator(): Promise<Account> {
  const admin = selectedAdmin();
  const row = await getIdentityRepositories(portal().owner).one('user', { username: admin.username });
  if (!row?.id) throw new Error('Administrator missing');
  return { ...admin, id: String(row.id) };
}

async function loginSession(input?: Account) {
  const agent = supertest.agent(portal().server);
  await authenticate(agent, input ?? await administrator());
  return agent;
}

import { prismaDatabase, getIdentityRepositories } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import { prismaModelFilter } from '@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter';
import { escapeRegExp } from 'lodash';
const collection = (name: string) => name.toLowerCase();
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
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return getIdentityRepositories(portal().owner).list(collection(name) as any, where, { populate: [options.populate] });
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixturePatch(name: string, where: any, values: any): Promise<any[]> {
  const rows = await fixtureRows(name, where);
  const entity = await model(name),
    result = [];
  for (const row of rows) result.push(snapshot(await entity.where(prismaModelFilter({ _id: row.id })).update(values)));
  return result;
}
async function fixturePatchOne(name: string, where: any, values: any): Promise<any> {
  return (await fixturePatch(name, where, values))[0] ?? null;
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  if (name === 'User') {
    const users = getIdentityRepositories(portal().owner);
    const ids = [where.id].flat();
    for (const id of ids) {
      if (!id) throw new Error('Missing owned user ID');
      await users.replaceMemberships('user', id, []);
      await users.remove('user', { id });
    }
    return ids;
  }
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  for (const row of rows) await entity.where(prismaModelFilter({ _id: row.id })).delete();
  return rows;
}

import { expect } from 'chai';
import { mongoDatabase } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import { firstValueFrom } from 'rxjs';
import sinon from 'sinon';
import _ from 'lodash';
const https = require('node:https');
import { DoiPublishing } from '@researchdatabox/redbox-core/dist/configmodels/DoiPublishing';
import {
  namedQuery,
  relatedPlanRequest,
  relatedPlanEmail,
  relatedPlanDoi,
  relatedPlanDoiProfile,
  relatedPlanPdf,
} from '../../../packages/redbox-hook-dev/src/config/related-record-examples';

/** RR-19: real lifted services, HTTP routing and native Mongo; outbound boundaries only are doubled. */
describe('Related record resolution runtime integration (RR-19)', function () {
  before(function () {
  const branding = domain('BrandingService');
  const selected = branding.getBrand('default');
  if (!selected?.id || selected.name !== 'default' || String(selected.id) !== String(branding.getDefault()?.id))
    throw new Error('Records suites require the default fixture tenant');
});
  after(closeSessions);
  this.timeout(60_000);
  let brand: any, service: any, storage: any, db: any, admin: any, librarian: any;
  let agent: any, a: string, b: string, p: string;
  const oids: string[] = [],
    userIds: string[] = [];
  const token = require('node:crypto').randomUUID();
  const suffix = require('node:crypto').randomUUID();
  const password = 'RR19Test123!';
  let mail: any, originalEmailDisabled: any, originalMailEnabled: any;
  let csrfToken: string;
  let originalCsrf: any;
  const context = (user = admin, audience = 'service') => ({ brand, user, audience, serviceId: 'RR19' });
  const raw = (oid: string) => db.collection('record').findOne({ redboxOid: oid });
  const snapshot = async () => ({
    record: await raw(p),
    audit: await db.collection('recordaudit').find({ redboxOid: p }).sort({ _id: 1 }).toArray(),
  });
  const fresh = () => service.getMetaWithRelatedMetadata(p, context(), relatedPlanRequest);

  async function seed(type: string, metadata: any, brandId = String(brand.id)) {
    const oid = `rr19-${type}-${Date.now()}-${oids.length}`;
    oids.push(oid);
    const result = await storage.create(
      brand,
      {
        redboxOid: oid,
        revision: 0,
        harvestId: '',
        metadata,
        metaMetadata: {
          type,
          packageType: type,
          brandId,
          createdBy: admin.username,
          form: `${type}-1.0-draft`,
          searchCore: 'default',
          attachmentFields: [],
        },
        workflow: { stage: 'draft', stageLabel: 'Draft' },
        authorization: {
          edit: [admin.username, librarian.username],
          view: [admin.username, librarian.username],
          editRoles: [],
          viewRoles: [],
          editPending: [],
          viewPending: [],
        },
      },
      {},
      admin
    );
    expect(result.success, JSON.stringify(result)).to.equal(true);
    return oid;
  }
  async function save(oid: string, metadata: any, mode: 'merge' | 'replace' = 'merge', runtime?: any) {
    const current = await service.getMeta(oid);
    return service.updateMeta(
      brand,
      oid,
      { ...current, ...(runtime ? { relatedMetadata: runtime } : {}) },
      admin,
      false,
      false,
      {},
      { metadata, mode, arrayMergeMode: 'replace' }
    );
  }
  async function form(user = admin) {
    const record = await service.getMeta(p);
    const stored = await domain('FormsService').getForm(brand, undefined, true, 'related-plan', record);
    return domain('FormsService').buildClientFormConfig(
      stored.configuration,
      'edit',
      user.roles.map(r => r.name),
      record.metadata,
      portal().config.reusableFormDefinitions,
      brand.name,
      {},
      { record, user, brand }
    );
  }
  async function query() {
    return domain('NamedQueryService').performNamedQueryFromConfig(
      _.cloneDeep(namedQuery.queries.relatedPlansByActivityDate),
      { fromDate: '2026-01-01' },
      brand,
      0,
      100,
      admin
    );
  }
  before(async function () {
    originalCsrf = portal().config.security.csrf;
    originalEmailDisabled = Object.getOwnPropertyDescriptor(domain('EmailService').input, 'disabled');
    originalMailEnabled = portal().config.emailnotification.settings.enabled;
    portal().config.security.csrf = true;
    brand = domain('BrandingService').getBrand('default');
    service = domain('RecordsService');
    storage = domain('MongoStorageService');
    db = (await mongoDatabase(portal().owner, 'redboxStorage'));
    for (const [username, roles] of [
      ['related-admin-' + suffix, ['Admin', 'Librarians', 'Researcher']],
      ['related-librarian-' + suffix, ['Librarians']],
      ['related-admin-only-' + suffix, ['Admin']],
    ]) {
      if (await getIdentityRepositories(portal().owner).one('user', { username })) throw new Error('Occupied related user');
      const created: any = await firstValueFrom(
        domain('UsersService').addLocalUser(username, username, `${username}@example.invalid`, password)
      );
      userIds.push(String(created.id));
      await firstValueFrom(domain('UsersService').updateUserRoles(created.id, domain('RolesService').getRoleIds(brand.roles, roles)));
    }
    admin = await fixtureRow('User', { id: userIds[0] }, { populate: 'roles' });
    expect(admin.roles.map(role => role.name)).to.have.members(['Admin', 'Librarians', 'Researcher']);
    librarian = await fixtureRow('User', { id: userIds[1] }, { populate: 'roles' });
    await firstValueFrom(domain('UsersService').setUserKey(admin.id, token));
    agent = supertest.agent(portal().server);
    await authenticate(agent, { username: admin.username, password, role: 'Admin', id: String(admin.id) });
    csrfToken = (await agent.get('/csrfToken').query({ branding: 'default', portal: 'rdmp' }).expect(200)).body._csrf;
    expect(csrfToken).to.be.a('string');
    domain('EmailService').input.disabled = false;
    portal().config.emailnotification.settings.enabled = true;
    mail = sinon.stub().resolves({ messageId: 'rr19-mock-delivery' });
    // Resolve the transport from the installed core package.
    const nodemailer = require(
      require.resolve('nodemailer', { paths: [require.resolve('@researchdatabox/redbox-core/package.json')] })
    );
    sinon.stub(nodemailer, 'createTransport').returns({ sendMail: mail });
  });
  beforeEach(async function () {
    a = await seed('related-activity', { title: 'Activity A', startDate: '2026-02-01', endDate: '2026-03-01' });
    b = await seed('related-activity', { title: 'Activity B', startDate: '2025-02-01', endDate: '2025-03-01' });
    p = await seed('related-plan', {
      title: 'Example plan',
      notes: 'Local note',
      primaryActivity: a,
      activities: [{ oid: a }, { oid: b }],
    });
    mail.resetHistory();
  });
  after(async function () {
    sinon.restore();
    portal().config.security.csrf = originalCsrf;
    if (originalEmailDisabled) Object.defineProperty(domain('EmailService').input, 'disabled', originalEmailDisabled);
    else delete domain('EmailService').input.disabled;
    portal().config.emailnotification.settings.enabled = originalMailEnabled;
    for (const name of ['record', 'recordaudit', 'deletedrecord', 'integrationaudit']) {
      await db.collection(name).deleteMany({ redboxOid: { $in: oids } });
    }
    if (userIds.length) await fixtureRemove('User', { id: userIds });
  });

  it('compiles related view templates using the authorized root and current browser identity', async function () {
    const before = await snapshot();
    const sandbox = sinon.createSandbox();
    try {
      const extract: sinon.SinonSpy = sandbox.spy(domain('FormsService'), 'extractRawTemplates');
      const resolve: sinon.SinonSpy = sandbox.spy(service, 'resolveRelatedMetadata');
      await agent.get(`/default/rdmp/dynamicAsset/formCompiledItems/related-plan/${p}`).expect(200);
      expect(extract.calledOnce).to.equal(true);
      const [, mode, roles, metadata, , access] = extract.firstCall.args;
      expect(mode).to.equal('view');
      expect(roles).to.have.members(['Admin', 'Librarians', 'Researcher']);
      expect(metadata.primaryActivity).to.equal(a);
      expect(access.portal).to.equal('rdmp');
      expect(access.brand.id).to.equal(brand.id);
      expect(access.user.id).to.equal(admin.id);
      expect(access.record.redboxOid).to.equal(p);
      const call = resolve.getCalls().find(({ args }) => args[0].redboxOid === p && args[1].audience === 'browser');
      if (!call) throw new Error('Compiled view did not resolve authorized related sources');
      expect(call.args[1].brand.id).to.equal(brand.id);
      expect(call.args[1].user.id).to.equal(admin.id);
      const resolved = await call.returnValue;
      expect(resolved.primaryActivity.records[0].metadata.title).to.equal('Activity A');
      expect(await snapshot()).to.deep.equal(before);
    } finally {
      sandbox.restore();
    }
  });

  it('rejects a foreign root before extracting templates or resolving related sources', async function () {
    const foreign = await seed('related-plan', { primaryActivity: a }, 'rr19-other-brand');
    expect((await raw(foreign)).metaMetadata.brandId).to.equal('rr19-other-brand');
    const sandbox = sinon.createSandbox();
    try {
      const extract = sandbox.spy(domain('FormsService'), 'extractRawTemplates');
      const resolve = sandbox.spy(service, 'resolveRelatedMetadata');
      await agent.get(`/default/rdmp/dynamicAsset/formCompiledItems/related-plan/${foreign}`).expect(404);
      expect(extract.notCalled).to.equal(true);
      expect(resolve.notCalled).to.equal(true);
    } finally {
      sandbox.restore();
    }
  });

  it('Gate D: source-only edits refresh form/API/browser/email/query/PDF inputs without a plan write', async function () {
    const before = await snapshot();
    expect((await fresh()).relatedMetadata.primaryActivity.records[0].metadata.title).to.equal('Activity A');
    expect(JSON.stringify(await query())).to.contain(p);
    const changed = await save(a, { title: 'Activity A revised', startDate: '2024-02-01' });
    expect(changed.wasPersisted(), JSON.stringify(changed)).to.equal(true);
    const enriched = await fresh();
    expect(enriched.relatedMetadata.primaryActivity.records[0].metadata).to.include({
      title: 'Activity A revised',
      startDate: '2024-02-01',
    });
    const constructed = await form();
    expect(
      constructed.relatedRecords.sources.find(s => s.relationId === 'primaryActivity').initialResult.records[0].metadata
        .title
    ).to.equal('Activity A revised');
    const api = await supertest(portal().server)
      .get(`/default/rdmp/api/records/resolved/${p}`)
      .set('Authorization', `Bearer ${token}`)
      .query({ relations: 'primaryActivity,activities' })
      .expect(200);
    expect(api.headers['cache-control']).to.equal('private, no-store');
    expect(JSON.stringify(api.body)).to.contain('Activity A revised');
    const currentRefresh = await agent
      .post('/default/rdmp/record/relatedMetadata/resolve')
      .set('X-CSRF-Token', csrfToken)
      .set('X-Source', 'jsclient')
      .send({ oid: p, relations: ['primaryActivity'] })
      .expect(200);
    expect(JSON.stringify(currentRefresh.body)).to.contain('Activity A revised');
    expect(JSON.stringify(currentRefresh.body)).to.contain('2024-02-01');
    const refresh = await agent
      .post('/default/rdmp/record/relatedMetadata/resolve')
      .set('X-CSRF-Token', csrfToken)
      .set('X-Source', 'jsclient')
      .send({ oid: p, relations: ['primaryActivity'], references: { primaryActivity: b } })
      .expect(200);
    expect(JSON.stringify(refresh.body)).to.contain('Activity B');
    await domain('EmailService').sendRecordNotification(
      p,
      await service.getMeta(p),
      {
        ..._.cloneDeep(relatedPlanEmail.options),
        triggerCondition: '<%= true %>',
      },
      admin,
      {}
    );
    expect(mail.calledOnce).to.equal(true);
    expect(mail.firstCall.args[0].subject).to.contain('Activity A revised');
    expect(mail.firstCall.args[0].html).to.contain('Activity A revised');
    expect(mail.firstCall.args[0].html).to.contain('2024-02-01');
    expect(JSON.stringify(await query())).not.to.contain(p);
    expect((await save(b, { startDate: '2027-02-01' })).wasPersisted()).to.equal(true);
    expect(JSON.stringify(await query())).to.contain(p);
    expect(relatedPlanPdf).to.include({ waitForRelatedData: true, readinessStrategy: 'networkIdle' });
    expect(await snapshot()).to.deep.equal(before);
  });

  it('maps current DOI v2 inputs without saving, then persists only intended DOI writeback', async function () {
    const doi = domain('DoiService');
    const config = new DoiPublishing();
    config.enabled = true;
    config.defaultProfile = 'related-plan';
    config.connection.baseUrl = 'https://datacite.example.invalid';
    config.connection.password = 'rr19-mock-transport-only';
    config.profiles = { 'related-plan': { ..._.cloneDeep(relatedPlanDoiProfile), enabled: true } };
    const configs = domain('AppConfigService');
    const brandingAware = configs.getAppConfigurationForBrand.bind(configs);
    const configStub = sinon.stub(configs, 'getAppConfigurationForBrand').callsFake((name: string) => ({
      ...brandingAware(name),
      ...(name === brand.name ? { doiPublishing: config } : {}),
    }));
    const payloads: any[] = [];
    // Axios adapter replaces the HTTP transport itself, retaining real DOI mapping/runtime/audit.
    const mockAdapter = async request => {
      expect(request.url).to.contain('https://datacite.example.invalid/dois');
      payloads.push(JSON.parse(request.data));
      return {
        status: 201,
        statusText: 'Created',
        headers: {},
        config: request,
        data: { data: { id: '10.99999/rr19-test' } },
      };
    };
    const rootAxios = require('axios');
    const doiAxios = require(require.resolve('axios', { paths: [require.resolve('@researchdatabox/redbox-core/package.json')] }));
    const adapters = [...new Set([rootAxios.defaults, doiAxios.defaults])].map(defaults =>
      sinon.stub(defaults, 'adapter').value(mockAdapter)
    );
    const network = sinon.stub(https, 'request').throws(new Error('RR-19 forbids outbound DOI HTTP'));
    try {
      expect((await save(a, { title: 'Current DOI activity', startDate: '2028-02-01' })).wasPersisted()).to.equal(true);
      const before = await snapshot();
      const options = { ..._.cloneDeep(relatedPlanDoi.options), triggerCondition: '<%= true %>', user: admin };
      expect(await doi.publishDoi(p, await service.getMeta(p), 'draft', 'create', options)).to.equal(
        '10.99999/rr19-test'
      );
      expect(payloads[0].data.attributes.publicationYear).to.equal('2028');
      expect(payloads[0].data.attributes.titles).to.deep.include({ title: 'Current DOI activity' });
      expect(payloads[0].data.attributes.dates).to.deep.include({ date: '2028-02-01', dateType: 'Other' });
      expect(await snapshot()).to.deep.equal(before);
      await doi.publishDoiTrigger(p, await service.getMeta(p), options, admin);
      // Internal DOI saves preserve the existing detached post-hook/audit finalization.
      const deadline = Date.now() + 5000;
      let after = await snapshot();
      while (after.audit.length <= before.audit.length && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
        after = await snapshot();
      }
      expect(after.record.metadata).to.deep.equal({
        ...before.record.metadata,
        doi: '10.99999/rr19-test',
        citationUrl: `https://example.invalid/plans/${p}`,
      });
      expect(after.record).not.to.have.property('relatedMetadata');
      expect(after.record.revision).to.be.greaterThan(before.record.revision);
      expect(after.audit.length).to.be.greaterThan(before.audit.length);
      expect(payloads).to.have.length(2);
      expect(network.called).to.equal(false);
    } finally {
      network.restore();
      configStub.restore();
      adapters.forEach(adapter => adapter.restore());
    }
  });

  it('supplies separate current validation-operation related inputs without persisting them', async function () {
    const stored = await firstValueFrom(domain('FormsService').getFormByName('related-plan-1.0-draft', true, String(brand.id)));
    const configuration = _.cloneDeep(stored.configuration);
    const configured = {
      ..._.cloneDeep(configuration),
      validationOperations: {
        rr19: { enabledValidationGroups: [], relatedMetadata: relatedPlanRequest },
      },
    };
    await fixturePatchOne('Form', { id: stored.id }, { configuration: configured });
    try {
      expect((await save(a, { title: 'Validation current activity' })).wasPersisted()).to.equal(true);
      const before = await snapshot();
      const result = await domain('RecordValidationService').resolve({
        candidate: await service.getMeta(p),
        writeKind: 'update',
        validationOperation: 'rr19',
        actor: { authenticated: true, roles: ['Admin'] },
        relatedReadContext: context(),
      });
      expect(result.status, JSON.stringify(result)).to.equal('resolved');
      expect(result.shouldBlock, JSON.stringify(result)).to.equal(false);
      expect(result.resolved.expressionContext.relatedMetadata.primaryActivity.records[0].metadata.title).to.equal(
        'Validation current activity'
      );
      expect(result.transformedCandidate).not.to.have.property('relatedMetadata');
      expect(await snapshot()).to.deep.equal(before);
    } finally {
      await fixturePatchOne('Form', { id: stored.id }, { configuration });
    }
  });

  it('invalidates the form fingerprint when a relation projection changes', async function () {
    const type = await firstValueFrom(domain('RecordTypesService').get(brand, 'related-plan'));
    const record = await service.getMeta(p);
    const before = await snapshot();
    const fingerprint = await service.getRecordFormFingerprint(record, type);
    expect(fingerprint).to.be.a('string');
    const changed = _.cloneDeep(type.relatedTo);
    changed[0].resolution.metadataFields = ['/title'];
    await fixturePatchOne('RecordType', { id: type.id }, { relatedTo: changed });
    try {
      const currentType = await firstValueFrom(domain('RecordTypesService').get(brand, 'related-plan'));
      expect(await service.getRecordFormFingerprint(record, currentType)).not.to.equal(fingerprint);
      expect((await fresh()).relatedMetadata.primaryActivity.records[0].metadata).to.deep.equal({
        title: 'Activity A',
      });
      expect(await snapshot()).to.deep.equal(before);
    } finally {
      await fixturePatchOne('RecordType', { id: type.id }, { relatedTo: type.relatedTo });
    }
  });

  it('keeps the existing demo form and raw record opt-out behavior', async function () {
    const oid = await seed('rdmp', { title: 'Legacy demo', activityTitle: 'Ordinary local answer' });
    await db.collection('record').updateOne({ redboxOid: oid }, { $set: { 'metaMetadata.form': 'default-1.0-draft' } });
    const before = await raw(oid);
    const record = await service.getMeta(oid);
    expect(record).not.to.have.property('relatedMetadata');
    const stored = await domain('FormsService').getForm(brand, undefined, true, 'rdmp', record);
    const constructed = await domain('FormsService').buildClientFormConfig(
      stored.configuration,
      'edit',
      ['Admin'],
      record.metadata,
      portal().config.reusableFormDefinitions,
      brand.name,
      {},
      { record, user: admin, brand }
    );
    expect(constructed.relatedRecords).to.equal(undefined);
    const result = await save(oid, { activityTitle: 'Still an ordinary local answer' });
    expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
    expect((await raw(oid)).metadata).to.deep.equal({
      ...before.metadata,
      activityTitle: 'Still an ordinary local answer',
    });
  });

  it('persists an ordinary local plan edit with advancing revision and edit audit', async function () {
    const before = await snapshot();
    const result = await save(p, { notes: 'Intended local edit' });
    expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
    // Saves submit audit writes asynchronously; observe the durable entry before asserting it.
    const deadline = Date.now() + 10_000;
    let after = await snapshot();
    while (after.audit.length <= before.audit.length && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      after = await snapshot();
    }
    expect(after.record.metadata).to.deep.equal({ ...before.record.metadata, notes: 'Intended local edit' });
    expect(after.record.revision).to.be.greaterThan(before.record.revision);
    expect(after.audit.length).to.be.greaterThan(before.audit.length);
  });

  for (const mode of ['replace', 'merge'] as const) {
    it(`rejects manipulated transient display copies under ${mode} without Mongo writes`, async function () {
      const before = await snapshot();
      const result = await save(p, { ...before.record.metadata, activityTitle: 'Forged display copy' }, mode);
      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(false);
      expect(JSON.stringify(result)).to.contain('related-display-field-not-writable');
      expect(await snapshot()).to.deep.equal(before);
    });
  }
  it('strips root runtime keys on pipeline and native Mongo writes, retaining ordinary metadata keys', async function () {
    const result = await save(p, { notes: 'Normal write', relatedMetadata: { local: true } }, 'merge', {
      forged: true,
    });
    expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
    expect(await raw(p)).not.to.have.property('relatedMetadata');
    expect((await raw(p)).metadata.relatedMetadata).to.deep.equal({ local: true });
    const record = await service.getMeta(p);
    record.relatedMetadata = { forged: true };
    const native = await storage.updateMeta(brand, p, record, admin);
    expect(native.success, JSON.stringify(native)).to.equal(true);
    expect(await raw(p)).not.to.have.property('relatedMetadata');
  });
  it('preflights active transient batches before inserting any record', async function () {
    const first = await service.getMeta(p);
    const batchIds = [`${p}-batch-local`, `${p}-batch-active`];
    oids.push(...batchIds);
    const local = { ..._.cloneDeep(first), redboxOid: batchIds[0], metadata: { title: 'Local' } };
    const active = { ..._.cloneDeep(first), redboxOid: batchIds[1] };
    for (const run of [
      () => service.createBatch('related-plan', [local, active]),
      () => storage.createBatch('related-plan', [local, active], ''),
    ]) {
      let error: any;
      try {
        await run();
      } catch (caught) {
        error = caught;
      }
      expect(String(error)).to.contain('related-display-batch-not-supported');
      expect(await db.collection('record').countDocuments({ redboxOid: { $in: batchIds } })).to.equal(0);
    }
  });
  it('honours explicit librarian grants, denied/deleted and cross-brand sources without root changes', async function () {
    const before = await snapshot();
    const allowed = await service.getMetaWithRelatedMetadata(p, context(librarian), relatedPlanRequest);
    expect(allowed.relatedMetadata.activities.records).to.have.length(2);
    const outsider = { username: 'related-unauthorised', roles: [] };
    let denied = false;
    try {
      await service.getMetaWithRelatedMetadata(p, context(outsider), relatedPlanRequest);
    } catch {
      denied = true;
    }
    expect(denied).to.equal(true);
    await db
      .collection('record')
      .updateOne({ redboxOid: b }, { $set: { 'authorization.view': [], 'authorization.edit': [] } });
    const restricted = await fresh();
    expect(JSON.stringify(restricted.relatedMetadata.activities)).not.to.contain(b);
    const cross = await seed('related-activity', { title: 'Cross brand secret' }, 'rr19-other-brand');
    const candidate = await service.getMeta(p);
    candidate.metadata.primaryActivity = cross;
    const crossResult = await service.resolveRelatedMetadata(candidate, context(), relatedPlanRequest);
    expect(JSON.stringify(crossResult)).not.to.contain('Cross brand secret');
    await db.collection('record').deleteOne({ redboxOid: a });
    const deleted = await fresh();
    expect(deleted.relatedMetadata.primaryActivity.records).to.have.length(0);
    expect(await snapshot()).to.deep.equal(before);
  });
  it('applies the existing raw record path restriction equally to Admin-only refresh callers', async function () {
    const onlyAdmin = supertest.agent(portal().server);
    const limited = await authenticate(onlyAdmin, { username: 'related-admin-only-' + suffix, password, role: 'Admin', id: String(userIds[2]) });
    expect(limited.roles.filter(role => String(role.branding?.id ?? role.branding) === String(brand.id))
      .map(role => role.name)).to.have.members(['Admin']);
    const onlyAdminToken = (
      await onlyAdmin.get('/csrfToken').query({ branding: 'default', portal: 'rdmp' }).expect(200)
    ).body._csrf;
    const before = await snapshot();
    // Explicit record ACLs do not override the pre-existing browser path-role policy.
    await db.collection('record').updateMany(
      { redboxOid: { $in: [p, a, b] } },
      {
        $addToSet: { 'authorization.view': 'related-admin-only-' + suffix, 'authorization.edit': 'related-admin-only-' + suffix },
      }
    );
    const granted = await snapshot();
    const rawResponse = await onlyAdmin
      .get(`/default/rdmp/record/metadata/${p}`)
      .set('X-Source', 'jsclient')
      .expect(403);
    const refreshResponse = await onlyAdmin
      .post('/default/rdmp/record/relatedMetadata/resolve')
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', onlyAdminToken)
      .send({ oid: p, relations: ['primaryActivity'] })
      .expect(403);
    expect(refreshResponse.status).to.equal(rawResponse.status);
    expect(await snapshot()).to.deep.equal(granted);
    expect(granted.record.metadata).to.deep.equal(before.record.metadata);
  });

  it('enforces browser CSRF and unauthenticated HTTP access without root writes', async function () {
    const before = await snapshot();
    await agent
      .post('/default/rdmp/record/relatedMetadata/resolve')
      .set('X-Source', 'jsclient')
      .send({ oid: p, relations: ['primaryActivity'] })
      .expect(403);
    const anonymous = supertest(portal().server);
    const response = await anonymous
      .get(`/default/rdmp/api/records/resolved/${p}`)
      .set('Content-Type', 'application/json')
      .query({ relations: 'primaryActivity' });
    expect([401, 403]).to.include(response.status);
    expect(JSON.stringify(response.body)).not.to.contain('Activity A');
    expect(await snapshot()).to.deep.equal(before);
  });
  it('rejects undeclared refresh fields and request-body runtime data without persisting either', async function () {
    const before = await snapshot();
    for (const extra of [
      { relatedMetadata: { forged: true } },
      { references: { notes: 'forged' } },
      { brand: 'other' },
    ]) {
      await agent
        .post('/default/rdmp/record/relatedMetadata/resolve')
        .set('X-CSRF-Token', csrfToken)
        .set('X-Source', 'jsclient')
        .send({ oid: p, relations: ['primaryActivity'], ...extra })
        .expect(400);
    }
    expect(await snapshot()).to.deep.equal(before);
  });
});
