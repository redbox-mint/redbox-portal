import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import * as sinon from 'sinon';
import { createCorePrismaClient } from '../../src/persistence/prisma/client';
import * as runtime from '../../src/persistence/runtime';
import * as preflight from '../../src/persistence/storage/preflight';
import { Services as Native } from '../../src/persistence/storage/PrismaAttachments';
import { Services as Legacy } from '../../src/persistence/storage/PrismaAttachmentRepository';
import { initializeOwnedStoragePersistence, getStorageRepositories } from '../../src/persistence/storage/runtime';
import type { AttachmentAccessEvent } from '../../src/persistence/storage/StorageRepositories';
import { createMockSails } from '../services/testHelper';

describe('Attachment audit bindings', () => {
  const event: AttachmentAccessEvent = { oid: ' doc ', action: 'list', brandId: ' brand ' };
  const client = createCorePrismaClient(new MongoClient('mongodb://fixture/unit'), 'unit');
  const log = { error: sinon.spy() };
  const failure = new Error('private fixture');

  afterEach(() => {
    sinon.restore();
    log.error.resetHistory();
  });

  it('resolves the Sails emitter at write time and keeps the brand out of the primary audit', async () => {
    const saved = ['sails', 'SecurityEventService'].map(key => ({
      key,
      descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
    }));
    try {
      Reflect.deleteProperty(globalThis, 'SecurityEventService');
      const repo = new Legacy.PrismaAttachmentRepository(client);
      const write = sinon.stub(client.orm.attachmentaccessaudit, 'create').resolves();
      Object.assign(globalThis, { sails: createMockSails() });
      await repo.recordAccess(event);
      const emit = sinon.stub().resolves();
      Object.assign(globalThis, { SecurityEventService: { emitFromAttachmentAudit: emit } });
      await repo.recordAccess(event);
      assert.equal(write.callCount, 2);
      assert.equal(emit.callCount, 1);
      assert(write.secondCall.calledBefore(emit.firstCall));
      assert(!Object.hasOwn(write.secondCall.args[0], 'brandId'));
      assert.equal(emit.firstCall.args[0].brandId, 'brand');
    } finally {
      for (const { key, descriptor } of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  for (const mode of ['throw', 'reject', 'retained']) {
    it(`keeps the primary write and redacts a standalone follow-up failure (${mode})`, async () => {
      const write = sinon.stub(client.orm.attachmentaccessaudit, 'create').resolves();
      let retained: Promise<void> | undefined;
      const repo = new Native.PrismaAttachmentRepository(client, {
        log,
        emitAccessEvent() {
          if (mode === 'throw') throw failure;
          return Promise.reject(failure);
        },
        retainFollowup:
          mode === 'retained'
            ? async work => {
                retained = work;
              }
            : undefined,
      });
      await repo.recordAccess(event);
      if (mode === 'retained') {
        assert(retained);
        await retained;
      }
      assert(write.calledOnce);
      assert.deepEqual(log.error.args, [['AttachmentMetadataService:: SIEM attachment audit emit failed']]);
    });
  }

  it('preserves the primary error and skips emission after a failed write', async () => {
    sinon.stub(client.orm.attachmentaccessaudit, 'create').rejects(failure);
    const emitAccessEvent = sinon.stub().resolves();
    const repo = new Native.PrismaAttachmentRepository(client, { log, emitAccessEvent });
    await assert.rejects(repo.recordAccess(event), error => error === failure);
    assert(!emitAccessEvent.called);
    assert.deepEqual(log.error.args, [['AttachmentMetadataService:: recordAccess() failed']]);
  });

  it('keeps the first admitted binding through reload and releases it on frozen owner restart', async () => {
    const owner = Object.freeze({
      config: {
        datastores: { mongodb: { url: 'mongodb://fixture/unit' }, redboxStorage: { url: 'mongodb://fixture/storage' } },
      },
      log: { warn() {} },
    });
    sinon.stub(MongoClient.prototype, 'connect').returnsThis();
    sinon.stub(preflight, 'inspectStoragePersistence').resolves([]);
    const first = sinon.stub().resolves();
    const later = sinon.stub().resolves();
    const path = require.resolve('../../src/persistence/storage/runtime');
    const saved = require.cache[path];
    try {
      await assert.rejects(initializeOwnedStoragePersistence(owner), { code: 'not-initialized' });
      runtime.initializeOwnedPersistence(owner);
      await Promise.all(
        [first, later].map(emitAccessEvent => initializeOwnedStoragePersistence(owner, { log, emitAccessEvent }))
      );
      const repo = getStorageRepositories(owner).attachments;
      delete require.cache[path];
      const reloaded: typeof import('../../src/persistence/storage/runtime') = require(path);
      await reloaded.initializeOwnedStoragePersistence(owner, { log, emitAccessEvent: later });
      assert.equal(reloaded.getStorageRepositories(owner).attachments, repo);
      const active = await runtime.prismaDatabase(owner, 'mongodb');
      sinon.stub(active.orm.attachmentaccessaudit, 'create').resolves();
      await repo.recordAccess(event);
      assert(first.calledOnce);
      await runtime.cleanupPersistence(owner);
      await assert.rejects(repo.recordAccess(event), { code: 'lifecycle' });
      await assert.rejects(initializeOwnedStoragePersistence(owner, { log, emitAccessEvent: later }), {
        code: 'not-initialized',
      });
      runtime.initializeOwnedPersistence(owner);
      await initializeOwnedStoragePersistence(owner);
      const fresh = await runtime.prismaDatabase(owner, 'mongodb');
      const write = sinon.stub(fresh.orm.attachmentaccessaudit, 'create').resolves();
      await getStorageRepositories(owner).attachments.recordAccess(event);
      assert(write.calledOnce);
      assert(first.calledOnce);
      assert(!later.called);
    } finally {
      if (saved) require.cache[path] = saved;
      await runtime.cleanupPersistence(owner);
    }
  });
});
