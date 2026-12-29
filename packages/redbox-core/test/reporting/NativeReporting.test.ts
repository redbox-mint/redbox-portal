import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { TestReporting, reportingFixture, configuration } from './fixtures';
import { portalReporting } from '../../src/application/portal/reporting';
import { portalDataPlan } from '../../src/application/portal/data';
import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry';
import { loadPortalConfiguration } from '../../src/configuration/portal';
import { createCoreRecordContractContributors, RecordContractContributorRegistry } from '../../src/record-contract';
import { MongoReportingProvider } from '../../src/reporting/mongo';
import { ReportingError } from '../../src/reporting/types';
import { brand, role, user, principal, recordTypes, storedRecord } from './fixtures';

const env = { REDBOX_SESSION_SECRET: 'offline-test-session-fixture-only'.repeat(2) };
const extensions = (reporting: object) => ({
  providers: [{ root: '.', name: 'fixture', declaration: { apiVersion: 1 as const, config: { reporting } } }],
});
const query = { recordType: 'rdmp' };
async function fixture(catalogue = false) {
  const config = await loadPortalConfiguration({ env, extensions: extensions({ enabled: true }) });
  const info = sinon.spy();
  const alias = { ...user, id: 'alias', linkedPrimaryUserId: user.id };
  const getUserWithId = sinon.stub().returns(of(alias));
  const getEffectiveUser = sinon.stub().returns(of(user));
  const text = (name: string) => ({
    name, component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel', config: {} },
  });
  const outline = {
    name: 'rdmp-view', type: 'rdmp',
    componentDefinitions: [
      text('faculty'),
      { ...text('amount'), constraints: { allowModes: ['edit'] } },
      { ...text('sensitiveData'), constraints: { authorization: { allowRoles: ['Admin'] } } },
    ],
  };
  const getFormByName = sinon.stub().callsFake(() =>
    of({ name: outline.name, branding: brand.id, configuration: structuredClone(outline) }));
  const buildClientFormConfig = sinon.stub().resolves({ ...outline, componentDefinitions: [text('faculty')] });
  const get = sinon.stub().returns(of({ id: 'type-a', name: 'rdmp' }));
  const getAllForRecordTypeIncludingHidden = sinon.stub().returns(of([
    { name: 'draft', hidden: true, config: { form: outline.name } },
  ]));
  let contributors: RecordContractContributorRegistry | undefined = new RecordContractContributorRegistry(
    createCoreRecordContractContributors().map(contributor => ({ contributor, source: 'core' as const }))
  );
  const records = { getMeta: sinon.stub().callsFake((id: string) => Promise.resolve(storedRecord(id))),
    hasViewAccess: sinon.stub().returns(true) };
  const search = sinon.stub().resolves(['private-oid', 'second-oid']);
  const aggregate = sinon.stub().returns({ toArray: async () => [{ count: 1 }] });
  let storage: unknown;
  const runtime = portalReporting({
    config: { ...config, recordtype: catalogue ? { rdmp: { packageType: 'rdmp', reporting: {
      source: 'catalogue', exposure: 'all-safe', enabled: true, allowedRoles: ['Reporter'],
    } } } : structuredClone(recordTypes) },
    log: { ...nothingLogger, info }, brand: () => brand, contributors: () => contributors,
    users: () => ({ getUserWithId, getEffectiveUser }), forms: () => ({ getFormByName, buildClientFormConfig }),
    types: () => ({ get }), workflows: () => ({ getAllForRecordTypeIncludingHidden }),
    records: () => records, search, storage: () => storage,
  });
  const provider = new MongoReportingProvider({ aggregate }, runtime.registry);
  storage = provider;
  return { ...runtime, invalidate: () => { contributors = undefined; }, provider, info, search, records, aggregate, getFormByName, alias, getUserWithId,
    getEffectiveUser, getAllForRecordTypeIncludingHidden, disconnect: () => { storage = {}; } };
}

