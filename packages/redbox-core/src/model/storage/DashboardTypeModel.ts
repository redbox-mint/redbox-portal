import type { BrandingModel } from './BrandingModel.js';
import type { DashboardTableConfig } from '../../config/workflow.config.js';
export interface DashboardTypeModel {
  key: string;
  name: string;
  branding: BrandingModel;
  description?: string;
  formatRules: Record<string, unknown>;
  tableConfig: DashboardTableConfig;
  searchable: boolean;
  system: boolean;
}
