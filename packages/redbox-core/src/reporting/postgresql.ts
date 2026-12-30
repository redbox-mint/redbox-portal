import {
  postgresqlAffectedRows,
  postgresqlRows,
  type PostgresqlPrismaClient,
} from '@researchdatabox/redbox-prisma-postgres';
import { PostgresqlPredicates } from '../persistence/prisma/postgresqlPredicates.js';
import { postgresqlRecordSectionExpression } from '../persistence/storage/postgresqlRecordSections.js';
import { assertReportingPrincipal, recordRoleNames } from './authorization.js';
import { fieldTokens, isMetadataField } from './field-path.js';
import type { ReportingStorageQuery, ReportingFilter } from './query.js';
import {
  reportingDate,
  reportingFieldsUsed,
  reportingRange,
  validateReportingQuery,
  type ReportingRegistry,
} from './registry.js';
import {
  ReportingError,
  type ReportingFieldDefinition,
  type ReportingGroup,
  type ReportingPrincipal,
  type ReportingProvider,
} from './types.js';

/** Exact object keys only. The text overload of -> never traverses an array. */
function stored(sql: PostgresqlPredicates, field: ReportingFieldDefinition): string {
  if (field.catalogueId === 'record:createdOn')
    return `COALESCE(NULLIF(d.meta -> 'createdOn', 'null'::jsonb), to_jsonb(r."dateCreated"))`;
  const [root, ...keys] = fieldTokens(field);
  const source = new Map([
    ['metadata', 'r.metadata'],
    ['metaMetadata', 'd.meta'],
    ['workflow', 'd.workflow'],
    ['lastSaveDate', 'to_jsonb(r."lastSaveDate")'],
  ]).get(root);
  if (!source) throw new ReportingError('INVALID_QUERY');
  return keys.reduce((value, key) => `(${value} -> ${sql.bind(key)}::text)`, source);
}

function normalized(field: ReportingFieldDefinition): string {
  if (field.array) {
    return `ARRAY(SELECT DISTINCT (item #>> '{}') COLLATE "C"
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(raw) = 'array' THEN raw ELSE jsonb_build_array(raw) END) item
      WHERE jsonb_typeof(item) = 'string')`;
  }
  switch (field.type) {
    case 'date':
      return "redbox.record_date_instant(raw #>> '{}')";
    case 'number':
      return `CASE WHEN jsonb_typeof(raw) = 'number' THEN
        CASE WHEN abs(raw::numeric) <= 1.7976931348623157e308 THEN raw::numeric END END`;
    case 'boolean':
      return "CASE WHEN jsonb_typeof(raw) = 'boolean' THEN raw::boolean END";
    default:
      return `CASE WHEN jsonb_typeof(raw) = 'string' THEN raw #>> '{}' END COLLATE "C"`;
  }
}

