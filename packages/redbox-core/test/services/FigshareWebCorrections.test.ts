import { createAdminPreviews } from '../../src/services/figshare-v2/owned-preview';
import { createInspection, resolveAdminReceipt } from '../../src/services/figshare-v2/owned-inspection';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import * as sinon from 'sinon';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import { createAdminRecords } from '../../src/integrations/figshare/admin-record';
import { createWebAdministration } from '../../src/integrations/figshare/web-administration';
import { FigshareWorkers } from '../../src/integrations/figshare/Workers';
import type { FigshareAdminInput } from '../../src/integrations/figshare/worker-input';
import type { FigshareSyncModel } from '../../src/model/storage/FigshareSyncModel';
import type { RecordModel } from '../../src/model/storage/RecordModel';
import { figshareAdminIdentities } from '../fixtures/figshare-admin.fixtures';
import * as transport from '../../src/services/figshare-v2/http';
import type { FigshareAdminPreviewStore, FigsharePreview } from '../../src/services/figshare-v2/admin-preview-store';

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
  const config = Object.assign(new FigsharePublishing(), { enabled: true, administrationEnabled: true, runtime: { mode: 'fixture' as const } });
  config.connection.baseUrl = 'https://example.invalid/v2';
  const binding = { namespace: config.connection.baseUrl, accountId: '1', ownerId: '101', articleId: '54' };
  const work = { requested: 1, processed: 0, dueAt: null, sourceGeneration: 1, policies: [], requestedBy: 'admin' };
  const state: FigshareSyncModel = {
    oid, brandId: home.id, revision: 4, importedGeneration: 1, work: { sync: { ...work }, cleanup: { ...work }, observe: { ...work } },
    nextActionAt: null, dispatchUntil: 0, leaseOwner: null, leaseUntil: 0, receipts: [], checkpoints: {}, status: 'failed',
  };
  state.work.sync.policies = [{ kind: 'sync', policyId: 'test', condition: 'private-condition' }];
  const getAccount = sinon.stub().resolves({ id: 1 });
  const getArticle = sinon.stub().callsFake(async id => ({ id, account_id: 101, version: 3, is_public: false }));
  const getLocation = sinon.stub().throws();
  sinon.stub(transport, 'makeFixtureClient').callsFake(sinon.stub().returns({ getAccount, getArticle, getLocation }));
  const previewId = 'p'.repeat(43);
  const scope = { oid, userId: actor.userId, brandId: actor.brandId };
  const expiresAt = new Date(Date.parse(now) + 600000);
  let slot: FigsharePreview | null = null;
  const faults = { claim: false, before: false, after: false, release: false };
  const finish = sinon.stub().resolves();
  const previews: FigshareAdminPreviewStore = {
    async insert(key, review) {
      assert.deepEqual(key, scope);
      slot = { state: 'ready', review: structuredClone(review), expiresAt };
      return { previewId, expiresAt };
    },
    async lookup(key, id) {
      return id === previewId && isDeepStrictEqual(key, scope) ? structuredClone(slot) : null;
    },
    async claim(key, id, expected) {
      assert.deepEqual(key, scope);
      if (id !== previewId || slot?.state !== 'ready' || !isDeepStrictEqual(slot.review, expected)) return false;
      slot = { state: 'applying', action: expected.input.action, claimedAt: new Date(now) };
      if (faults.claim) throw new Error('private-claim');
      return true;
    },
    async cancel(key, id) {
      assert.deepEqual(key, scope);
      if (id !== previewId || slot?.state !== 'ready') return false;
      slot = { state: 'cancelled' };
      return true;
    },
    async finish(key, id, outcome) {
      assert.deepEqual(key, scope);
      await finish();
      if (id !== previewId || slot?.state !== 'applying') return false;
      slot = outcome;
      return true;
    },
  };
  const mutate = sinon.stub().throws();
  const store = {
    assertReady: sinon.stub<[], Promise<void>>().resolves(),
    initialise: mutate, importSource: mutate, request: mutate, claim: mutate, renew: mutate, assertOwner: mutate,
    due: mutate, dispatchClaim: mutate, findOtherBinding: mutate,
    get: sinon.stub().callsFake(async () => structuredClone(state)), bindingReferences: sinon.stub().resolves([]),
    claimAdmin: sinon.stub().callsFake(async (key, brand, revision, owner, ttl) => {
      assert.deepEqual([key, brand, revision, ttl], [oid, home.id, state.revision, 120000]);
      if (state.leaseOwner) return null;
      Object.assign(state, { revision: revision + 1, leaseOwner: owner, leaseUntil: Date.now() + ttl });
      return structuredClone(state);
    }),
    change: sinon.stub().callsFake(async (key, update, owner, expected) => {
      assert.deepEqual([key, owner, expected], [oid, state.leaseOwner, state]);
      const next = structuredClone(state);
      await update(next);
      if (faults.before) throw new Error('private-before');
      assert.deepEqual(state, expected);
      next.revision++;
      for (const k of Object.keys(state)) Reflect.deleteProperty(state, k);
      Object.assign(state, next);
      if (faults.after) throw new Error('private-after');
      return next;
    }),
    release: sinon.stub().callsFake(async (key, owner) => {
      assert.deepEqual([key, owner], [oid, state.leaseOwner]);
      state.leaseOwner = null;
      state.leaseUntil = 0;
      if (faults.release) throw new Error('private-release');
    }),
  } satisfies ReturnType<FigshareAdminInput['store']>;
  const storage = { hasFigshareArticleReference: sinon.stub().resolves(false), getFigshareAdminPreviewStore: () => previews };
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
    store: () => store, configuration, user: sinon.stub().throws(), context: sinon.stub().throws(),
    log: createSinonStubLogger(sinon), work: operation => workers.work(operation),
  };
  const records = createAdminRecords(deps);
  const domain = createWebAdministration({
    ...records, work: deps.work, configuration, brandById: deps.brandById,
    store: () => store, storage: () => ({}), access, identity: { userById, enabled, adminId: brand => brand.roles[0]?.id },
    corrections: { ...records, previewStore: () => previews },
  });
  const inspect = () => domain.inspect(actor, oid);
  const preview = async () => domain.preview(actor, oid, { action: 'resume', snapshot: (await inspect()).snapshot,
    reason: 'restricted reason', arguments: {}, acknowledgements: {} });
  return { deps, records, previews, state, actor, oid, previewId, preview, inspect, domain, store, binding, now, workers, user, record, storage,
    access, enabled, getAccount, getArticle, getLocation, faults, finish, mutate, expiresAt,
    expire() { slot = { state: 'expired' }; }, lookup: () => previews.lookup(scope, previewId),
    apply: () => domain.apply(actor, oid, { previewId }), outcome: () => domain.outcome(actor, oid, { previewId }) };
}

