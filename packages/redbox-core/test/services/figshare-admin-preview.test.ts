import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import { FigshareAdminError, type FigshareAdminPrincipal } from '../../src/services/figshare-v2/admin-decision';
import { MongoFigshareAdminPreviewStore } from '../../src/services/figshare-v2/admin-preview-store';
import { adminOids, installFigshareAdminFixture } from './figshare-v2/administration';
import { budget, fc } from './figshare-v2/properties';

const mongoDescribe = process.env.FIGSHARE_TEST_MONGO_URI ? describe : describe.skip;
mongoDescribe('Figshare administration previews', function () {
  this.timeout(20000);
  let client: MongoClient;
  let db: Db;
  let fixture: Awaited<ReturnType<typeof installFigshareAdminFixture>>;
  let principal: FigshareAdminPrincipal;
  const oid = adminOids.noRow;
  const previews = () => fixture.operations.adminPreviews(principal, oid);
  const collection = () => db.collection<{ _id: string }>('figshareadminpreview');
  const scope = () => ({ userId: principal.user.id, brandId: principal.brandId, oid });
  const stale = (error: unknown) => error instanceof FigshareAdminError && error.code === 'stale_snapshot';
  const input = async () => ({
    action: 'link' as const, snapshot: (await fixture.operations.loadAdminView(principal, oid)).snapshot,
    arguments: { articleId: '55', ownerId: '101' }, acknowledgements: {}, reason: '  Case 1001  '
  });

  before(async () => {
    client = await MongoClient.connect(process.env.FIGSHARE_TEST_MONGO_URI!);
    db = client.db('figshare_preview_' + randomUUID());
  });
  beforeEach(async () => {
    fixture = await installFigshareAdminFixture(db);
    principal = { user: fixture.users.admin, brandId: fixture.home.id };
    await new MongoFigshareAdminPreviewStore(db).ensureIndexes();
    Object.assign(fixture.services.RecordsService.getFigshareIntentStorage(), {
      getFigshareAdminPreviewStore: () => new MongoFigshareAdminPreviewStore(db)
    });
  });
  afterEach(async () => {
    await fixture.close();
    await db.dropDatabase();
    assert.ok(fixture.requests.every(r => r.method === 'GET' && ['/account', '/account/articles/55'].includes(r.path)));
  });
  after(async () => { await client.close(); });

  it('stores a private normalized review with independent opaque IDs and no business writes', async () => {
    const command = await input();
    const first = await previews().create(command);
    const second = await previews().create(command);
    assert.match(first.previewId, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(first.previewId, second.previewId);
    assert.deepEqual(Object.keys(first).sort(), ['expiresAt', 'previewId']);
    command.reason = 'different reason';
    command.arguments.articleId = '56';
    const ready = await previews().lookup(first.previewId);
    assert.equal(ready?.state, 'ready');
    assert.equal(ready.review.syncRevision, null);
    assert.equal(ready.review.input.reason, 'Case 1001');
    assert.deepEqual(ready.review.input.arguments, { articleId: '55', ownerId: '101' });
    const claimed = await previews().claim(first.previewId);
    assert.deepEqual(claimed, ready.review);
    assert.ok(Object.isFrozen(claimed.input) && Object.isFrozen(claimed.input.arguments));
    assert.ok(Object.isFrozen(claimed.input.acknowledgements));
    assert.deepEqual(claimed.binding, {
      namespace: fixture.config.connection.baseUrl, accountId: '1', ownerId: '101', articleId: '55'
    });
    assert.ok(Object.isFrozen(claimed.binding));
    assert.deepEqual(fixture.requests.map(r => r.path), ['/account', '/account/articles/55', '/account', '/account/articles/55']);
    assert.equal(await fixture.store.get(oid), null);
    assert.equal((await fixture.records.findOne({ redboxOid: oid }))!.recordVersion, 17);
  });

  for (const minutes of [5, -11]) {
    it(`uses a ten-minute Mongo deadline with an application clock offset of ${minutes} minutes`, async () => {
      const command = { ...await input(), reason: '$$NOW' };
      const databaseTime = async () => (await db.command({ hello: 1 })).localTime.getTime();
      const before = await databaseTime();
      const now = Date.now;
      let created;
      try {
        Date.now = () => now() + minutes * 60000;
        created = await previews().create(command);
      } finally {
        Date.now = now;
      }
      const after = await databaseTime();
      const deadline = created.expiresAt.getTime();
      assert.ok(deadline >= before + 600000 && deadline <= after + 600000);
      const ready = await previews().lookup(created.previewId);
      assert.equal(ready?.state, 'ready');
      assert.equal(ready.expiresAt.getTime(), deadline);
      assert.equal(ready.review.input.reason, '$$NOW');
      assert.ok(await previews().claim(created.previewId));
    });
  }

  it('refuses changed arguments, reasons and attestations at the atomic claim', async () => {
    const { previewId } = await previews().create(await input());
    const ready = await previews().lookup(previewId);
    assert.ok(ready?.state === 'ready' && ready.review.input.action === 'link');
    const store = new MongoFigshareAdminPreviewStore(db);
    const original = ready.review.input;
    await fc.assert(fc.asyncProperty(fc.integer({ min: 100, max: 100000 }), async id => {
      const changed = { ...original, arguments: { ...original.arguments, articleId: String(id) } };
      assert.equal(await store.claim(scope(), previewId, { ...ready.review, input: changed }), false);
    }), budget(true));
    assert.equal(await store.claim(scope(), previewId, { ...ready.review, input: { ...original, reason: 'Case 1002' } }), false);
    assert.equal(await store.claim(scope(), previewId, { ...ready.review, input: {
      ...original, action: 'relink', acknowledgements: { changeBinding: true }
    } }), false);
    // Even a change before the scoped lookup invalidates the opaque ID.
    await collection().updateOne({ _id: previewId }, { $set: { 'review.input.arguments.articleId': '77' } });
    assert.equal(await previews().claim(previewId), null);
  });

  it('invalidates a review if its verified binding evidence is edited', async () => {
    const { previewId } = await previews().create(await input());
    await collection().updateOne({ _id: previewId }, { $set: { 'review.binding.ownerId': '202' } });
    assert.equal(await previews().claim(previewId), null);
  });

  it('refuses cross-user reuse, a different OID and a different brand without spending the review', async () => {
    const { previewId } = await previews().create(await input());
    for (const other of [
      fixture.operations.adminPreviews({ ...principal, user: { ...principal.user, id: 'different-user' } }, oid),
      fixture.operations.adminPreviews(principal, adminOids.draft),
      fixture.operations.adminPreviews({ ...principal, brandId: fixture.other.id }, oid)
    ]) {
      assert.equal(await other.claim(previewId), null);
      assert.equal(await other.finish(previewId, { state: 'rejected', code: 'lease_active' }), false);
    }
    assert.ok(await previews().claim(previewId));
  });

  it('rejects invalid snapshots on creation and on claim, including drift from an absent row', async () => {
    const command = await input();
    const forged = { ...command, snapshot: 'a'.repeat(86) };
    await assert.rejects(previews().create(forged), stale);
    assert.equal(await collection().countDocuments(), 0);
    const store = new MongoFigshareAdminPreviewStore(db);
    const invalid = await store.insert(scope(), { input: forged, syncRevision: null });
    await assert.rejects(previews().claim(invalid.previewId), stale);
    assert.deepEqual(await previews().lookup(invalid.previewId), { state: 'cancelled' });
    const { previewId } = await previews().create(command);
    await fixture.store.initialise(oid, principal.brandId);
    await assert.rejects(previews().claim(previewId), stale);
    assert.equal(await previews().claim(previewId), null);
  });

  it('cancels the denied review even if edit access returns without a record change', async () => {
    const { previewId } = await previews().create(await input());
    const other = { ...principal, user: { ...principal.user, id: 'second-admin' } };
    const otherPreviews = fixture.operations.adminPreviews(other, oid);
    const otherReview = await otherPreviews.create({ ...await input(), snapshot: (await fixture.operations.loadAdminView(other, oid)).snapshot });
    const records = fixture.services.RecordsService;
    const access = records.hasEditAccess;
    records.hasEditAccess = () => false;
    try {
      await assert.rejects(previews().claim(previewId), /record_not_found/);
      await assert.rejects(previews().lookup(previewId), /record_not_found/);
    } finally {
      records.hasEditAccess = access;
    }
    assert.deepEqual(await previews().lookup(previewId), { state: 'cancelled' });
    assert.equal(await previews().claim(previewId), null);
    assert.ok(await otherPreviews.claim(otherReview.previewId));
  });

  it('cancels a review on loss of the Admin role and preserves it on a transient read failure', async () => {
    const { previewId } = await previews().create(await input());
    const records = fixture.services.RecordsService;
    const getMeta = records.getMeta;
    records.getMeta = async () => { throw new Error('temporary outage'); };
    try {
      await assert.rejects(previews().claim(previewId), /temporary outage/);
    } finally {
      records.getMeta = getMeta;
    }
    assert.equal((await previews().lookup(previewId))?.state, 'ready');
    const revoked = { ...principal, user: { ...principal.user, roles: [] } };
    await assert.rejects(fixture.operations.adminPreviews(revoked, oid).claim(previewId), /forbidden_role/);
    assert.deepEqual(await previews().lookup(previewId), { state: 'cancelled' });
    assert.equal(await previews().claim(previewId), null);
  });

  it('compares the full snapshot even when the sync revision is unchanged', async () => {
    const target = adminOids.metadata;
    const store = fixture.operations.adminPreviews(principal, target);
    const view = await fixture.operations.loadAdminView(principal, target);
    const { previewId } = await store.create({
      action: 'resume', snapshot: view.snapshot, arguments: {}, acknowledgements: {}, reason: 'Support review'
    });
    const ready = await store.lookup(previewId);
    assert.equal(ready?.state, 'ready');
    assert.equal(ready.review.syncRevision, view.state!.revision);
    await fixture.records.updateOne({ redboxOid: target }, { $inc: { recordVersion: 1 } });
    await assert.rejects(store.claim(previewId), stale);
    assert.deepEqual(await fixture.store.get(target), view.state);
  });

  it('refuses expired reviews independently of the TTL monitor', async () => {
    const { previewId } = await previews().create(await input());
    const ready = await previews().lookup(previewId);
    assert.equal(ready?.state, 'ready');
    // Disable TTL only in this disposable database to exercise the conditional transition deterministically.
    await collection().dropIndex('expiresAt_1');
    await collection().updateOne({ _id: previewId }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    const store = new MongoFigshareAdminPreviewStore(db);
    assert.equal(await store.claim(scope(), previewId, ready.review), false);
    assert.equal(await previews().claim(previewId), null);
    assert.deepEqual(await previews().lookup(previewId), { state: 'expired' });
    const expired = await collection().findOne({ _id: previewId });
    assert.ok(expired && !('review' in expired) && !('nonce' in expired));
  });

  it('admits exactly one concurrent claimant and never reclaims an ambiguous apply', async () => {
    const { previewId } = await previews().create(await input());
    const attempts = await Promise.all(Array.from({ length: 16 }, () => previews().claim(previewId)));
    assert.equal(attempts.filter(Boolean).length, 1);
    await collection().updateOne({ _id: previewId }, { $set: { expiresAt: new Date(0), claimedAt: new Date(Date.now() - 3600000) } });
    const applying = await previews().lookup(previewId);
    assert.equal(applying?.state, 'applying');
    assert.equal(applying.action, 'link');
    const stored = await collection().findOne({ _id: previewId });
    assert.ok(stored && !('review' in stored) && !('nonce' in stored));
    assert.equal(await previews().claim(previewId), null);
    assert.equal(await previews().cancel(previewId), false);
    const result = { state: 'applied', correctionRef: 'correction-1', effect: 'article_bound' } as const;
    assert.ok(await previews().finish(previewId, result));
    assert.equal(await previews().finish(previewId, { state: 'rejected', code: 'lease_active' }), false);
    assert.deepEqual(await previews().lookup(previewId), result);
    assert.equal(await previews().claim(previewId), null);
  });

  it('expires abandoned claims after 24 hours even before Mongo TTL cleanup without allowing replay', async () => {
    const { previewId } = await previews().create(await input());
    assert.ok(await previews().claim(previewId));
    const index = (await collection().indexes()).find(i => i.key.claimedAt);
    assert.equal(index?.expireAfterSeconds, 86400);
    assert.deepEqual(index?.partialFilterExpression, { state: 'applying' });
    await collection().dropIndex('claimedAt_1');
    await collection().updateOne({ _id: previewId }, { $set: { claimedAt: new Date(1) } });
    assert.equal(await previews().lookup(previewId), null);
    assert.equal(await previews().claim(previewId), null);
    assert.equal(await previews().finish(previewId, { state: 'rejected', code: 'stale_snapshot' }), false);
  });

  it('rejects invalid reason or action fields before storing a command', async () => {
    const command = await input();
    for (const reason of ['', '   ', 'x\n', 'x'.repeat(401)]) {
      await assert.rejects(previews().create({ ...command, reason }), /invalid_input/);
    }
    const injected = { ...command, apply: true };
    await assert.rejects(previews().create(injected), /invalid_input/);
    assert.equal(await collection().countDocuments(), 0);
  });
});