describe('Native reporting composition', () => {
  it('selects disabled defaults, passes the portal registry to storage and validates deployment limits', async () => {
    const defaults = await loadPortalConfiguration({ env });
    assert.equal(defaults.reporting.enabled, false);
    const plan = portalDataPlan({ config: {}, log: nothingLogger }, defaults, nothingLogger, {
      models: new ConfigModelRegistry(), forms: {}, localesDirectory: '.', resolveHook: sinon.stub(),
      resolveAccountHook: sinon.stub(), resolveWorkspaceOperation: sinon.stub(), resolveVocabularyLookup: sinon.stub(),
      job: sinon.stub(), securityEvent: sinon.stub(), userAudit: sinon.stub(), retainFollowup: work => work,
    });
    const create = sinon.stub().returns({ storage: { getMeta: sinon.stub() } });
    plan.bindStorage({ provider: 'fixture', declaration: { name: 'storage', create } })();
    assert.equal(create.firstCall.args[0].collaborators.reportingRegistry, plan.reporting.registry);
    await assert.rejects(plan.reporting.service.count(principal, query), { code: 'UNAVAILABLE' });
    await assert.rejects(loadPortalConfiguration({ env, extensions: extensions({ limits: { maxPageSize: 101 } }) }));
    const dir = await mkdtemp(join(tmpdir(), 'reporting-'));
    try {
      const local = join(dir, 'local.cjs');
      await writeFile(local, 'module.exports={reporting:{limits:{maxPageSize:3}}}');
      const selected = await loadPortalConfiguration({ env, files: { local },
        extensions: extensions({ enabled: true, limits: { maxPageSize: 4 } }) });
      assert.equal(selected.reporting.enabled, true);
      assert.equal(selected.reporting.limits.maxPageSize, 3);
      assert.equal(selected.reporting.limits.maxGroups, defaults.reporting.limits.maxGroups);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refreshes ID-only links and rejects stale identities and foreign grants', async () => {
    const f = await fixture();
    const resolve = () => f.resolvePrincipal('a', 'alias');
    assert.equal((await resolve()).user.id, user.id);
    assert.deepEqual(f.getUserWithId.firstCall.args, ['alias']);
    f.getEffectiveUser.returns(of({ ...user, roles: [{ ...role, branding: 'other' }] }));
    await assert.rejects(f.service.count(await resolve(), query), { code: 'FORBIDDEN' });
    for (const row of [f.alias, { ...user, loginDisabled: true }, { ...user, linkedPrimaryUserId: 'next' }]) {
      f.getEffectiveUser.returns(of(row));
      await assert.rejects(resolve(), { code: 'AUTHENTICATION_REQUIRED' });
    }
    f.getEffectiveUser.returns(of(user));
    f.getUserWithId.returns(of(user));
    await assert.rejects(resolve(), { code: 'AUTHENTICATION_REQUIRED' });
    await assert.rejects(f.resolvePrincipal('other', user.id), { code: 'AUTHENTICATION_REQUIRED' });
  });

  it('revalidates storage scope and matches the injected comparison service', async () => {
    const f = await fixture();
    assert.deepEqual(await f.service.count(principal, query), { count: 1 });
    assert.equal(f.getFormByName.callCount, 2);
    const [pipeline, options] = f.aggregate.firstCall.args;
    assert.equal(options.maxTimeMS, 5000);
    assert.equal(options.allowDiskUse, false);
    for (const term of [brand.id, user.username, role.name, 'authorization.editRoles', 'authorization.view'])
      assert.ok(JSON.stringify(pipeline).includes(term));
    const comparison = new TestReporting({ registry: f.registry, provider: () => f.provider,
      records: f.records, search: f.search, project: sinon.stub() });
    assert.deepEqual(await comparison.getReportingSchema(principal, query), await f.service.getReportingSchema(principal, query));
    assert.deepEqual(await comparison.count(principal, query), { count: 1 });
    f.getFormByName.returns(of(null));
    await assert.rejects(f.provider.executeReporting(principal, { ...query, operation: 'group', groupBy: ['faculty'] }),
      ReportingError);
    assert.equal(f.aggregate.callCount, 2);
    f.disconnect();
    await assert.rejects(f.service.count(principal, query), { code: 'UNAVAILABLE' });
  });

  it('isolates effective identities and invalidates only the application losing its contributors', async () => {
    const first = await fixture(true);
    const second = await fixture(true);
    second.getEffectiveUser.returns(of({ ...user, roles: [] }));
    const a = await first.resolvePrincipal(brand.name, first.alias.id);
    const b = await second.resolvePrincipal(brand.name, second.alias.id);
    assert.deepEqual(a.roles, user.roles);
    assert.deepEqual(b.roles, []);
    assert.equal(first.getEffectiveUser.callCount, 1);
    assert.equal(second.getEffectiveUser.callCount, 1);
    second.getEffectiveUser.returns(of(user));
    const refreshed = await second.resolvePrincipal(brand.name, second.alias.id);
    const before = await second.registry(refreshed, query.recordType);
    await first.registry(a, query.recordType);
    first.invalidate();
    await assert.rejects(first.registry(a, query.recordType), { code: 'UNAVAILABLE' });
    assert.equal((await second.registry(refreshed, query.recordType)).schemaRevision, before.schemaRevision);
  });

  it('isolates applications, prunes restricted fields and keeps hidden workflow coverage', async () => {
    const a = await fixture();
    const b = await fixture();
    const fields = async (app: typeof a) => [...(await app.registry(principal, 'rdmp')).fields.keys()];
    assert.deepEqual(await fields(a), ['created', 'faculty', 'workflowStage']);
    assert.equal(b.getFormByName.callCount, 0);
    b.getFormByName.returns(of(null));
    assert.deepEqual(await fields(b), ['created', 'workflowStage']);
    assert.ok((await fields(a)).includes('faculty'));
    const c = await fixture(true);
    const schema = await c.service.getReportingSchema(principal, query);
    assert.deepEqual(schema.workflowStageCoverage, ['draft']);
    assert.ok(schema.schemaRevision);
    assert.ok(c.getAllForRecordTypeIncludingHidden.calledOnce);
  });

  it('reauthorizes lookahead and excludes search values, identifiers and failures from audit', async () => {
    const f = await fixture();
    f.records.hasViewAccess.onSecondCall().returns(false);
    const result = await f.service.search(principal, { ...query, text: 'private-text', pagination: { limit: 1, offset: 0 } });
    assert.equal(f.search.firstCall.args[5], 2);
    assert.equal(f.records.hasViewAccess.callCount, 2);
    assert.ok('items' in result && result.items.length === 1 && result.truncated === null);
    f.records.hasViewAccess.returns(false);
    await assert.rejects(f.service.getRecord(principal, { ...query, oid: 'private-oid' }), { code: 'NOT_FOUND' });
    f.records.getMeta.rejects(new Error('private-backend'));
    await assert.rejects(f.service.getRecord(principal, { ...query, oid: 'private-oid' }), { code: 'UNAVAILABLE' });
    assert.deepEqual(f.info.args.map(([entry]) => entry.success), [true, false, false]);
    assert.doesNotMatch(JSON.stringify(f.info.args), /private-|second-oid/);
  });
});

describe('Reporting principal error boundaries', () => {
  it('sanitizes native repository failures and preserves direct comparison error identity', async () => {
    const failure = new Error('private repository detail');
    const f = await fixture();
    f.getUserWithId.throws(failure);
    await assert.rejects(f.resolvePrincipal('a', user.id), (error: unknown) =>
      error instanceof ReportingError && error.code === 'UNAVAILABLE' && error.message === 'UNAVAILABLE');
    const direct = reportingFixture({
      reporting: configuration, recordtype: recordTypes, reusableFormDefinitions: {},
      recordContractContributorState: { registrations: [], registrationIssues: [], componentTypes: [] },
    });
    direct.ports.stored.callsFake(async () => { throw failure; });
    await assert.rejects(direct.resolveReportingPrincipal('a', user.id), error => error === failure);
  });

  it('rejects a different effective ID when the exact stored account has no link', async () => {
    const f = await fixture();
    f.getUserWithId.returns(of({ ...user, id: 'standalone', accountLinkState: 'active', linkedPrimaryUserId: null }));
    f.getEffectiveUser.returns(of(user));
    await assert.rejects(f.resolvePrincipal('a', 'standalone'), { code: 'AUTHENTICATION_REQUIRED' });
    assert.equal(f.getEffectiveUser.callCount, 1);
  });
});
