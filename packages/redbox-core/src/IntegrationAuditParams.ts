import { IntegrationAuditStatus } from './model/storage/IntegrationAuditModel';

export class IntegrationAuditParams {
  oid: string = '';
  brandId?: string;
  status?: IntegrationAuditStatus;
  integrationName?: string;
  integrationAction?: string;
  dateFrom?: Date | null;
  dateTo?: Date | null;
  page?: number;
  pageSize?: number;
}
