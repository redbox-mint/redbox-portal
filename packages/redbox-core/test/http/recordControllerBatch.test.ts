import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { formatRecordEntityTag } from '../../src/RecordEntityTag';
import { mountBulkDeletedRecords } from '../../src/http/express/bulkDeletedRecords';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { deletedRecordSummary } from '../../src/DeletedRecordSummary';
import { bulkDeletedRecordsBody } from '../../src/api-routes/groups/deleted-records';


const bulk = '/default/portal/admin/deletedRecords/bulk';
const item = (oid: string) => ({ oid, entityTag: formatRecordEntityTag(oid, 7) });

async function batchFixture() {
  const records = {
    getDeletedRecordMeta: sinon.stub().callsFake(async (oid: string) => ({
      redboxOid: oid, metaMetadata: { brandId: oid === 'foreign' ? 'brand-2' : 'brand-1' },
    })),
    hasEditAccess: sinon.stub().callsFake((_brand, _user, _roles, record) => record.redboxOid !== 'denied'),
    restoreRecord: sinon.stub().resolves({ wasPersisted: () => true }),
    destroyDeletedRecord: sinon.stub().resolves({ wasPersisted: () => true }),
  };
  const state = { authenticated: true, id: 'user-1', version: 6 };
  const fixture = await httpRouteFixture((router, input) => {
    const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
    router.use((req, _res, next) => {
      Reflect.set(req, 'session', { authenticationVersion: state.version, passport: { user: state.id } });
      Reflect.set(req, 'user', { id: 'user-1', username: 'alice' });
      Reflect.set(req, 'isAuthenticated', () => state.authenticated);
      if (req.get('x-fixture-token') === 'yes') req.headers['x-csrf-token'] = csrf.generateToken(req);
      next();
    });
    mountBulkDeletedRecords(router, { ...input, csrf, records });
  });
  const post = (body: unknown, headers = {}) => fixture.request(bulk, {
    method: 'POST', body, headers: { 'x-fixture-token': 'yes', ...headers },
  });
  return { ...fixture, state, records, post };
}
describe('Deleted record batch compatibility', () => {
  afterEach(() => sinon.restore());
  it('restricts the actor and resolves a type label in the active brand', () => {
    const doc = { deletedRecordMetadata: { metaMetadata: { type: 'rdmp' } }, deletedBy: { brandId: 'other', username: 'private' } };
    assert.deepEqual(deletedRecordSummary(doc, 'brand-1', key => key === 'rdmp-title' ? 'Plans' : key),
      { recordType: 'rdmp', recordTypeLabel: 'Plans', deletedBy: null });
    assert.deepEqual(deletedRecordSummary({}, 'brand-1', key => key), { recordType: '', deletedBy: null });
  });

  it('enforces unique bounded items and mandatory tags for both actions', () => {
    const entries = Array.from({ length: 101 }, (_, index) => item(String(index)));
    for (const body of [
      { action: 'restore', items: [] }, { action: 'other', items: [item('one')] },
      { action: 'restore', items: [item('one'), item('one')] }, { action: 'destroy', items: [{ oid: 'one' }] },
      { action: 'restore', items: entries },
    ]) assert.equal(bulkDeletedRecordsBody.safeParse(body).success, false);
    assert.equal(bulkDeletedRecordsBody.safeParse({ action: 'restore', items: entries.slice(1) }).success, true);
  });

  for (const action of ['restore', 'destroy']) {
    it('continues through mixed and uncertain ' + action + ' outcomes in order', async () => {
      const f = await batchFixture();
      try {
        const { getDeletedRecordMeta, restoreRecord, destroyDeletedRecord } = f.records;
        getDeletedRecordMeta.withArgs('missing').resolves(null);
        const mutate = action === 'restore' ? restoreRecord : destroyDeletedRecord;
        mutate.withArgs('stale').resolves({ wasPersisted: () => false, problems: [{ kind: 'conflict' }] });
        mutate.withArgs('throw').rejects(new Error('private exception'));
        const ids = ['ok', 'missing', 'denied', 'foreign', 'stale', 'throw', 'last'];
        const result = await f.post({ action, items: ids.map(item) });
        assert.equal(result.status, 200);
        assert.deepEqual(mutate.args.map(args => args[0]), ['ok', 'stale', 'throw', 'last']);
        for (const args of mutate.args) {
          assert.equal(args[3].operation, action === 'restore' ? 'restore' : 'purge');
          assert.equal(args[3].routeFamily, 'browser');
          assert.equal(args[3].concurrency.expectedRevision, 7);
        }
        for (const args of getDeletedRecordMeta.args) assert.equal(args[1].id, 'brand-1');
        assert.deepEqual(result.body.results.map((row: { status: string }) => row.status),
          ['succeeded', 'failed', 'failed', 'failed', 'failed', 'unknown', 'succeeded']);
        assert.equal(result.body.results[4].reason, 'record-changed');
        assert.ok(!result.text.includes('private exception'));
      } finally {
        await f.close();
      }
    });
  }

  it('returns the exact invalid precondition result without attempting a restore', async () => {
    const f = await batchFixture();
    try {
      const response = await f.post({ action: 'restore', items: [{ oid: 'one', entityTag: 'invalid' }] },
        { 'X-ReDBox-Api-Version': '1.0' });
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.results, [{ oid: 'one', status: 'failed', reason: 'invalid-precondition' }]);
      sinon.assert.notCalled(f.records.restoreRecord);
      sinon.assert.notCalled(f.records.destroyDeletedRecord);
    } finally {
      await f.close();
    }
  });

  it('rejects an empty destroy batch before any record lookup or mutation', async () => {
    const f = await batchFixture();
    try {
      const response = await f.post({ action: 'destroy', items: [] });
      assert.equal(response.status, 400);
      sinon.assert.notCalled(f.records.getDeletedRecordMeta);
      sinon.assert.notCalled(f.records.restoreRecord);
      sinon.assert.notCalled(f.records.destroyDeletedRecord);
    } finally {
      await f.close();
    }
  });
});