describe('Owned Figshare web corrections', () => {
  let f: ReturnType<typeof fixture>;
  beforeEach(() => { f = fixture(); });
  afterEach(async () => {
    sinon.restore();
    await f.workers.close();
    sinon.assert.notCalled(f.mutate);
  });

  for (const action of ['resume', 'link', 'relink', 'confirm-publication-return', 'confirm-metadata-settlement',
    'bind-file', 'resume-upload'] as const) {
    it('reviews and applies once with retained evidence for ' + action, async () => {
      const { state, actor, oid, previewId } = f;
      if (action !== 'link' && action !== 'resume') state.binding = f.binding;
      if (action === 'confirm-publication-return')
        state.publish = { hash: 'private-hash', generation: 1, previousVersion: 3, submittedAt: f.now, outcome: 'uncertain' };
      if (action === 'confirm-metadata-settlement')
        state.pendingMetadata = { articleId: '54', attempt: 'private-attempt', hash: 'private-hash' };
      const file = action === 'bind-file' || action === 'resume-upload';
      if (file) {
        const md5 = 'a'.repeat(32);
        state.receipts = [{ articleId: '54', fileId: '91', key: 'private-key', localId: 'private-local', name: 'sample.txt',
          digest: 'private-digest', md5, size: 2, kind: 'hosted', state: 'uploading', desired: true }];
        f.getLocation.resolves({ id: '91', article_id: '54', size: 2, computed_md5: md5, supplied_md5: md5,
          status: action === 'bind-file' ? 'available' : 'created' });
      }
      const view = await f.inspect();
      const before = structuredClone(state);
      const link = action === 'link' || action === 'relink';
      const acknowledgements = action === 'relink' ? { changeBinding: true } :
        action === 'confirm-publication-return' ? { permanentReturn: true } :
        action === 'confirm-metadata-settlement' ? { workerStopped: true, providerConfirmed: true } :
        action === 'resume-upload' ? { uploaderStopped: true } : {};
      const review = await f.domain.preview(actor, oid, { action, reason: '  restricted reason  ', snapshot: view.snapshot,
        arguments: file ? { receiptRef: view.receipts[0].receiptRef, fileId: '91' } : link ? { articleId: '55', ownerId: '101' } : {},
        acknowledgements });
      assert.equal(review.action, action);
      assert.equal(review.expiresAt, f.expiresAt.toISOString());
      assert.doesNotMatch(JSON.stringify(review), /private-|restricted reason|receiptFingerprint/);
      assert.deepEqual(state, before);
      sinon.assert.notCalled(f.store.claimAdmin);
      assert.deepEqual(await f.outcome(), { state: 'pending' });
      const expected = { state: 'applied', correctionRef: previewId, refresh: true,
        effect: link ? 'article_bound' : action === 'confirm-publication-return' ? 'publication_cleared' : 'sync_queued' };
      assert.deepEqual(await f.apply(), expected);
      assert.deepEqual(await f.apply(), expected);
      assert.deepEqual(await f.outcome(), expected);
      const audit = state.corrections?.[0];
      assert.equal(audit?.actorId, actor.userId);
      assert.equal(audit?.correctionRef, previewId);
      assert.equal(audit?.reason, 'restricted reason');
      assert.deepEqual(audit?.attestations, Object.keys(acknowledgements));
      if (file) assert.equal(audit?.receiptKey, 'private-key');
      if (link) assert.equal(state.binding?.articleId, '55');
      if (action === 'confirm-metadata-settlement') assert.equal(audit?.confirmedAttempt, 'private-attempt');
      if (action === 'confirm-publication-return') assert.equal(audit?.confirmedAttempt, f.now);
      sinon.assert.calledOnce(f.store.change);
      sinon.assert.calledOnce(f.store.release);
      sinon.assert.calledOnce(f.store.assertReady);
      sinon.assert.calledOnce(f.store.claimAdmin);
      sinon.assert.callOrder(f.store.assertReady, f.store.claimAdmin, f.store.change, f.store.release);
    });
  }

  it('shares scope and ready evidence with late comparison replacements', async () => {
    await f.preview();
    const principal = { user: f.user, brandId: f.actor.brandId };
    const inspection = createInspection({ ...f.records, ...f.deps, refresh: async () => principal });
    const adminPreviews = createAdminPreviews({
      ...f.records, inspection: { ...inspection, resolveAdminReceipt },
      loadFigshareAdminRecord: (...args) => f.records.loadFigshareAdminRecord(...args),
      previewStore: () => f.previews,
    });
    sinon.stub(f.records, 'loadFigshareAdminRecord').resolves(f.record);
    assert.deepEqual(await adminPreviews(principal, f.oid).lookup(f.previewId), await f.lookup());
    assert.equal(await adminPreviews(principal, 'other').lookup(f.previewId), null);
  });

  it('rejects extra identities and malformed or incomplete attestations before provider access', async () => {
    const snapshot = (await f.inspect()).snapshot;
    const input = { snapshot, reason: 'test', arguments: {}, acknowledgements: {} };
    for (const extra of [{ action: 'resume', actor: 'other' }, { action: 'resume', arguments: { attempt: 'private' } },
      { action: 'confirm-metadata-settlement' }, { action: 'resume', reason: ' ' }])
      await assert.rejects(f.domain.preview(f.actor, f.oid, { ...input, ...extra }), /invalid_input/);
    await assert.rejects(f.domain.apply(f.actor, f.oid, { previewId: f.previewId, actor: 'other' }), /invalid_input/);
    await assert.rejects(f.domain.outcome(f.actor, f.oid, { previewId: '/' }), /invalid_input/);
    sinon.assert.notCalled(f.getAccount);
    assert.equal(await f.lookup(), null);
  });

  for (const expired of [true, false]) {
    it('never leases an expired or stale review, expired=' + expired, async () => {
      await f.preview();
      if (expired) f.expire();
      else f.state.revision++;
      assert.deepEqual(await f.apply(), expired ? { state: 'expired' } : { state: 'rejected', code: 'stale_snapshot' });
      sinon.assert.notCalled(f.store.claimAdmin);
    });
  }

  it('rejects changed account evidence under lease', async () => {
    await f.preview();
    f.getAccount.resolves({ id: 9 });
    assert.deepEqual(await f.apply(), { state: 'rejected', code: 'account_mismatch' });
    assert.equal(f.state.corrections, undefined);
    sinon.assert.calledOnce(f.store.release);
  });

  for (const failed of [true, false]) {
    it('refreshes authority after remote reads, failed=' + failed, async () => {
      f.getAccount.callsFake(async () => {
        f.enabled.returns(false);
        if (failed) throw new Error('private-provider');
        return { id: 1 };
      });
      await assert.rejects(f.preview(), /forbidden_role/);
      assert.equal(await f.lookup(), null);
      f.enabled.returns(true);
      f.getAccount.resolves({ id: 1 });
      await f.preview();
      f.getAccount.callsFake(async () => {
        f.access.hasEditAccess.returns(false);
        if (failed) throw new Error('private-provider');
        return { id: 1 };
      });
      await assert.rejects(f.apply(), /record_not_found/);
      sinon.assert.calledOnce(f.store.release);
      assert.equal(f.state.corrections, undefined);
      f.access.hasEditAccess.returns(true);
      f.access.hasViewAccess.returns(false);
      await assert.rejects(f.outcome(), /record_not_found/);
    });
  }

  for (const fault of ['claim', 'before', 'after', 'release'] as const) {
    it('requires committed proof after a lost reply at ' + fault, async () => {
      await f.preview();
      f.faults[fault] = true;
      const expected = fault === 'after' || fault === 'release' ? 'applied' : 'unresolved';
      if (fault === 'claim') await assert.rejects(f.apply(), /service_unavailable/);
      else assert.equal((await f.apply()).state, expected);
      assert.equal((await f.outcome()).state, expected);
      assert.equal((await f.apply()).state, expected);
      assert.equal(f.store.claimAdmin.callCount, fault === 'claim' ? 0 : 1);
      assert.equal(f.state.corrections?.length ?? 0, expected === 'applied' ? 1 : 0);
    });
  }

  it('recovers lost final persistence only for the matching actor and action', async () => {
    await f.preview();
    f.finish.onFirstCall().rejects(new Error('private-finish'));
    assert.deepEqual(await f.apply(), { state: 'unresolved' });
    const proof = f.state.corrections?.[0];
    assert.ok(proof);
    proof.actorId = 'other';
    assert.deepEqual(await f.outcome(), { state: 'unresolved' });
    proof.actorId = f.actor.userId;
    proof.action = 'link';
    assert.deepEqual(await f.outcome(), { state: 'unresolved' });
    proof.action = 'resume';
    assert.equal((await f.outcome()).state, 'applied');
    sinon.assert.calledOnce(f.store.change);
  });

  it('admits one winner and drains through recovery and final persistence', async () => {
    await f.preview();
    const entered = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const saving = Promise.withResolvers<void>();
    const saved = Promise.withResolvers<void>();
    f.faults.after = true;
    f.getAccount.callsFake(async () => { entered.resolve(); await proceed.promise; return { id: 1 }; });
    f.finish.callsFake(async () => { saving.resolve(); await saved.promise; });
    const winner = f.apply();
    const waitFor = (signal: Promise<void>, phase: string) => Promise.race([
      signal,
      winner.then(result => { throw new Error('Winner returned ' + result.state + ' before ' + phase); }),
    ]);
    let drain: Promise<void> | undefined;
    try {
      await waitFor(entered.promise, 'provider read');
      assert.deepEqual(await f.apply(), { state: 'pending' });
      let closed = false;
      drain = f.workers.close().then(() => { closed = true; });
      await assert.rejects(f.outcome(), /draining/);
      proceed.resolve();
      await waitFor(saving.promise, 'outcome persistence');
      assert.equal(closed, false);
      sinon.assert.calledOnce(f.store.release);
      saved.resolve();
      assert.equal((await winner).state, 'applied');
      await drain;
      sinon.assert.calledOnce(f.store.claimAdmin);
    } finally {
      proceed.resolve();
      saved.resolve();
      await Promise.allSettled([winner, drain]);
    }
  });
});
