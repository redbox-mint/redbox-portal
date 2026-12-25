import { expect } from 'chai';
import * as sinon from 'sinon';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { datastreamReadRoutes, mountDatastreamReadRoutes } from '../../src/http/express/datastreamReads';
import { policies } from '../../src/config/policies.config';
import { resolveEffectivePolicies } from '../../src/http/express/policies';
import { BrandingModel } from '../../src/model/storage/BrandingModel';

describe('Protected datastream routing through Express', function () {
  let fixture: Awaited<ReturnType<typeof httpRouteFixture>>;
  const brand = { id: 'brand-1', name: 'default' };
  const roles = [{ id: 'reader', name: 'Reader', branding: { id: brand.id } }];
  const actor = { id: 'user-1', username: 'synthetic-reader', roles: [{ id: 'reader', name: 'Reader', brandId: brand.id }] };
  const record = { redboxOid: 'synthetic-record', metaMetadata: { brandId: brand.id }, metadata: {} };
  const filename = 'synthetic-report.pdf';
  const bytes = Buffer.from('%PDF synthetic routing fixture');
  let baseUrl: string;
  let records: { getMeta: sinon.SinonStub; getAttachments: sinon.SinonStub; hasViewAccess: sinon.SinonStub };
  let getDatastream: sinon.SinonStub;

  for (const kind of ['browser', 'api'] as const) {
    describe(kind, function () {
      const url =
        kind === 'browser'
          ? `/default/portal/record/synthetic-record/datastream/${filename}?datastreamId=${filename}`
          : `/default/portal/api/records/datastreams/synthetic-record/${filename}`;

      beforeEach(async function () {
        records = {
          getMeta: sinon.stub().resolves(record),
          getAttachments: sinon.stub().resolves([{ fileId: filename, name: filename, mimeType: 'application/pdf' }]),
          hasViewAccess: sinon.stub().returns(true),
        };
        getDatastream = sinon.stub().resolves({ body: bytes });
        fixture = await httpRouteFixture((router, input) => {
          const controller = kind === 'browser' ? 'RecordController' : 'webservice/RecordController';
          const route = datastreamReadRoutes.find(entry =>
            entry.controller === controller && entry.action === 'getDataStream'
          );
          if (!route) throw new Error('Missing datastream read route');
          expect(resolveEffectivePolicies(route, policies)).to.include.members(['checkauth', 'iswebserviceauthenticated']);
          mountDatastreamReadRoutes(router, { ...input, records, datastream: { getDatastream } });
        });
        fixture.authenticate.resolves(actor);
        fixture.getRulesFromPath.returns([{ path: url }]);
        fixture.canRead.callsFake((_rules: unknown, assigned: Array<{ name: string }>) =>
          assigned.some(role => role.name === 'Reader')
        );
        baseUrl = fixture.url;
      });

      afterEach(async function () {
        await fixture.close();
        sinon.restore();
      });

      it('dispatches a filename with an extension and downloads authorized bytes', async function () {
        const response = await fetch(baseUrl + url);
        expect(response.status, await response.clone().text()).to.equal(200);
        expect(Buffer.from(await response.arrayBuffer())).to.deep.equal(bytes);
        expect(response.headers.get('content-disposition')).to.include(filename);
        sinon.assert.calledOnceWithExactly(records.getMeta, 'synthetic-record');
        sinon.assert.calledOnceWithExactly(
          records.hasViewAccess,
          Object.assign(new BrandingModel(), brand),
          { ...actor, roles },
          roles,
          record
        );
        sinon.assert.calledOnceWithExactly(getDatastream, 'synthetic-record', filename, {
          username: actor.username, actorId: actor.id, brandId: brand.id,
        });
      });

      it('requires authentication before the controller for an unauthenticated caller', async function () {
        fixture.authenticate.resolves(false);
        const response = await fetch(baseUrl + url, { headers: { 'content-type': 'application/json' } });
        expect(response.status, await response.text()).to.equal(401);
        expect(response.headers.get('www-authenticate')).to.equal('Bearer');
        sinon.assert.notCalled(records.getMeta);
        sinon.assert.notCalled(getDatastream);
      });

      it('denies path access before the controller for an authenticated non-reader', async function () {
        fixture.authenticate.resolves({ ...actor, roles: [{ ...actor.roles[0], name: 'Guest' }] });
        const response = await fetch(baseUrl + url, { headers: { 'content-type': 'application/json' } });
        expect(response.status, await response.clone().text()).to.equal(403);
        await response.text();
        sinon.assert.calledOnce(fixture.canRead);
        sinon.assert.notCalled(records.getMeta);
        sinon.assert.notCalled(getDatastream);
      });

      it('denies record access before attachment lookup or byte retrieval', async function () {
        records.hasViewAccess.returns(false);
        const response = await fetch(baseUrl + url);
        expect(response.status, await response.clone().text()).to.equal(403);
        expect(response.headers.has('content-disposition')).to.equal(false);
        await response.text();
        sinon.assert.calledOnce(records.hasViewAccess);
        sinon.assert.notCalled(records.getAttachments);
        sinon.assert.notCalled(getDatastream);
      });

      it('does not retrieve attachments from a different brand', async function () {
        records.getMeta.resolves({ ...record, metaMetadata: { brandId: 'another-brand' } });
        const response = await fetch(baseUrl + url);
        expect(response.status, await response.clone().text()).to.equal(404);
        await response.text();
        sinon.assert.notCalled(records.hasViewAccess);
        sinon.assert.notCalled(getDatastream);
      });

      it('requires stored datastream membership before retrieving bytes', async function () {
        records.getAttachments.resolves([]);
        const response = await fetch(baseUrl + url);
        expect(response.status, await response.clone().text()).to.equal(404);
        await response.text();
        sinon.assert.calledOnce(records.hasViewAccess);
        sinon.assert.notCalled(getDatastream);
      });

      if (kind === 'api') {
        it('preserves authorization and not-found statuses in API v2 error responses', async function () {
          for (const status of [403, 404]) {
            records.hasViewAccess.returns(status !== 403);
            records.getAttachments.resolves([]);
            const response = await fetch(baseUrl + url, { headers: { 'x-redbox-api-version': '2.0' } });
            expect(response.status, await response.clone().text()).to.equal(status);
            expect(await response.json())
              .to.have.property('errors')
              .that.is.an('array')
              .with.length(1);
            sinon.assert.notCalled(getDatastream);
          }
        });
      }

      if (kind === 'browser') {
        it('retains the browser query-string download URL', async function () {
          const response = await fetch(
            `${baseUrl}/default/portal/record/synthetic-record/datastream?datastreamId=${filename}`
          );
          expect(response.status, await response.clone().text()).to.equal(200);
          expect(Buffer.from(await response.arrayBuffer())).to.deep.equal(bytes);
        });
      }
    });
  }
});
