import { GraphQLError } from 'graphql';
import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { RecordModel } from '../model/storage/RecordModel.js';

export interface ReadCaller {
  readonly brand: BrandingModel;
  readonly portal: string;
  readonly user: Record<string, unknown>;
  readonly roles: object[];
}

export interface ReadPorts {
  readonly getRecord: (oid: string) => Promise<RecordModel | null | undefined>;
  readonly hasViewAccess: (caller: ReadCaller, record: RecordModel) => boolean | Promise<boolean>;
}

/** Preserve the REST service override, brand check and viewer/editor authorization. */
export async function readAuthorizedRecord(
  ports: ReadPorts,
  caller: ReadCaller,
  oid: string,
  strictStorage = false
): Promise<RecordModel> {
  let record: RecordModel | null | undefined;
  try {
    record = await ports.getRecord(oid);
  } catch {
    if (strictStorage)
      throw new GraphQLError('Record storage is unavailable.', { extensions: { code: 'STORAGE_UNAVAILABLE' } });
    throw new GraphQLError('Record was not found.', { extensions: { code: 'NOT_FOUND' } });
  }
  if (
    !record ||
    !caller.brand.id ||
    String(record.metaMetadata?.brandId ?? '').trim() !== String(caller.brand.id).trim()
  ) {
    throw new GraphQLError('Record was not found.', { extensions: { code: 'NOT_FOUND' } });
  }
  if (!(await ports.hasViewAccess(caller, record))) {
    throw new GraphQLError('Record read is denied.', { extensions: { code: 'FORBIDDEN' } });
  }
  return record;
}
