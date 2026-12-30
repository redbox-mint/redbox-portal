import { isRecordRevision } from '@researchdatabox/sails-ng-common';
import { createRecordSaveContext, type RecordSaveContext, type RecordSaveResponse } from '../RecordSaveResponse.js';

type CreatedRecord = { oid: string; brandId: string; harvestId: string };
const pending = new WeakMap<RecordSaveContext, CreatedRecord>();

/** Only the original frozen context carries authority. A copied context or an internal route alone cannot grant it. */
export function trackedCreateRollbackContext(
  created: RecordSaveResponse,
  brandId: string,
  harvestId: string
): RecordSaveContext {
  // The response reload can already reflect another writer. Use the revision committed by this save.
  const expectedRevision = created.concurrency?.savedRevision;
  if (!created.wasPersisted() || !created.oid || !brandId || !harvestId || !isRecordRevision(expectedRevision)) {
    throw new Error('Cannot roll back a tracked creation without its committed identity and revision.');
  }
  const context = createRecordSaveContext({
    routeFamily: 'internal',
    operation: 'delete',
    concurrency: { entityTagSupplied: false, resolution: 'internal', expectedRevision },
  });
  pending.set(context, { oid: created.oid, brandId, harvestId });
  return context;
}

export function consumeTrackedCreateRollback(context?: RecordSaveContext): CreatedRecord | undefined {
  if (!context) return undefined;
  const created = pending.get(context);
  pending.delete(context);
  return created;
}
