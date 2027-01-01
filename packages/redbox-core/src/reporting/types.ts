import type { BrandingModel, RoleModel, UserModel } from '../model/storage/index.js';
import type { ReportingQuery, ReportingStorageQuery } from './query.js';

export type ReportingUser = Record<string, unknown> &
  Pick<UserModel, 'id' | 'username' | 'type' | 'roles'> &
  Partial<Pick<UserModel, 'loginDisabled' | 'effectiveLoginDisabled' | 'accountLinkState' | 'linkedPrimaryUserId'>>;
export interface ReportingPrincipal {
  readonly brand: BrandingModel;
  readonly user: ReportingUser;
  readonly roles: RoleModel[];
}
export type {
  ReportingOperation,
  ReportingFieldDefinition,
  ReportingFieldOverride,
  RecordTypeReportingConfig,
  ReportingLimits,
} from '../config/recordTypeReporting.js';
import type { ReportingFieldDefinition, ReportingLimits } from '../config/recordTypeReporting.js';
export interface ReportingSchema {
  recordType: string;
  fields: Array<Omit<ReportingFieldDefinition, 'path' | 'tokens' | 'catalogueId' | 'allowedRoles' | 'enabled'>>;
  limits: ReportingLimits;
  dateSemantics: string;
  metadataFormCoverage: string[];
  schemaRevision?: string;
  workflowStageCoverage?: string[];
}
export type ReportingValue = string | number | boolean | null | ReportingValue[];
export interface ReportingRecord {
  oid: string;
  recordType: string;
  fields: Record<string, ReportingValue>;
}
export interface ReportingPage<T> {
  total: number | null;
  returned: number;
  /** Null means completeness cannot be established safely from the search index. */
  truncated: boolean | null;
  offset: number;
  items: T[];
}
export interface ReportingGroup {
  dimensions: Record<string, ReportingValue>;
  metrics: Record<string, number | null>;
}
export type ReportingResult =
  { count: number } | ReportingPage<ReportingGroup> | ReportingPage<ReportingRecord> | ReportingRecord;
export interface ReportingProvider {
  /** Provider must independently validate the principal, registry, query and authorization. */
  executeReporting(
    principal: ReportingPrincipal,
    query: ReportingStorageQuery
  ): Promise<{ count: number } | ReportingPage<ReportingGroup> | ReportingPage<string>>;
}
export interface ReportingApi {
  getReportingSchema(
    principal: ReportingPrincipal,
    input: { recordType: string },
    audit?: ReportingAuditContext
  ): Promise<ReportingSchema>;
  execute(
    principal: ReportingPrincipal,
    input: ReportingQuery,
    audit?: ReportingAuditContext
  ): Promise<ReportingResult>;
}
export interface ReportingAuditContext {
  channel: 'direct' | 'rest' | 'mcp';
  tool?:
    | 'get_reporting_schema'
    | 'count_records'
    | 'group_records'
    | 'time_series'
    | 'search_records'
    | 'get_record'
    | 'list_records';
}
export class ReportingError extends Error {
  constructor(
    public readonly code:
      'INVALID_QUERY' | 'AUTHENTICATION_REQUIRED' | 'FORBIDDEN' | 'NOT_FOUND' | 'UNAVAILABLE' | 'LIMIT_EXCEEDED'
  ) {
    super(code);
    this.name = 'ReportingError';
  }
}
