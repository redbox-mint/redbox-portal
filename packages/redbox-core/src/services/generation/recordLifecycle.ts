import type { RecordModel } from '../../model/storage/RecordModel';

/** A restore can leave an active record with a recovery marker. Generation must
 * exclude that incarnation even when ordinary record access is allowed. */
export function excludesGenerationByLifecycle(record: RecordModel): boolean {
  const meta = record.metaMetadata;
  return Boolean(
    record.lifecycleState || record.lifecycleOperationId ||
    Reflect.get(record, 'deletedRecordMetadata') || Reflect.get(record, 'deleted') ||
    Reflect.get(meta, 'deleted') || Reflect.get(meta, 'isDeleted')
  );
}
