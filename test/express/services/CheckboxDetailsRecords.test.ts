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

import assert from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import { map } from 'rxjs';
import type { Response } from 'supertest';

describe('Checkbox details records', function () {
  before(function () {
  const branding = domain('BrandingService');
  const selected = branding.getBrand('default');
  if (!selected?.id || selected.name !== 'default' || String(selected.id) !== String(branding.getDefault()?.id))
    throw new Error('Records suites require the default fixture tenant');
});
  afterEach(closeSessions);
  this.timeout(60_000);

  const savePath = '/default/rdmp/recordmeta';
  const vocabulary = 'checkbox-details-formats';
  const storedFormats = [{ value: 'tabulated', details: { volume: '1 TB' } }];
  const oids = new Set<string>();

  afterEach(async function () {
    sinon.restore();
    const errors: unknown[] = [];
    for (const redboxOid of oids) {
      const results = await Promise.allSettled([
        fixtureRemove('RecordAudit', { redboxOid }),
        fixtureRemove('Record', { redboxOid }),
      ]);
      const failed = results.filter(result => result.status === 'rejected');
      if (failed.length) errors.push(...failed.map(result => result.reason));
      else oids.delete(redboxOid);
    }
    if (errors.length) throw new AggregateError(errors, 'Could not remove all checkbox test records');
  });

  function expectSaved(response: Response): void {
    expect(response.status, JSON.stringify(response.body)).to.be.within(200, 299);
  }

  function expectRejected(response: Response, issue: string): void {
    expect(response.status, JSON.stringify(response.body)).to.be.within(400, 599);
    expect(JSON.stringify(response.body)).to.include(issue);
  }

  it('preserves only verified checkbox answers during an outage and enforces activation after recovery', async function () {
    const session = await loginSession();
    const headers = {
      'X-Source': 'jsclient',
      'X-ReDBox-Api-Version': '2.0',
      'X-CSRF-Token': await csrfToken(session),
    };
    const records = domain('RecordsService');
    const read = (oid: string) => records.getMeta(oid);
    const create = async (metadata: Record<string, unknown>): Promise<Response> => {
      const response = await session.post(`${savePath}/checkbox-details-demo`)
        .set(headers).query({ operation: 'draft' }).send(metadata);
      if (response.body.data?.redboxOid) oids.add(response.body.data.redboxOid);
      return response;
    };
    const update = (oid: string, metadata: Record<string, unknown>, query: Record<string, string> = { operation: 'draft' }) =>
      session.put(`${savePath}/${oid}`).set(headers).query(query).send(metadata);
    const amend = async (oid: string, updates: Record<string, unknown>, activate = false): Promise<Response> => {
      const { metadata } = await read(oid);
      return await update(oid, { ...metadata, ...updates }, activate ? { operation: 'activate', targetStep: 'active' } : undefined);
    };

    const created = await create({ title: 'Verified checkbox details', digitalFormatEstimates: storedFormats });
    expectSaved(created);
    const oid: string = created.body.data.redboxOid;
    const getEntries = domain('VocabularyService').getEntries.bind(domain('VocabularyService'));
    const lookup = sinon.stub(domain('VocabularyService'), 'getEntries').callsFake((branding, ref, options) =>
      ref === vocabulary ? Promise.reject(new Error('Synthetic vocabulary datastore outage')) : getEntries(branding, ref, options)
    );

    expectSaved(await amend(oid, { title: 'Preserved during the outage' }));
    expect((await read(oid)).metadata.digitalFormatEstimates).to.deep.equal(storedFormats);
    expectSaved(await create({ title: 'Draft without checkbox details' }));
    expectSaved(await create({ title: 'Explicitly empty draft', digitalFormatEstimates: [] }));

    expectRejected(await amend(oid, { title: '' }), '@validator-error-required');
    for (const value of ['image', 'unconfigured-option']) {
      expectRejected(await amend(oid, {
        digitalFormatEstimates: [...storedFormats, { value, details: { volume: '2 TB' } }],
      }), '@validator-error-checkbox-details-option');
    }
    expectRejected(await amend(oid, {
      digitalFormatEstimates: [{ value: 'tabulated', details: { volume: '2 TB' } }],
    }), '@validator-error-checkbox-details-field');
    expectRejected(await amend(oid, {}, true), 'record-validation-configuration');
    expect((await read(oid)).workflow.stage).to.equal('draft');
    expect((await read(oid)).metadata.digitalFormatEstimates).to.deep.equal(storedFormats);

    expectSaved(await amend(oid, { digitalFormatEstimates: [] }));
    expect((await read(oid)).metadata.digitalFormatEstimates).to.deep.equal([]);
    expect(lookup.called).to.equal(true);
    lookup.restore();

    expectRejected(await amend(oid, {}, true), '@validator-error-required');
    expectSaved(await amend(oid, { digitalFormatEstimates: storedFormats }, true));
    expect((await read(oid)).workflow.stage).to.equal('active');

    const verified = [...storedFormats, { value: 'image', details: { volume: '2 TB' } }];
    const existing = await create({ title: 'Saved before vocabulary deletion', digitalFormatEstimates: verified });
    expectSaved(existing);
    const existingOid: string = existing.body.data.redboxOid;
    await session.get(`/default/rdmp/record/form/auto/${existingOid}`).set(headers).query({ edit: 'true' }).expect(200);

    const missing = sinon.stub(domain('VocabularyService'), 'getEntries').callsFake((branding, ref, options) =>
      ref === vocabulary ? Promise.resolve(null) : getEntries(branding, ref, options)
    );
    const validation = sinon.spy(domain('RecordValidationService'), 'resolve');
    expectSaved(await amend(existingOid, { title: 'Preserved after vocabulary deletion' }));
    expect((await read(existingOid)).metadata.digitalFormatEstimates).to.deep.equal(verified);
    expect((await validation.firstCall.returnValue).diagnostics).to.deep.include({
      code: 'record-validation-checkbox-vocabulary-missing',
      severity: 'warning',
      field: 'digitalFormatEstimates',
      message: 'The checkbox vocabulary is missing. Retained answers must match the stored record.',
    });
    validation.restore();

    expectSaved(await update(existingOid, { title: 'Omitted from a merge' }, { operation: 'draft', merge: 'true' }));
    expect((await read(existingOid)).metadata.digitalFormatEstimates).to.deep.equal(verified);

    expectRejected(await amend(existingOid, {
      digitalFormatEstimates: [...verified, { value: 'other', details: { volume: '4 TB', description: 'Exports' } }],
    }), '@validator-error-checkbox-details-option');
    expectRejected(await amend(existingOid, {
      digitalFormatEstimates: [{ value: 'tabulated', details: { volume: '4 TB' } }, verified[1]],
    }), '@validator-error-checkbox-details-field');
    expectRejected(await amend(existingOid, {}, true), 'record-validation-configuration-failed');
    expect((await read(existingOid)).workflow.stage).to.equal('draft');
    expect((await read(existingOid)).metadata.digitalFormatEstimates).to.deep.equal(verified);

    expectSaved(await amend(existingOid, { digitalFormatEstimates: storedFormats }));
    expect((await read(existingOid)).metadata.digitalFormatEstimates).to.deep.equal(storedFormats);
    expectSaved(await update(existingOid, { title: 'Omitted from a replacement' }));
    expect((await read(existingOid)).metadata).not.to.have.property('digitalFormatEstimates');
    expectSaved(await amend(existingOid, { digitalFormatEstimates: [] }));
    expect((await read(existingOid)).metadata.digitalFormatEstimates).to.deep.equal([]);

    expectSaved(await create({ title: 'Missing reference on create without a selection' }));
    expectSaved(await create({ title: 'Missing reference on create with an empty selection', digitalFormatEstimates: [] }));
    expectRejected(await create({ title: 'Missing reference with a selection', digitalFormatEstimates: storedFormats }),
      'record-validation-configuration-failed');
    missing.restore();
    sinon.stub(domain('VocabularyService'), 'getEntries').callsFake(async (branding, ref, options) => {
      const result = await getEntries(branding, ref, options);
      return ref === vocabulary && result ? { ...result, entries: [...result.entries, result.entries[0]] } : result;
    });
    const beforeMalformedWrite = (await read(existingOid)).metadata;
    expectRejected(await amend(existingOid, { title: 'Malformed vocabulary', digitalFormatEstimates: storedFormats }), 'record-validation-configuration-failed');
    expect((await read(existingOid)).metadata).to.deep.equal(beforeMalformedWrite);
  });

  it('preserves obsolete answers and reopens a record after removing its last retired static choice', async function () {
    const session = await loginSession();
    const headers = {
      'X-Source': 'jsclient',
      'X-ReDBox-Api-Version': '2.0',
      'X-CSRF-Token': await csrfToken(session),
    };
    const formatsField = (form: any) => {
      const root = form.componentDefinitions[0].component.config;
      return (root.tabs ?? root.panels)[1].component.config.componentDefinitions[0];
    };
    const getForm = domain('FormsService').getFormByName.bind(domain('FormsService'));
    let choice: 'active' | 'historical' | 'deleted' = 'active';
    let includesDescription = true;
    sinon.stub(domain('FormsService'), 'getFormByName').callsFake((...args) => getForm(...args).pipe(map(form => {
      if (form?.name !== 'checkbox-details-1.0') return form;
      const copy = structuredClone(form);
      const config = formatsField(copy.configuration).component.config;
      delete config.vocabRef;
      delete config.detailFieldsByValue['legacy-media'];
      config.options = [{ value: 'image', label: 'Images' }];
      if (choice !== 'deleted') {
        config.options.push({ value: 'other', label: 'Other', historical: choice === 'historical' });
      }
      if (!includesDescription) config.detailFieldsByValue.other[0].name = 'currentNotes';
      return copy;
    })));

    const title = 'Static option retirement';
    const original = { value: 'other', details: { volume: '3 TB', description: 'Original notes' } };
    const created = await session.post(`${savePath}/checkbox-details-demo`).set(headers).query({ operation: 'draft' })
      .send({ title, digitalFormatEstimates: [original] });
    expectSaved(created);
    const oid = created.body.data.redboxOid;
    oids.add(oid);
    const update = (formats: unknown[]) => session.put(`${savePath}/${oid}`).set(headers).query({ operation: 'draft' })
      .send({ title, digitalFormatEstimates: formats });
    const read = async () => (await domain('RecordsService').getMeta(oid)).metadata.digitalFormatEstimates;

    includesDescription = false;
    for (const state of ['active', 'historical'] as const) {
      choice = state;
      const before = await read();
      for (const details of [{ volume: '4 TB' }, { volume: '4 TB', description: 'Changed' }]) {
        expectRejected(await update([{ value: 'other', details }]), '@validator-error-checkbox-details-field');
      }
      expect(await read()).to.deep.equal(before);
      const amended = { value: 'other', details: { ...original.details, volume: state === 'active' ? '4 TB' : '5 TB' } };
      expectSaved(await update([amended]));
      expect(await read()).to.deep.equal([amended]);
    }

    choice = 'deleted';
    expectSaved(await update([]));
    expect(await read()).to.deep.equal([]);
    const route = `/default/rdmp/record/form/auto/${oid}`;
    const edit = await session.get(route).set(headers).query({ edit: 'true' }).expect(200);
    expect(formatsField(edit.body.data).model.config.value).to.deep.equal([]);
    const view = await session.get(route).set(headers).query({ edit: 'false' }).expect(200);
    expect(formatsField(view.body.data).component.config.content).to.deep.equal([]);
    expectRejected(await update([original]), '@validator-error-checkbox-details-option');
  });

  it('shows stored checkbox details on authorized inline Edit and deferred View when the lookup fails', async function () {
    const session = await loginSession();
    const headers = {
      'X-Source': 'jsclient',
      'X-ReDBox-Api-Version': '2.0',
      'X-CSRF-Token': await csrfToken(session),
    };
    const created = await session.post(`${savePath}/checkbox-details-demo`)
      .set(headers).query({ operation: 'draft' })
      .send({ title: 'Read without the checkbox vocabulary', digitalFormatEstimates: storedFormats });
    expectSaved(created);
    const oid: string = created.body.data.redboxOid;
    oids.add(oid);
    const saved = [{
      value: 'legacy-media',
      details: { volume: '1 TB', legacyNotes: 'Archival notes', privateReference: 'Hidden answer' },
    }];
    await fixturePatchOne('Record', { redboxOid: oid }, {
      metadata: {
        ...created.body.data.metadata,
        digitalFormatEstimates: saved,
        restrictedFormats: [{ value: 'image', details: { volume: 'Role restricted answer' } }],
      },
    });

    const findFormats = (form: any) => {
      const root = form.componentDefinitions[0].component.config;
      return (root.tabs ?? root.panels)[1].component.config.componentDefinitions;
    };
    const getForm = domain('FormsService').getForm.bind(domain('FormsService'));
    let authored: Awaited<ReturnType<typeof getForm>>;
    let addStrictDropdown = false;
    sinon.stub(domain('FormsService'), 'getForm').callsFake(async (...args) => {
      const form = await getForm(...args);
      if (args[4]?.redboxOid !== oid || !form?.configuration) return form;
      authored = structuredClone(form);
      const fields = findFormats(authored.configuration);
      fields[0].component.config.inlineVocab = args[2];
      fields.push({
        ...structuredClone(fields[0]), name: 'restrictedFormats',
        constraints: { authorization: { allowRoles: ['RoleAbsentFromThisSession'] } },
      });
      if (addStrictDropdown) {
        fields.push({
          name: 'strictVocabulary',
          component: { class: 'DropdownInputComponent', config: { inlineVocab: true, vocabRef: vocabulary } },
        });
      }
      return authored;
    });

    const route = `/default/rdmp/record/form/auto/${oid}`;
    const compiledItems = `/default/rdmp/dynamicAsset/formCompiledItems/checkbox-details-demo/${oid}`;
    const getEntries = domain('VocabularyService').getEntries.bind(domain('VocabularyService'));
    const lookup = sinon.stub(domain('VocabularyService'), 'getEntries');
    for (const fail of [
      () => Promise.reject(new Error('Synthetic rejected vocabulary lookup')),
      () => Promise.resolve(null),
    ]) {
      lookup.callsFake((branding, ref, options) => ref === vocabulary ? fail() : getEntries(branding, ref, options));
      const edit = await session.get(route).set(headers).query({ edit: 'true' }).expect(200);
      const editFields = findFormats(edit.body.data);
      expect(editFields).to.have.length(1);
      expect(editFields[0].component.config).to.include({ inlineVocab: true, vocabRef: vocabulary });
      expect(editFields[0].component.config).not.to.have.property('options');
      expect(editFields[0].model.config.value).to.deep.equal(saved);
      await session.get(compiledItems).set(headers).query({ edit: 'true' }).expect(200);

      const view = await session.get(route).set(headers).query({ edit: 'false' }).expect(200);
      const viewFields = findFormats(view.body.data);
      expect(viewFields).to.have.length(1);
      expect(viewFields[0].component.class).to.equal('ContentComponent');
      expect(viewFields[0].component.config.content[0]).to.deep.include({
        label: 'legacy-media',
        displayDetails: [
          { name: 'volume', label: 'Estimated volume', answer: '1 TB' },
          { name: 'legacyNotes', label: 'legacyNotes', answer: 'Archival notes' },
        ],
      });
      await session.get(compiledItems).set(headers).expect(200);
    }

    const viewFrame = authored!.configuration!;
    await assert.rejects(domain('FormsService').buildClientFormConfig(viewFrame, 'view', ['Admin'],
      { digitalFormatEstimates: saved }, {}, 'default', {}, {
        brand: domain('BrandingService').getBrand('default'),
        user: { roles: [] },
        record: await domain('RecordsService').getMeta(oid),
      }, true), /was not found/);
    const newFrame = structuredClone(viewFrame);
    findFormats(newFrame)[0].component.config.inlineVocab = true;
    await assert.rejects(domain('FormsService').buildClientFormConfig(newFrame, 'edit', ['Admin'], null, {}, 'default'),
      /was not found/);

    addStrictDropdown = true;
    await session.get(route).set(headers).query({ edit: 'false' }).expect(500);
    addStrictDropdown = false;
    lookup.callsFake(async (branding, ref, options) => {
      const result = await getEntries(branding, ref, options);
      return ref === vocabulary && result ? { ...result, entries: [...result.entries, result.entries[0]] } : result;
    });
    await session.get(route).set(headers).query({ edit: 'false' }).expect(500);
  });
});
