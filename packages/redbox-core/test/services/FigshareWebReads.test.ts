import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import { createAdminRecords } from '../../src/integrations/figshare/admin-record';
import { createWebAdministration } from '../../src/integrations/figshare/web-administration';
import { FigshareWorkers } from '../../src/integrations/figshare/Workers';
import type { FigshareAdminInput } from '../../src/integrations/figshare/worker-input';
import type { FigshareSyncModel } from '../../src/model/storage/FigshareSyncModel';
import type { RecordModel } from '../../src/model/storage/RecordModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { figshareExecution } from '../../src/services/figshare-v2/execution';
import { provisionalTitle } from '../../src/services/figshare-v2/identity';
import { QueueBoundaryUnavailable, type QueueCandidate, type QueueRead } from '../../src/services/figshare-v2/owned-queue-mongo';
import * as comparison from '../../src/services/figshare-v2/admin-inspection';
import * as comparisonConfig from '../../src/services/figshare-v2/config';
import * as comparisonRecords from '../../src/services/figshare-v2/admin-record';
import * as comparisonWorker from '../../src/services/figshare-v2/worker';
import { figshareAdminIdentities } from '../fixtures/figshare-admin.fixtures';
import { createSinonStubLogger } from '../logger.test';

function fixture() {
  const { home, users } = figshareAdminIdentities();
  const user = users.admin;
  const actor = { brandId: home.id, brandName: home.name, userId: user.id, username: user.username };
  const oid = 'a';
  const now = '2026-01-01T00:00:00.000Z';
  const grants = { view: ['admin'], edit: ['admin'], viewRoles: [], editRoles: [], viewPending: [], editPending: [] };
  const record: RecordModel = {
    redboxOid: oid, id: oid, harvestId: '', dateCreated: now, lastSaveDate: now, recordVersion: 1, incarnationId: 'original',
    metaMetadata: { brandId: home.id, createdBy: user.username, type: 'plan', searchCore: '', form: '', attachmentFields: [] },
    authorization: { ...grants, stored: grants }, workflow: { stage: 'draft', stageLabel: 'Draft' }, metadata: { title: 'Example' },
  };
  const config = Object.assign(new FigsharePublishing(), { enabled: true, administrationEnabled: true, runtime: { mode: 'live' as const } });
  config.connection.baseUrl = 'https://example.invalid/v2';
  config.connection.token = 'synthetic-connection-token';
  const binding = { namespace: config.connection.baseUrl, accountId: '1', ownerId: '101' };
  const work = { requested: 1, processed: 0, dueAt: null, sourceGeneration: 1, policies: [], requestedBy: 'admin' };
  const token = 'synthetic-draft-token';
  const state: FigshareSyncModel = {
    oid, brandId: home.id, revision: 4, importedGeneration: 1, work: { sync: work, cleanup: work, observe: work },
    nextActionAt: null, dispatchUntil: 0, leaseOwner: null, leaseUntil: 0, receipts: [], checkpoints: {}, status: 'repair_required',
    create: { binding, token, outcome: 'uncertain', startedAt: now },
  };
  const article = { id: 55, account_id: 101, title: provisionalTitle(token) };
  const getAccount = sinon.stub().resolves({ id: 1 });
  const listArticles = sinon.stub().resolves([article]);
  const getArticle = sinon.stub().resolves(article);
  const mutate = sinon.stub().throws(new Error('Unexpected mutation'));
  const client = sinon.stub().returns({ getAccount, listArticles, getArticle, createArticle: mutate });
  const store = { get: sinon.stub().resolves(state), bindingReferences: sinon.stub().resolves([]), change: mutate,
    claimAdmin: mutate, claim: mutate, request: mutate, initialise: mutate };
  const candidate = (key: string): QueueCandidate => ({
    record: { ...record, redboxOid: key }, state: { ...state, oid: key },
  });
  const scan = sinon.stub().callsFake(async ({ after }: QueueRead) => ['a', 'b', 'c'].filter(key => key > after).map(candidate));
  const storage = { figshareQueueRecords: scan, hasFigshareArticleReference: sinon.stub().resolves(false) };
  const access = { hasViewAccess: sinon.stub().returns(true), hasEditAccess: sinon.stub().returns(true) };
  const getMeta = sinon.stub().resolves(record);
  const configuration = sinon.stub().returns(config);
  const userById = sinon.stub().resolves(user);
  const enabled = sinon.stub().returns(true);
  const workers = new FigshareWorkers(operation => operation());
  const deps: FigshareAdminInput = {
    records: { ...access, getMeta, getFigshareIntentStorage: sinon.stub().returns(storage), setRecordFields: mutate, updateMetaInternal: mutate },
    administrator: roles => roles.find(role => role.name === 'Admin'),
    brandById: id => id === home.id ? home : undefined, brandByName: name => name === home.name ? home : undefined,
    availableBrands: () => [home.name], brandConfiguration: () => ({ figsharePublishing: config }),
    store: sinon.stub().returns(store), configuration, user: sinon.stub().throws(), context: sinon.stub().throws(),
    log: createSinonStubLogger(sinon), work: operation => workers.work(operation),
  };
  const domain = createWebAdministration({
    ...createAdminRecords(deps), adminClient: client, work: deps.work, configuration, brandById: deps.brandById,
    store: () => store, storage: () => storage, access, identity: { userById, enabled, adminId: brand => brand.roles[0]?.id },
  });
  const inspect = () => domain.inspect(actor, oid);
  const reconcile = (snapshot: string) => domain.reconcile(actor, oid, snapshot);
  return { home, actor, user, userById, enabled, state, record, store, deps, storage, config, configuration, domain,
    access, workers, inspect, reconcile, scan, candidate, mutate, client, getAccount, getArticle, listArticles, article, binding };
}

