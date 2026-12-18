import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  initializePersistence,
  cleanupPersistence,
  mongoDatabase,
  initializeEmailPersistence,
  getEmailRepository,
  inspectEmailPersistence,
  ensureEmailPersistenceIndexes,
} from '../../src/persistence/runtime';

(process.env.MONGO_TEST_URL ? describe : describe.skip)('managed email persistence on Mongo', function () {
  this.timeout(30000);
  it('adopts next indexes and legacy IDs, fences concurrent writes and rejects drained repositories', async () => {
    const url = new URL(process.env.MONGO_TEST_URL!);
    url.pathname = '/email_test_' + randomUUID().replaceAll('-', '');
    const app = { config: { datastores: { mongodb: { url: url.href } } } } as unknown as Sails.Application;
    await initializePersistence(app);
    const db = await mongoDatabase(app, 'mongodb');
    let drained = false;
    try {
      const scope = { brandId: 'a:b', templateId: 'c' };
      const other = { brandId: 'a', templateId: 'b:c' };
      const raw = db.collection('emailtemplate');
      const legacy = {
        ...scope,
        uid: JSON.stringify(['a:b', 'c']),
        revision: 12,
        format: 'text',
        subject: 'Legacy',
        body: 'Original',
        createdAt: '2020-01-02T03:04:05.000Z',
        updatedAt: '2020-01-02T03:04:05.000Z',
      };
      const { insertedId } = await raw.insertOne({ ...legacy });
      await raw.createIndex({ brandId: 1, templateId: 1 }, { unique: true });
      assert.equal((await inspectEmailPersistence(app)).filter(row => row.index === 'missing').length, 4);
      await ensureEmailPersistenceIndexes(app);
      await ensureEmailPersistenceIndexes(app);
      assert.deepEqual(await raw.findOne(scope), { ...legacy, _id: insertedId });
      await initializeEmailPersistence(app);
      const repo = getEmailRepository(app);
      const id = insertedId.toHexString();
      assert.deepEqual(await repo.live(scope), { ...legacy, id });
      assert.equal(await repo.live(other), null);
      const token = { ...scope, id, revision: 12 };
      const race = await Promise.all(
        ['one', 'two'].map(body => repo.replaceLive(token, { ...legacy, format: 'text', revision: 13, body }))
      );
      assert.equal(race.filter(Boolean).length, 1);
      assert.equal(await repo.removeLive(token), false);
      const counters = db.collection<{ _id: string; revision: number }>('emailtemplatedraftrevision');
      await counters.insertOne({ _id: legacy.uid, revision: 41 });
      const first = await repo.nextDraftRevision(scope);
      assert.equal(first, 42);
      const draft = {
        ...scope,
        uid: legacy.uid,
        draftRevision: first,
        subject: 's',
        body: 'b',
        format: 'text' as const,
        updatedAt: legacy.updatedAt,
        createdAt: legacy.createdAt,
        updatedBy: 'editor',
        updatedByName: 'Editor',
        baseVersion: null,
        restoredFromVersion: null,
      };
      assert.ok(await repo.insertDraft(draft));
      assert.equal(await repo.insertDraft(draft), false);
      assert.ok(await repo.discardDraft({ ...scope, draftRevision: first }));
      const next = await repo.nextDraftRevision(scope);
      assert.ok(next > first);
      assert.equal(await repo.nextDraftRevision(other), 1);
      assert.ok(await repo.insertDraft({ ...draft, draftRevision: next }));
      assert.equal(await repo.discardDraft({ ...scope, draftRevision: first }), false);
      assert.equal((await repo.draft(scope))?.draftRevision, next);
      await db.dropDatabase();
      drained = true;
      await cleanupPersistence(app);
      await assert.rejects(repo.live(scope), /active email repository/);
    } finally {
      try {
        if (!drained) await db.dropDatabase();
      } finally {
        await cleanupPersistence(app);
      }
    }
  });
});
