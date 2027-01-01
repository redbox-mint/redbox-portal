import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { agendaQueue } from '../../../src/config/agendaQueue.config.js';
import { figshareVocabularyApiRoutes } from '../../../src/api-routes/groups/figshare-vocabulary.js';
import { listVocabularyRoute } from '../../../src/api-routes/groups/vocabulary.js';
import { getCacheEntryRepository } from '../../../src/persistence/cache/runtime.js';
import { withCacheClaim } from '../../../src/persistence/cache/claims.js';
import { getVocabularyRepositories } from '../../../src/persistence/vocabulary/runtime.js';
import { integrationProviderFixture } from './integrationProviderFixture.js';
import { session, wire } from './mutationDifferentialSupport.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';

describe('Figshare source administration and scheduled mirrors on the production host', function () {
  this.timeout(120000);
  it('serializes brand-scoped edits, manual apply and recurring mirror updates', async () => {
    const provider = await integrationProviderFixture();
    try {
      const f = await referenceProductionFixture(true, undefined, undefined, {
        declarations: [...figshareVocabularyApiRoutes, listVocabularyRoute],
        configuration: provider.configuration,
      });
      try {
        const login = await session(f);
        const ctx = { brandId: f.brand.id, userId: 'pilot-admin' };
        const figshare = f.portal.providers.figshareVocabulary.get();
        const repository = getVocabularyRepositories(f.owner);
        const cache = getCacheEntryRepository(f.owner);
        const initial = await figshare.createPreview(
          {
            scope: 'public',
            taxonomyId: '10',
            createLocalClone: true,
            localCloneName: 'Local clone',
          },
          ctx
        );
        const { sourceId } = await figshare.applyPreview(initial.runId, { remoteHash: initial.remoteHash }, ctx);
        const id = new ObjectId(sourceId);
        const collection = f.client.db().collection('figsharevocabularysource');
        await collection.updateOne({ _id: id }, { $unset: { syncSchedule: '', settingsRevision: '' } });
        const base = f.url + '/default/rdmp/api/figshare-vocabularies/sources/';
        const headers = {
          ...login,
          Origin: referenceOrigin,
          'Content-Type': 'application/json',
          'X-ReDBox-Api-Version': '2.0',
        };
        const draft = {
          expectedRevision: 0,
          displayName: 'Renamed',
          scope: 'public',
          archived: false,
          syncSchedule: 'daily',
        };
        const update = (changes = {}, auth: Record<string, string> = headers, target = sourceId) =>
          wire(base + target, 'PUT', auth, JSON.stringify({ ...draft, ...changes }));
        const original = await wire(base + sourceId, 'GET', headers);
        assert.equal(original.status, 200, original.text);
        assert.equal(JSON.parse(original.text).data.settingsRevision, 0);
        assert.equal(JSON.parse(original.text).data.syncSchedule, 'manual');
        assert.equal((await update({}, { ...headers, 'X-CSRF-Token': '' })).status, 403);
        assert.equal((await update({}, { ...headers, Authorization: 'Bearer pilot-api-token' })).status, 403);
        for (const invalid of [
          { displayName: ' ' },
          { displayName: '<script>' },
          { expectedRevision: -1 },
          { syncSchedule: 'every minute' },
          { expectedRevision: '0' },
          { archived: 'false' },
          { connectionKey: 'other' },
        ])
          assert.equal((await update(invalid)).status, 400, JSON.stringify(invalid));
        const foreign = await repository.createSource({
          branding: f.otherBrand.id,
          vocabulary: new ObjectId().toHexString(),
          scope: 'public',
          taxonomyId: '10',
          displayName: 'Other',
          createdBy: 'admin',
          updatedBy: 'admin',
        });
        assert.equal((await update({}, headers, foreign.id)).status, 404);
        const result = await update();
        assert.equal(result.status, 200, result.text);
        const saved = JSON.parse(result.text).data;
        assert.equal(saved.settingsRevision, 1);
        assert.equal(saved.syncSchedule, 'daily');
        assert.ok(Math.abs(Date.parse(saved.nextSyncAt) - Date.now() - 86400000) < 10000);
        assert.equal((await update()).status, 409);
        assert.equal((await update({ expectedRevision: 1, scope: 'account' })).status, 422);
        const rename = await update({ expectedRevision: 1, displayName: 'Second' });
        assert.equal(JSON.parse(rename.text).data.nextSyncAt, saved.nextSyncAt);
        const due = '2020-01-01T00:00:00.000Z';
        await repository.reviseSource(sourceId, { nextSyncAt: due });
        const preview = await figshare.createPreview({ scope: 'public', taxonomyId: '10', sourceId }, ctx);
        const claim = `figshare-vocabulary-sync:${ctx.brandId}:public:10`;
        provider.reset();
        await withCacheClaim(cache, claim, ctx.brandId, async () => {
          assert.equal((await update({ expectedRevision: 2 })).status, 409);
          await assert.rejects(figshare.applyPreview(preview.runId, { remoteHash: preview.remoteHash }, ctx), {
            code: 'stale-preview',
          });
          await figshare.scheduledSyncJob();
          assert.equal(provider.calls.length, 0);
        });
        const count = await repository.countCrosswalks({ figshareSource: sourceId });
        await figshare.scheduledSyncJob();
        const synced = await repository.getSource({ id: sourceId });
        assert.equal(synced?.lastScheduleStatus, 'succeeded');
        assert.ok(synced.lastScheduleAttemptAt);
        assert.equal(synced.settingsRevision, 2);
        assert.equal(await repository.countCrosswalks({ figshareSource: sourceId }), count);
        assert.equal(await cache.findByName(claim), null);
        provider.reset();
        await figshare.scheduledSyncJob();
        assert.equal(provider.calls.length, 0);
        await repository.reviseSource(sourceId, { nextSyncAt: due });
        provider.setMode('upstream-error');
        await figshare.scheduledSyncJob();
        const failed = await repository.getSource({ id: sourceId });
        assert.equal(failed?.lastScheduleStatus, 'failed');
        assert.ok(failed.nextSyncAt && failed.nextSyncAt > due);
        assert(!JSON.stringify(failed).includes('provider-password-token-marker'));
        assert.equal(await cache.findByName(claim), null);
        const weekly = await update({ expectedRevision: 2, syncSchedule: 'weekly' });
        assert.ok(Math.abs(Date.parse(JSON.parse(weekly.text).data.nextSyncAt) - Date.now() - 7 * 86400000) < 10000);
        const archived = await update({ expectedRevision: 3, archived: true });
        assert.equal(JSON.parse(archived.text).data.nextSyncAt, null);
        const manual = await update({ expectedRevision: 4, syncSchedule: 'manual' });
        assert.equal(JSON.parse(manual.text).data.nextSyncAt, null);
        const syncedAt = '2025-01-01T00:00:00.000Z';
        await repository.createVocabulary({
          branding: f.brand.id,
          name: 'RVA',
          slug: 'rva',
          source: 'rva',
          sourceId: '225',
          lastSyncedAt: syncedAt,
        });
        const vocabularies = await wire(f.url + '/default/rdmp/api/vocabulary?source=rva', 'GET', headers);
        assert.equal(vocabularies.status, 200, vocabularies.text);
        assert.equal(JSON.parse(vocabularies.text).data.records[0].lastSyncedAt, syncedAt);
      } finally {
        await f.close();
      }
    } finally {
      await provider.close();
    }
  });

  it('registers the recurring worker with a five minute interval', () => {
    const job = agendaQueue.jobs['Figshare-Vocabulary-Schedules'];
    assert.equal(job.fnName, 'figsharevocabularyservice.scheduledSyncJob');
    assert.equal(job.backend, 'mongodb');
    assert.deepEqual(job.schedule, { method: 'every', intervalOrSchedule: '5 minutes', opts: { skipImmediate: true } });
    assert.equal(job.options?.concurrency, 1);
  });
});
