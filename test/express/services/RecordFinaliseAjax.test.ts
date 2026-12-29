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
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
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
  const entity = await model(name),
    result = [];
  for (const row of rows) result.push(snapshot(await entity.where(prismaModelFilter({ _id: row.id })).update(values)));
  return result;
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

import { firstValueFrom } from 'rxjs';
import * as sinon from 'sinon';
import type { FormConfigFrame } from '@researchdatabox/sails-ng-common';

describe('Record Management: finalise route form switching', function () {
  before(function () {
  const branding = domain('BrandingService');
  const selected = branding.getBrand('default');
  if (!selected?.id || selected.name !== 'default' || String(selected.id) !== String(branding.getDefault()?.id))
    throw new Error('Records suites require the default fixture tenant');
});
  after(closeSessions);
  this.timeout(60_000);
  let restoreSchema: (() => void) | undefined;
  before(() => {
    const dependencies = domain('RecordSchemaService').dependencies;
    const previous = dependencies.getConfig;
    dependencies.getConfig = () => portal().config.recordSchema;
    const validation = domain('RecordValidationService').input;
    const original = validation.config;
    validation.config = {
      ...original,
      get recordValidation() { return portal().config.recordValidation; },
      get recordSchema() { return portal().config.recordSchema; },
    };
    restoreSchema = () => {
      validation.config = original;
      dependencies.getConfig = previous;
    };
  });
  after(() => restoreSchema?.());
  const runId = require('node:crypto').randomUUID();
  const sourceStage = 'finalise-regression-source' + '-' + runId;
  const aliasStep = 'finalise-regression-review-step' + '-' + runId;
  const aliasStage = 'finalise-regression-under-review' + '-' + runId;
  const sourceForm = 'finalise-regression-source-form' + '-' + runId;
  const destinationStage = 'finalise-regression-finalised' + '-' + runId;
  const destinationAliasStep = 'finalise-regression-completed-step' + '-' + runId;
  const destinationAliasStage = 'finalise-regression-completed' + '-' + runId;
  const destinationForm = 'finalise-regression-finalised-form' + '-' + runId;
  const oid = `finalise-regression-${Date.now()}`;
  const tabOids = [`${oid}-tab-a`, `${oid}-tab-b`];
  const operationOid = `${oid}-operation`;
  const aliasOid = `${oid}-alias`;
  const contractOid = `${oid}-source-contract`;
  const destinationAliasOid = `${oid}-destination-alias`;
  const conflictOid = `${oid}-conflict`;
  const recordOids = [oid, ...tabOids, operationOid, aliasOid, contractOid, destinationAliasOid, conflictOid];
  const sessionSaveOid = oid + '-form-session';
  const rowSaveOid = oid + '-form-rows';
  recordOids.push(sessionSaveOid, rowSaveOid);
  let agent: supertest.Agent;
  let csrf: string;
  let brand;
  let recordType;
  let finaliseConfiguration: FormConfigFrame | undefined;

  before(async function () {
    brand = domain('BrandingService').getBrand('default');
    recordType = await firstValueFrom(domain('RecordTypesService').get(brand, 'rdmp'));
    const finaliseForm = await firstValueFrom(domain('FormsService').getFormByName('default-1.0-draft', true, String(brand.id)));
    if (!finaliseForm?.configuration) throw new Error('The default finalise form is missing.');
    finaliseConfiguration = finaliseForm.configuration;
    await fixturePatch('Form', { name: 'default-1.0-draft', branding: brand.id }, {
        configuration: {
          ...finaliseConfiguration,
          validationOperations: {
            ...finaliseConfiguration.validationOperations,
            finaliseRegression: { label: 'Finalise regression', enabledValidationGroups: ['all'] },
            finaliseTransition: {
              label: 'Finalise transition',
              enabledValidationGroups: [],
              allowedTargetSteps: [destinationStage, destinationAliasStep],
            },
            finaliseSourceOnly: {
              label: 'Source only',
              enabledValidationGroups: [],
              allowedTargetSteps: [destinationStage],
            },
          },
          componentDefinitions: [
            ...finaliseConfiguration.componentDefinitions,
            {
              name: 'finaliseNotes',
              component: { class: 'SimpleInputComponent' },
              model: { class: 'SimpleInputModel' },
            },
            {
              name: 'finaliseRegressionButton',
              component: {
                class: 'SaveButtonComponent',
                config: { operation: 'finaliseTransition', targetStep: destinationStage },
              },
            },
          ],
        },
      });
    await fixtureCreate('Form', {
      name: sourceForm,
      branding: brand.id,
      configuration: { name: sourceForm, type: 'rdmp', componentDefinitions: [] },
    });
    await fixtureCreate('Form', {
      name: destinationForm,
      branding: brand.id,
      configuration: {
        name: destinationForm,
        type: 'rdmp',
        validationGroups: {
          all: { description: 'All validators', initialMembership: 'all' },
          none: { description: 'No validators', initialMembership: 'none' },
        },
        validationOperations: {
          finaliseTransition: { enabledValidationGroups: ['all'], allowedTargetSteps: [destinationStage] },
        },
        componentDefinitions: [
          {
            name: 'finaliseConfirmation',
            component: { class: 'SimpleInputComponent' },
            model: { class: 'SimpleInputModel', config: { validators: [{ class: 'required' }] } },
          },
        ],
      },
    });
    await fixtureCreate('WorkflowStep', {
      name: destinationStage,
      recordType: recordType.id,
      config: {
        form: destinationForm,
        workflow: { stage: destinationStage, stageLabel: 'Finalise regression finalised' },
        authorization: { viewRoles: ['Admin'], editRoles: ['Admin'], transitionRoles: ['Admin'] },
      },
      starting: false,
      hidden: false,
    });
    await fixtureCreate('WorkflowStep', {
      name: sourceStage,
      recordType: recordType.id,
      config: {
        form: sourceForm,
        workflow: { stage: sourceStage, stageLabel: 'Finalise regression source' },
        authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
      },
      starting: false,
      hidden: true,
    });
    await fixtureCreate('WorkflowStep', {
      name: destinationAliasStep,
      recordType: recordType.id,
      config: {
        form: destinationForm,
        workflow: { stage: destinationAliasStage },
        authorization: { viewRoles: ['Admin'], editRoles: ['Admin'], transitionRoles: ['Admin'] },
      },
      starting: false,
      hidden: false,
    });
    await fixtureCreate('WorkflowStep', {
      name: aliasStep,
      recordType: recordType.id,
      config: {
        form: sourceForm,
        workflow: { stage: aliasStage, next: ['draft', destinationStage] },
        authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
      },
      starting: false,
      hidden: true,
    });
    for (const recordOid of recordOids) {
      const created = await domain('MongoStorageService').create(
        brand,
        {
          redboxOid: recordOid,
          metadata: { title: 'Finalise regression' },
          metaMetadata: { type: 'rdmp', brandId: brand.id, form: sourceForm, attachmentFields: [] },
          workflow: { stage: [aliasOid, contractOid].includes(recordOid) ? aliasStage : sourceStage },
          authorization: { edit: [selectedAdmin().username], view: [selectedAdmin().username], editRoles: [], viewRoles: [] },
        },
        {},
        { username: selectedAdmin().username }
      );
      expect(created.success).to.equal(true);
    }

    agent = supertest.agent(portal().server);
    await authenticate(agent, await administrator());
    csrf = await csrfToken(agent);
  });

  after(async function () {
    if (finaliseConfiguration) {
      await fixturePatch('Form', { name: 'default-1.0-draft', branding: brand.id }, { configuration: finaliseConfiguration });
    }
    await fixtureRemove('Record', { redboxOid: recordOids });
    await fixtureRemove('RecordAudit', { redboxOid: recordOids });
    await fixtureRemove('WorkflowStep', {
      name: [sourceStage, aliasStep, destinationStage, destinationAliasStep],
      recordType: recordType.id,
    });
    await fixtureRemove('Form', { name: [sourceForm, destinationForm], branding: brand.id });
  });

  it('rejects an ineligible alternate form before rendering the finalise page', async function () {
    const criteria = { name: sourceStage, recordType: recordType.id };
    const step = await fixtureRow('WorkflowStep', criteria);
    try {
      await fixturePatch('WorkflowStep', criteria, {
        config: { ...step.config, workflow: { ...step.config.workflow, next: [] } },
      });

      const rejected = await agent
        .get(`/default/rdmp/record/finalise/rdmp/edit/${operationOid}`)
        .set('X-ReDBox-Api-Version', '2.0')
        .expect(409);
      expect(JSON.stringify(rejected.body)).to.include('form-definition-changed');
      expect(rejected.text).not.to.include('<dmp-form');
    } finally {
      await fixturePatch('WorkflowStep', criteria, { config: step.config });
    }
  });

  it('loads and saves from a persisted stage differing from its workflow step name', async function () {
    const validationConfig = portal().config.recordValidation;
    portal().config.recordValidation = { ...validationConfig, mode: 'enforce' };
    try {
      await agent.get(`/default/rdmp/record/finalise/rdmp/edit/${aliasOid}`).expect(200);
      const delivered = await agent
        .get(`/default/rdmp/record/form/rdmp/${aliasOid}`)
        .set('X-ReDBox-Api-Version', '2.0')
        .query({ edit: 'true', formName: 'default-1.0-draft', targetStep: destinationStage })
        .expect(200);
      expect(delivered.body.meta.validationOperations).to.deep.equal([
        { name: 'finaliseTransition', allowedTargetSteps: [destinationStage] },
      ]);
      const original = await domain('RecordsService').getMeta(aliasOid);
      expect(original.workflow.stage).to.equal(aliasStage);
      expect(original.metaMetadata.form).to.equal(sourceForm);
      const save = (metadata: object) =>
        agent
          .put(`/default/rdmp/recordmeta/${aliasOid}`)
          .set('X-CSRF-Token', csrf)
          .query({ targetStep: destinationStage, operation: 'finaliseTransition' })
          .set('X-Source', 'jsclient')
          .set('X-ReDBox-Api-Version', '2.0')
          .set('If-Match', delivered.headers.etag)
          .set('X-ReDBox-Form-Fingerprint', delivered.body.meta.formFingerprint)
          .send(metadata);
      const missing = await save({ title: 'Missing confirmation from an alias stage' }).expect(400);
      expect(JSON.stringify(missing.body)).to.include('record-validation-failed');
      expect(JSON.stringify(missing.body)).to.include('finaliseConfirmation');
      expect((await domain('RecordsService').getMeta(aliasOid)).revision).to.equal(original.revision);
      await save({ title: 'Finalised from a persisted stage alias', finaliseConfirmation: 'Confirmed' }).expect(200);
      const saved = await domain('RecordsService').getMeta(aliasOid);
      expect(saved.workflow.stage).to.equal(destinationStage);
      expect(saved.metaMetadata.form).to.equal(destinationForm);
      expect(saved.revision).to.equal(original.revision + 1);
    } finally {
      portal().config.recordValidation = validationConfig;
    }
  });

  it('uses the route source contract for enforced no-target operations and declared-field schemas', async function () {
    const validationConfig = portal().config.recordValidation;
    const schemaConfig = portal().config.recordSchema;
    const criteria = { name: 'default-1.0-draft', branding: brand.id };
    const configured = await fixtureRow('Form', criteria);
    portal().config.recordValidation = { ...validationConfig, mode: 'enforce' };
    portal().config.recordSchema = { ...schemaConfig, enabled: true, unknownProperties: 'declared' };
    try {
      await fixturePatch('Form', criteria, {
        configuration: {
          name: 'default-1.0-draft',
          type: 'rdmp',
          validationOperations: { finaliseDraftSave: { enabledValidationGroups: ['all'] } },
          componentDefinitions: [
            {
              name: 'finaliseNotes',
              component: { class: 'SimpleInputComponent' },
              model: { class: 'SimpleInputModel', config: { validators: [{ class: 'required' }] } },
            },
          ],
        },
      });
      await agent.get(`/default/rdmp/record/finalise/rdmp/edit/${contractOid}`).expect(200);
      const delivered = await agent
        .get(`/default/rdmp/record/form/rdmp/${contractOid}`)
        .set('X-ReDBox-Api-Version', '2.0')
        .query({ edit: 'true', formName: 'default-1.0-draft' })
        .expect(200);
      expect(
        delivered.body.meta.validationOperations.some(operation => operation.name === 'finaliseDraftSave')
      ).to.equal(true);
      const original = await domain('RecordsService').getMeta(contractOid);
      const save = (metadata: object, fingerprint = delivered.body.meta.formFingerprint) =>
        agent
          .put(`/default/rdmp/recordmeta/${contractOid}`)
          .set('X-CSRF-Token', csrf)
          .query({ operation: 'finaliseDraftSave' })
          .set('X-Source', 'jsclient')
          .set('X-ReDBox-Api-Version', '2.0')
          .set('If-Match', delivered.headers.etag)
          .set('X-ReDBox-Form-Fingerprint', fingerprint)
          .send(metadata);
      await save({ finaliseNotes: 'No grant may be manufactured' }, `route:sha256:${'0'.repeat(64)}`).expect(409);
      const rejected = await save({ undeclaredFinaliseField: 'Still prohibited' }).expect(400);
      expect(JSON.stringify(rejected.body)).to.include('record-schema');
      const missing = await save({}).expect(400);
      expect(JSON.stringify(missing.body)).to.include('record-validation-failed');
      expect((await domain('RecordsService').getMeta(contractOid)).revision).to.equal(original.revision);
      await save({ finaliseNotes: 'Saved using the authorized source contract' }).expect(200);
      const saved = await domain('RecordsService').getMeta(contractOid);
      expect(saved.metadata.finaliseNotes).to.equal('Saved using the authorized source contract');
      expect(saved.workflow.stage).to.equal(aliasStage);
      expect(saved.metaMetadata.form).to.equal(sourceForm);
      expect(saved.revision).to.equal(original.revision + 1);
    } finally {
      portal().config.recordValidation = validationConfig;
      portal().config.recordSchema = schemaConfig;
      await fixturePatch('Form', criteria, { configuration: configured.configuration });
    }
  });

  it('persists a destination stage distinct from the canonical target name', async function () {
    const validationConfig = portal().config.recordValidation;
    portal().config.recordValidation = { ...validationConfig, mode: 'enforce' };
    try {
      await agent.get(`/default/rdmp/record/finalise/rdmp/edit/${destinationAliasOid}`).expect(200);
      const delivered = await agent
        .get(`/default/rdmp/record/form/rdmp/${destinationAliasOid}`)
        .set('X-ReDBox-Api-Version', '2.0')
        .query({ edit: 'true', formName: 'default-1.0-draft' })
        .expect(200);
      await agent
        .put(`/default/rdmp/recordmeta/${destinationAliasOid}`)
        .set('X-CSRF-Token', csrf)
        .query({ targetStep: destinationAliasStep })
        .set('X-Source', 'jsclient')
        .set('X-ReDBox-Api-Version', '2.0')
        .set('If-Match', delivered.headers.etag)
        .set('X-ReDBox-Form-Fingerprint', delivered.body.meta.formFingerprint)
        .send({ finaliseConfirmation: 'Confirmed' })
        .expect(200);
      const saved = await domain('RecordsService').getMeta(destinationAliasOid);
      expect(saved.workflow.stage).to.equal(destinationAliasStage);
      expect(saved.metaMetadata.form).to.equal(destinationForm);
    } finally {
      portal().config.recordValidation = validationConfig;
    }
  });

  it('disables rebase after a storage race involving alternate-form-only metadata', async function () {
    await agent.get(`/default/rdmp/record/finalise/rdmp/edit/${conflictOid}`).expect(200);
    const formUrl = `/default/rdmp/record/form/rdmp/${conflictOid}`;
    const query = { edit: 'true', formName: 'default-1.0-draft' };
    const delivered = await agent.get(formUrl).set('X-ReDBox-Api-Version', '2.0').query(query).expect(200);
    const storage = domain('MongoStorageService');
    const originalUpdate = storage.updateMeta;
    const update = sinon.stub(storage, 'updateMeta').callsFake(async (...args) => {
      const current = await domain('RecordsService').getMeta(conflictOid);
      const winner = await originalUpdate.call(
        storage,
        brand,
        conflictOid,
        {
          ...current,
          metadata: { ...current.metadata, finaliseNotes: 'Concurrent winner' },
        },
        { username: selectedAdmin().username }
      );
      expect(winner.success).to.equal(true);
      return originalUpdate.apply(storage, args);
    });
    try {
      const stale = await agent
        .put(`/default/rdmp/recordmeta/${conflictOid}`)
        .set('X-CSRF-Token', csrf)
        .query({ targetStep: 'draft' })
        .set('X-Source', 'jsclient')
        .set('X-ReDBox-Api-Version', '2.0')
        .set('If-Match', delivered.headers.etag)
        .set('X-ReDBox-Form-Fingerprint', delivered.body.meta.formFingerprint)
        .send({ finaliseNotes: 'Stale browser control' })
        .expect(412);
      expect(JSON.stringify(stale.body)).to.include('record-revision-stale');
      expect(stale.body.meta.concurrency.formFingerprint).to.equal(undefined);
      expect((await domain('RecordsService').getMeta(conflictOid)).metadata.finaliseNotes).to.equal(
        'Concurrent winner'
      );
    } finally {
      update.restore();
    }
    const reloaded = await agent.get(formUrl).set('X-ReDBox-Api-Version', '2.0').query(query).expect(200);
    expect(reloaded.body).to.have.property('data');
    expect(JSON.stringify(reloaded.body)).to.include('Concurrent winner');
  });

  it('discovers and enforces named transition operations on a distinct destination form', async function () {
    const validationConfig = portal().config.recordValidation;
    portal().config.recordValidation = { ...validationConfig, mode: 'enforce' };
    try {
      await agent.get(`/default/rdmp/record/finalise/rdmp/edit/${operationOid}`).expect(200);
      const requestForm = (targetStep?: string) =>
        agent
          .get(`/default/rdmp/record/form/rdmp/${operationOid}`)
          .set('X-ReDBox-Api-Version', '2.0')
          .query({ edit: 'true', formName: 'default-1.0-draft', ...(targetStep ? { targetStep } : {}) });
      const delivered = await requestForm().expect(200);
      expect(delivered.body.meta.validationOperations).to.deep.include({
        name: 'finaliseTransition',
        label: 'Finalise transition',
        allowedTargetSteps: [destinationStage],
      });
      const sourceOnly = delivered.body.meta.validationOperations.find(item => item.name === 'finaliseSourceOnly');
      expect(sourceOnly).to.deep.equal({ name: 'finaliseSourceOnly', label: 'Source only' });
      const targeted = await requestForm(destinationStage).expect(200);
      expect(targeted.body.meta.validationOperations).to.deep.equal([
        { name: 'finaliseTransition', allowedTargetSteps: [destinationStage] },
      ]);
      const before = await domain('RecordsService').getMeta(operationOid);
      const save = (operation: string, metadata: object) =>
        agent
          .put(`/default/rdmp/recordmeta/${operationOid}`)
          .set('X-CSRF-Token', csrf)
          .query({ targetStep: destinationStage, operation })
          .set('X-Source', 'jsclient')
          .set('X-ReDBox-Api-Version', '2.0')
          .set('If-Match', delivered.headers.etag)
          .set('X-ReDBox-Form-Fingerprint', delivered.body.meta.formFingerprint)
          .send(metadata);

      const unknown = await save('finaliseSourceOnly', {
        title: 'Source operation cannot authorise destination',
      }).expect(400);
      expect(JSON.stringify(unknown.body)).to.include('record-validation-operation-invalid');
      // The source operation enables no groups; the destination still requires confirmation.
      const invalid = await save('finaliseTransition', { title: 'Missing destination requirement' }).expect(400);
      expect(JSON.stringify(invalid.body)).to.include('record-validation-failed');
      expect(JSON.stringify(invalid.body)).to.include('finaliseConfirmation');
      const rejected = await domain('RecordsService').getMeta(operationOid);
      expect(rejected.revision).to.equal(before.revision);
      expect(rejected.workflow.stage).to.equal(sourceStage);
      expect(rejected.metaMetadata.form).to.equal(sourceForm);

      await save('finaliseTransition', { title: 'Named transition saved', finaliseConfirmation: 'Confirmed' }).expect(
        200
      );
      const saved = await domain('RecordsService').getMeta(operationOid);
      expect(saved.revision).to.equal(before.revision + 1);
      expect(saved.workflow.stage).to.equal(destinationStage);
      expect(saved.metaMetadata.form).to.equal(destinationForm);
      expect(saved.metadata.finaliseConfirmation).to.equal('Confirmed');
    } finally {
      portal().config.recordValidation = validationConfig;
    }
  });

  it('keeps grants for overlapping tabs and a reopened route through the configured session store', async function () {
    const records = domain('RecordsService');
    const originalGetMeta = records.getMeta;
    let arrived = 0;
    let release!: () => void;
    const bothRequests = new Promise<void>(resolve => {
      release = resolve;
    });
    const getMeta = sinon.stub(records, 'getMeta').callsFake(async (...args) => {
      if (typeof args[0] === 'string' && tabOids.includes(args[0])) {
        if (++arrived === 2) release();
        // Hold both edit requests after they have loaded their session snapshots.
        await bothRequests;
      }
      return originalGetMeta.apply(records, args);
    });
    try {
      await Promise.all(tabOids.map(id => agent.get(`/default/rdmp/record/finalise/rdmp/edit/${id}`).expect(200)));
      expect(arrived).to.equal(2);
    } finally {
      release();
      getMeta.restore();
    }
    const delivered = await Promise.all(
      tabOids.map(id =>
        agent
          .get(`/default/rdmp/record/form/rdmp/${id}`)
          .set('X-ReDBox-Api-Version', '2.0')
          .query({ edit: 'true', formName: 'default-1.0-draft' })
          .expect(200)
      )
    );
    // Tab A saves before the newly opened tab requests its form.
    await agent.get(`/default/rdmp/record/finalise/rdmp/edit/${tabOids[0]}`).expect(200);
    await Promise.all(
      tabOids.map((id, index) =>
        agent
          .put(`/default/rdmp/recordmeta/${id}?targetStep=draft`)
          .set('X-CSRF-Token', csrf)
          .set('X-Source', 'jsclient')
          .set('X-ReDBox-Api-Version', '2.0')
          .set('If-Match', delivered[index].headers.etag)
          .set('X-ReDBox-Form-Fingerprint', delivered[index].body.meta.formFingerprint)
          .send({ title: 'Saved from overlapping tabs' })
          .expect(200)
      )
    );
    for (const id of tabOids) {
      const saved = await records.getMeta(id);
      expect(saved.metaMetadata.form).to.equal('default-1.0-draft');
      expect(saved.workflow.stage).to.equal('draft');
    }
  });

  const editName = 'default-1.0-draft';
  async function loadFinaliseEdit(id: string) {
    const delivered = await agent.get('/default/rdmp/record/form/auto/' + id)
      .set('X-ReDBox-Api-Version', '2.0')
      .query({ edit: 'true', formSave: 'true', rowEdits: 'true', formName: editName })
      .expect(200);
    expect(delivered.body.meta.oid).to.equal(id);
    expect(delivered.body.meta.formName).to.equal(editName);
    expect(delivered.body.meta.formFingerprint).to.match(/^route:sha256:[0-9a-f]{64}$/);
    expect(delivered.headers.etag).to.be.a('string').and.not.empty;
    expect(delivered.body.meta.rowProofs).to.be.an('object');
    return delivered;
  }

  function putFinaliseEdit(client: supertest.Agent, token: string, id: string, form: supertest.Response) {
    return client.put('/default/rdmp/recordmeta/' + id)
      .set('X-CSRF-Token', token)
      .set('X-Source', 'jsclient')
      .set('X-ReDBox-Api-Version', '2.0')
      .set('If-Match', form.headers.etag)
      .set('X-ReDBox-Form-Fingerprint', form.body.meta.formFingerprint)
      .query({ formSave: 'true', formName: editName });
  }

  async function expectNoFormWrite(id: string, before: any) {
    const current = await domain('RecordsService').getMeta(id);
    expect(current.revision).to.equal(before.revision);
    expect(current.metadata).to.deep.equal(before.metadata);
    expect(current.workflow.stage).to.equal(before.workflow.stage);
    expect(current.metaMetadata.form).to.equal(before.metaMetadata.form);
  }

  it('requires delivery in the saving session even when both administrators opened the finalise page', async function () {
    const id = sessionSaveOid;
    const page = '/default/rdmp/record/finalise/rdmp/edit/' + id;
    const other = await loginSession();
    const otherCsrf = await csrfToken(other);
    await agent.get(page).expect(200);
    const form = await loadFinaliseEdit(id);
    await other.get(page).expect(200);
    const before = await domain('RecordsService').getMeta(id);
    const payload = { finaliseNotes: 'Only the delivering session may save' };
    const refused = await putFinaliseEdit(other, otherCsrf, id, form).send(payload).expect(409);
    expect(JSON.stringify(refused.body)).to.include('form-definition-changed');
    await expectNoFormWrite(id, before);

    await putFinaliseEdit(agent, csrf, id, form).send(payload).expect(200);
    const saved = await domain('RecordsService').getMeta(id);
    expect(saved.revision).to.equal(before.revision + 1);
    expect(saved.metadata.finaliseNotes).to.equal(payload.finaliseNotes);
    expect(saved.metadata.title).to.equal(before.metadata.title);
    expect(saved.workflow.stage).to.equal(sourceStage);
    expect(saved.metaMetadata.form).to.equal(sourceForm);
  });

  it('verifies delivered finalise row proofs and confirms the Angular envelope against persisted rows', async function () {
    const id = rowSaveOid;
    const criteria = { name: editName, branding: brand.id };
    const configured = await fixtureRow('Form', criteria);
    const initial = await domain('RecordsService').getMeta(id);
    const seeded = await domain('MongoStorageService').updateMeta(brand, id, {
      ...initial, metadata: { ...initial.metadata, finaliseRows: ['first', 'second'] },
    }, { username: selectedAdmin().username });
    expect(seeded.success).to.equal(true);
    try {
      await fixturePatch('Form', criteria, { configuration: {
        ...configured.configuration,
        componentDefinitions: [
          ...configured.configuration.componentDefinitions,
          {
            name: 'finaliseRows',
            model: { class: 'RepeatableModel', config: {} },
            component: {
              class: 'RepeatableComponent',
              config: { elementTemplate: {
                name: '',
                model: { class: 'SimpleInputModel', config: {} },
                component: { class: 'SimpleInputComponent' },
              } },
            },
          },
        ],
      } });
      await agent.get('/default/rdmp/record/finalise/rdmp/edit/' + id).expect(200);
      const form = await loadFinaliseEdit(id);
      const path = JSON.stringify(['finaliseRows']);
      expect(form.body.meta.editableRowPaths).to.include(path);
      const proofs = form.body.meta.rowProofs[path];
      expect(proofs).to.have.length(2);
      const before = await domain('RecordsService').getMeta(id);
      expect(before.metadata.finaliseRows).to.deep.equal(['first', 'second']);
      const metadata = { finaliseRows: ['second edited', 'first', 'added'] };
      const submit = (proof: string) => putFinaliseEdit(agent, csrf, id, form)
        .query({ rowEdits: 'true' })
        .send({ metadata, rowEdits: { [path]: [{ source: 1, proof }, { source: 0, proof: proofs[0] }, null] } });
      await submit(proofs[0]).expect(400);
      await expectNoFormWrite(id, before);

      const result = await submit(proofs[1]).expect(200);
      const saved = await domain('RecordsService').getMeta(id);
      expect(saved.revision).to.equal(before.revision + 1);
      expect(saved.metadata.finaliseRows).to.deep.equal(metadata.finaliseRows);
      expect(saved.metadata.title).to.equal('Finalise regression');
      expect(saved.metadata).not.to.have.property('rowEdits');
      expect(saved.metadata).not.to.have.property('metadata');
      expect(saved.workflow.stage).to.equal(sourceStage);
      expect(saved.metaMetadata.form).to.equal(sourceForm);
      expect(result.body.data.redboxOid).to.equal(id);
      expect(result.body.data).not.to.have.property('metadata');
      expect(result.body.meta.confirmedListPaths).to.include(path);
      const confirmed = result.body.meta.savedRowProofs[path];
      expect(confirmed).to.have.length(3);
      const reloaded = await loadFinaliseEdit(id);
      expect(reloaded.body.meta.rowProofs[path]).to.deep.equal(confirmed);
    } finally {
      await fixturePatch('Form', criteria, { configuration: configured.configuration });
    }
  });

  it('requires the route grant and retains form and revision checks across a persisted transition', async function () {
    const formUrl = `/default/rdmp/record/form/rdmp/${oid}`;
    const formQuery = { edit: 'true', formName: 'default-1.0-draft' };
    const requestForm = () => agent.get(formUrl).set('X-ReDBox-Api-Version', '2.0').query(formQuery);
    const denied = await requestForm().expect(409);
    expect(JSON.stringify(denied.body)).to.include('form-definition-changed');

    await agent.get(`/default/rdmp/record/finalise/rdmp/edit/${oid}`).expect(200);
    const delivered = await requestForm().expect(200);
    expect(delivered.body.meta.formName).to.equal('default-1.0-draft');
    expect(delivered.body.meta.validationOperations).to.deep.include({
      name: 'finaliseRegression',
      label: 'Finalise regression',
      allowedTargetSteps: ['draft'],
    });
    const fingerprint = delivered.body.meta.formFingerprint;
    const current = await domain('RecordsService').getMeta(oid);
    expect(current.metaMetadata.form).to.equal(sourceForm);
    expect(current.workflow.stage).to.equal(sourceStage);
    const concurrent = await domain('MongoStorageService').updateMeta(
      brand,
      oid,
      {
        ...current,
        metadata: { ...current.metadata, title: 'Concurrent edit' },
      },
      { username: selectedAdmin().username }
    );
    expect(concurrent.success).to.equal(true);
    const save = (tag: string, formFingerprint: string) =>
      agent
        .put(`/default/rdmp/recordmeta/${oid}?targetStep=draft`)
        .set('X-CSRF-Token', csrf)
        .set('X-Source', 'jsclient')
        .set('X-ReDBox-Api-Version', '2.0')
        .set('If-Match', tag)
        .set('X-ReDBox-Form-Fingerprint', formFingerprint)
        .send({ title: 'Finalise regression saved' });

    const stale = await save(delivered.headers.etag, fingerprint).expect(412);
    expect(JSON.stringify(stale.body)).to.include('record-revision-stale');
    expect(stale.body.meta.concurrency.formFingerprint).to.equal(undefined);
    const refreshed = await requestForm().expect(200);
    const etag = refreshed.headers.etag;
    const tampered = await save(etag, `sha256:${'0'.repeat(64)}`).expect(409);
    expect(JSON.stringify(tampered.body)).to.include('form-definition-changed');
    await save(etag, fingerprint).expect(200);

    const saved = await domain('RecordsService').getMeta(oid);
    expect(saved.workflow.stage).to.equal('draft');
    expect(saved.metaMetadata.form).to.equal('default-1.0-draft');
    expect(saved.metadata.title).to.equal('Finalise regression saved');
    expect(saved.revision).to.equal(current.revision + 2);
    const normal = await agent.get(formUrl).set('X-ReDBox-Api-Version', '2.0').query({ edit: 'true' }).expect(200);
    expect(normal.body.meta.formFingerprint).to.match(/^sha256:[0-9a-f]{64}$/);
    await agent
      .put(`/default/rdmp/recordmeta/${oid}`)
      .set('X-CSRF-Token', csrf)
      .set('X-Source', 'jsclient')
      .set('X-ReDBox-Api-Version', '2.0')
      .set('If-Match', normal.headers.etag)
      .set('X-ReDBox-Form-Fingerprint', normal.body.meta.formFingerprint)
      .send({ title: 'Ordinary edit after finalisation' })
      .expect(200);
  });
});
