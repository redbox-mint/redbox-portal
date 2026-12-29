import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { httpRecordReadsFixture } from '../helpers/httpRecordReadsFixture';

describe('Relationship route admission before graph traversal', () => {
  let f: Awaited<ReturnType<typeof httpRecordReadsFixture>>;
  beforeEach(async () => { f = await httpRecordReadsFixture(); });
  afterEach(async () => { await f?.close(); });

  for (const [identifier, status] of [['', 404], ['%00', 400]] as const) {
    it('rejects an absent or malformed identifier before metadata lookup with ' + status, async () => {
      const response = await f.request('/default/portal/record/' + identifier + '/relatedRecords?relationshipDepth=0');
      assert.equal(response.status, status);
      sinon.assert.notCalled(f.storage.getMeta);
      sinon.assert.notCalled(f.storage.getRelatedRecords);
    });
  }

  for (const brandId of ['foreign', undefined]) {
    it('rejects an invalid owner before evaluating record grants for ' + String(brandId), async () => {
      const access = sinon.spy(() => ({ view: [f.actor.username], viewRoles: ['Admin'] }));
      f.storage.getMeta.resolves({
        redboxOid: 'root', metaMetadata: { brandId }, get authorization() { return access(); },
      });
      const response = await f.request('/default/portal/record/root/relatedRecords?relationshipDepth=0');
      assert.equal(response.status, 404);
      sinon.assert.calledOnceWithExactly(f.storage.getMeta, 'root');
      sinon.assert.notCalled(access);
      sinon.assert.notCalled(f.storage.getRelatedRecords);
    });
  }
});