function compile(principal: ReportingPrincipal, query: ReportingStorageQuery, registry: ReportingRegistry) {
  const sql = new PostgresqlPredicates();
  const joins = [
    `CROSS JOIN LATERAL (SELECT
    ${postgresqlRecordSectionExpression('authorization')} AS acl,
    ${postgresqlRecordSectionExpression('metaMetadata')} AS meta,
    ${postgresqlRecordSectionExpression('workflow')} AS workflow OFFSET 0) d`,
  ];
  const grant = (key: string, values: string[]) => {
    const value = `d.acl -> '${key}'`;
    return `EXISTS (SELECT FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${value}) = 'array'
      THEN ${value} ELSE jsonb_build_array(${value}) END) a
      WHERE a.value IN (SELECT jsonb_array_elements(${sql.json(values)})))`;
  };
  const user = [principal.user.username];
  const roles = recordRoleNames(principal.brand, principal.roles);
  const grants = [grant('edit', user), grant('view', user)];
  if (roles.length) grants.push(grant('editRoles', roles), grant('viewRoles', roles));
  const where = [
    `d.meta -> 'brandId' = ${sql.json(principal.brand.id)}`,
    `d.meta -> 'type' = ${sql.json(query.recordType)}`,
    '(' + grants.join(' OR ') + ')',
  ];
  const fields = reportingFieldsUsed(query).map(id => registry.fields.get(id)!);
  if (fields.some(isMetadataField)) {
    const coverage = registry.variants
      ? registry.variants.map(
          ({ workflowStage, form }) =>
            `(d.workflow -> 'stage' = ${sql.json(workflowStage)} AND d.meta -> 'form' = ${sql.json(form)})`
        )
      : registry.forms.map(form => `d.meta -> 'form' = ${sql.json(form)}`);
    where.push(coverage.length ? '(' + coverage.join(' OR ') + ')' : 'FALSE');
  }
  // Reuse the same normalized value for filters, drilldowns and grouping.
  const refs = new Map<string, string>();
  for (const [i, field] of fields.entries()) {
    joins.push(`CROSS JOIN LATERAL (SELECT ${normalized(field)} AS v
      FROM (SELECT ${stored(sql, field)} AS raw OFFSET 0) item OFFSET 0) f${i}`);
    refs.set(field.id, `f${i}.v`);
  }
  const range = (id: string, start: string, end: string) => {
    const dates = reportingRange(start, end, registry.limits);
    const ref = refs.get(id);
    return `(${ref} >= ${sql.bind(dates.start)} AND ${ref} < ${sql.bind(dates.end)})`;
  };
  const predicate = (filter: ReportingFilter) => {
    const field = registry.fields.get(filter.field)!;
    const ref = refs.get(filter.field)!;
    if (filter.operator === 'missing') {
      if (field.array) return `cardinality(${ref}) ${filter.value ? '=' : '>'} 0`;
      return `${ref} IS ${filter.value ? '' : 'NOT '}NULL`;
    }
    if (filter.operator === 'between') return range(field.id, filter.start, filter.end);
    const values = filter.operator === 'eq' ? [filter.value] : filter.values;
    // PostgreSQL text cannot contain NUL, so such a literal has no matches.
    const parameters = values
      .filter(v => typeof v !== 'string' || !v.includes('\0'))
      .map(v =>
        field.type === 'date'
          ? sql.bind(reportingDate(String(v)))
          : sql.bind(v) + (typeof v === 'number' ? '::numeric' : typeof v === 'boolean' ? '::boolean' : '::text')
      );
    if (!parameters.length) return 'FALSE';
    return field.array ? `${ref} && ARRAY[${parameters.join(', ')}]` : `${ref} IN (${parameters.join(', ')})`;
  };
  where.push(...(query.filters ?? []).map(predicate));
  const from = () => `FROM redbox.record r ${joins.join('\n')} WHERE ${where.join(' AND ')}`;
  if (query.operation === 'count') return { text: `SELECT count(*) AS total ${from()}`, values: sql.values };

  const dimensions = new Map<string, string>();
  const metrics = new Map<string, string>();
  const select: string[] = [];
  if (query.operation === 'records') {
    select.push('r."redboxOid" COLLATE "C" AS oid');
  } else if (query.operation === 'time_series') {
    const { field, interval, start, end } = query.dateHistogram;
    where.push(range(field, start, end));
    const format = { year: 'YYYY', month: 'YYYY-MM', day: 'YYYY-MM-DD' }[interval];
    select.push(`to_char(${refs.get(field)} AT TIME ZONE 'UTC', '${format}') AS d0`, 'count(*) AS m0');
    dimensions.set('bucket', 'd0');
    metrics.set('count', 'm0');
  } else {
    query.groupBy.forEach((id, i) => {
      const alias = 'd' + i;
      const ref = refs.get(id)!;
      if (registry.fields.get(id)!.array) {
        joins.push(`LEFT JOIN LATERAL unnest(${ref}) AS category(value) ON TRUE`);
        select.push(`category.value COLLATE "C" AS ${alias}`);
      } else select.push(`${ref} AS ${alias}`);
      dimensions.set(id, alias);
    });
    (query.metrics ?? [{ operation: 'count' }]).forEach((metric, i) => {
      const alias = 'm' + i;
      if (metric.operation === 'count') {
        select.push(`count(*) AS ${alias}`);
        metrics.set('count', alias);
      } else {
        const ref = refs.get(metric.field)!;
        const aggregate = metric.operation === 'sum' ? `COALESCE(sum(${ref}),0)` : `avg(${ref})`;
        select.push(`${aggregate} AS ${alias}`);
        metrics.set(metric.id, alias);
      }
    });
  }
  const keys = [...dimensions.values()];
  const group = keys.length ? 'GROUP BY ' + keys.join(', ') : '';
  const order = new Map<string, string>();
  if (query.operation === 'group' && query.sort) {
    const key = dimensions.get(query.sort.by) ?? metrics.get(query.sort.by)!;
    order.set(key, query.sort.direction === 'asc' ? 'ASC NULLS FIRST' : 'DESC NULLS LAST');
  }
  for (const key of keys.length ? keys : ['oid']) if (!order.has(key)) order.set(key, 'ASC NULLS FIRST');
  const sort = [...order].map(([key, direction]) => key + ' ' + direction).join(', ');
  const object = (entries: Map<string, string>) =>
    'jsonb_build_object(' + [...entries].map(([id, key]) => sql.bind(id) + '::text, ' + key).join(', ') + ')';
  const item =
    query.operation === 'records'
      ? 'to_jsonb(oid)'
      : `jsonb_build_object('dimensions', ${object(dimensions)}, 'metrics', ${object(metrics)})`;
  const limit =
    query.pagination?.limit ??
    Math.min(20, registry.limits.maxPageSize, query.operation === 'records' ? 100 : registry.limits.maxGroups);
  const offset = query.pagination?.offset ?? 0;
  // Total and page use one snapshot, including empty and past-the-end pages.
  const text = `WITH results AS (SELECT ${select.join(', ')} ${from()} ${group})
    SELECT (SELECT count(*) FROM results) AS total,
      ARRAY(SELECT ${item} FROM results ORDER BY ${sort} LIMIT ${sql.bind(limit)} OFFSET ${sql.bind(offset)}) AS items`;
  return { text, values: sql.values };
}