describe('Owned Figshare web reads', () => {
  let f: ReturnType<typeof fixture>;
  beforeEach(() => { f = fixture(); });
  afterEach(async () => {
    sinon.restore();
    await f.workers.close();
    sinon.assert.notCalled(f.mutate);
  });

  it('uses inspection reads and late comparison replacements with the same redacted projection', async () => {
    f.record.metadata.title = f.config.connection.token;
    const native = await f.inspect();
    assert.equal(native.summary.title, null);
    assert.equal(native.summary.nextAction, 'reconcile');
    assert.doesNotMatch(JSON.stringify(native), /synthetic-|ReDBox draft/);
    sinon.assert.calledOnceWithExactly(f.store.get, 'a', 'inspection');
    sinon.assert.calledWithExactly(f.configuration, f.record, { requireToken: false, includeDisabled: true });
    sinon.stub(comparisonRecords, 'loadFigshareAdminRecord').resolves(f.record);
    sinon.stub(comparisonWorker, 'getSyncStore').callsFake(f.deps.store);
    sinon.stub(comparisonConfig, 'resolveFigsharePublishingConfig').returns(f.config);
    const principal = { user: f.user, brandId: f.home.id };
    const other = await comparison.inspectFigshareAdmin(principal, 'a');
    assert.notEqual(other.snapshot, native.snapshot);
    assert.deepEqual({ ...other, snapshot: native.snapshot }, native);
    assert.equal((await comparison.loadAdminView(principal, 'a', native.snapshot)).snapshot, native.snapshot);
    sinon.assert.notCalled(f.client);
  });

  it('keeps receipts opaque, distinguishes configuration failures and never calls the provider locally', async () => {
    delete f.state.create;
    f.state.binding = { ...f.binding, articleId: '55' };
    f.state.receipts = [{ articleId: '55', localId: 'local-secret', key: 'receipt-secret', digest: 'hidden-digest',
      size: 2, name: 'sample.txt', kind: 'hosted', desired: true, state: 'initialising' }];
    const inspected = await f.inspect();
    assert.match(inspected.receipts[0].receiptRef, /^[A-Za-z0-9_-]{43}$/);
    assert.doesNotMatch(JSON.stringify(inspected), /local-secret|receipt-secret|hidden-digest/);
    f.configuration.returns(null);
    assert.equal((await f.inspect()).summary.status, 'configuration_error');
    assert.equal((await f.domain.queue(f.actor, {})).rows[0].status, 'configuration_error');
    assert.equal(f.scan.firstCall.args[0].configurationError, true);
    sinon.assert.notCalled(f.client);
  });

  it('checks both permissions, scope, filter identity and exact versus partial pages', async () => {
    f.access.hasEditAccess.callsFake((_brand, _user, _roles, record) => record.redboxOid !== 'b');
    const first = await f.domain.queue(f.actor, { limit: '1' });
    assert.deepEqual(first.rows.map(row => row.oid), ['a']);
    assert(first.partial && first.nextCursor && !first.counts);
    const next = await f.domain.queue(f.actor, { limit: '1', cursor: first.nextCursor });
    assert.deepEqual(next.rows.map(row => row.oid), ['c']);
    assert.equal(next.nextCursor, null);
    assert.equal(f.scan.secondCall.args[0].after, 'a');
    await assert.rejects(f.domain.queue(f.actor, { cursor: first.nextCursor, limit: '2' }), /invalid_input/);
    const all = await f.domain.queue(f.actor, {});
    assert.equal(all.total, 2);
    assert.equal(all.counts?.needsRepair, 2);
    f.record.metadata.title = 'https://private.invalid';
    assert.equal((await f.domain.queue(f.actor, { query: 'private' })).total, 0);
    f.access.hasViewAccess.returns(false);
    assert.equal((await f.domain.queue(f.actor, {})).total, 0);
    sinon.assert.notCalled(f.store.get);
    sinon.assert.notCalled(f.client);
  });

  it('retries a lost boundary once, discards later rows and limits exact search fallback', async () => {
    f.scan.onFirstCall().rejects(new QueueBoundaryUnavailable());
    f.scan.onSecondCall().resolves([f.candidate('a'), f.candidate('c'), { ...f.candidate('a'), scanBoundary: true }]);
    const page = await f.domain.queue(f.actor, {});
    assert.deepEqual(page.rows.map(row => row.oid), ['a']);
    assert(page.partial && page.nextCursor);
    sinon.assert.calledTwice(f.scan);
    f.scan.reset();
    f.scan.onFirstCall().rejects(new Error('title lookup unavailable'));
    f.scan.onSecondCall().resolves([f.candidate('a')]);
    const fallback = await f.domain.queue(f.actor, { query: 'a' });
    assert(fallback.partial && fallback.total === undefined);
    assert.equal(f.scan.secondCall.args[0].exactOnly, true);
    f.scan.reset();
    f.scan.rejects(new QueueBoundaryUnavailable());
    await assert.rejects(f.domain.queue(f.actor, {}), /service_unavailable/);
    sinon.assert.calledTwice(f.scan);
    sinon.assert.notCalled(f.client);
  });

  it('refuses foreign, disabled, linked or changed accounts and stale evidence before provider work', async () => {
    for (const change of [{ disabled: true }, { loginDisabled: true }, { effectiveLoginDisabled: true }, { linkedPrimaryUserId: 'other' },
      { accountLinkState: 'linked-alias' }, { id: 'other' }, { username: 'other' }, { roles: [] }]) {
      f.userById.resolves(Object.assign(new UserModel(), f.user, change));
      await assert.rejects(f.inspect(), /forbidden_role/);
    }
    f.userById.resolves(f.user);
    await assert.rejects(f.domain.queue({ ...f.actor, brandName: 'south' }, {}), /forbidden_role/);
    f.access.hasViewAccess.returns(false);
    await assert.rejects(f.inspect(), /record_not_found/);
    f.access.hasViewAccess.returns(true);
    f.access.hasEditAccess.returns(false);
    await assert.rejects(f.inspect(), /record_not_found/);
    f.access.hasEditAccess.returns(true);
    const view = await f.inspect();
    f.record.incarnationId = 'replacement';
    await assert.rejects(f.reconcile(view.snapshot), /stale_snapshot/);
    sinon.assert.notCalled(f.client);
  });

  it('checks identity, article ownership and exclusive references for a unique match', async () => {
    const { snapshot } = await f.inspect();
    const before = structuredClone(f.state);
    f.getAccount.callsFake(async () => {
      const execution = figshareExecution.getStore();
      assert(execution?.recovery && execution.rejectRedirects);
      await assert.rejects(execution.guard('create'), /invalid_input/);
      return { id: 1 };
    });
    assert.deepEqual(await f.reconcile(snapshot), { outcome: 'unique', articleId: '55' });
    sinon.assert.calledOnceWithExactly(f.store.bindingReferences, f.binding.namespace, '55', 'a', 2);
    sinon.assert.calledTwice(f.storage.hasFigshareArticleReference);
    sinon.assert.calledThrice(f.userById);
    assert.deepEqual(f.state, before);
    f.storage.hasFigshareArticleReference.resolves(true);
    await assert.rejects(f.reconcile(snapshot), /duplicate_binding/);
    f.getArticle.resolves({ ...f.article, account_id: 999 });
    await assert.rejects(f.reconcile(snapshot), /owner_mismatch/);
    f.getAccount.resolves({ id: 999 });
    await assert.rejects(f.reconcile(snapshot), /account_mismatch/);
  });

  it('returns only none or ambiguity counts and refuses malformed provider results', async () => {
    const { snapshot } = await f.inspect();
    f.listArticles.resolves([]);
    assert.deepEqual(await f.reconcile(snapshot), { outcome: 'none' });
    f.listArticles.resolves([f.article, { ...f.article, id: 56 }]);
    f.getArticle.callsFake(async id => ({ ...f.article, id }));
    assert.deepEqual(await f.reconcile(snapshot), { outcome: 'ambiguous', count: 2 });
    f.listArticles.resolves({});
    await assert.rejects(f.reconcile(snapshot), /provider_unavailable/);
    sinon.assert.notCalled(f.store.bindingReferences);
  });

  for (const failed of [false, true]) {
    it('refreshes account, feature, access and snapshot after provider failure=' + failed, async () => {
      const { snapshot } = await f.inspect();
      let change = () => { f.enabled.returns(false); };
      f.listArticles.callsFake(async () => {
        change();
        if (failed) throw new Error('private provider error');
        return [];
      });
      await assert.rejects(f.reconcile(snapshot), /forbidden_role/);
      f.enabled.returns(true);
      change = () => { f.user.username = 'replaced'; };
      await assert.rejects(f.reconcile(snapshot), /forbidden_role/);
      f.user.username = f.actor.username;
      change = () => { f.access.hasEditAccess.returns(false); };
      await assert.rejects(f.reconcile(snapshot), /record_not_found/);
      f.access.hasEditAccess.returns(true);
      change = () => { f.state.revision++; };
      await assert.rejects(f.reconcile(snapshot), /stale_snapshot/);
    });
  }

  it('holds accepted provider work through the final local check and refuses admission while draining', async () => {
    const { snapshot } = await f.inspect();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    f.listArticles.callsFake(async () => { started.resolve(); await finish.promise; return []; });
    const result = f.reconcile(snapshot);
    await started.promise;
    let drained = false;
    const draining = f.workers.drain().then(() => { drained = true; });
    await assert.rejects(f.inspect());
    assert.equal(drained, false);
    finish.resolve();
    assert.deepEqual(await result, { outcome: 'none' });
    await draining;
    assert.equal(drained, true);
    sinon.assert.calledThrice(f.store.get);
  });
});
