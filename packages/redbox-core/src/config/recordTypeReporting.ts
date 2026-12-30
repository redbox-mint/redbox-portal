/** Data-only configuration used by the portal schema generator. */
export type ReportingOperation = 'filter' | 'group' | 'histogram' | 'sum' | 'average' | 'read';
export interface ReportingFieldDefinition {
  id: string;
  label: string;
  description?: string;
  /** Trusted configuration only. Never included in public schema/results. */
  path: string;
  tokens?: readonly string[];
  catalogueId?: string;
  type: 'category' | 'date' | 'boolean' | 'number' | 'text';
  operations: ReportingOperation[];
  array?: boolean;
  enabled?: boolean;
  allowedRoles?: string[];
}
export type ReportingFieldOverride = Partial<
  Pick<ReportingFieldDefinition, 'id' | 'label' | 'description' | 'type' | 'operations' | 'enabled' | 'allowedRoles'>
>;
export interface RecordTypeReportingConfig {
  enabled: boolean;
  allowedRoles: string[];
  source?: 'explicit' | 'catalogue';
  /** Catalogue mode defaults to allowlist; an empty list exposes no fields. */
  exposure?: 'all-safe' | 'allowlist';
  workflowStages?: string[];
  include?: string[];
  exclude?: string[];
  overrides?: Record<string, ReportingFieldOverride>;
  includeConditionalReadFields?: boolean;
  /** Explicit authoritative forms covered by metadata analytics. */
  forms?: string[];
  searchCore?: string;
  /** Opt in only after verifying every indexed field is visible to all allowed reporting roles. */
  searchFullTextVisibleToAllReportingRoles?: boolean;
  fields?: ReportingFieldDefinition[];
}
export interface ReportingLimits {
  maxPageSize: number;
  maxGroups: number;
  maxOffset: number;
  maxFilters: number;
  maxGroupDimensions: number;
  maxDateRangeDays: number;
  aggregationTimeoutMs: number;
  maxSearchResults: number;
  maxOutputBytes: number;
}
