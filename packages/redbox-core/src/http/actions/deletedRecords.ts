import { bulkDeletedRecordsBody, type bulkDeletedRecordsResponse } from '../../api-routes/groups/deleted-records.js';
import type { z } from '../../api-routes/zod-openapi.js';
import { BrandingModel } from '../../model/storage/BrandingModel.js';
import { parsePublicRecordConcurrencyRequest } from '../../RecordHttpConcurrency.js';
import { createRecordSaveContext } from '../../RecordSaveResponse.js';
import type { RecordsService } from '../../RecordsService.js';
import { administratorRefusal, userFromActor } from '../actors.js';
import { referenceData, referenceErrors, type ReferenceRequest } from './reference.js';

export async function bulkDeletedRecords(
  records: Pick<RecordsService, 'getDeletedRecordMeta' | 'hasEditAccess' | 'restoreRecord' | 'destroyDeletedRecord'>,
  request: ReferenceRequest,
  sessionUserId?: string
) {
  const { actor, brand: snapshot, portal } = request.context;
  const refusal = administratorRefusal(actor, snapshot.id);
  if (refusal) return referenceErrors(request, refusal.status, [{ detail: refusal.detail }]);
  if (!actor || request.headers?.authorization !== undefined || sessionUserId !== actor.id)
    return referenceErrors(request, 403, [{ detail: 'Administrator session required' }]);

  // Validate the entire, unprojected batch before dispatching even the first item.
  const parsed = bulkDeletedRecordsBody.safeParse(request.body);
  if (!parsed.success) return referenceErrors(request, 400, [{ detail: 'Invalid deleted record batch' }]);
  const { action, items } = parsed.data;
  const brand = Object.assign(new BrandingModel(), snapshot);
  const user = userFromActor(actor);
  const results: z.infer<typeof bulkDeletedRecordsResponse>['results'] = [];
  for (const { oid, entityTag } of items) {
    try {
      const deleted = await records.getDeletedRecordMeta(oid, brand);
      if (
        !deleted ||
        deleted.metaMetadata?.brandId !== brand.id ||
        !records.hasEditAccess(
          brand,
          user,
          user.roles.map(({ ...role }) => role),
          deleted
        )
      ) {
        results.push({ oid, status: 'failed', reason: 'not-found-or-forbidden' });
        continue;
      }
      const tag = parsePublicRecordConcurrencyRequest({ 'if-match': entityTag }, oid);
      if (!tag.valid || !tag.context.entityTagSupplied) {
        results.push({ oid, status: 'failed', reason: 'invalid-precondition' });
        continue;
      }
      const context = createRecordSaveContext({
        routeFamily: 'browser',
        operation: action === 'restore' ? 'restore' : 'purge',
        portal,
        concurrency: tag.context,
      });
      const { ...recordUser } = user;
      const result =
        action === 'restore'
          ? await records.restoreRecord(oid, recordUser, brand, context)
          : await records.destroyDeletedRecord(oid, recordUser, brand, context);
      if (result.outcome === 'unknown') results.push({ oid, status: 'unknown', reason: 'outcome-unknown' });
      else if (result.wasPersisted()) results.push({ oid, status: 'succeeded', reason: 'completed' });
      else
        results.push({
          oid,
          status: 'failed',
          reason: result.problems.some(problem => problem.kind === 'conflict') ? 'record-changed' : 'unsuccessful',
        });
    } catch {
      // A provider can fail after committing. Never advertise a safe retry or return private details.
      results.push({ oid, status: 'unknown', reason: 'outcome-unknown' });
    }
  }
  return referenceData(request, { results });
}
