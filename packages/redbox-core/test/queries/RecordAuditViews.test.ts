import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { RecordAuditViews, type RecordAuditViewsInput } from '../../src/queries/RecordAuditViews';
import { resolveFigsharePublishingConfigData, summarizeFigshareStatus } from '../../src/queries/FigshareStatus';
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
      assert.equal(summary?.outcome?.labelKey, '@figshare-live-publication_rejected');
      assert.equal(summary?.outcome?.severity, 'pending');
      assert.equal(summary?.message, undefined);
    });
  }

  it('keeps failed and repair diagnostics private even after binding a draft', async () => {
    for (const status of ['failed', 'repair_required'] as const) {
      const state = {
        status, create: { token: 'private-token' }, binding: { articleId: '42', accountId: 'private-account' },
        error: { message: 'private-provider-response' },
      } as unknown as FigshareSyncModel;
      const live = summarizeFigshareStatus('record', {}, state);
      const { views, summary, figshareStatus } = fixture();
      summary.resolves([{ integrationName: 'Figshare', message: 'private-stale' }]);
      figshareStatus.resolves(live);
      const result = await views.integrationStatus(brand, actor, 'record', {});
      assert.deepEqual(result.integrations, [live]);
      assert.equal(live?.status, 'failed');
      assert.deepEqual(live?.outcome, { state: status, severity: 'error', labelKey: '@figshare-live-' + status });
      assert.equal(live?.keyResult?.articleId, '42');
      assert.equal(live?.message, status === 'repair_required'
        ? 'Figshare synchronisation needs repair. Contact your repository administrator.'
        : 'Figshare synchronisation failed. Contact your repository administrator.');
      assert.doesNotMatch(JSON.stringify(result), /private-/);
    }
  });

  it('prioritizes computed configuration failures over queued work without echoing stored diagnostics', () => {
    const config = resolveFigsharePublishingConfigData({
      figsharePublishing: {
        enabled: true, processingError: 'private-injected', processing: { enabled: true, cleanupMs: 1000 },
        queue: { publishAfterUploadDelay: 'private-delay' }, connection: { token: 'private-token' },
      },
    }, { enabled: false, mode: 'live' }, 'test', { requireToken: false });
    const record = { figshareSyncIntent: { pending: true, readiness: 'ready', generation: 2 } };
    const state = { status: 'failed', nextActionAt: 123, importedGeneration: 1 } as unknown as FigshareSyncModel;
    const live = summarizeFigshareStatus('record', record, state, config?.processingError);
    assert.equal(live?.status, 'failed');
    assert.equal(live?.outcome?.state, 'configuration_error');
    assert.equal(live?.keyResult?.nextCheckAt, undefined);
    assert.match(live?.message ?? '', /processing\.observationMs/);
    assert.doesNotMatch(JSON.stringify(live), /private-/);
    assert.equal(summarizeFigshareStatus('record', record, state)?.outcome?.state, 'queued');
    assert.equal(summarizeFigshareStatus('record', {}, null, config?.processingError), null);
    const disabled = resolveFigsharePublishingConfigData({
      figsharePublishing: { enabled: true, processingError: 'private-injected', processing: { enabled: false } },
    }, { enabled: false, mode: 'live' }, 'test', { requireToken: false });
    assert.equal(disabled?.processingError, undefined);
  });

  it('gives safe guidance when draft creation is unconfirmed', () => {
    const state = { status: 'failed', create: {}, error: { message: 'provider detail' } } as FigshareSyncModel;
    const summary = summarizeFigshareStatus('record', {}, state);
    assert.equal(summary?.message,
      'Figshare draft creation could not be confirmed. Contact your repository administrator before creating another draft.');
  });
});
