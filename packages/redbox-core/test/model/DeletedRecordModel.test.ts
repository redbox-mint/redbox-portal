import { expect } from 'chai';
import { isDeletedRecordLifecycleOperation } from '../../src/model/storage/DeletedRecordModel';

describe('Deleted record lifecycle', function () {
  it('accepts only bounded request-linked monotonic lifecycle operations', function () {
    const operation = {
      operationId: '00000000-0000-4000-8000-000000000000',
      kind: 'restore',
      requestId: '123e4567-e89b-42d3-a456-426614174000',
      sourceRevision: 4,
      targetRevision: 5,
      startedAt: '2026-08-23T00:00:00.000Z',
      updatedAt: '2026-08-23T00:00:01.000Z',
      attempts: 1,
      errorCode: 'restore-retry',
    };
    expect(isDeletedRecordLifecycleOperation(operation)).to.equal(true);
    expect(isDeletedRecordLifecycleOperation({ ...operation, requestId: 'raw-client-id' })).to.equal(false);
    expect(isDeletedRecordLifecycleOperation({ ...operation, operationId: 'raw-client-id' })).to.equal(false);
    expect(isDeletedRecordLifecycleOperation({ ...operation, kind: 'update' })).to.equal(false);
    expect(isDeletedRecordLifecycleOperation({ ...operation, targetRevision: 4 })).to.equal(false);
  });
});
