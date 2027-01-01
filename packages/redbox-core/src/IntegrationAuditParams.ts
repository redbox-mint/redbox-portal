import type { IntegrationAuditStatus } from './model/storage/IntegrationAuditModel.js';

export class IntegrationAuditParams {
  oid: string = '';
  brandId?: string;
  integrationAction?: string;
  status?: IntegrationAuditStatus;
  integrationName?: string;
  dateFrom?: Date | null;
  dateTo?: Date | null;
  page?: number;
  pageSize?: number;
}
