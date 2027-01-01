import type { ReportConfig } from '../config/ReportConfig.js';

export interface ReportModel extends ReportConfig {
  id: string;
  name: string;
}
