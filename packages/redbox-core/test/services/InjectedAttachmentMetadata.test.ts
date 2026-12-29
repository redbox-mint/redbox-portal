import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { Services as Storage } from '../../src/persistence/storage/PrismaAttachments';
import { Services } from '../../src/services/AttachmentMetadataService';

describe('AttachmentMetadataService production exports', function () {
  const sandbox = sinon.createSandbox();
  let sailsDescriptor: PropertyDescriptor | undefined;

  beforeEach(function () {
    sailsDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sails');
  });

  afterEach(function () {
    sandbox.restore();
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

  it('keeps each exported method bound to its injected repository', async function () {
    const first = sandbox.createStubInstance(Storage.PrismaAttachmentRepository);
    const second = sandbox.createStubInstance(Storage.PrismaAttachmentRepository);
    first.hasCleanupClaim.resolves(false);
    second.hasCleanupClaim.resolves(true);
    const service = new Services.AttachmentMetadataService(first);
    const { hasCleanupClaim } = new Services.AttachmentMetadataService(second).exports();
    assert(typeof hasCleanupClaim === 'function');
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.notCalled(first.hasCleanupClaim);
    sinon.assert.notCalled(second.hasCleanupClaim);
    assert.equal(await service.hasCleanupClaim('record', 'file'), false);
    assert.equal(await hasCleanupClaim('record', 'file'), true);
    sinon.assert.calledOnceWithExactly(first.hasCleanupClaim, 'record', 'file');
    sinon.assert.calledOnceWithExactly(second.hasCleanupClaim, 'record', 'file');
  });
});
