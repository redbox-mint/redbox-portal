import { RecordPageDto, RecordPropViewMetaDto } from './record.model.js';
import type { FieldDescription, EditorDiagnostic } from './schema-assist.model.js';
import type { NamedQueryDescription } from './named-query-assist.model.js';

export interface ReportFilterDto {
  type: string;
  paramName: string;
  message: string;
  property: string;
}

export class ReportDto {
  title: string;
  name: string;
  reportSource?: 'database' | 'solr';
  querySource?: 'database' | 'graphql' | 'solr';
  exportMaxRows?: number;
  databaseQuery?: { queryName: string } | null;
  filter: ReportFilterDto[];
  columns: RecordPropViewMetaDto[];
  constructor() {
    this.title = '';
    this.name = '';
    this.filter = [];
    this.columns = [];
  }
}

export interface ReportConfigFilterDatabaseDto {
  fromProperty: string;
  toProperty: string;
}

export interface ReportConfigFilterDto {
  type: string;
  paramName: string;
  message: string;
  property: string;
  database?: ReportConfigFilterDatabaseDto | null;
}

export interface ReportConfigColumnDto {
  format?: 'text' | 'date' | 'datetime';
  valueLabels?: { value: string; label: string }[];
  label: string;
  property: string;
  hide?: boolean;
  exportTemplate?: string;
  template?: string;
  multivalue?: boolean;
}

export interface ReportConfigDatabaseQueryDto {
  queryName: string;
  queryVersion?: string;
}

export interface ReportConfigSolrQueryDto {
  baseQuery: string;
  searchCore: string;
}

export interface ReportConfigDto {
  name: string;
  title: string;
  reportSource: 'database' | 'solr';
  databaseQuery: ReportConfigDatabaseQueryDto | null;
  solrQuery: ReportConfigSolrQueryDto | null;
  filter: ReportConfigFilterDto[];
  columns: ReportConfigColumnDto[];
  readOnly: boolean;
  readOnlyReason?: string;
  canEdit: boolean;
  canDelete: boolean;
  canPreview: boolean;
}

export interface ReportConfigPreviewDto extends ReportResultDto {
  records: Record<string, unknown>[];
  success: boolean;
  valid: boolean;
  diagnostics: EditorDiagnostic[];
  /** Same order as records and configured columns, including hidden/export columns. */
  renderedRows: Array<{
    cells: Array<{
      /** Untrusted rendered HTML. Use Angular [innerHTML], exactly like the live report; never bypass its sanitizer. */
      untrustedDisplayHtml: string;
      /** Actual CSV-cast cell text, with formula protection, before CSV quoting. */
      export: string;
    }>;
  }>;
  /** False for legacy saved queries whose Waterline/hook reads cannot enforce a DB deadline. */
  deadlineEnforced: boolean;
  truncated: boolean;
  truncationReasons: Array<'rows' | 'bytes'>;
  limits: { rows: number; responseBytes: number; inputBytes: number; timeMs: number };
}

export interface ReportConfigValidation {
  valid: boolean;
  diagnostics: EditorDiagnostic[];
}

/** Extends the saved-query DTO; property/multivalue select an ephemeral column context. */
export interface ReportNamedQueryDescription extends Omit<NamedQueryDescription, 'source'> {
  source?: 'database' | 'graphql';
  queryVersion?: string;
  compatibleQueryVersions?: string[];
  sourceSavedQuery?: { id: string; name: string };
  sourceExplorerUrl?: string;
  templateContexts: { display: FieldDescription; csv: FieldDescription };
}
/**
 * Users of Record Table must extend RecordPage model
 */
export interface ReportResultDto extends RecordPageDto {
  recordsPerPage: number;
  pagination?: { mode: 'cursor'; hasNextPage: boolean; nextCursor: string | null; start: number };
}
