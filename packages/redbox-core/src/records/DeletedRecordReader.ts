import _ from 'lodash';
import type { StorageService } from '../StorageService';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { DeletedRecordModel } from '../model/storage/DeletedRecordModel';
import type { RecordModel } from '../model/storage/RecordModel';

function publicLifecycle(value: unknown) {
  if (!value || typeof value !== 'object') return undefined;
  const { kind, attempts, startedAt, updatedAt, errorCode } = value as Record<string, unknown>;
  return {
    ...(typeof kind === 'string' ? { kind } : {}),
    ...(typeof attempts === 'number' ? { attempts } : {}),
    ...(typeof startedAt === 'string' ? { startedAt } : {}),
    ...(typeof updatedAt === 'string' ? { updatedAt } : {}),
    ...(typeof errorCode === 'string' && errorCode ? { errorCode } : {}),
  };
}

export class DeletedRecordReader {
  public constructor(private readonly storageService: Pick<StorageService, 'getTombstone' | 'getDeletedRecordMeta'>) {}

  async getDeletedRecordMeta(oid: string, brand?: BrandingModel): Promise<RecordModel | null> {
    if (typeof oid !== 'string' || !oid.trim()) return null;
    const brandId = brand?.id;
    if (brand !== undefined && (typeof brandId !== 'string' || !brandId || brandId.trim() !== brandId)) return null;

    let tombstone: DeletedRecordModel | null = null;
    let source: RecordModel | null;
    const { getTombstone } = this.storageService;
    if (typeof getTombstone === 'function') {
      tombstone = await getTombstone.call(this.storageService, brand, oid);
      if (!tombstone || tombstone.redboxOid !== oid) return null;
      source = tombstone.deletedRecordMetadata;
    } else {
      source = await this.storageService.getDeletedRecordMeta(oid);
    }
    if (!source) return null;

    // Identity can come from non-enumerable properties or provider getters.
    // Capture it once and copy only own enumerable data for everything else.
    const { redboxOid, metaMetadata, ...fields } = source;
    if (redboxOid !== oid) return null;
    const { brandId: embedded, ...metaFields } = metaMetadata ?? {};
    if (brandId !== undefined) {
      const wrapper = tombstone?.brandId;
      if (wrapper === undefined && embedded === undefined) return null;
      if (wrapper !== undefined && wrapper !== brandId) return null;
      if (embedded !== undefined && embedded !== brandId) return null;
    }

    const lifecycle = publicLifecycle(tombstone ? tombstone.lifecycleOperation : fields.lifecycle);
    const state = tombstone ? tombstone.lifecycleState : fields.lifecycleState;
    delete fields.lifecycle;
    delete fields.lifecycleState;
    delete fields.lifecycleOperation;
    delete fields.lifecycleOperationId;

    return _.cloneDeep({
      ...fields,
      redboxOid,
      ...(metaMetadata !== undefined ? { metaMetadata: { ...metaFields, brandId: embedded } } : {}),
      ...(tombstone ? { revision: tombstone.revision } : {}),
      ...(typeof state === 'string' ? { lifecycleState: state } : {}),
      ...(lifecycle ? { lifecycle } : {}),
    } as RecordModel);
  }
}
