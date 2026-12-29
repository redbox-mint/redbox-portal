import * as sinon from 'sinon';
import { httpRecordReadsFixture } from '../helpers/httpRecordReadsFixture';
import { formatRecordEntityTag } from '../../src/RecordEntityTag';
let expect: Chai.ExpectStatic;
before(async () => {
  expect = (await import('chai')).expect;
});

describe('Owned record API read contracts', function () {
  let f: Awaited<ReturnType<typeof httpRecordReadsFixture>>;
  const record = () => ({
    redboxOid: 'oid-1',
    revision: 2,
    metaMetadata: { brandId: 'brand-1' },
    metadata: { title: 'Visible metadata' },
    authorization: { view: ['alice'] },
  });
  const headers = { 'X-ReDBox-Api-Version': '2.0' };
  const base = '/default/portal/api/records';
  beforeEach(async () => {
    f = await httpRecordReadsFixture();
    f.storage.getMeta.resolves(record());
    f.schemas.resolveUpdate.resolves({ kind: 'disabled' });
  });
  afterEach(async () => {
    await f?.close();
    sinon.restore();
  });
  describe('raw audit ownership and history', () => {
    const read = (query = '') => f.request(base + '/audit/oid-1' + query, { headers });
    for (const kind of ['foreign', 'unbranded', 'missing', 'purged', 'failure', 'denied', 'no brand']) {
      it('withholds history for ' + kind, async () => {
        const lookup = f.storage.getMeta;
        if (kind === 'no brand') f.getBrand.resolves(undefined);
        else if (kind === 'failure') lookup.rejects(new Error('PRIVATE'));
        else if (kind === 'denied') lookup.resolves({ ...record(), authorization: {} });
        else if (kind === 'missing' || kind === 'purged') lookup.resolves(kind === 'missing' ? null : undefined);
        else lookup.resolves({ ...record(), metaMetadata: kind === 'foreign' ? { brandId: 'other' } : {} });
        f.audit.getRecordAudit.resolves([{ secret: 'PRIVATE' }]);
        const response = await read();
        expect(response.status).to.equal(kind === 'denied' ? 403 : 404);
        expect(response.text).not.to.include('PRIVATE');
        if (kind === 'no brand') sinon.assert.notCalled(lookup);
        else sinon.assert.calledOnceWithExactly(lookup, 'oid-1');
        sinon.assert.notCalled(f.storage.getDeletedRecordMeta);
        sinon.assert.notCalled(f.storage.getTombstone);
        sinon.assert.notCalled(f.audit.getRecordAudit);
      });
    }
    for (const from of [false, true]) for (const to of [false, true]) {
      it('preserves audit snapshots and date bounds from=' + from + ' to=' + to, async () => {
        const query = new URLSearchParams();
        if (from) query.set('dateFrom', '2026-01-01');
        if (to) query.set('dateTo', '2026-02-01');
        const rows = [{ redboxOid: 'oid-1', action: 'updated', record: { metadata: { title: 'Earlier title' } } }];
        f.audit.getRecordAudit.resolves(rows);
        const response = await read('?' + query.toString());
        expect(response.status).to.equal(200);
        sinon.assert.calledOnceWithExactly(f.storage.getMeta, 'oid-1');
        sinon.assert.callOrder(f.storage.getMeta, f.audit.getRecordAudit);
        sinon.assert.calledOnceWithExactly(f.audit.getRecordAudit, {
          oid: 'oid-1', dateFrom: from ? new Date('2026-01-01') : null, dateTo: to ? new Date('2026-02-01') : null,
        });
        expect(response.body.data.summary).to.include({ numFound: 1, page: 1 });
        expect(response.body.data.records).to.deep.equal(rows);
      });
    }
    it('keeps history backend failures distinct from ownership failures', async () => {
      f.audit.getRecordAudit.rejects(new Error('PRIVATE'));
      const response = await read();
      expect(response.status).to.equal(500);
      expect(response.text).not.to.include('PRIVATE');
      sinon.assert.calledOnce(f.audit.getRecordAudit);
    });
  });

  it('returns metadata only with its owned revision when relationships are omitted', async function () {
    const response = await f.request(base + '/metadata/oid-1', { headers });
    expect(response.status).to.equal(200);
    expect(f.storage.getMeta.calledOnceWithExactly('oid-1')).to.equal(true);
    expect(f.storage.getRelatedRecords.called).to.equal(false);
    expect(response.body).to.deep.equal({
      data: record().metadata,
      meta: { oid: 'oid-1', revision: 2, entityTag: formatRecordEntityTag('oid-1', 2) },
    });
    expect(response.headers.get('ETag')).to.equal(formatRecordEntityTag('oid-1', 2));
  });
  it('adds caller-effective schema discovery without changing metadata', async function () {
    const digest = 'c'.repeat(64);
    f.schemas.resolveUpdate.resolves({ kind: 'resolved', digest });
    const response = await f.request(base + '/metadata/oid-1', { headers });
    expect(response.status).to.equal(200);
    const request = f.schemas.resolveUpdate.firstCall.args[0];
    expect(request).to.include({ brand: 'brand-1', branding: 'default', portal: 'portal', oid: 'oid-1' });
    expect(request.caller.brand.id).to.equal('brand-1');
    expect(request.caller.user.username).to.equal('alice');
    expect(response.headers.get('Link')).to.equal(
      `</default/portal/api/records/schemas/${digest}>; rel="describedby"; type="application/schema+json"`
    );
    expect(response.body.data).to.deep.equal(record().metadata);
    expect(JSON.stringify(response.body)).not.to.include(digest);
  });
  it('omits discovery and private diagnostics when update context is forbidden', async function () {
    f.schemas.resolveUpdate.resolves({
      kind: 'context-failed',
      failureKind: 'forbidden',
      diagnosticCodes: ['private-field-name'],
    });
    const response = await f.request(base + '/metadata/oid-1', { headers });
    expect(response.status).to.equal(200);
    expect(response.headers.get('Link')).to.equal(null);
    expect(response.body.data).to.deep.equal(record().metadata);
    expect(response.text).not.to.include('private-field-name');
  });
  it('returns permissions only after current view authorization', async function () {
    const response = await f.request(base + '/permissions/oid-1', { headers });
    expect(response.status).to.equal(200);
    expect(response.body.data).to.deep.equal(record().authorization);
    expect(response.body.meta).to.include({ revision: 2, entityTag: formatRecordEntityTag('oid-1', 2) });
    expect(response.headers.get('ETag')).to.equal(formatRecordEntityTag('oid-1', 2));
  });
  it('refuses permissions with no view grant', async function () {
    f.storage.getMeta.resolves({ ...record(), authorization: {}, metadata: { secret: 'must-not-return' } });
    const response = await f.request(base + '/permissions/oid-1', { headers });
    expect(response.status).to.equal(403);
    expect(response.text).not.to.include('must-not-return');
    expect(response.headers.get('ETag')).to.equal(null);
  });
  it('returns missing-record 404 for permission reads', async function () {
    f.storage.getMeta.resolves(null);
    expect((await f.request(base + '/permissions/oid-1', { headers })).status).to.equal(404);
  });
  it('filters relationship nodes and edges with actual grants', async function () {
    const root = record(),
      visible = { ...record(), redboxOid: 'oid-2', title: 'Visible' },
      hidden = { ...record(), redboxOid: 'oid-3', title: 'Hidden', authorization: { view: [] } };
    f.storage.getRelatedRecords.resolves({
      rootOid: 'oid-1',
      relatedObjects: { dataset: [root, visible, hidden] },
      edges: [
        { sourceOid: 'oid-1', relationId: 'rel-1', targetOid: 'oid-2' },
        { sourceOid: 'oid-1', relationId: 'rel-2', targetOid: 'oid-3' },
      ],
      omittedByAccess: {},
    });
    const response = await f.request(
      base +
        '/metadata/oid-1?include=relationships&relationshipDepth=2&relationshipIds=rel-1,%20rel-2&recordTypes=dataset,publication&fields=summary',
      { headers }
    );
    expect(response.status).to.equal(200);
    expect(f.storage.getRelatedRecords.firstCall.args[2]).to.deep.equal({
      depth: 2,
      includeRelationIds: ['rel-1', 'rel-2'],
      includeRecordTypes: ['dataset', 'publication'],
      fields: 'summary',
    });
    expect(response.body.data).to.deep.equal({
      metadata: root.metadata,
      relationships: {
        rootOid: 'oid-1',
        relatedObjects: { dataset: [root, visible] },
        edges: [{ sourceOid: 'oid-1', relationId: 'rel-1', targetOid: 'oid-2' }],
        omittedByAccess: { 'rel-2': 1 },
      },
    });
    expect(response.headers.get('ETag')).to.equal(formatRecordEntityTag('oid-1', 2));
  });
  it('returns an authorized tombstone with lifecycle revision and only safe operation fields', async function () {
    f.storage.getTombstone.resolves({
      redboxOid: record().redboxOid,
      deletedRecordMetadata: record(),
      revision: 9,
      lifecycleState: 'recovery-required',
      lifecycleOperation: {
        kind: 'delete',
        attempts: 2,
        startedAt: '2026-08-24T00:00:00.000Z',
        updatedAt: '2026-08-24T00:00:01.000Z',
        errorCode: 'active-removal-unknown',
        requestId: 'PRIVATE',
      },
    });
    const response = await f.request('/default/portal/api/deletedrecords/oid-1', { headers });
    expect(response.status).to.equal(200);
    expect(response.headers.get('ETag')).to.equal(formatRecordEntityTag('oid-1', 9));
    expect(response.body.meta).to.include({ oid: 'oid-1', revision: 9, lifecycleState: 'recovery-required' });
    expect(response.body.meta.lifecycle).to.deep.equal({
      kind: 'delete',
      attempts: 2,
      startedAt: '2026-08-24T00:00:00.000Z',
      updatedAt: '2026-08-24T00:00:01.000Z',
      errorCode: 'active-removal-unknown',
    });
    expect(response.text).not.to.include('PRIVATE');
  });

  it('uses the original concurrency and discovery metadata when returning a consumer view', async function () {
    const original = record();
    f.storage.getMeta.resolves(original);
    const snapshot = structuredClone(original);
    f.getConsumerView.resolves({ ...original, revision: 99, metadata: { title: 'presented' } });
    f.schemas.resolveUpdate.resolves({ kind: 'resolved', digest: 'a'.repeat(64) });
    const response = await f.request(base + '/metadata/oid-1' + '?consumerView=true', { headers });
    expect(response.status).to.equal(200);
    expect(response.body.data).to.deep.equal({ title: 'presented' });
    expect(response.body.meta.revision).to.equal(original.revision);
    expect(response.headers.get('etag')).to.equal(formatRecordEntityTag(original.redboxOid, original.revision));
    expect(response.headers.get('link')).to.include('a'.repeat(64));
    expect(f.getConsumerView.firstCall.args[0]).to.equal(original);
    expect(f.getConsumerView.firstCall.args[1].id).to.equal(f.brand.id);
    expect(f.getConsumerView.firstCall.args[2].id).to.equal(f.actor.id);
    expect(original).to.deep.equal(snapshot);
    expect((await f.request(base + '/metadata/oid-1' + '?consumerView=false', { headers })).body.data).to.deep.equal(original.metadata);
    expect(f.getConsumerView.calledOnce).to.equal(true);
  });

  it('rejects inaccessible records before presentation and sanitizes consumer failures', async function () {
    f.storage.getMeta.resolves({ ...record(), metaMetadata: { brandId: 'other' } });
    const path = base + '/metadata/oid-1' + '?consumerView=true';
    expect((await f.request(path, { headers })).status).to.equal(404);
    expect(f.getConsumerView.called).to.equal(false);
    f.storage.getMeta.resolves(record());
    f.getConsumerView.rejects(new Error('private transformation'));
    const response = await f.request(path, { headers });
    expect(response.status).to.equal(500);
    expect(response.text).not.to.include('private transformation');
    expect(f.schemas.resolveUpdate.called).to.equal(false);
  });

  it('authorizes before transformation and keeps relationship filtering on a consumer response', async function () {
    f.storage.getMeta.resolves({ ...record(), authorization: {}, metadata: { secret: 'must-not-return' } });
    const denied = await f.request(base + '/metadata/oid-1' + '?consumerView=true', { headers });
    expect(denied.status).to.equal(403);
    expect(f.getConsumerView.called).to.equal(false);
    f.storage.getMeta.resolves(record());
    f.getConsumerView.resolves({ ...record(), metadata: { title: 'consumer' } });
    const root = record(),
      visible = { ...record(), redboxOid: 'oid-2', title: 'Visible' },
      hidden = { ...record(), redboxOid: 'oid-3', title: 'Hidden', authorization: { view: [] } };
    f.storage.getRelatedRecords.resolves({
      rootOid: 'oid-1',
      relatedObjects: { dataset: [root, visible, hidden] },
      edges: [
        { sourceOid: 'oid-1', relationId: 'rel-1', targetOid: 'oid-2' },
        { sourceOid: 'oid-1', relationId: 'rel-2', targetOid: 'oid-3' },
      ],
      omittedByAccess: {},
    });
    const response = await f.request(
      base +
        '/metadata/oid-1?consumerView=true&include=relationships&relationshipDepth=2&relationshipIds=rel-1,%20rel-2&recordTypes=dataset,publication&fields=summary',
      { headers }
    );
    expect(response.status).to.equal(200);
    expect(f.storage.getRelatedRecords.firstCall.args[2]).to.deep.equal({
      depth: 2,
      includeRelationIds: ['rel-1', 'rel-2'],
      includeRecordTypes: ['dataset', 'publication'],
      fields: 'summary',
    });
    expect(response.body.data).to.deep.equal({
      metadata: { title: 'consumer' },
      relationships: {
        rootOid: 'oid-1',
        relatedObjects: { dataset: [root, visible] },
        edges: [{ sourceOid: 'oid-1', relationId: 'rel-1', targetOid: 'oid-2' }],
        omittedByAccess: { 'rel-2': 1 },
      },
    });
    expect(f.getConsumerView.calledOnce).to.equal(true);
  });
});
