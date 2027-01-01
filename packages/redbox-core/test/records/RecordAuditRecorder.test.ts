import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { auditPersistenceSucceeded, RecordAuditRecorder } from '../../src/records/RecordAuditRecorder.js';
import { StorageServiceResponse } from '../../src/StorageServiceResponse.js';

describe('RecordAuditRecorder', () => {
  const logHeader = 'RecordsService::';

  it('requires a literal successful outcome from legacy storage responses', () => {
    assert.equal(auditPersistenceSucceeded({ success: true }), true);
    assert.equal(auditPersistenceSucceeded({ isSuccessful: () => true }), true);
    assert.equal(auditPersistenceSucceeded({ success: 'true' }), false);
    assert.equal(auditPersistenceSucceeded({ isSuccessful: () => 'true', success: true }), false);
    assert.equal(
      auditPersistenceSucceeded({
        isSuccessful: () => {
          throw new Error('unsupported');
        },
        success: true,
      }),
      false
    );
    assert.equal(auditPersistenceSucceeded(undefined), false);
  });

  it('passes the original audit to storage and waits for the retained emission', async () => {
    const record = { oid: 'record-1', data: { title: 'A record' } };
    const response = Object.assign(new StorageServiceResponse(), { success: true });
    const emissionStarted = Promise.withResolvers<void>();
    const emission = Promise.withResolvers<void>();
    const retentionStarted = Promise.withResolvers<void>();
    const retention = Promise.withResolvers<void>();
    const storage = {
      async createRecordAudit(audit: unknown) {
        assert.equal(this, storage);
        assert.equal(audit, record);
        return response;
      },
    };
    const followups = {
      async emitSecurityEvent(event: Record<string, unknown>) {
        assert.equal(this, followups);
        assert.notEqual(event, record);
        assert.equal(event.data, record.data);
        assert.deepEqual(event, record);
        emissionStarted.resolve();
        await emission.promise;
      },
      async retainFollowup(work: Promise<void>) {
        assert.equal(this, followups);
        retentionStarted.resolve();
        await work;
        await retention.promise;
      },
    };
    const logs: string[] = [];
    const recorder = new RecordAuditRecorder(
      () => storage,
      followups,
      message => logs.push(message),
      logHeader
    );
    let finished = false;
    const created = recorder.create(record).then(result => {
      finished = true;
      return result;
    });

    await Promise.all([emissionStarted.promise, retentionStarted.promise]);
    assert.equal(finished, false);
    emission.resolve();
    await setImmediate();
    assert.equal(finished, false);
    retention.resolve();
    assert.equal(await created, response);
    assert.deepEqual(logs, []);
  });

  it('returns a soft failure unchanged and skips event emission and retention', async () => {
    const response = Object.assign(new StorageServiceResponse(), { isSuccessful: () => true });
    const logs: string[] = [];
    let followupCalls = 0;
    const recorder = new RecordAuditRecorder(
      () => ({ createRecordAudit: async () => response }),
      {
        emitSecurityEvent: async () => {
          followupCalls += 1;
        },
        retainFollowup: async () => {
          followupCalls += 1;
        },
      },
      message => logs.push(message),
      logHeader
    );
    assert.equal(await recorder.create({ oid: 'record-1' }), response);
    assert.deepEqual(logs, ['RecordsService:: Failed to persist record audit.']);
    assert.equal(followupCalls, 0);
  });

  it('checks one adapter and calls the next resolved adapter with its own receiver', async () => {
    const record = { oid: 'record-1' };
    const response = Object.assign(new StorageServiceResponse(), { success: true });
    let lookups = 0;
    const initial = {
      async createRecordAudit() {
        throw new Error('Unexpected write to the adapter used for the availability check');
      },
    };
    const current = {
      async createRecordAudit(audit: unknown) {
        assert.equal(this, current);
        assert.equal(audit, record);
        return response;
      },
    };
    const recorder = new RecordAuditRecorder(
      () => (++lookups === 1 ? initial : current),
      {},
      message => assert.fail(message),
      logHeader
    );
    assert.equal(await recorder.create(record), response);
    assert.equal(lookups, 2);
  });

  it('logs an emission failure and returns the persisted response', async () => {
    const response = Object.assign(new StorageServiceResponse(), { success: true });
    const logs: string[] = [];
    const recorder = new RecordAuditRecorder(
      () => ({ createRecordAudit: async () => response }),
      {
        emitSecurityEvent: async () => {
          throw new Error('emit failed');
        },
      },
      message => logs.push(message),
      logHeader
    );
    assert.equal(await recorder.create({ oid: 'record-1' }), response);
    assert.deepEqual(logs, ['Failed to emit record audit security event']);
  });

  it('rejects unavailable storage and propagates a storage rejection', async () => {
    const failure = new Error('write failed');
    const logs: string[] = [];
    const log = (message: string) => logs.push(message);
    const unavailable = new RecordAuditRecorder(() => undefined, {}, log, logHeader);
    await assert.rejects(unavailable.create({}), { message: 'Durable record audit storage is unavailable.' });
    const rejected = new RecordAuditRecorder(
      () => ({
        createRecordAudit: async () => {
          throw failure;
        },
      }),
      {},
      log,
      logHeader
    );
    await assert.rejects(rejected.create({}), error => error === failure);
    assert.deepEqual(logs, []);
  });
});
