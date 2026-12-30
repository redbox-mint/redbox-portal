import assert from 'node:assert/strict';
import { firstValueFrom } from 'rxjs';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';
import { session, wire } from './mutationDifferentialSupport.js';
import { relatedRecordsApiRoutes } from '../../../src/api-routes/groups/related-records.js';
import { BrandingModel } from '../../../src/model/storage/BrandingModel.js';

describe('Related record reads', function () {
  this.timeout(150000);
  it('projects declared fields for the caller and refreshes candidate references without persisting them', async () => {
    const f = await referenceProductionFixture(true, undefined, undefined, { declarations: relatedRecordsApiRoutes });
    try {
      const brand = Object.assign(new BrandingModel(), f.brand);
      await firstValueFrom(
        f.data.reference.types.get().create(brand, 'plan', {
          packageType: 'plan',
          relatedTo: [
            {
              id: 'activity',
              recordType: 'dataRecord',
              localField: 'metadata.activity',
              foreignField: 'redboxOid',
              cardinality: 'one',
              resolution: { metadataFields: ['/title'] },
            },
          ],
        })
      );
      const oid = 'test-related-plan';
      await f.data.storage().create(
        brand,
        {
          redboxOid: oid,
          revision: 1,
          metadata: { activity: 'reference-record' },
          metaMetadata: { brandId: brand.id, type: 'plan', workflow: { stage: 'draft' } },
          authorization: { view: ['pilot-admin'], edit: ['pilot-admin'], viewRoles: [], editRoles: [] },
        },
        'plan'
      );
      const base = f.url + '/default/rdmp';
      const api = base + '/api/records/resolved/' + oid + '?relations=activity';
      const headers = { Authorization: 'Bearer pilot-api-token', 'X-ReDBox-API-Version': '2.0' };
      const result = await wire(api, 'GET', headers);
      assert.equal(result.status, 200, result.text);
      assert.match(String(result.headers['cache-control']), /no-store/);
      const source = JSON.parse(result.text).data.relatedMetadata.activity.records[0];
      assert.deepEqual(source.metadata, { title: 'Reference' });
      assert.equal(source.authorization, undefined);
      assert.equal((await wire(api, 'GET', { ...headers, Authorization: 'Bearer reader-token' })).status, 403);
      assert.equal((await wire(api + ',activity', 'GET', headers)).status, 400);
      const auth = await session(f);
      const refresh = base + '/record/relatedMetadata/resolve';
      const send = (reference: string, secure = true) =>
        wire(
          refresh,
          'POST',
          {
            ...(secure ? auth : { Cookie: auth.Cookie }),
            Origin: referenceOrigin,
            'Content-Type': 'application/json',
            'X-ReDBox-API-Version': '2.0',
          },
          JSON.stringify({ oid, relations: ['activity'], references: { activity: reference } })
        );
      assert.equal((await send('reference-record', false)).status, 403);
      const tokenOnly = await wire(
        refresh,
        'POST',
        { ...headers, 'Content-Type': 'application/json' },
        JSON.stringify({ oid, relations: ['activity'] })
      );
      assert([401, 403].includes(tokenOnly.status));
      const rendered = await send('reference-record');
      assert.equal(rendered.status, 200, rendered.text);
      assert.deepEqual(JSON.parse(rendered.text).data.relatedMetadata.activity.records[0].metadata, {
        title: 'Reference',
      });
      const hidden = await send('foreign-record');
      assert.equal(hidden.status, 200, hidden.text);
      assert.deepEqual(JSON.parse(hidden.text).data.relatedMetadata.activity.records, []);
      const stored = await f.data.storage().getMeta(oid);
      assert.deepEqual(stored.metadata, { activity: 'reference-record' });
      assert.equal(stored.relatedMetadata, undefined);
    } finally {
      await f.close();
    }
  });
});
