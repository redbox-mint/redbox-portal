import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BrandingModel } from '../../src/model';
import { Services as Bootstrap } from '../../src/services/GenerationBootstrapService';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Collection, Db, ObjectId } from 'mongodb';
import {
  initializePersistence,
  cleanupPersistence,
  mongoDatabase,
  ensureKnowledgePersistenceIndexes,
  initializeKnowledgePersistence,
  getKnowledgeRepository,
} from '../../src/persistence/runtime';

import * as sinon from 'sinon';
import { generation } from '../../src/config/generation.config';
import { canonicalHash } from '../../src/model/generation';
import { Services, GenerationKnowledgeDocumentInput } from '../../src/services/GenerationKnowledgeService';

const brandId = 'brand-a';
const inputs: GenerationKnowledgeDocumentInput[] = [
  {
    documentKey: 'policy-a',
    title: 'Policy A',
    authority: 'institutionPolicy',
    classification: 'public',
    content: 'Alpha policy',
    tags: ['policy'],
  },
  {
    documentKey: 'policy-b',
    title: 'Policy B',
    authority: 'approvedGuidance',
    classification: 'public',
    content: 'Beta guidance',
    tags: ['policy'],
  },
];

describe('Generation knowledge input validation', () => {
  for (const invalid of ['authority', 'content', 'effective-dates']) {
    it(`validates every document before writing when a later document has invalid ${invalid}`, async () => {
      const previous = Object.getOwnPropertyDescriptor(globalThis, 'sails');
      Object.assign(globalThis, { sails: { config: { generation: structuredClone(generation) } } });
      const lookup = sinon.stub(require('../../src/persistence/knowledge/runtime'), 'getKnowledgeRepository');
      try {
        const service = new Services.GenerationKnowledgeService();
        const docs = structuredClone(inputs);
        if (invalid === 'authority') docs[1].authority = 'unknown';
        if (invalid === 'content') docs[1].content = '';
        if (invalid === 'effective-dates')
          Object.assign(docs[1], { effectiveFrom: '2030-01-01', effectiveTo: '2020-01-01' });
        await assert.rejects(service.publish(brandId, new ObjectId().toHexString(), docs, 'author'), {
          code: 'GENERATION_PROFILE_INVALID',
        });
        sinon.assert.notCalled(lookup);
      } finally {
        lookup.restore();
        if (previous) Object.defineProperty(globalThis, 'sails', previous);
        else Reflect.deleteProperty(globalThis, 'sails');
      }
    });
  }
});

