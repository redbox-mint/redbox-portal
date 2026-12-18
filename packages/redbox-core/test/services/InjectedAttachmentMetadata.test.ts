import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { Services as Storage } from '../../src/persistence/storage/PrismaAttachments';
import * as runtime from '../../src/persistence/storage/runtime';
import { Services } from '../../src/services/AttachmentMetadataService';

describe('AttachmentMetadataService production exports', function () {
  const sandbox = sinon.createSandbox();
  let sailsDescriptor: PropertyDescriptor | undefined;
  let testing: string | undefined;

  beforeEach(function () {
    sailsDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    testing = process.env.sails_redbox__mochaTesting;
    delete process.env.sails_redbox__mochaTesting;
  });

  afterEach(function () {
    sandbox.restore();
    if (testing === undefined) delete process.env.sails_redbox__mochaTesting;
    else process.env.sails_redbox__mochaTesting = testing;
    if (sailsDescriptor) Object.defineProperty(globalThis, 'sails', sailsDescriptor);
    else Reflect.deleteProperty(globalThis, 'sails');
  });

  it('keeps injected calls and deferred construction independent of Sails', async function () {
    const repository = sandbox.createStubInstance(Storage.PrismaAttachmentRepository);
    const failure = new Error('unavailable');
    repository.findByOid.rejects(failure);
    repository.hasCleanupClaim.resolves(true);
    let reads = 0;
    Object.defineProperty(globalThis, 'sails', {
      configurable: true,
      get() {
        reads++;
        throw new Error('unexpected Sails lookup');
      },
    });

    const service = new Services.AttachmentMetadataService(repository);
    const { findByOid } = service.exports();
    assert(typeof findByOid === 'function');
    assert.equal(await service.hasCleanupClaim('record', 'file'), true);
    sinon.assert.calledOnceWithExactly(repository.hasCleanupClaim, 'record', 'file');
    await assert.rejects(findByOid('record'), error => error === failure);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 0);
  });

  it('resolves storage on every host call even after exporting the shim', async function () {
    Object.defineProperty(globalThis, 'sails', { configurable: true, value: { log: nothingLogger, config: {} } });
    const lookup = sandbox.stub(runtime, 'getStorageRepositories');
    const service = new Services.AttachmentMetadataService();
    const { hasCleanupClaim } = service.exports();
    assert(typeof hasCleanupClaim === 'function');
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.notCalled(lookup);

    const first = sandbox.createStubInstance(Storage.PrismaAttachmentRepository);
    const second = sandbox.createStubInstance(Storage.PrismaAttachmentRepository);
    first.hasCleanupClaim.resolves(false);
    second.hasCleanupClaim.resolves(true);
    const counters = { incrementGlobal: sandbox.stub() };
    const records = { find: sandbox.stub(), count: sandbox.stub() };
    lookup.onFirstCall().returns({ attachments: first, counters, records });
    lookup.onSecondCall().returns({ attachments: second, counters, records });
    assert.equal(await service.hasCleanupClaim('record', 'file'), false);
    assert.equal(await hasCleanupClaim('record', 'file'), true);
    sinon.assert.calledOnceWithExactly(second.hasCleanupClaim, 'record', 'file');
  });
});