export async function executePostgresqlReporting(
  client: PostgresqlPrismaClient,
  principal: ReportingPrincipal,
  input: ReportingStorageQuery,
  registry: ReportingRegistry
): ReturnType<ReportingProvider['executeReporting']> {
  assertReportingPrincipal(principal);
  const query = validateReportingQuery(input, registry);
  if (query.operation === 'search' || query.operation === 'get_record') throw new ReportingError('INVALID_QUERY');
  const { text, values } = compile(principal, query, registry);
  const [row] = await client.transaction(async tx => {
    await postgresqlAffectedRows(tx, 'SET TRANSACTION READ ONLY');
    await postgresqlRows(tx, "SELECT set_config('statement_timeout', $1, true)", [
      String(registry.limits.aggregationTimeoutMs),
    ]);
    return postgresqlRows<{ total: number; items: string[] | ReportingGroup[] }>(tx, text, values);
  });
  if (query.operation === 'count') return { count: row.total };
  const offset = query.pagination?.offset ?? 0;
  const page = {
    total: row.total,
    offset,
    returned: row.items.length,
    truncated: row.total > offset + row.items.length,
  };
  const result =
    query.operation === 'records'
      ? { ...page, items: row.items as string[] }
      : { ...page, items: row.items as ReportingGroup[] };
  if (Buffer.byteLength(JSON.stringify(result)) > registry.limits.maxOutputBytes)
    throw new ReportingError('LIMIT_EXCEEDED');
  return result;
}
