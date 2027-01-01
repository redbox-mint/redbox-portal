import { z } from 'zod';
import { DateTime } from 'luxon';
import { validReportingOperations } from './catalogue.js';
import { fieldTokens, isMetadataField, isReportingFieldPath, reportingTokensSchema, viewPath } from './field-path.js';
import type { VisibilityByPath } from './visibility.js';
import type { CatalogueVariant } from '../record-catalogue/types.js';
import { reportingLimitsSchema, type ReportingConfig } from '../config/reporting.config.js';
import type { RecordTypeConfig } from '../config/recordtype.config.js';
import { assertReportingPrincipal, recordRoleNames } from './authorization.js';
import { reportingIdSchema, reportingQuerySchema, type ReportingQuery, type ReportingFilter } from './query.js';
import {
  ReportingError,
  type ReportingFieldDefinition,
  type ReportingPrincipal,
  type ReportingLimits,
  type RecordTypeReportingConfig,
} from './types.js';

const label = z.string().min(1).max(200);
const description = z.string().max(1000);
const type = z.enum(['category', 'date', 'boolean', 'number', 'text']);
const operations = z
  .array(z.enum(['filter', 'group', 'histogram', 'sum', 'average', 'read']))
  .min(1)
  .max(6);
const allowedRoles = z.array(z.string().min(1)).max(100);
const fieldSchema = z
  .strictObject({
    id: reportingIdSchema,
    label,
    description: description.optional(),
    path: z.string().min(1).max(8192),
    tokens: reportingTokensSchema.optional(),
    type,
    operations,
    array: z.boolean().optional(),
    enabled: z.boolean().optional(),
    allowedRoles: allowedRoles.optional(),
  })
  .refine(isReportingFieldPath)
  .refine(validReportingOperations);

const selector = z
  .string()
  .max(8192)
  .regex(/^(?:metadata:\/[\s\S]*|record:[A-Za-z][A-Za-z0-9]*)$/)
  .refine(value => !value.includes('\0') && !/~(?![01])/u.test(value));
const fieldOverrideSchema = z.strictObject({
  id: reportingIdSchema.optional(),
  label: label.optional(),
  description: description.optional(),
  type: type.optional(),
  operations: operations.optional(),
  enabled: z.boolean().optional(),
  allowedRoles: allowedRoles.optional(),
});
const configSchema = z
  .strictObject({
    enabled: z.boolean(),
    allowedRoles: allowedRoles.min(1),
    forms: z.array(z.string().min(1).max(128)).max(50).optional(),
    searchCore: reportingIdSchema.optional(),
    searchFullTextVisibleToAllReportingRoles: z.boolean().optional(),
    source: z.enum(['explicit', 'catalogue']).default('explicit'),
    exposure: z.enum(['all-safe', 'allowlist']).optional(),
    workflowStages: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(100)
      .refine(stages => new Set(stages).size === stages.length)
      .optional(),
    include: z.array(selector).max(1000).optional(),
    exclude: z.array(selector).max(1000).optional(),
    overrides: z
      .record(selector, fieldOverrideSchema)
      .refine(value => Object.keys(value).length <= 200)
      .optional(),
    includeConditionalReadFields: z.boolean().optional(),
    fields: z.array(fieldSchema).max(100).optional(),
  })
  .refine(config => {
    if (config.source === 'catalogue') return config.fields === undefined && config.forms === undefined;
    return (
      config.fields &&
      new Set(config.fields.map(field => field.id)).size === config.fields.length &&
      config.exposure === undefined &&
      config.workflowStages === undefined &&
      !config.include &&
      !config.exclude &&
      !config.overrides
    );
  });

export interface ReportingRegistry {
  fields: Map<string, ReportingFieldDefinition>;
  forms: string[];
  variants?: readonly CatalogueVariant[];
  schemaRevision?: string;
  readVariants?: ReadonlyMap<string, ReadonlySet<string>>;
  searchCore?: string;
  limits: ReportingLimits;
}
export type VisibleReportingPaths = (
  principal: ReportingPrincipal,
  forms: string[]
) => Promise<Set<string> | VisibilityByPath>;
type LoadCatalogue = (
  config: RecordTypeReportingConfig,
  roleNames: string[]
) => Promise<Pick<ReportingRegistry, 'fields' | 'forms' | 'variants' | 'schemaRevision' | 'readVariants'>>;

