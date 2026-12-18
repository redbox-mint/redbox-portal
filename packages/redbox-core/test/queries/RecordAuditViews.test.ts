import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { RecordAuditViews, type RecordAuditViewsInput } from '../../src/queries/RecordAuditViews';
import { summarizeFigshareStatus } from '../../src/queries/FigshareStatus';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import type { UserModel } from '../../src/model/storage/UserModel';
import type { FigshareSyncModel } from '../../src/model/storage/FigshareSyncModel';

describe('Owned integration status', () => {
  const brand = { id: 'current', name: 'current' } as BrandingModel;
  const actor = { roles: [{ id: 'local-role' }] } as UserModel;

  function fixture(action?: string) {
    const record = { metaMetadata: { brandId: brand.id, type: 'dataset' } };
    const recordType = sinon.stub().resolves({ integrationStatus: { roles: ['Reviewer'], action } });
    const role = sinon.stub().withArgs(brand, 'Reviewer').returns({ id: 'local-role' });
    const summary = sinon.stub().resolves([]);
    const figshareStatus = sinon.stub().resolves({ integrationName: 'figshare' });
    const canView = sinon.stub().resolves(true);
    const views = new RecordAuditViews({
      records: { getMeta: async () => record },
      recordType, role, canView, figshareStatus,
      configuration: () => ({}),
      integrations: { getStatusSummaryWithOutcomes: summary },
    } as unknown as RecordAuditViewsInput);
    return { views, record, recordType, role, summary, figshareStatus, canView };
  }

  it('uses the current brand and type and keeps configured actions authoritative', async () => {
    const { views, recordType, summary, figshareStatus } = fixture('publish');
    await views.integrationStatus(brand, actor, 'record', { integrationName: 'figshare', integrationAction: 'other' });
    assert.deepEqual(recordType.firstCall.args, [brand, 'dataset']);
    const [params] = summary.firstCall.args;
    assert.equal(params.brandId, brand.id);
    assert.equal(params.integrationAction, 'publish');
    assert.equal(params.integrationName, 'figshare');
    assert.equal(figshareStatus.callCount, 0);
  });

  it('requires record access, matching brand and a role resolved in that brand', async () => {
    const { views, record, role, canView, summary, figshareStatus } = fixture();
    const read = () => views.integrationStatus(brand, actor, 'record', {});
    record.metaMetadata.brandId = 'other';
    await assert.rejects(read, { status: 403 });
    record.metaMetadata.brandId = brand.id;
    canView.resolves(false);
    await assert.rejects(read, { status: 403 });
    canView.resolves(true);
    role.returns({ id: 'other-role' });
    await assert.rejects(read, { status: 403 });
    await assert.rejects(views.integrationAudit(brand, actor, 'record', {}), { status: 403 });
    assert.equal(summary.callCount, 0);
    assert.equal(figshareStatus.callCount, 0);
  });

  it('includes live status only for matching integrations', async () => {
    const { views, figshareStatus } = fixture();
    await views.integrationStatus(brand, actor, 'record', { integrationName: 'doi' });
    assert.equal(figshareStatus.callCount, 0);
    const result = await views.integrationStatus(brand, actor, 'record', { integrationName: 'doi, Figshare' });
    assert.equal(result.integrations[0].integrationName, 'figshare');
  });

  for (const waitingReason of ['review', 'publication_confirmation']) {
    it(`reports rejected publication while waiting for ${waitingReason}`, () => {
      const state = { status: 'waiting', waitingReason, publish: { outcome: 'rejected' } } as FigshareSyncModel;
      const summary = summarizeFigshareStatus('record', {}, state);
      assert.equal(summary?.outcome?.state, 'publication_rejected');
      assert.equal(summary?.status, 'pending');
    });
  }

  it('gives safe guidance when draft creation is unconfirmed', () => {
    const state = { status: 'failed', create: {}, error: { message: 'provider detail' } } as FigshareSyncModel;
    const summary = summarizeFigshareStatus('record', {}, state);
    assert.equal(summary?.message,
      'Figshare draft creation could not be confirmed. Contact your repository administrator before creating another draft.');
  });
});
