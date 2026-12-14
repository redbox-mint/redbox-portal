import type { OniRecordModel, OniRunContext } from './types';
import { getBrandName, resolveBrandId } from './config';

export function createRunContext(
  record: OniRecordModel,
  oid: string,
  siteName: string,
  jobId?: string,
  triggerSource: string = 'exportDataset'
): OniRunContext {
  return {
    recordOid: oid,
    brandId: resolveBrandId(record),
    brandName: getBrandName(record),
    siteName,
    correlationId: jobId ?? `${oid}:${siteName}`,
    triggerSource,
  };
}