/** Fail closed: metadata paths must exist in every covered caller-effective view form. */
export async function resolveReportingRegistry(
  principal: ReportingPrincipal,
  recordType: string,
  config: ReportingConfig,
  recordTypes: RecordTypeConfig,
  visiblePaths: VisibleReportingPaths,
  loadCatalogue?: LoadCatalogue
): Promise<ReportingRegistry> {
  assertReportingPrincipal(principal);
  if (!config?.enabled) throw new ReportingError('UNAVAILABLE');
  const limitResult = reportingLimitsSchema.safeParse(config.limits);
  if (!limitResult.success) throw new ReportingError('UNAVAILABLE');
  const parsed = configSchema.safeParse(
    Object.hasOwn(recordTypes, recordType) ? recordTypes[recordType]?.reporting : undefined
  );
  if (!parsed.success || !parsed.data.enabled) throw new ReportingError('FORBIDDEN');
  const names = recordRoleNames(principal.brand, principal.roles);
  if (!parsed.data.allowedRoles.some(name => names.includes(name))) throw new ReportingError('FORBIDDEN');
  const searchCore = parsed.data.searchFullTextVisibleToAllReportingRoles === true ? parsed.data.searchCore : undefined;
  if (parsed.data.source === 'catalogue') {
    if (!loadCatalogue) throw new ReportingError('UNAVAILABLE');
    return { ...(await loadCatalogue(parsed.data, names)), searchCore, limits: limitResult.data };
  }
  const forms = parsed.data.forms ?? [];
  const candidates = (parsed.data.fields ?? []).filter(
    field => field.enabled !== false && (!field.allowedRoles || field.allowedRoles.some(name => names.includes(name)))
  );
  const paths =
    forms.length && candidates.some(isMetadataField) ? await visiblePaths(principal, forms) : new Set<string>();
  const fields = new Map<string, ReportingFieldDefinition>();
  for (const field of candidates) {
    const tokens = fieldTokens(field);
    if (!isMetadataField(field)) {
      fields.set(field.id, { ...field, tokens });
      continue;
    }
    const visibility =
      'get' in paths ? paths.get(viewPath(tokens)) : paths.has(field.path) ? 'unconditional' : undefined;
    if (visibility === 'unconditional') fields.set(field.id, { ...field, tokens });
    if (
      visibility === 'record-conditional' &&
      parsed.data.includeConditionalReadFields &&
      field.operations.includes('read')
    )
      fields.set(field.id, { ...field, tokens, operations: ['read'] });
  }
  return {
    fields,
    forms,
    searchCore,
    limits: limitResult.data,
  };
}
export function reportingDate(value: string): Date {
  // Calendar dates or complete timestamps with an explicit timezone; reject normalized invalid dates.
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value))
    throw new ReportingError('INVALID_QUERY');
  const parsed = DateTime.fromISO(value, { zone: 'utc', setZone: true });
  if (!parsed.isValid) throw new ReportingError('INVALID_QUERY');
  return parsed.toJSDate();
}
export function reportingRange(start: string, end: string, limits: ReportingLimits): { start: Date; end: Date } {
  const dates = { start: reportingDate(start), end: reportingDate(end) };
  const days = (dates.end.getTime() - dates.start.getTime()) / 86_400_000;
  if (days <= 0 || days > limits.maxDateRangeDays) throw new ReportingError('INVALID_QUERY');
  return dates;
}
export function requireReportingField(
  registry: ReportingRegistry,
  id: string,
  operation: ReportingFieldDefinition['operations'][number]
): ReportingFieldDefinition {
  const field = registry.fields.get(id);
  if (!field?.operations.includes(operation)) throw new ReportingError('INVALID_QUERY');
  return field;
}
export function validateReportingFilter(registry: ReportingRegistry, filter: ReportingFilter): void {
  const field = requireReportingField(registry, filter.field, 'filter');
  if (filter.operator === 'missing') return;
  if (filter.operator === 'between') {
    if (field.type !== 'date') throw new ReportingError('INVALID_QUERY');
    reportingRange(filter.start, filter.end, registry.limits);
    return;
  }
  const values = filter.operator === 'eq' ? [filter.value] : filter.values;
  for (const value of values) {
    if (field.type === 'date') {
      if (typeof value !== 'string') throw new ReportingError('INVALID_QUERY');
      reportingDate(value);
    } else if (
      typeof value !== (field.type === 'number' ? 'number' : field.type === 'boolean' ? 'boolean' : 'string')
    ) {
      throw new ReportingError('INVALID_QUERY');
    }
  }
}
export function validateReportingQuery(input: unknown, registry: ReportingRegistry): ReportingQuery {
  const parsed = reportingQuerySchema.safeParse(input);
  if (!parsed.success) throw new ReportingError('INVALID_QUERY');
  const query = parsed.data;
  if (query.operation === 'search' && !registry.searchCore) throw new ReportingError('FORBIDDEN');
  if ('filters' in query) {
    if ((query.filters?.length ?? 0) > registry.limits.maxFilters) throw new ReportingError('LIMIT_EXCEEDED');
    query.filters?.forEach(filter => validateReportingFilter(registry, filter));
  }
  if (
    'pagination' in query &&
    query.pagination &&
    ((query.pagination.limit ?? 0) > registry.limits.maxPageSize || query.pagination.offset > registry.limits.maxOffset)
  )
    throw new ReportingError('LIMIT_EXCEEDED');
  if (
    (query.operation === 'group' || query.operation === 'time_series') &&
    (query.pagination?.limit ?? 0) > registry.limits.maxGroups
  )
    throw new ReportingError('LIMIT_EXCEEDED');
  if (query.operation === 'group') {
    if (
      query.groupBy.length > registry.limits.maxGroupDimensions ||
      new Set(query.groupBy).size !== query.groupBy.length
    )
      throw new ReportingError('INVALID_QUERY');
    const dimensions = query.groupBy.map(id => requireReportingField(registry, id, 'group'));
    if (dimensions.filter(field => field.array).length > 1) throw new ReportingError('INVALID_QUERY');
    const metricIds = (query.metrics ?? [{ operation: 'count' }]).map(metric => {
      if (metric.operation === 'count') return 'count';
      requireReportingField(registry, metric.field, metric.operation);
      if (metric.id === 'count' || query.groupBy.includes(metric.id)) throw new ReportingError('INVALID_QUERY');
      return metric.id;
    });
    if (
      new Set(metricIds).size !== metricIds.length ||
      metricIds.some(id => query.groupBy.includes(id)) ||
      (query.sort && ![...query.groupBy, ...metricIds].includes(query.sort.by))
    )
      throw new ReportingError('INVALID_QUERY');
  }
  if (query.operation === 'time_series') {
    requireReportingField(registry, query.dateHistogram.field, 'histogram');
    reportingRange(query.dateHistogram.start, query.dateHistogram.end, registry.limits);
  }
  if (
    query.operation === 'search' &&
    (query.pagination?.limit ?? Math.min(20, registry.limits.maxSearchResults, registry.limits.maxPageSize)) >
      registry.limits.maxSearchResults
  )
    throw new ReportingError('LIMIT_EXCEEDED');
  return query;
}
export function reportingFieldsUsed(query: ReportingQuery): string[] {
  const fields = 'filters' in query ? (query.filters ?? []).map(filter => filter.field) : [];
  if (query.operation === 'group')
    fields.push(
      ...query.groupBy,
      ...(query.metrics ?? []).flatMap(metric => ('field' in metric ? [metric.field] : []))
    );
  if (query.operation === 'time_series') fields.push(query.dateHistogram.field);
  return [...new Set(fields)];
}
