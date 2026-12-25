import type { ReportingApi } from '@researchdatabox/redbox-core/dist/reporting/types';
import { McpAuthenticator } from './auth';
import type { McpConfig } from './settings';
import { reportingMcpHttpHandler as transport } from './transport';

/** Retain the comparison hook's optional resolver. */
export function reportingMcpHttpHandler(
  config: McpConfig,
  reporting: ReportingApi,
  auth = new McpAuthenticator(config),
  audit: (event: Record<string, unknown>) => void = () => {}
) {
  return transport(config, reporting, auth, audit);
}
