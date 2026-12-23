import { strict as assert } from 'node:assert';
import { runInNewContext } from 'node:vm';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { of } from 'rxjs';
import { stub } from 'sinon';
import type { RecordsService } from '../../src/RecordsService';
import { RecordAuditParams } from '../../src/RecordAuditParams';
import type { RecordModel } from '../../src/model/storage/RecordModel';
import { RecordAuditReader } from '../../src/queries/RecordAuditReader';
import { Services } from '../../src/services/RecordsService';
import { captureGlobals } from './testHelper';

function fixture() {
  const storage = {
    getRecordAudit: stub<[RecordAuditParams], Promise<unknown>>().resolves([]),
    getMeta: stub<[unknown], Promise<RecordModel>>(),
    createRecordAudit: stub(),
  };
  const log = { ...nothingLogger, warn: stub() };
  const resolveUser = stub<[string], Promise<unknown>>();
  const reader = new RecordAuditReader({ storage, log, resolveUser });
  return { reader, storage, log, resolveUser };
}

describe('RecordAuditReader', () => {
  it('returns empty filtered audit history without writing or inventing an event', async () => {
    const { reader, storage } = fixture();
    const params = { ...new RecordAuditParams(), oid: 'doc', action: 'updated' };
    assert.deepEqual(await reader.getRecordAudit(params), []);
    assert.deepEqual(storage.getRecordAudit.args, [[params]]);
    assert.equal(storage.createRecordAudit.callCount, 0);
  });

  it('keeps concurrent readers isolated and leaves unfiltered empty history empty', async () => {
    const a = fixture();
    const b = fixture();
    const rows = [{ action: 'created' }];
    b.storage.getRecordAudit.resolves(rows);
    const params = new RecordAuditParams();
    assert.deepEqual(await Promise.all([a.reader.getRecordAudit(params), b.reader.getRecordAudit(params)]), [[], rows]);
    for (const { storage, resolveUser } of [a, b]) {
      assert.equal(storage.getRecordAudit.callCount, 1);
      assert.equal(storage.createRecordAudit.callCount, 0);
      assert.equal(storage.getMeta.callCount, 0);
      assert.equal(resolveUser.callCount, 0);
    }
  });

  it('captures dates and combines exact actions with partial stage labels before storage mutates the query', async () => {
    const { reader, storage } = fixture();
    const params = {
      oid: 'doc',
      dateFrom: new Date(10),
      dateTo: new Date(20),
      action: ' Updated ',
      workflowState: ' PUB ',
    };
    const row = { action: 'UPDATED', record: { workflow: { stageLabel: 'Pre Published' } } };
    storage.getRecordAudit.callsFake(async query => {
      query.action = 'created';
      await Promise.resolve();
      return [{ ...row, action: 'updated later' }, row, { action: 'updated' }, row];
    });
    const pending = reader.getRecordAudit(params);
    assert.equal(params.action, ' Updated ');
    params.dateFrom.setTime(99);
    params.dateTo.setTime(99);
    params.workflowState = 'other';
    const result = await pending;
    assert.equal(result.length, 2);
    assert.equal(result[0], row);
    assert.equal(result[1], row);
    assert.deepEqual(storage.getRecordAudit.firstCall.args[0], {
      oid: 'doc',
      dateFrom: new Date(10),
      dateTo: new Date(20),
      action: 'created',
      workflowState: ' PUB ',
    });
  });

  it('reads an inherited filter once and leaves absent date boundaries absent', async () => {
    const { reader, storage } = fixture();
    let reads = 0;
    class Query {
      oid = 'doc';
      get action() {
        return ++reads === 1 ? 'created' : 'updated';
      }
    }
    storage.getRecordAudit.resolves([{ action: 'created' }, { action: 'updated' }]);
    const audit: Pick<RecordsService, 'getRecordAudit'> = reader;
    assert.deepEqual(await audit.getRecordAudit(new Query()), [{ action: 'created' }]);
    assert.equal(reads, 1);
    assert.deepEqual(storage.getRecordAudit.args, [[{ oid: 'doc', action: 'created' }]]);
  });

  it('isolates both cross-realm date boundaries from caller and storage mutations', async () => {
    const { reader, storage } = fixture();
    const dateFrom: Date = runInNewContext('new Date(10)');
    const dateTo: Date = runInNewContext('new Date(20)');
    storage.getRecordAudit.callsFake(async query => {
      await Promise.resolve();
      assert.ok(query.dateFrom && query.dateTo);
      assert.equal(query.dateFrom.getTime(), 10);
      assert.equal(query.dateTo.getTime(), 20);
      query.dateFrom.setTime(30);
      query.dateTo.setTime(40);
      return [];
    });
    const pending = reader.getRecordAudit({ oid: 'doc', dateFrom, dateTo });
    dateFrom.setTime(50);
    dateTo.setTime(60);
    await pending;
    assert.equal(dateFrom.getTime(), 50);
    assert.equal(dateTo.getTime(), 60);
  });

  it('propagates storage errors without a retry or write', async () => {
    const { reader, storage } = fixture();
    const reason = new Error('offline');
    storage.getRecordAudit.rejects(reason);
    await assert.rejects(reader.getRecordAudit(new RecordAuditParams()), error => error === reason);
    assert.equal(storage.getRecordAudit.callCount, 1);
    assert.equal(storage.createRecordAudit.callCount, 0);
  });

  it('captures all grants before resolving exact edit then view names', async () => {
    const { reader, storage, resolveUser } = fixture();
    const authorization = {
      edit: [' one ', '', 'two', 'two'],
      view: ['three'],
      editRoles: ['a'],
      viewRoles: ['b'],
      editPending: ['pending'],
      viewPending: ['invited'],
    };
    storage.getMeta.resolves({ authorization } as RecordModel);
    resolveUser.callsFake(async name => {
      for (const list of Object.values(authorization)) list.length = 0;
      return { name, email: 'test@example.invalid', extra: true };
    });
    const person = (username: string) => ({ username, name: username, email: 'test@example.invalid' });
    assert.deepEqual(await reader.getResolvedPermissionsSummary('doc'), {
      edit: [person(' one '), person('two'), person('two')],
      view: [person('three')],
      editRoles: ['a'],
      viewRoles: ['b'],
      editPending: ['pending'],
      viewPending: ['invited'],
    });
    assert.deepEqual(storage.getMeta.args, [['doc']]);
    assert.deepEqual(resolveUser.args, [[' one '], ['two'], ['two'], ['three']]);
  });

  it('warns privately once for a rejected lookup and continues through missing and valid users', async () => {
    const { reader, storage, resolveUser, log } = fixture();
    storage.getMeta.resolves({ authorization: { view: ['private-user', 'missing', 'next'] } } as RecordModel);
    resolveUser.onFirstCall().rejects(new Error('private-error'));
    resolveUser.onSecondCall().resolves(null);
    resolveUser.onThirdCall().resolves({ name: 'Next' });
    const summary = await reader.getResolvedPermissionsSummary('private-doc');
    assert.deepEqual(summary.view, [
      { username: 'private-user', name: '', email: '' },
      { username: 'missing', name: '', email: '' },
      { username: 'next', name: 'Next', email: '' },
    ]);
    assert.deepEqual(log.warn.args, [['RecordsService.getResolvedPermissionsSummary could not resolve a user.']]);
  });

  it('discards partial details when email throws and continues with the next user', async () => {
    const { reader, storage, resolveUser, log } = fixture();
    storage.getMeta.resolves({ authorization: { edit: ['first', 'private-user', 'last'] } } as RecordModel);
    let nameRead = false;
    resolveUser.resolves({ name: 'Valid' });
    resolveUser.onSecondCall().resolves({
      get name() {
        nameRead = true;
        return 'private-name';
      },
      get email(): string {
        throw new Error('private-error');
      },
    });
    const summary = await reader.getResolvedPermissionsSummary('private-doc');
    assert.ok(nameRead);
    assert.deepEqual(resolveUser.args, [['first'], ['private-user'], ['last']]);
    assert.deepEqual(summary.edit, [
      { username: 'first', name: 'Valid', email: '' },
      { username: 'private-user', name: '', email: '' },
      { username: 'last', name: 'Valid', email: '' },
    ]);
    assert.deepEqual(log.warn.args, [['RecordsService.getResolvedPermissionsSummary could not resolve a user.']]);
  });

  it('keeps a view grant when a profile name cannot be converted to a string', async () => {
    const { reader, storage, resolveUser, log } = fixture();
    storage.getMeta.resolves({ authorization: { view: ['user'] } } as RecordModel);
    resolveUser.resolves({ name: { toString: null }, email: 'hidden@example.invalid' });
    const summary = await reader.getResolvedPermissionsSummary('doc');
    assert.deepEqual(summary.view, [{ username: 'user', name: '', email: '' }]);
    assert.equal(log.warn.callCount, 1);
  });

  it('rejects an absent record before resolving users', async () => {
    const { reader, resolveUser } = fixture();
    await assert.rejects(reader.getResolvedPermissionsSummary('doc'), /Record not found: doc/);
    assert.equal(resolveUser.callCount, 0);
  });

  it('uses the active service metadata override and observable user provider with their receivers', async () => {
    const restore = captureGlobals('UsersService', 'sails', '_');
    try {
      const provider = {
        getUserWithUsername(username: string) {
          assert.equal(this, provider);
          return of({ name: username });
        },
      };
      Object.assign(globalThis, { UsersService: provider, sails: { log: nothingLogger }, _: require('lodash') });
      const owner: Services.Records = Object.create(Services.Records.prototype);
      owner.getMeta = async function (oid) {
        assert.equal(this, owner);
        assert.equal(oid, 'doc');
        return { authorization: { edit: ['user'] } } as RecordModel;
      };
      const summary = await owner.getResolvedPermissionsSummary('doc');
      assert.deepEqual(summary.edit, [{ username: 'user', name: 'user', email: '' }]);
    } finally {
      restore();
    }
  });
});
