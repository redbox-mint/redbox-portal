import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { httpRecordReadsFixture } from '../helpers/httpRecordReadsFixture';
import { httpRecordMutationsFixture } from '../helpers/httpRecordMutationsFixture';
import { RelatedDisplayWriteError } from '../../src/related-records/normalize-display-writes';

describe('Browser record failure parity', function () {
  const base = '/default/portal';
  const oid = 'private-oid';
  const fault = () => Object.assign(new Error('private-password'), {
    name: 'PrivateCredential', cause: new Error('private-provider'), token: 'private-token',
  });
  const tombstone = {
    redboxOid: oid, brandId: 'brand-1', revision: 3,
    deletedRecordMetadata: {
      redboxOid: oid, metaMetadata: { brandId: 'brand-1', form: 'private-form' },
      metadata: { secret: 'private-value' }, authorization: {},
    },
  };
  afterEach(() => { sinon.restore(); });

  for (const version of ['1.0', '2.0']) {
    const headers = { 'X-ReDBox-Api-Version': version };
    const envelope = (detail: string) => version === '1.0'
      ? { message: detail, details: '' } : { errors: [{ detail }], meta: {} };

    for (const [scenario, row] of [
      ['missing', null],
      ['unbranded', { redboxOid: oid, deletedRecordMetadata: { redboxOid: oid, metadata: { secret: 'private-value' } } }],
      ['purged', { ...tombstone, deletedRecordMetadata: null }],
      ['foreign wrapper', { ...tombstone, brandId: 'other' }],
      ['foreign record', { ...tombstone, deletedRecordMetadata: {
        ...tombstone.deletedRecordMetadata, metaMetadata: { brandId: 'other' },
      } }],
      ['mismatched identity', { ...tombstone, redboxOid: 'other' }],
      ['denied', tombstone],
    ] as const) {
      it(`withholds ${scenario} deleted metadata on both routes (${version})`, async function () {
        const f = await httpRecordReadsFixture();
        try {
          f.storage.getTombstone.resolves(row);
          const denied = scenario === 'denied';
          for (const [route, detail] of [
            ['/record/delete/', denied ? 'Access to this deleted record is denied.' : 'Deleted record not found.'],
            ['/api/deletedrecords/', denied ? 'Access Denied' : 'Record not found'],
          ]) {
            const response = await f.request(base + route + oid, { headers });
            assert.equal(response.status, denied ? 403 : 404);
            assert.deepEqual(response.body, envelope(detail));
            assert.equal(response.headers.get('etag'), null);
          }
          sinon.assert.calledTwice(f.storage.getTombstone);
          sinon.assert.alwaysCalledWithExactly(f.storage.getTombstone, sinon.match({ id: 'brand-1' }), oid);
          sinon.assert.notCalled(f.storage.getMeta);
          sinon.assert.notCalled(f.forms.getFormByName);
          sinon.assert.notCalled(f.forms.buildClientFormConfig);
          sinon.assert.notCalled(f.log.error);
        } finally { await f.close(); }
      });
    }

    it(`redacts a rejected deleted lookup (${version})`, async function () {
      const f = await httpRecordReadsFixture();
      try {
        f.storage.getTombstone.rejects(fault());
        const response = await f.request(base + '/record/delete/' + oid, { headers });
        assert.equal(response.status, 500);
        assert.deepEqual(response.body, envelope('Record read failed.'));
        sinon.assert.calledOnceWithExactly(f.log.error, 'Record read failed');
        sinon.assert.notCalled(f.forms.getFormByName);
      } finally { await f.close(); }
    });

    for (const [action, method, route, port] of [
      ['update', 'PUT', '/recordmeta/', 'updateMeta'],
      ['transition', 'POST', '/record/workflow/step/review/', 'updateMeta'],
      ['restore', 'PUT', '/record/delete/', 'restoreRecord'],
      ['purge', 'DELETE', '/record/destroy/', 'destroyDeletedRecord'],
    ] as const) {
      it(`redacts unexpected ${action} failures and logs only the operation and category (${version})`, async function () {
        const f = await httpRecordMutationsFixture();
        try {
          f.records[port].rejects(fault());
          const response = await f.request(base + route + 'record-1', { method, headers, body: {} });
          sinon.assert.calledOnce(f.records[port]);
          assert.equal(response.status, 500);
          assert.deepEqual(response.body, version === '1.0' ? { message: '@record-save-failed' } : {
            errors: [{ code: 'record-save-failed', title: '@record-save-failed' }], meta: {},
          });
          assert.deepEqual(f.log.error.args, [['record_save_request_failed', {
            event: 'record_save_request_failed', action, error_type: 'Error',
          }]]);
        } finally { await f.close(); }
      });
    }

    it(`does not query deleted storage without a route identifier (${version})`, async function () {
      const f = await httpRecordReadsFixture();
      try {
        const response = await f.request(base + '/record/delete', { headers });
        assert.equal(response.status, 404);
        sinon.assert.notCalled(f.storage.getTombstone);
        sinon.assert.notCalled(f.storage.getDeletedRecordMeta);
      } finally { await f.close(); }
    });

    it(`keeps API update and browser create and delete failures on the generic path (${version})`, async function () {
      const f = await httpRecordMutationsFixture();
      try {
        f.records.updateMeta.rejects(fault());
        f.records.delete.rejects(fault());
        f.records.create.rejects(fault());
        for (const [method, route] of [['PUT', '/api/records/metadata/record-1'], ['DELETE', '/record/delete/record-1'], ['POST', '/recordmeta/dataset']]) {
          const response = await f.request(base + route, { method, headers, body: {} });
          assert.equal(response.status, 500);
          assert.deepEqual(response.body, envelope('Record mutation failed'));
        }
        sinon.assert.calledOnce(f.records.updateMeta);
        sinon.assert.calledOnce(f.records.delete);
        sinon.assert.calledOnce(f.records.create);
        assert.deepEqual(f.log.error.args, [['Record mutation failed'], ['Record mutation failed'], ['Record mutation failed']]);
      } finally { await f.close(); }
    });

    it(`keeps missing, foreign and denied browser edits outside the unexpected failure handler (${version})`, async function () {
      const f = await httpRecordMutationsFixture();
      try {
        f.records.getMeta.onFirstCall().resolves(null);
        f.records.getMeta.onSecondCall().resolves({ ...f.record, metaMetadata: { brandId: 'other' } });
        f.records.hasEditAccess.returns(false);
        for (const status of [404, 404, 403]) {
          const response = await f.request(base + '/recordmeta/record-1', { method: 'PUT', headers, body: {} });
          assert.equal(response.status, status);
          assert.deepEqual(response.body, envelope(status === 404 ? 'Record not found' : 'Access Denied'));
        }
        sinon.assert.calledOnce(f.records.hasEditAccess);
        sinon.assert.notCalled(f.records.updateMeta);
        sinon.assert.notCalled(f.log.error);
      } finally { await f.close(); }
    });
  }

  it('preserves typed validation refusals with no unexpected failure log', async function () {
    const f = await httpRecordMutationsFixture();
    try {
      const code = 'related-reference-invalid';
      f.records.updateMeta.rejects(new RelatedDisplayWriteError(code));
      const response = await f.request(base + '/recordmeta/record-1', {
        method: 'PUT', headers: { 'X-ReDBox-Api-Version': '2.0' }, body: {},
      });
      assert.equal(response.status, 400);
      assert.deepEqual(response.body.errors, [{ code, title: '@record-save-' + code }]);
      assert.equal(response.body.meta.outcome, 'not-saved');
      sinon.assert.notCalled(f.log.error);
    } finally { await f.close(); }
  });
});