const mongoUrl = process.env.KNOWLEDGE_TEST_MONGO_URL || process.env.MONGO_TEST_URL;
(mongoUrl ? describe : describe.skip)('Generation knowledge publication lifecycle', function () {
  this.timeout(30000);
  let service: Services.GenerationKnowledgeService;
  let collectionId: string;
  let db: Db;
  let app: Sails.Application;
  let original: PropertyDescriptor | undefined;
  beforeEach(async () => {
    const url = new URL(mongoUrl!);
    url.pathname = '/knowledge_' + randomUUID().replaceAll('-', '');
    app = {
      config: { generation: structuredClone(generation), datastores: { mongodb: { url: url.href } } },
    } as unknown as Sails.Application;
    original = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    Object.assign(globalThis, { sails: app });
    await initializePersistence(app);
    db = await mongoDatabase(app, 'mongodb');
    await ensureKnowledgePersistenceIndexes(app);
    await initializeKnowledgePersistence(app);
    service = new Services.GenerationKnowledgeService();
    collectionId = (await service.createCollection(brandId, { key: ' My_Key ', name: ' My Name ' }, 'author')).id;
  });
  afterEach(async () => {
    sinon.restore();
    if (original) Object.defineProperty(globalThis, 'sails', original);
    else Reflect.deleteProperty(globalThis, 'sails');
    try {
      await db.dropDatabase();
    } finally {
      await cleanupPersistence(app);
    }
  });
  // The managed client may load a distinct Mongo driver instance.
  const driver = () => Object.getPrototypeOf(db.collection('knowledgecollection')) as Collection;
  const draft = (strategy = 'tagged') =>
    service.createVersion(brandId, collectionId, { scope: 'demo' }, 'author', strategy);
  const publish = (id: string, docs = inputs) => service.publish(brandId, id, docs, 'author');
  const evidence = (id: string) => service.retrieve(brandId, [id], ['policy'], { maxBytes: 1024, maxChunks: 10 });
  const pointer = async () =>
    (await db.collection('knowledgecollection').findOne({ _id: new ObjectId(collectionId) }))?.publishedVersionId;
  const counts = (collectionVersionId: string) =>
    Promise.all(
      ['knowledgedocument', 'knowledgechunk'].map(name =>
        db.collection(name).countDocuments({ brandId, collectionVersionId })
      )
    );

  it('reuses matching drafts and preserves exact scoped identities', async () => {
    const repo = getKnowledgeRepository();
    const [saved] = await repo.collections(brandId, ['my-key']);
    assert.equal(saved.nameLower, 'my name');
    assert.deepEqual(await repo.collections(brandId, ['My_Key']), []);
    assert.deepEqual(await repo.collections('other', ['my-key']), []);
    const version = await draft();
    assert.equal((await draft()).id, version.id);
    await assert.rejects(publish(version.id.toUpperCase()));
    await assert.rejects(service.publish('other', version.id, inputs, 'author'));
    await assert.rejects(service.createVersion(brandId, collectionId.toUpperCase(), {}, 'author'));
    assert.deepEqual(await counts(version.id), [0, 0]);
  });
  for (const [fault, call] of [
    ['document', 2],
    ['chunk', 3],
  ] as const) {
    it('cleans only owned rows and allows retry after partial ' + fault + ' failure', async () => {
      const version = await draft();
      for (const name of ['knowledgedocument', 'knowledgechunk'])
        await db.collection(name).insertOne({ brandId: 'other', collectionVersionId: version.id });
      const insert = sinon.stub(driver(), 'insertOne').callThrough();
      insert.onCall(call).rejects(new Error('injected'));
      await assert.rejects(publish(version.id), /injected/);
      insert.restore();
      assert.deepEqual(await counts(version.id), [0, 0]);
      assert.equal((await draft()).id, version.id);
      await publish(version.id);
      assert.deepEqual(await counts(version.id), [2, 2]);
      for (const name of ['knowledgedocument', 'knowledgechunk'])
        assert.equal(await db.collection(name).countDocuments({ brandId: 'other' }), 1);
    });
  }
  it('cleans after failed publication CAS and retries', async () => {
    const version = await draft();
    const update = sinon.stub(driver(), 'findOneAndUpdate').resolves(null);
    await assert.rejects(publish(version.id));
    update.restore();
    assert.deepEqual(await counts(version.id), [0, 0]);
    await publish(version.id);
    assert.deepEqual(await counts(version.id), [2, 2]);
  });
  it('prevents losing workers from mixing or deleting evidence for disjoint document keys', async () => {
    const peer = new Services.GenerationKnowledgeService();
    for (let round = 0; round < 5; round++) {
      const version = await service.createVersion(brandId, collectionId, { round }, 'author');
      const results = await Promise.allSettled([
        publish(version.id, [inputs[0]]),
        peer.publish(brandId, version.id, [inputs[1]], 'peer'),
      ]);
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      const winner = inputs[results.findIndex(r => r.status === 'fulfilled')];
      const [saved] = await getKnowledgeRepository().published(brandId, [version.id]);
      assert.equal(saved.contentHash, canonicalHash({ manifest: { round }, documents: [winner] }));
      assert.deepEqual(await counts(version.id), [1, 1]);
      assert.deepEqual(
        (await evidence(version.id)).map(item => item.content),
        [winner.content]
      );
    }
  });
  for (const name of ['knowledgedocument', 'knowledgechunk']) {
    it('preserves unowned interrupted ' + name + ' rows without publishing them', async () => {
      const version = await draft();
      const row = { _id: new ObjectId(), brandId, collectionVersionId: version.id };
      await db.collection(name).insertOne(row);
      await assert.rejects(publish(version.id));
      assert.equal(await db.collection(name).countDocuments(row), 1);
      await assert.rejects(evidence(version.id));
    });
  }
  it('never reuses a published hash across brands or collections', async () => {
    const version = await draft();
    for (const [scope, key] of [
      ['other', 'my-key'],
      [brandId, 'another'],
    ]) {
      const c = await service.createCollection(scope, { key, name: key }, 'author');
      const other = await service.createVersion(scope, c.id, version.manifest, 'author');
      await service.publish(scope, other.id, inputs, 'author');
    }
    assert.equal((await publish(version.id)).id, version.id);
    assert.equal(await pointer(), version.id);
  });
  it('repairs a failed pointer on replay and refuses content reuse under a different strategy', async () => {
    const version = await draft();
    const update = sinon.stub(driver(), 'updateOne').callThrough();
    update.onSecondCall().rejects(new Error('pointer'));
    await assert.rejects(publish(version.id), /pointer/);
    update.restore();
    assert.deepEqual(await counts(version.id), [2, 2]);
    assert.equal((await publish((await draft()).id)).id, version.id);
    assert.equal(await pointer(), version.id);
    const other = await draft('other');
    await assert.rejects(publish(other.id));
    assert.deepEqual(await counts(other.id), [0, 0]);
    await assert.rejects(publish(version.id, [inputs[0]]));
  });
  it('never moves the publication pointer backwards on racing versions or late replay', async () => {
    const a = await draft();
    const b = await service.createVersion(brandId, collectionId, { scope: 'other' }, 'peer');
    await Promise.all([publish(a.id), publish(b.id)]);
    await publish(a.id);
    assert.equal(await pointer(), b.id);
  });

  it('retains the claim when cleanup fails and rejects a subsequent writer', async () => {
    const version = await draft();
    sinon.stub(driver(), 'findOneAndUpdate').rejects(new Error('write'));
    sinon.stub(driver(), 'deleteMany').rejects(new Error('cleanup'));
    await assert.rejects(publish(version.id), /cleanup/);
    sinon.restore();
    const row = await db.collection('knowledgecollectionversion').findOne({ _id: new ObjectId(version.id) });
    assert.match(row?.publicationClaim, /^cleanup:/);
    await assert.rejects(publish(version.id, [inputs[0]]));
    assert.deepEqual(await counts(version.id), [2, 2]);
    await assert.rejects(evidence(version.id));
  });

  it('keeps published children when the commit succeeds but the acknowledgement is lost', async () => {
    const version = await draft();
    const table = db.collection('knowledgecollectionversion');
    const commit = table.findOneAndUpdate.bind(table);
    sinon.stub(driver(), 'findOneAndUpdate').callsFake(async (filter, update) => {
      await commit(filter, update);
      throw new Error('lost acknowledgement');
    });
    await assert.rejects(publish(version.id), /lost acknowledgement/);
    sinon.restore();
    assert.deepEqual(await counts(version.id), [2, 2]);
    assert.equal((await publish(version.id)).id, version.id);
    assert.equal(await pointer(), version.id);
  });

  it('rejects cross-version document links even when both versions are pinned', async () => {
    const a = await draft();
    await publish(a.id, [inputs[0]]);
    const b = await draft();
    await publish(b.id, [inputs[1]]);
    const [doc] = await getKnowledgeRepository().documents(brandId, [a.id]);
    await db
      .collection('knowledgechunk')
      .updateOne({ brandId, collectionVersionId: b.id }, { $set: { documentId: doc.id } });
    const items = await service.retrieve(brandId, [a.id, b.id], ['policy'], { maxBytes: 1024, maxChunks: 10 });
    assert.deepEqual(
      items.map(i => i.content),
      [inputs[0].content]
    );
  });
  it('restores A → B → A → B from bootstrap files without allocating duplicate drafts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-bootstrap-'));
    try {
      const warn = sinon.spy();
      const logger = { warn, verbose: sinon.spy(), debug: sinon.spy(), info: sinon.spy() };
      Object.assign(app, { services: { generationknowledgeservice: service }, log: logger });
      Object.assign(app.config, {
        bootstrap: { bootstrapDataPath: directory },
        log: { createNamespaceLogger: () => logger, customLogger: logger },
      });
      Object.assign(app.config.generation, { enabled: true, bootstrap: { enabled: true, directory: '.' } });
      const bootstrap = new Bootstrap.GenerationBootstrapService();
      const file = {
        kind: 'knowledge',
        key: 'My_Key',
        name: 'My Name',
        documents: [{ file: 'guide.md', documentKey: 'guide', title: 'Policy', tags: ['policy'] }],
      };
      await writeFile(join(directory, 'knowledge.json'), JSON.stringify(file));
      const select = async (content: string) => {
        await writeFile(join(directory, 'guide.md'), content);
        await bootstrap.bootstrap({ id: brandId } as BrandingModel);
        sinon.assert.notCalled(warn);
        const selected = await pointer();
        assert.equal((await evidence(selected))[0].content, content);
        return selected;
      };
      const a = await select('First');
      const b = await select('Second');
      assert.notEqual(a, b);
      assert.equal(await select('First'), a);
      const snapshot = await getKnowledgeRepository().collections(brandId);
      assert.equal(await select('First'), a);
      assert.deepEqual(await getKnowledgeRepository().collections(brandId), snapshot);
      assert.equal(await select('Second'), b);
      assert.equal(await select('Second'), b);
      assert.equal((await evidence(a))[0].content, 'First');
      assert.equal(await db.collection('knowledgecollectionversion').countDocuments(), 2);
      assert.deepEqual(await counts(a), [1, 1]);
      assert.deepEqual(await counts(b), [1, 1]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('fences stale selections across ABA and higher-numbered replays after a rollback', async () => {
    const a = await draft();
    await publish(a.id, [inputs[0]]);
    const b = await draft();
    await publish(b.id, [inputs[1]]);
    const observe = async () => (await getKnowledgeRepository().collections(brandId))[0];
    const before = await observe();
    await service.publish(brandId, a.id, [inputs[0]], 'bootstrap', before);
    await publish(b.id, [inputs[1]]);
    assert.equal(await pointer(), a.id);
    await service.publish(brandId, b.id, [inputs[1]], 'bootstrap', await observe());
    await assert.rejects(service.publish(brandId, a.id, [inputs[0]], 'late', before));
    assert.equal(await pointer(), b.id);
  });

  it('allows one conditional selection when two workers observe the same pointer', async () => {
    const versions = [];
    for (const input of inputs) {
      const v = await draft();
      await publish(v.id, [input]);
      versions.push(v);
    }
    const current = await draft();
    await publish(current.id);
    const [observed] = await getKnowledgeRepository().collections(brandId);
    const results = await Promise.allSettled(
      versions.map((v, i) => service.publish(brandId, v.id, [inputs[i]], 'bootstrap', observed))
    );
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(await pointer(), versions[results.findIndex(r => r.status === 'fulfilled')].id);
  });
});
