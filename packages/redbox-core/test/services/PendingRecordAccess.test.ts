import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { AuthenticationAccounts } from '../../src/authentication/Accounts';
import { Services as Identity } from '../../src/identity/Users';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordSaveResponse } from '../../src/RecordSaveResponse';
import { recordPipelineFixture } from '../helpers/recordPipelineFixture';
import { Services } from '../../src/records/Records';
import { createSinonStubLogger } from '../logger.test';

const oid = 'record-1';
const member = 'Test Member';
const key = ' Pending Name ';
const other = key.trim();

function fixture(...states: Record<string, unknown>[]) {
  const records = new Services.Records(recordPipelineFixture());
  const read = sinon.stub();
  const save = sinon.stub();
  records.getMeta = read;
  records.updateMetaInternal = save;
  const stale = Object.assign(new RecordSaveResponse(), {
    problems: [{ issues: [{ code: 'record-revision-stale' }] }],
  });
  states.forEach((authorization, index) => {
    read.onCall(index).resolves({
      redboxOid: oid,
      revision: index + 1,
      metadata: { title: 'Original' },
      metaMetadata: {},
      authorization,
    });
    save
      .onCall(index)
      .resolves(index + 1 === states.length ? Object.assign(new RecordSaveResponse(), { outcome: 'saved' }) : stale);
  });
  return { records, read, save, stale };
}

describe('Pending record access', () => {
  it('consumes every exact match independently and preserves other grants and metadata', async () => {
    const { records, save } = fixture({
      editPending: [other, key, key, key.toLowerCase(), ' Pending  Name '],
      viewPending: key,
      edit: ['keep', 'keep', member],
      view: 'reader',
      viewRoles: ['Guest'],
    });
    const result = await records.provideUserAccessAndRemovePendingAccess(oid, member, key);
    assert(result.wasPersisted());
    const { record } = save.firstCall.args[0];
    assert.deepEqual(record.authorization, {
      editPending: [other, key.toLowerCase(), ' Pending  Name '],
      viewPending: [],
      edit: ['keep', 'keep', member],
      view: ['reader', member],
      viewRoles: ['Guest'],
    });
    assert.deepEqual(record.metadata, { title: 'Original' });
  });

  it('leaves unmatched scalar values, duplicate grants and absent fields alone', async () => {
    const state = { editPending: other, view: ['reader', 'reader'] };
    const { records, save } = fixture(state);
    await records.provideUserAccessAndRemovePendingAccess(oid, member, key);
    assert.deepEqual(save.firstCall.args[0].record.authorization, state);
  });

  for (const channel of ['edit', 'view']) {
    it(`does not interpret sparse ${channel} pending slots as matches`, async () => {
      const sparse = new Array<string>(2);
      sparse[1] = other;
      const { records } = fixture();
      // Exercise the callback before snapshot cloning can densify the sparse array.
      const mutation = sinon.stub(records, 'mutateMetaInternal').resolves(new RecordSaveResponse());
      await records.provideUserAccessAndRemovePendingAccess(oid, member, key);
      const authorization = { [channel + 'Pending']: sparse };
      const candidate = Reflect.apply(mutation.firstCall.args[0].mutate, undefined, [
        { authorization: structuredClone(authorization) },
      ]);
      assert.deepEqual(candidate.authorization, authorization);
    });
  }

  for (const [label, args] of Object.entries({
    'padded oid': [oid + ' ', member, key],
    'non-string oid': [[oid], member, key],
    'malformed oid': ['a/b', member, key],
    'padded username': [oid, ' ' + member, key],
    'empty username': [oid, '', key],
    'non-string username': [oid, [member], key],
    'blank key': [oid, member, ' \t'],
    'non-string key': [oid, member, [key]],
  })) {
    it(`rejects a ${label} before mutation`, async () => {
      const { records, read, save } = fixture();
      const mutate = sinon.spy(records, 'mutateMetaInternal');
      const response = await Reflect.apply(records.provideUserAccessAndRemovePendingAccess, records, args);
      assert(response instanceof RecordSaveResponse);
      assert.equal(response.wasPersisted(), false);
      sinon.assert.notCalled(mutate);
      sinon.assert.notCalled(read);
      sinon.assert.notCalled(save);
    });
  }

  it('recomputes on the new revision and links the retry to the stale request', async () => {
    const { records, read, save, stale } = fixture(
      { editPending: [key] },
      { editPending: [other], viewPending: [key] }
    );
    const response = await records.provideUserAccessAndRemovePendingAccess(oid, member, key);
    assert(response.wasPersisted());
    assert.deepEqual(read.args, [[oid], [oid]]);
    assert.deepEqual(save.firstCall.args[0].record.authorization, { editPending: [], edit: [member] });
    const retry = save.secondCall.args[0];
    assert.equal(retry.causedByRequestId, stale.requestId);
    assert.equal(retry.record.revision, 2);
    assert.deepEqual(retry.record.authorization, { editPending: [other], viewPending: [], view: [member] });
    assert.deepEqual(retry.actor, { kind: 'service', id: 'UsersService.assignPendingRecordAccess' });
    assert.deepEqual(retry.authorization, { kind: 'service' });
    assert.equal(retry.triggerPreSaveTriggers, false);
    assert.equal(retry.triggerPostSaveTriggers, false);
  });

  it('stops after three stale attempts even when the pending grant disappears', async () => {
    const { records, save, stale } = fixture({ editPending: key }, {}, {}, {});
    assert.equal(await records.provideUserAccessAndRemovePendingAccess(oid, member, key), stale);
    sinon.assert.calledThrice(save);
    assert.deepEqual(save.lastCall.args[0].record.authorization, {});
  });

  for (const linked of [false, true]) {
    it(`grants the effective username from a ${linked ? 'linked' : 'direct'} account through injected Users`, async () => {
      const { records, save } = fixture({ viewPending: other, editPending: key });
      const primary = { id: 'p', username: member };
      const one = sinon.stub().resolves(primary);
      if (linked) one.onFirstCall().resolves({ id: 'a', username: 'alias', linkedPrimaryUserId: 'p' });
      const find = sinon.stub().resolves([{ redboxOid: oid }]);
      const users = new Identity.Users({
        repository: { one, list: sinon.stub(), memberships: sinon.stub(), create: sinon.stub(), update: sinon.stub() },
        accounts: sinon.createStubInstance(AuthenticationAccounts),
        log: createSinonStubLogger(sinon),
        defaultBrand: () => new BrandingModel(),
        recordAccess: { storage: { records: { find } }, records },
      });
      assert.equal(await users.findAndAssignAccessToRecords(key, linked ? 'alias' : member), 1);
      assert.deepEqual(find.firstCall.args, [
        { $or: [{ 'authorization.editPending': key }, { 'authorization.viewPending': key }] },
      ]);
      assert.deepEqual(save.firstCall.args[0].record.authorization, {
        editPending: [],
        edit: [member],
        viewPending: other,
      });
    });
  }
});
