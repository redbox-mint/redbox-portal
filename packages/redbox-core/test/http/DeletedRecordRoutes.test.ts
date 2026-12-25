import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { formatRecordEntityTag } from '../../src/RecordEntityTag';
import { testAuthorizedEmailRoute } from '../../src/api-routes/groups/appconfig';
import { bulkDeletedRecordsRoute, deletedRecordSessionListRoute } from '../../src/api-routes/groups/deleted-records';
import { apiHttpDeclarations } from '../../src/http/express/apiManifest';
import { mountBulkDeletedRecords } from '../../src/http/express/bulkDeletedRecords';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { httpRecordReadsFixture } from '../helpers/httpRecordReadsFixture';

const list = '/default/portal/listDeletedRecords';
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

describe('Native deleted record contracts', () => {
  afterEach(() => { sinon.restore(); });

  it('includes the original browser contracts exactly once in the owned manifest', () => {
    for (const route of [testAuthorizedEmailRoute, deletedRecordSessionListRoute, bulkDeletedRecordsRoute]) {
      const matches = apiHttpDeclarations.filter(r => r.method === route.method && r.path === route.path);
      assert.equal(matches.length, 1);
      assert.equal(matches[0], route);
    }
  });

  it('keeps REST bearer reads separate from session and path-brand Admin list access', async () => {
    const f = await httpRecordReadsFixture();
    try {
      const headers = { authorization: 'Bearer other' };
      f.storage.getDeletedRecords.resolves({ isSuccessful: () => true, totalItems: 0, items: [] });
      assert.equal((await f.request(list, { headers })).status, 403);
      assert.equal((await f.request('/default/portal/api/deletedrecords/list', { headers })).status, 200);
      f.authenticate.resolves({ ...f.actor, roles: [...f.actor.roles, { id: 'other', brandId: 'brand-2', name: 'Admin' }] });
      assert.equal((await f.request(list)).status, 403);
      f.authenticate.resolves(false);
      assert.equal((await f.request(list)).status, 401);
      assert.equal(f.storage.getDeletedRecords.callCount, 1);
    } finally { await f.close(); }
  });

  it('maps the Angular table query and legacy tombstone summary without exposing another brand', async () => {
    const f = await httpRecordReadsFixture(undefined, () => 'Plan');
    try {
      const page = f.storage.getDeletedRecords;
      page.resolves({ isSuccessful: () => true, totalItems: 24, items: [{
        redboxOid: 'legacy', deletedRecordMetadata: { metaMetadata: { type: 'plan' }, metadata: { title: 'Title' } },
        deletedBy: { brandId: 'other', username: 'private' },
      }, { redboxOid: 'recent', revision: 3, deletedBy: { brandId: 'brand-1', username: 'alice' } }] });
      const result = await f.request(list + '?apiVersion=2.0&rows=10&start=10&deletedWithin=7&deletedBy=%20alice%20' +
        '&sort=dateDeletedDisplay%20DESC&filterFields=deletedRecordMetadata.metadata.title&filter=Title&filterMode=regex');
      assert.equal(result.status, 200);
      assert.match(result.headers.get('cache-control') ?? '', /private/);
      assert.equal(result.body.data.currentPage, 2);
      const [legacy, recent] = result.body.data.items;
      assert.equal(legacy.revision, 0);
      assert.equal(legacy.recordTypeLabel, 'Plan');
      assert.equal(legacy.deletedBy, null);
      assert.deepEqual(recent.deletedBy, { username: 'alice' });
      assert.equal(recent.revision, 3);
      assert.deepEqual(page.firstCall.args.slice(9), ['dateDeletedDisplay DESC',
        ['deletedRecordMetadata.metadata.title'], 'Title', 'regex', { deletedWithin: '7', deletedBy: 'alice' }]);
      assert.equal((await f.request(list + '?filter=unused&filterFields=&filterMode=')).status, 200);
      assert.equal(page.lastCall.args[11], undefined);
      for (const query of ['filterFields=title.constructor', 'filterMode=all', 'start=-1', 'rows=1.2', 'deletedWithin=31'])
        assert.equal((await f.request(list + '?' + query)).status, 400);
      assert.equal(page.callCount, 2);
      page.resolves({ isSuccessful: () => false });
      assert.equal((await f.request(list)).status, 500);
    } finally { await f.close(); }
  });

  it('denies invalid sessions, bearer mixtures, CSRF, path rules and foreign administrators before reads', async () => {
    const f = await batchFixture();
    try {
      const body = { action: 'restore', items: [item('one')] };
      assert.equal((await f.post(body, { 'x-fixture-token': 'no' })).status, 403);
      assert.equal((await f.post(body, { authorization: 'Bearer token' })).status, 403);
      f.state.authenticated = false;
      assert.equal((await f.post(body)).status, 403);
      f.state.authenticated = true;
      f.state.version = 5;
      assert.equal((await f.post(body)).status, 403);
      f.state.version = 6;
      f.state.id = 'other';
      assert.equal((await f.post(body)).status, 403);
      f.state.id = f.actor.id;
      f.getRulesFromPath.returns([{}]);
      f.canRead.returns(false);
      assert.equal((await f.post(body)).status, 403);
      f.canRead.returns(true);
      f.authenticate.resolves({ ...f.actor, roles: [...f.actor.roles, { id: 'other', name: 'Admin', brandId: 'other' }] });
      assert.equal((await f.post(body)).status, 403);
      assert.equal(f.records.getDeletedRecordMeta.callCount, 0);
    } finally { await f.close(); }
  });

  it('validates the complete strict batch before dispatch', async () => {
    const f = await batchFixture();
    try {
      const valid = item('one');
      for (const items of [[], [valid, { ...valid, oid: ' one ' }], [{ oid: 'one' }],
        [{ ...valid, entityTag: '' }], [{ ...valid, extra: true }], Array.from({ length: 101 }, (_, i) => item(String(i)))])
        assert.equal((await f.post({ action: 'restore', items })).status, 400);
      assert.equal((await f.post({ action: 'purge', items: [valid] })).status, 400);
      assert.equal((await f.post({ action: 'restore', items: [valid], private: true })).status, 400);
      assert.equal(f.records.getDeletedRecordMeta.callCount, 0);
      const items = Array.from({ length: 100 }, (_, i) => item(String(i)));
      assert.equal((await f.post({ action: 'restore', items })).body.results.length, 100);
      assert.equal(f.records.restoreRecord.callCount, 100);
    } finally { await f.close(); }
  });

  it('checks edit and scoped tags, preserves order and never repeats uncertain writes', async () => {
    const f = await batchFixture();
    try {
      const { restoreRecord, destroyDeletedRecord, getDeletedRecordMeta } = f.records;
      getDeletedRecordMeta.withArgs('missing').resolves(null);
      restoreRecord.withArgs('conflict').resolves({ wasPersisted: () => false, problems: [{ kind: 'conflict' }] });
      restoreRecord.withArgs('failed').resolves({ wasPersisted: () => false });
      restoreRecord.withArgs('uncertain').resolves({ outcome: 'unknown' });
      restoreRecord.withArgs('throw').rejects(new Error('private failure'));
      const ids = ['missing', 'foreign', 'denied', 'bad', 'conflict', 'failed', 'uncertain', 'throw', 'last'];
      const items = ids.map(oid => oid === 'bad' ? { ...item('other'), oid } : item(oid));
      const response = await f.post({ action: 'restore', items }, { 'x-redbox-api-version': '2.0' });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control') ?? '', /private/);
      assert.doesNotMatch(response.text, /private failure/);
      const results = response.body.data.results;
      assert.deepEqual(results.map((row: { oid: string }) => row.oid), ids);
      assert.deepEqual(results.map((row: { reason: string }) => row.reason), [
        'not-found-or-forbidden', 'not-found-or-forbidden', 'not-found-or-forbidden', 'invalid-precondition',
        'record-changed', 'unsuccessful', 'outcome-unknown', 'outcome-unknown', 'completed',
      ]);
      assert.deepEqual(restoreRecord.args.map(args => args[0]), ids.slice(4));
      const [oid, user, brand, context] = restoreRecord.lastCall.args;
      assert.equal(oid, 'last');
      assert.equal(user.username, 'alice');
      assert.equal(brand.id, 'brand-1');
      assert.equal(context.operation, 'restore');
      assert.equal(context.routeFamily, 'browser');
      assert.equal(context.portal, 'portal');
      assert.equal(context.concurrency.expectedRevision, 7);
      assert.equal(destroyDeletedRecord.callCount, 0);
      const purge = await f.post({ action: 'destroy', items: [item('last')] });
      assert.deepEqual(purge.body.results, [{ oid: 'last', status: 'succeeded', reason: 'completed' }]);
      assert.equal(destroyDeletedRecord.callCount, 1);
      assert.equal(destroyDeletedRecord.firstCall.args[3].operation, 'purge');
    } finally { await f.close(); }
  });
});
