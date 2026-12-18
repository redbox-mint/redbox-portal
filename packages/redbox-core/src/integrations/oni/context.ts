import type { OniRecordModel, OniRunContext } from '../../services/oni-v2/types';

import { resolveBrandId } from './config';

export function createRunContext(
  brandName: string,
  record: OniRecordModel,
  oid: string,
  siteName: string,
  jobId?: string,
  triggerSource: string = 'exportDataset'
): OniRunContext {
  return {
    recordOid: oid,
    brandId: resolveBrandId(record),
    brandName,
    siteName,
    correlationId: jobId ?? `${oid}:${siteName}`,
    triggerSource,
  };
}
