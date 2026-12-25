import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import axios from 'axios';
import { Long, MongoClient, type Db } from 'mongodb';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import type { FigshareAdminPrincipal } from '../../src/services/figshare-v2/admin-decision';
import { MongoFigshareAdminPreviewStore } from '../../src/services/figshare-v2/admin-preview-store';
import { adminOids as ids, installFigshareAdminFixture } from './figshare-v2/administration';

const mongoDescribe = process.env.FIGSHARE_TEST_MONGO_URI ? describe : describe.skip;
mongoDescribe('Guarded Figshare corrections', function () {
  this.timeout(20000);
  let client: MongoClient;
  let db: Db;
  let f: Awaited<ReturnType<typeof installFigshareAdminFixture>>;
  let principal: FigshareAdminPrincipal;
  let store: MongoFigshareAdminPreviewStore;
  const oid = ids.metadata;
  const reason = 'Support case 105';
  const resume = async (actor = principal, id: string = oid) => (await f.operations.adminPreviews(actor, id).create({
    action: 'resume', snapshot: (await f.operations.loadAdminView(actor, id)).snapshot, reason, arguments: {}, acknowledgements: {}
  })).previewId;
  const link = async () => (await f.operations.adminPreviews(principal, ids.noRow).create({
    action: 'link', snapshot: (await f.operations.loadAdminView(principal, ids.noRow)).snapshot, reason,
    arguments: { articleId: '55', ownerId: '101' }, acknowledgements: {}
  })).previewId;
  const publication = async () => (await f.operations.adminPreviews(principal, ids.publication).create({
    action: 'confirm-publication-return', snapshot: (await f.operations.loadAdminView(principal, ids.publication)).snapshot,
    reason, arguments: {}, acknowledgements: { permanentReturn: true }
  })).previewId;
  const row = async (id: string = oid) => {
    const state = await f.store.get(id);
    assert.ok(state);
    return state;
  };
  const apply = (previewId: string) => f.operations.applyFigshareAdmin(principal, oid, previewId);
  const outcome = (previewId: string) => f.operations.figshareAdminOutcome(principal, oid, previewId);
  const success = (correctionRef: string) => ({ state: 'applied', correctionRef, effect: 'sync_queued' });
  const stale = { state: 'rejected', code: 'stale_snapshot' };

  before(async () => {
    client = await MongoClient.connect(process.env.FIGSHARE_TEST_MONGO_URI!);
    db = client.db('figshare_commit_' + randomUUID());
  });
  beforeEach(async () => {
    f = await installFigshareAdminFixture(db);
    f.config.administrationEnabled = true;
    principal = { user: f.users.admin, brandId: f.home.id };
    store = new MongoFigshareAdminPreviewStore(db);
    await store.ensureIndexes();
    Object.assign(f.services.RecordsService.getFigshareIntentStorage(), { getFigshareAdminPreviewStore: () => store });
  });
  afterEach(async () => {
    await f.close();
    await db.dropDatabase();
    assert.ok(f.requests.every(r => r.method === 'GET'));
  });
  after(async () => { await client.close(); });

  // Interleave a real concurrent writer after the CAS read, with no reliance on scheduler timing.
  function duringLease(id: string, run: () => Promise<void>, load = 1) {
    const records = f.services.RecordsService;
    const original = records.getMeta;
    records.getMeta = async target => {
      if (target === id && (await f.store.get(id))?.leaseOwner?.startsWith('admin:') && --load === 0) {
        records.getMeta = original;
        await run();
      }
      return original(target);
    };
  }

  it('admits only one simultaneous apply across brands using HTTP and http for the same API', async () => {
    f.users.admin.roles.push(f.other.roles[0]);
    const second = { user: f.users.admin, brandId: f.other.id };
    await f.records.updateOne({ redboxOid: ids.other }, { $set: { 'authorization.edit': ['admin'] } });
    const connection = { ...f.config.connection, baseUrl: f.config.connection.baseUrl.replace('http:', 'HTTP:') };
    const otherConfig = Object.assign(new FigsharePublishing(), f.config, { connection });
    f.services.AppConfigService.getAppConfigurationForBrand = name => ({
      figsharePublishing: name === f.other.name ? otherConfig : f.config
    });
    const review = async (actor: FigshareAdminPrincipal, id: string) => f.operations.reviewFigshareAdmin(actor, id, {
      action: 'link', snapshot: (await f.operations.inspectFigshareAdmin(actor, id)).snapshot, reason,
      arguments: { articleId: '55' }, acknowledgements: {}
    });
    const firstReview = await review(principal, ids.noRow);
    const secondReview = await review(second, ids.other);
    // Hold each writer after the last lookup until both see an unbound target.
    const { promise, resolve } = Promise.withResolvers<void>();
    const records = f.services.RecordsService;
    const storage = records.getFigshareIntentStorage();
    const original = storage.hasFigshareArticleReference;
    const getMeta = records.getMeta;
    const reads = new Map<string, number>();
    const waiting = new Set<string>();
    storage.hasFigshareArticleReference = async (id, record, scopes) => {
      const found = await original(id, record, scopes);
      reads.set(record, (reads.get(record) ?? 0) + 1);
      return found;
    };
    records.getMeta = async id => {
      if (reads.get(id) === 2) {
        waiting.add(id);
        if (waiting.size === 2) resolve();
        await promise;
      }
      return getMeta(id);
    };
    const results = await Promise.all([f.operations.applyFigshareAdmin(principal, ids.noRow, firstReview.previewId),
      f.operations.applyFigshareAdmin(second, ids.other, secondReview.previewId)]);
    assert.equal(waiting.size, 2);
    assert.equal(results.filter(result => result.state === 'applied').length, 1);
    assert.ok(results.some(result => result.state === 'rejected' && result.code === 'duplicate_binding'));
    const rows = await f.collection.find({ articleId: '55' }).toArray();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].namespaceKey, f.config.connection.baseUrl);
    assert.equal(rows[0].bindingConflict, undefined);
  });

  it('rejects an apply if another writer binds the canonical API after the last uniqueness read', async () => {
    const previewId = await link();
    await f.store.initialise(ids.other, f.other.id);
    duringLease(ids.noRow, async () => {
      await f.store.change(ids.other, state => {
        state.namespace = f.config.connection.baseUrl.replace('http:', 'HTTP:') + '/';
        state.articleId = '55';
      });
    }, 3);
    assert.deepEqual(await f.operations.applyFigshareAdmin(principal, ids.noRow, previewId), { state: 'rejected', code: 'duplicate_binding' });
    assert.equal((await row(ids.noRow)).binding, undefined);
    assert.equal((await row(ids.other)).namespaceKey, f.config.connection.baseUrl);
  });

  it('indexes exact old IDs and blocks both historical API aliases without rewriting either binding', async () => {
    const raw = db.collection('figsharesync');
    const legacy = [
      [ids.observed, 'HTTP://EXAMPLE.ORG:80/api/', '55'],
      [ids.other, 'http://example.org/api', Long.fromString('55')],
      [ids.noRow, 'http://example.org/api', Long.fromString('9007199254740991')]
    ] as const;
    for (const [id, namespace, articleId] of legacy) {
      await f.store.initialise(id, f.home.id);
      await raw.updateOne({ oid: id }, {
        $unset: { namespaceKey: '', articleKey: '' },
        $set: { namespace, articleId, binding: { namespace, articleId, accountId: '1', ownerId: '101' }, nextActionAt: 1 }
      });
    }
    const log = f.services.environment.log.error;
    await f.maintain();
    assert.match(String(log.firstCall.args[0]), /bindingConflict=true/);
    const indexed = await raw.find().sort({ oid: 1 }).toArray();
    await f.maintain();
    assert.deepEqual(await raw.find().sort({ oid: 1 }).toArray(), indexed);
    for (const [id, namespace, articleId] of legacy) {
      const saved = await row(id);
      assert.equal(saved.binding?.namespace, namespace);
      assert.equal(String(saved.binding?.articleId), String(articleId));
      if (id === ids.noRow) {
        assert.equal(saved.articleKey, '9007199254740991');
        assert.ok(await f.store.claim(id, f.home.id, 'worker', 1000));
        continue;
      }
      assert.equal(saved.bindingConflict, true);
      assert.equal(await f.store.claim(id, f.home.id, 'worker', 1000), null);
      assert.equal(await f.store.claimAdmin(id, f.home.id, saved.revision, 'admin', 1000), null);
      await assert.rejects(f.store.request(id, 'sync'), /binding conflict/);
    }
    assert.equal((await f.operations.inspectFigshareAdmin(principal, ids.observed)).actionBlocks.relink, 'evidence_unmet');
  });

  it('admits one of sixteen duplicate submits and returns the same correction on replay', async () => {
    const previewId = await resume();
    const before = await row();
    const results = await Promise.all(Array.from({ length: 16 }, () => apply(previewId)));
    assert.ok(results.some(r => r.state === 'applied'));
    assert.ok(results.every(r => r.state !== 'rejected'));
    assert.deepEqual(await apply(previewId), success(previewId));
    assert.deepEqual(await outcome(previewId), success(previewId));
    const saved = await row();
    assert.deepEqual(saved.pendingMetadata, before.pendingMetadata);
    assert.equal(saved.work.sync.requested, before.work.sync.requested + 1);
    assert.equal(saved.leaseOwner, null);
    assert.equal(saved.corrections?.length, 1);
    const entry = saved.corrections[0];
    assert.equal(entry.reason, reason);
    assert.equal(entry.correctionRef, previewId);
    assert.equal(entry.actorId, principal.user.id);
    assert.equal(entry.actor, principal.user.username);
    assert.equal(entry.action, 'resume');
    assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account']);
    const history = (await f.operations.inspectFigshareAdmin(principal, oid)).history.corrections[0];
    assert.equal(history.correctionRef, previewId);
    assert.equal(history.reason, reason);
    assert.equal(history.legacy, false);
    const summary = JSON.stringify(await f.operations.figshareLiveSummary(oid, (await f.records.findOne({ redboxOid: oid }))!));
    assert.ok(!summary.includes(reason) && !summary.includes(previewId));
  });

  it('admits only one of two operators reviewing the same revision', async () => {
    const other = { ...principal, user: f.users.viewer };
    await f.records.updateOne({ redboxOid: oid }, { $set: { 'authorization.edit': ['viewer', 'admin'] } });
    const [first, second] = await Promise.all([resume(), resume(other)]);
    const results = await Promise.all([apply(first), f.operations.applyFigshareAdmin(other, oid, second)]);
    assert.deepEqual(results.map(r => r.state).sort(), ['applied', 'rejected']);
    const saved = await row();
    assert.equal(saved.work.sync.requested, 2);
    assert.equal(saved.corrections?.length, 1);
    assert.equal(saved.corrections[0].correctionRef, results[0].state === 'applied' ? first : second);
    assert.deepEqual(await f.operations.figshareAdminOutcome(other, oid, first), { state: 'unresolved' });
  });

  it('takes exactly one exclusive first lease and refuses a stale absence after release', async () => {
    const claim = (owner: string) => f.store.claimAdmin(ids.noRow, f.home.id, null, owner, 60000);
    const leases = await Promise.all([claim('admin:a'), claim('admin:b')]);
    const winners = leases.filter(lease => lease !== null);
    assert.equal(winners.length, 1);
    await f.store.release(ids.noRow, winners[0].leaseOwner!);
    assert.equal(await claim('admin:c'), null);
    assert.equal((await row(ids.noRow)).binding, undefined);
  });

  it('leaves only an inert first row on provider refusal and requires a fresh review to bind', async () => {
    const previewId = await link();
    f.remote.articles.target.account_id = 202;
    assert.deepEqual(await f.operations.applyFigshareAdmin(principal, ids.noRow, previewId), { state: 'rejected', code: 'owner_mismatch' });
    const empty = await row(ids.noRow);
    assert.equal(empty.leaseOwner, null);
    assert.equal(empty.nextActionAt, null);
    assert.equal(empty.corrections, undefined);
    assert.equal(empty.binding, undefined);
    assert.equal(empty.articleId, undefined);
    assert.ok(Object.values(empty.work).every(w => !w.requested && w.dueAt === null && !w.policies.length));
    assert.equal(await f.store.claim(ids.noRow, f.home.id, 'worker', 60000), null);
    assert.ok(!(await f.store.due()).some(entry => entry.oid === ids.noRow));
    assert.equal(await f.store.dispatchClaim(ids.noRow), false);
    f.config.processing.enabled = true;
    const noWork = (): never => assert.fail('An inert row cannot start provider work');
    const { createFigshareWorker } = require('../../src/integrations/figshare/worker');
    const { runFigshareWorker } = createFigshareWorker({
      ...f.deps, recordType: noWork, workflowStep: noWork, eligible: noWork, assets: {}, embargo: noWork,
      audit: { startFigshareAudit: noWork, completeFigshareAudit: noWork, failFigshareAudit: noWork }, queue: { now: noWork, scheduleUnique: noWork },
    });
    await runFigshareWorker({ makeClient: noWork, syncMetadata: noWork },
      { attrs: { data: { oid: ids.noRow, brandId: f.home.id } } }, f.store);
    assert.deepEqual(await row(ids.noRow), empty);
    f.remote.articles.target.account_id = 101;
    assert.equal((await f.operations.applyFigshareAdmin(principal, ids.noRow, previewId)).state, 'rejected');
    assert.equal((await f.operations.applyFigshareAdmin(principal, ids.noRow, await link())).state, 'applied');
    assert.equal((await row(ids.noRow)).work.observe.requested, 1);
  });

  for (const action of ['link', 'relink'] as const) {
    it(`rejects a changed provider owner on ${action} when no owner was supplied`, async () => {
      const id = action === 'link' ? ids.noRow : ids.observed;
      const reviews = f.operations.adminPreviews(principal, id);
      const common = { snapshot: (await f.operations.loadAdminView(principal, id)).snapshot, reason, arguments: { articleId: '55' } };
      const { previewId } = await reviews.create(action === 'link' ? { ...common, action, acknowledgements: {} } :
        { ...common, action, acknowledgements: { changeBinding: true } });
      const ready = await reviews.lookup(previewId);
      assert.equal(ready?.state, 'ready');
      assert.deepEqual(ready.review.binding, {
        namespace: f.config.connection.baseUrl, articleId: '55', accountId: '1', ownerId: '101'
      });
      const before = await f.store.get(id);
      f.remote.articles.target.account_id = 202;
      assert.deepEqual(await f.operations.applyFigshareAdmin(principal, id, previewId), stale);
      const saved = await row(id);
      assert.deepEqual(saved.binding, before?.binding);
      assert.equal(saved.work.observe.requested, before?.work.observe.requested ?? 0);
      assert.equal(saved.corrections, undefined);
      assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account/articles/55', '/account', '/account/articles/55']);
    });
  }

  it('refuses a link review without remote owner evidence', async () => {
    const id = ids.noRow;
    delete f.remote.articles.target.account_id;
    await assert.rejects(f.operations.adminPreviews(principal, id).create({
      action: 'link', snapshot: (await f.operations.loadAdminView(principal, id)).snapshot, reason,
      arguments: { articleId: '55' }, acknowledgements: {}
    }), /evidence_unmet/);
    assert.equal(await f.store.get(id), null);
    assert.equal(await db.collection('figshareadminpreview').countDocuments(), 0);
  });

  it('allows the same account slash redirect in CLI dry-run and under the lease', async () => {
    f.remote.failures.set('/account', { status: 301, location: '/account/', body: {} });
    f.remote.failures.set('/account/', { status: 200, body: f.remote.account });
    const command = { action: 'resume', username: 'admin', oid } as const;
    await f.operations.figshareAdmin(command);
    await f.operations.figshareAdmin({ ...command, apply: true });
    assert.equal((await row()).work.sync.requested, 2);
    assert.deepEqual(f.requests.map(r => r.path), Array(3).fill(['/account', '/account/']).flat());
  });

  it('rejects resource-changing redirects in both CLI verification stages', async () => {
    f.remote.failures.set('/account', { status: 301, location: '/account/articles/55', body: {} });
    for (const apply of [false, true])
      await assert.rejects(f.operations.figshareAdmin({ action: 'resume', username: 'admin', oid, apply }), /HTTP request failed/);
    assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account']);
    assert.equal((await row()).corrections, undefined);
  });

  it('rejects a worker claim between the preview claim and lease acquisition', async () => {
    await f.store.request(oid, 'sync');
    const previewId = await resume();
    const original = store.claim.bind(store);
    store.claim = async (...args) => {
      const won = await original(...args);
      assert.ok(await f.store.claim(oid, f.home.id, 'worker', 60000));
      return won;
    };
    assert.deepEqual(await apply(previewId), stale);
    assert.equal((await row()).leaseOwner, 'worker');
    assert.equal((await row()).corrections, undefined);
    assert.deepEqual(f.requests.map(r => r.path), ['/account']);
  });

  it('will not steal a live lease with an advanced application clock', async () => {
    await f.store.request(oid, 'sync');
    const worker = await f.store.claim(oid, f.home.id, 'worker', 60000);
    assert.ok(worker);
    const now = Date.now;
    try {
      Date.now = () => now() + 300000;
      assert.equal(await f.store.claimAdmin(oid, f.home.id, worker.revision, 'admin:a', 120000), null);
    } finally { Date.now = now; }
    assert.deepEqual(await row(), worker);
  });

  it('serialises a due worker and an admin competing on the reviewed revision', async () => {
    await f.store.request(oid, 'sync');
    const before = await row();
    const leases = await Promise.all([
      f.store.claimAdmin(oid, f.home.id, before.revision, 'admin:a', 60000),
      f.store.claim(oid, f.home.id, 'worker', 60000)
    ]);
    assert.equal(leases.filter(Boolean).length, 1);
    assert.equal((await row()).revision, before.revision + 1);
  });

  for (const change of ['newer save', 'configuration', 'binding', 'source import', 'worker takeover'] as const) {
    it(`rejects a concurrent ${change} during commit without overwriting the winner`, async () => {
      const previewId = await resume();
      duringLease(oid, async () => {
        switch (change) {
          case 'newer save':
            await f.records.updateOne({ redboxOid: oid }, { $inc: { recordVersion: 1 } });
            break;
          case 'configuration':
            f.config.connection.token = 'rotated-synthetic';
            break;
          case 'binding':
            // Exercise the full evidence filter, including a change without a revision bump.
            await f.collection.updateOne({ oid }, { $set: { 'binding.ownerId': '202' } });
            break;
          case 'source import':
            await f.store.importSource(oid, f.home.id, { ...f.intent, generation: 18 });
            break;
          case 'worker takeover':
            await f.collection.updateOne({ oid }, { $set: { leaseUntil: 0, nextActionAt: Date.now() } });
            assert.ok(await f.store.claim(oid, f.home.id, 'worker', 60000));
        }
      }, 2);
      assert.deepEqual(await apply(previewId), stale);
      assert.deepEqual(await apply(previewId), stale);
      const saved = await row();
      assert.equal(saved.corrections, undefined);
      assert.equal(saved.work.sync.requested, change === 'source import' ? 2 : 1);
      assert.equal(saved.importedGeneration, change === 'source import' ? 18 : 17);
      assert.equal(saved.binding?.ownerId, change === 'binding' ? '202' : '101');
      assert.equal(saved.leaseOwner, change === 'worker takeover' ? 'worker' : null);
    });
  }

  it('rechecks edit access after the provider read and before outcome disclosure', async () => {
    const previewId = await resume();
    duringLease(oid, async () => {
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'authorization.edit': [] } });
    }, 2);
    await assert.rejects(apply(previewId), /record_not_found/);
    await assert.rejects(outcome(previewId), /record_not_found/);
    assert.equal((await row()).corrections, undefined);
  });

  it('treats a matching CLI correction as a conflict, never as this preview’s effect', async () => {
    const previewId = await resume();
    await f.operations.figshareAdmin({ action: 'resume', username: 'admin', oid, apply: true });
    assert.deepEqual(await apply(previewId), stale);
    assert.deepEqual(await outcome(previewId), stale);
    const saved = await row();
    assert.equal(saved.work.sync.requested, 2);
    assert.equal(saved.corrections?.length, 1);
    assert.equal(saved.corrections[0].correctionRef, undefined);
  });

  for (const mode of ['cli', 'web'] as const) {
    it(`blocks ${mode} reset when a newer public version appears during the leased record reload`, async () => {
      const id = ids.publication;
      const before = await row(id);
      const previewId = await publication();
      duringLease(id, async () => {
        Object.assign(f.remote.articles.publication, { is_public: true, published_date: '2026-05-01', version: 4 });
      }, mode === 'cli' ? 1 : 2);
      if (mode === 'cli') {
        await assert.rejects(f.operations.figshareAdmin({ action: 'reset-publish', oid: id, username: 'admin', apply: true,
          confirmedReturn: before.publish!.submittedAt }), /published the article/);
      } else {
        assert.deepEqual(await f.operations.applyFigshareAdmin(principal, id, previewId), { state: 'rejected', code: 'newer_version_visible' });
      }
      const saved = await row(id);
      assert.deepEqual(saved.publish, before.publish);
      assert.equal(saved.corrections, undefined);
    });
  }

  for (const change of ['recordVersion', 'permission', 'disabled', 'configuration'] as const) {
    it(`preserves publication evidence when ${change} changes during the leased article GET`, async () => {
      const id = ids.publication;
      const previewId = await publication();
      const before = await row(id);
      let intercepted = false;
      const hook = axios.interceptors.request.use(async config => {
        if (config.url?.endsWith('/account/articles/51') && (await row(id)).leaseOwner?.startsWith('admin:')) {
          intercepted = true;
          if (change === 'recordVersion') await f.records.updateOne({ redboxOid: id }, { $inc: { recordVersion: 1 } });
          if (change === 'permission') await f.records.updateOne({ redboxOid: id }, { $set: { 'authorization.edit': [] } });
          if (change === 'disabled') f.users.admin.loginDisabled = true;
          if (change === 'configuration') f.config.connection.token = 'changed-synthetic-token';
        }
        return config;
      });
      try {
        const attempt = f.operations.applyFigshareAdmin(principal, id, previewId);
        if (change === 'permission') await assert.rejects(attempt, /record_not_found/);
        else if (change === 'disabled') await assert.rejects(attempt, /forbidden_role/);
        else assert.deepEqual(await attempt, stale);
      } finally { axios.interceptors.request.eject(hook); }
      assert.ok(intercepted);
      const saved = await row(id);
      assert.deepEqual(saved.publish, before.publish);
      assert.deepEqual(saved.work, before.work);
      assert.equal(saved.leaseOwner, null);
      assert.equal(saved.corrections, undefined);
    });
  }

  it('rechecks curation under the lease and audits only the reviewed submission on success', async () => {
    const id = ids.publication;
    const previewId = await publication();
    duringLease(id, async () => { Object.assign(f.remote.articles.publication, { status: 'curating' }); });
    assert.deepEqual(await f.operations.applyFigshareAdmin(principal, id, previewId), { state: 'rejected', code: 'curation_locked' });
    Object.assign(f.remote.articles.publication, { status: 'private' });
    const before = await row(id);
    const next = await publication();
    assert.deepEqual(await f.operations.applyFigshareAdmin(principal, id, next),
      { state: 'applied', correctionRef: next, effect: 'publication_cleared' });
    const saved = await row(id);
    assert.equal(saved.publish, undefined);
    assert.deepEqual(saved.work, before.work);
    assert.equal(saved.corrections?.[0].confirmedAttempt, before.publish!.submittedAt);
    assert.deepEqual(saved.corrections?.[0].attestations, ['permanentReturn']);
  });

  const settlementInput = async () => ({
    action: 'confirm-metadata-settlement', snapshot: (await f.operations.loadAdminView(principal, oid)).snapshot, reason,
    arguments: {}, acknowledgements: { workerStopped: true, providerConfirmed: true }
  } as const);

  it('refuses a settlement review without the exact private attempt and article even at the same revision', async () => {
    for (const settlement of [undefined, { attempt: 'old', articleId: '52' }, { attempt: 'synthetic-put', articleId: '55' }]) {
      const before = await row();
      const { previewId } = await store.insert({ userId: principal.user.id, brandId: principal.brandId, oid }, {
        input: await settlementInput(), syncRevision: before.revision, ...(settlement && { settlement })
      });
      assert.deepEqual(await apply(previewId), stale);
      const saved = await row();
      assert.deepEqual(saved.work, before.work);
      assert.deepEqual(saved.pendingMetadata, before.pendingMetadata);
      assert.equal(saved.corrections, undefined);
    }
    assert.deepEqual(f.requests, []);
  });

  it('preserves a replacement PUT arriving during leased settlement verification without a revision change', async () => {
    const { previewId } = await f.operations.adminPreviews(principal, oid).create(await settlementInput());
    const before = await row();
    duringLease(oid, async () => {
      await f.collection.updateOne({ oid }, { $set: { 'pendingMetadata.attempt': 'replacement' } });
    });
    assert.deepEqual(await apply(previewId), stale);
    const saved = await row();
    assert.deepEqual(saved.work, before.work);
    assert.equal(saved.pendingMetadata?.attempt, 'replacement');
    assert.equal(saved.corrections, undefined);
    assert.equal(saved.leaseOwner, null);
  });

  it('records the exact settled attempt and its attestations with one new comparison', async () => {
    const entry = await f.operations.adminPreviews(principal, oid).create(await settlementInput());
    const before = await row();
    assert.deepEqual(await apply(entry.previewId), success(entry.previewId));
    const saved = await row();
    assert.equal(saved.work.sync.requested, before.work.sync.requested + 1);
    assert.equal(saved.pendingMetadata, undefined);
    assert.equal(saved.corrections?.[0].confirmedAttempt, before.pendingMetadata!.attempt);
    assert.deepEqual(saved.corrections?.[0].attestations, ['workerStopped', 'providerConfirmed']);
    assert.ok(!JSON.stringify(await outcome(entry.previewId)).includes(before.pendingMetadata!.attempt));
  });

  it('resolves a reviewed receipt, retaining file evidence only in restricted history', async () => {
    const id = ids.upload;
    const inspected = await f.operations.inspectFigshareAdmin(principal, id);
    const { previewId } = await f.operations.adminPreviews(principal, id).create({
      action: 'resume-upload', snapshot: inspected.snapshot, reason,
      arguments: { receiptRef: inspected.receipts[0].receiptRef, fileId: '91' }, acknowledgements: { uploaderStopped: true }
    });
    const preview = await f.operations.adminPreviews(principal, id).lookup(previewId);
    assert.ok(preview?.state === 'ready' && preview.review.file);
    assert.equal(preview.review.file.fileId, '91');
    assert.ok(Object.isFrozen(preview.review.file));
    assert.deepEqual(await f.operations.applyFigshareAdmin(principal, id, previewId), success(previewId));
    const saved = await row(id);
    assert.equal(saved.receipts[0].resumeApproved, true);
    assert.equal(saved.corrections?.[0].fileId, '91');
    assert.equal(saved.corrections?.[0].receiptKey, f.receipt.key);
    assert.ok(!JSON.stringify(await f.operations.inspectFigshareAdmin(principal, id)).includes(f.receipt.key));
  });

  it('resumes the reviewed file in the worker and sends only the remaining multipart bytes', async () => {
    const id = ids.upload;
    const inspected = await f.operations.inspectFigshareAdmin(principal, id);
    const { previewId } = await f.operations.reviewFigshareAdmin(principal, id, {
      action: 'resume-upload', snapshot: inspected.snapshot, reason,
      arguments: { receiptRef: inspected.receipts[0].receiptRef, fileId: '91' }, acknowledgements: { uploaderStopped: true }
    });
    assert.deepEqual(await f.operations.applyFigshareAdmin(principal, id, previewId), success(previewId));
    const { config, record } = await f.operations.loadAdminView(principal, id);
    assert.ok(config);
    const bytes = Buffer.from('synthetic attachment');
    const upload = config.connection.baseUrl + '/upload/91';
    f.remote.file.upload_url = upload;
    f.remote.failures.set('/upload/91', { status: 200, body: { parts: [
      { partNo: 1, startOffset: 0, endOffset: 4, status: 'COMPLETE' },
      { partNo: 2, startOffset: 5, endOffset: 9, status: 'completed' },
      { partNo: 3, startOffset: 10, endOffset: bytes.length - 1, status: 'PENDING' }
    ] } });
    const provider = f.operations.adminClient(record, config);
    provider.listArticleFiles = async () => [f.remote.file];
    const sent: string[] = [];
    provider.uploadFilePart = async (url, part, stream) => {
      assert.ok(stream instanceof Readable);
      sent.push([url, part, await buffer(stream)].join(' '));
      return {};
    };
    provider.completeFileUpload = async (articleId, fileId) => {
      assert.deepEqual([articleId, fileId], ['54', '91']);
      return Object.assign(f.remote.file, { status: 'available' });
    };
    const disk = {
      putStream: async (_key: string, source: Readable) => assert.deepEqual(await buffer(source), bytes),
      getMetaData: async () => ({ contentLength: bytes.length }),
      getStream: async () => Readable.from(bytes), delete: async () => {}
    };
    const { createFigshareAssets } = require('../../src/integrations/figshare/assets');
    const { createFigshareManagedAssets } = require('../../src/integrations/figshare/managed-assets');
    const assets = createFigshareAssets({
      disks: { disk: () => disk, stagingDisk: () => disk },
      datastream: () => ({ getDatastream: async () => ({ readstream: Readable.from(bytes) }) }),
      log: f.services.environment.log,
    });
    const { mirrorManagedAssets }: ReturnType<typeof import('../../src/integrations/figshare/managed-assets').createFigshareManagedAssets> = createFigshareManagedAssets(assets);
    await mirrorManagedAssets(provider, config, record, '54', await row(id), change => f.store.change(id, change));
    assert.deepEqual(sent, [upload + ' 3 attachment']);
    const saved = await row(id);
    assert.equal(saved.receipts.length, 1);
    assert.equal(saved.receipts[0].fileId, '91');
    assert.equal(saved.receipts[0].state, 'available');
    assert.equal(saved.receipts[0].resumeApproved, false);
  });

  for (const field of ['state', 'fingerprint'] as const) {
    it('refuses an unversioned receipt ' + field + ' change under the lease during descriptor verification', async () => {
      const id = ids.upload;
      const inspected = await f.operations.inspectFigshareAdmin(principal, id);
      const { previewId } = await f.operations.reviewFigshareAdmin(principal, id, {
        action: 'resume-upload', snapshot: inspected.snapshot, reason,
        arguments: { receiptRef: inspected.receipts[0].receiptRef, fileId: '91' }, acknowledgements: { uploaderStopped: true }
      });
      const changed = field === 'state' ? 'deleting' : 'replacement';
      duringLease(id, async () => {
        await f.collection.updateOne({ oid: id }, { $set: { ['receipts.0.' + field]: changed } });
      }, 3);
      assert.deepEqual(await f.operations.applyFigshareAdmin(principal, id, previewId), stale);
      const saved = await row(id);
      assert.equal(saved.receipts[0][field], changed);
      assert.equal(saved.receipts[0].resumeApproved, undefined);
      assert.equal(saved.work.sync.requested, 1);
      assert.equal(saved.corrections, undefined);
      assert.equal(saved.leaseOwner, null);
    });
  }

  for (const fault of ['claim', 'lease', 'before CAS', 'release', 'finish'] as const) {
    it(`does not repeat work after a lost response at ${fault}`, async () => {
      const previewId = await resume();
      const sync = f.store;
      const { claimAdmin, change, release } = sync;
      const { claim, finish } = store;
      const fail = (): never => { throw new Error('injected failure'); };
      try {
        switch (fault) {
          case 'claim':
            store.claim = async (...args) => { await claim.call(store, ...args); return fail(); };
            break;
          case 'lease':
            sync.claimAdmin = async function (...args) { await claimAdmin.call(this, ...args); return fail(); };
            break;
          case 'before CAS':
            sync.change = async () => fail();
            break;
          case 'release':
            sync.release = async function (...args) { await release.call(this, ...args); fail(); };
            break;
          case 'finish':
            store.finish = async (...args) => { await finish.call(store, ...args); return fail(); };
            break;
        }
        if (fault === 'claim') await assert.rejects(apply(previewId), /injected failure/);
        else await apply(previewId);
      } finally {
        Object.assign(sync, { claimAdmin, change, release });
        Object.assign(store, { claim, finish });
      }
      const saved = await row();
      const retry = await apply(previewId);
      assert.deepEqual(await row(), saved);
      if (fault === 'release' || fault === 'finish') {
        assert.deepEqual(retry, success(previewId));
        assert.equal(saved.work.sync.requested, 2);
        assert.equal(saved.corrections?.length, 1);
      } else {
        assert.ok(retry.state === 'unresolved' || retry.state === 'pending');
        assert.equal(saved.work.sync.requested, 1);
        assert.equal(saved.corrections, undefined);
        const claim = await f.operations.adminPreviews(principal, oid).lookup(previewId);
        assert.equal(claim?.state, 'applying');
        assert.equal(claim.action, 'resume');
        assert.ok(claim.claimedAt instanceof Date);
        const stored = await db.collection<{ _id: string }>('figshareadminpreview').findOne({ _id: previewId });
        assert.ok(stored && !('review' in stored) && !('nonce' in stored));
      }
    });
  }

  it('recovers a lost sync CAS reply without rejecting or repeating the correction', async () => {
    const previewId = await resume();
    const change = f.store.change;
    try {
      f.store.change = async function (...args) {
        await change.call(this, ...args);
        throw new Error('lost sync response');
      };
      assert.deepEqual(await apply(previewId), success(previewId));
    } finally { f.store.change = change; }
    assert.deepEqual(await apply(previewId), success(previewId));
    assert.equal((await row()).work.sync.requested, 2);
    assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account']);
  });

  it('recovers a crash between the two stores from the atomic correction alone', async () => {
    const previewId = await resume();
    const finish = store.finish.bind(store);
    store.finish = async () => { throw new Error('lost process after sync CAS'); };
    assert.deepEqual(await apply(previewId), { state: 'unresolved' });
    const saved = await row();
    assert.equal(saved.work.sync.requested, 2);
    assert.equal(saved.corrections?.[0].correctionRef, previewId);
    assert.equal((await f.operations.adminPreviews(principal, oid).lookup(previewId))?.state, 'applying');
    store.finish = finish;
    const results = await Promise.all([outcome(previewId), apply(previewId), outcome(previewId)]);
    assert.deepEqual(results, Array(3).fill(success(previewId)));
    assert.deepEqual(await f.operations.adminPreviews(principal, oid).lookup(previewId), success(previewId));
    assert.deepEqual(await row(), saved);
    assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account']);
  });

  it('keeps an ambiguous claim unresolved after the last 50 corrections displace its evidence', async () => {
    const previewId = await resume();
    const finish = store.finish.bind(store);
    store.finish = async () => { throw new Error('crash'); };
    await apply(previewId);
    store.finish = finish;
    await f.store.change(oid, state => {
      state.corrections!.push(...Array.from({ length: 49 }, () =>
        ({ action: 'resume', actor: 'admin', at: new Date().toISOString() })));
    });
    assert.equal((await apply(await resume())).state, 'applied');
    const saved = await row();
    assert.equal(saved.corrections?.length, 50);
    assert.ok(!saved.corrections.some(entry => entry.correctionRef === previewId));
    for (const read of [outcome, apply]) assert.deepEqual(await read(previewId), { state: 'unresolved' });
    assert.equal((await f.operations.adminPreviews(principal, oid).lookup(previewId))?.state, 'applying');
    assert.deepEqual(await row(), saved);
  });

  it('keeps evidence when the sync row cannot be read and never reclaims an abandoned apply', async () => {
    const previewId = await resume();
    const previews = f.operations.adminPreviews(principal, oid);
    assert.ok(await previews.claim(previewId));
    const before = await previews.lookup(previewId);
    const get = f.store.get;
    try {
      f.store.get = async () => { throw new Error('unavailable'); };
      assert.deepEqual(await outcome(previewId), { state: 'unresolved' });
    } finally { f.store.get = get; }
    assert.deepEqual(await apply(previewId), { state: 'unresolved' });
    assert.deepEqual(await previews.lookup(previewId), before);
    assert.equal((await row()).corrections, undefined);
    assert.deepEqual(f.requests.map(r => r.path), ['/account']);
  });
});
