import {
  postgresqlAffectedRows,
  postgresqlRows,
  type PostgresqlPrismaClient,
} from '@researchdatabox/redbox-prisma-postgres';
import { PostgresqlPredicates } from '../persistence/prisma/postgresqlPredicates.js';
import { postgresqlRecordSectionExpression } from '../persistence/storage/postgresqlRecordSections.js';
import { gridError } from './catalogue.js';
import type { CollectionPlan } from './collection.js';
import { GRID_LIMITS, type GridKey, type GridScalar, type GridStorageRequest } from './grid-types.js';
import { brandWhitespace, storagePage, storagePlan } from './storage-plan.js';

type Filter = CollectionPlan['filters'][number];
// The date function validates the calendar and treats zone-less strings as UTC.
// Apply explicit offsets separately because PostgreSQL caps time zones at 15:59.
function normalized(type: GridScalar): string {
  switch (type) {
    case 'STRING':
      return `CASE WHEN jsonb_typeof(raw) = 'string' THEN raw #>> '{}' END COLLATE "C"`;
    case 'BOOLEAN':
      return "CASE WHEN jsonb_typeof(raw) = 'boolean' THEN raw::boolean END";
    case 'INTEGER':
      return `CASE WHEN jsonb_typeof(raw) = 'number' THEN
        CASE WHEN abs(raw::numeric) <= 9007199254740991 AND trunc(raw::numeric) = raw::numeric THEN raw::float8 END END`;
    case 'NUMBER':
      return `CASE WHEN jsonb_typeof(raw) = 'number' THEN
        CASE WHEN raw::numeric = 0 OR abs(raw::numeric) BETWEEN 4.9e-324 AND 1.7976931348623157e308 THEN raw::float8 END END`;
    case 'DATETIME':
      return `(SELECT CASE WHEN ms BETWEEN -62135596800000 AND 253402300799999 THEN ms::float8 END
        FROM (SELECT CASE WHEN stamp ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])(T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,3})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])?)?$'
          THEN extract(epoch FROM redbox.record_date_instant(regexp_replace(stamp, '[+-]..:..$', ''))) * 1000
            - CASE WHEN stamp ~ '[+-]..:..$' THEN
              (CASE WHEN left(right(stamp, 6), 1) = '-' THEN -1 ELSE 1 END) *
              (left(right(stamp, 5), 2)::int * 60 + right(stamp, 2)::int) * 60000 ELSE 0 END
          END AS ms FROM (SELECT raw #>> '{}' AS stamp WHERE jsonb_typeof(raw) = 'string') s OFFSET 0) dates)`;
    default:
      return gridError('UNKNOWN_FIELD', 'Field is unavailable.');
  }
}

function parameter(sql: PostgresqlPredicates, value: GridKey) {
  const cast = typeof value === 'string' ? 'text COLLATE "C"' : typeof value === 'boolean' ? 'boolean' : 'float8';
  return sql.bind(value) + '::' + cast;
}

const fold = (text: string) => `translate(${text}, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')`;

function predicate(sql: PostgresqlPredicates, { operation, values }: Filter, ref: string): string {
  // PostgreSQL cannot store NUL in jsonb/text. A literal containing it cannot match.
  const params = values.filter(v => typeof v !== 'string' || !v.includes('\0')).map(v => parameter(sql, v));
  if (!params.length) return 'FALSE';
  const [value, to] = params;
  switch (operation) {
    case 'in':
      return `${ref} IN (${params.join(', ')})`;
    case 'contains':
      return `strpos(${ref}, ${value}) > 0`;
    case 'iprefix':
      return `starts_with(${fold(ref)}, ${fold(value)})`;
    case 'between':
      return `${ref} BETWEEN ${value} AND ${to}`;
    case 'eq':
      return `${ref} = ${value}`;
    case 'lt':
      return `${ref} < ${value}`;
    case 'gt':
      return `${ref} > ${value}`;
    default:
      return gridError('UNSUPPORTED_FILTER', 'Unsupported operator.');
  }
}

function storedValue(sql: PostgresqlPredicates, tokens: string[]): string {
  const [root, ...path] = tokens;
  const sources = new Map([
    ['metadata', 'r.metadata'],
    ['metaMetadata', 'd.meta'],
    ['workflow', 'd.workflow'],
    ['lastSaveDate', 'to_jsonb(r."lastSaveDate")'],
  ]);
  const source = sources.get(root) ?? gridError('UNKNOWN_FIELD', 'Field is unavailable.');
  // The text overload of -> never indexes or flattens arrays, even for numeric keys.
  return path.reduce((value, key) => `(${value} -> ${sql.bind(key)}::text)`, source);
}

function compile(request: GridStorageRequest) {
  const { snapshot, plan, usesMetadata, grants } = storagePlan(request);
  const sql = new PostgresqlPredicates();
  const joins = [
    `CROSS JOIN LATERAL (SELECT
    ${postgresqlRecordSectionExpression('authorization')} AS acl,
    ${postgresqlRecordSectionExpression('metaMetadata')} AS meta,
    ${postgresqlRecordSectionExpression('workflow')} AS workflow OFFSET 0) d`,
  ];
  const allowed = (field: string, values: GridKey[]) => {
    const grant = `d.acl -> '${field}'`;
    return `EXISTS (SELECT FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${grant}) = 'array'
      THEN ${grant} ELSE jsonb_build_array(${grant}) END) x
      WHERE x.value IN (SELECT jsonb_array_elements(${sql.json(values)})))`;
  };
  const acl = [allowed('edit', [grants.username]), allowed('view', [grants.username])];
  if (grants.roleValues.length)
    acl.push(allowed('editRoles', grants.roleValues), allowed('viewRoles', grants.roleValues));
  const variants = snapshot.catalogue.variants.map(variant => {
    const stage = `d.workflow -> 'stage' = ${sql.json(variant.workflowStage)}`;
    return usesMetadata ? `(${stage} AND d.meta -> 'form' = ${sql.json(variant.form)})` : stage;
  });
  const where = [
    `d.meta -> 'type' = ${sql.json(request.query.recordType)}`,
    "jsonb_typeof(d.meta -> 'brandId') IN ('string','number','boolean')",
    `btrim(d.meta ->> 'brandId', ${sql.bind(brandWhitespace)}) COLLATE "C" = ${sql.bind(String(request.caller.brand.id).trim())}`,
    '(' + variants.join(' OR ') + ')',
    '(' + acl.join(' OR ') + ')',
  ];
  const fields = [...new Set([...plan.sort, ...plan.filters].map(item => item.field))];
  const refs = new Map<string, string>();
  for (const [index, field] of fields.entries()) {
    const binding = snapshot.bindings.get(field) ?? gridError('UNKNOWN_FIELD', 'Field is unavailable.');
    const filters = plan.filters.filter(filter => filter.field === field);
    const ref = field === 'record:oid' ? 'r."redboxOid" COLLATE "C"' : `f${index}.v`;
    refs.set(field, ref);
    if (field !== 'record:oid') {
      const input =
        field === 'record:createdOn'
          ? `COALESCE(NULLIF(d.meta -> 'createdOn', 'null'::jsonb), to_jsonb(r."dateCreated"))`
          : storedValue(sql, binding.tokens);
      const value = normalized(binding.type);
      if (binding.cardinality === 'LIST') {
        // Reduce the entire list once. Each condition has its own witness;
        // BETWEEN still checks both bounds against the same element.
        const desc = plan.sort.find(item => item.field === field)?.direction === -1;
        const aggregate = binding.type === 'BOOLEAN' ? (desc ? 'bool_or' : 'bool_and') : desc ? 'max' : 'min';
        const projections = [`${aggregate}(v) AS v`];
        for (const [i, filter] of filters.entries()) {
          if (filter.operation === 'exists') continue;
          projections.push(`bool_or(${predicate(sql, filter, 'v')}) AS p${i}`);
          where.push(`f${index}.p${i}`);
        }
        joins.push(`CROSS JOIN LATERAL (SELECT ${projections.join(', ')} FROM
          (SELECT ${value} AS v FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(${input}) = 'array' THEN ${input} ELSE '[]'::jsonb END) AS items(raw) OFFSET 0) elements
          ) f${index}`);
      } else {
        joins.push(
          `CROSS JOIN LATERAL (SELECT ${value} AS v FROM (SELECT ${input} AS raw OFFSET 0) item OFFSET 0) f${index}`
        );
      }
    }
    for (const filter of filters) {
      if (filter.operation === 'exists') where.push(`${ref} IS ${filter.values[0] ? 'NOT ' : ''}NULL`);
      else if (binding.cardinality !== 'LIST') where.push(predicate(sql, filter, ref));
    }
  }
  // Mongo's null sorts below every valid scalar in both directions.
  const keys = plan.sort.map(item => refs.get(item.field)!);
  const order = plan.sort.map((item, i) => keys[i] + (item.direction === 1 ? ' ASC NULLS FIRST' : ' DESC NULLS LAST'));
  if (request.after) {
    const equal: string[] = [];
    const later = request.after.keys.map((key, i) => {
      const ref = keys[i];
      const asc = plan.sort[i].direction === 1;
      const value = key === null ? null : parameter(sql, key);
      let next: string;
      if (value === null) next = asc ? ref + ' IS NOT NULL' : 'FALSE';
      else if (asc) next = `${ref} > ${value}`;
      else if (plan.sort[i].field === 'record:oid') next = `${ref} < ${value}`;
      else next = `(${ref} < ${value} OR ${ref} IS NULL)`;
      const term = [...equal, next].join(' AND ');
      equal.push(value === null ? ref + ' IS NULL' : `${ref} = ${value}`);
      return '(' + term + ')';
    });
    where.push('(' + later.join(' OR ') + ')');
  }
  const overflow = plan.sort.map(({ field }, i) =>
    snapshot.bindings.get(field)!.type === 'STRING'
      ? `octet_length(${keys[i]}) > ${GRID_LIMITS.cursorBytes / 2}`
      : 'FALSE'
  );
  const bounded = keys.map((key, i) => `CASE WHEN ${overflow[i]} THEN NULL ELSE ${key} END`);
  const text = `SELECT left(r."redboxOid", 257) AS oid, (${overflow.join(' OR ')}) AS overflow,
    jsonb_build_array(${bounded.join(', ')}) AS keys
    FROM redbox.record r ${joins.join('\n')}
    WHERE ${where.join(' AND ')}
    ORDER BY ${order.join(', ')} LIMIT ${GRID_LIMITS.batchSize}`;
  return { text, values: sql.values };
}

export async function executePostgresqlCollection(client: PostgresqlPrismaClient, request: GridStorageRequest) {
  const { text, values } = compile(request);
  const remaining = () => {
    const ms = Math.min(GRID_LIMITS.storageTimeoutMs, Math.floor(request.deadline - Date.now()));
    if (!Number.isFinite(ms) || ms <= 0) gridError('QUERY_TIMEOUT', 'Collection query timed out.');
    return ms;
  };
  return client
    .transaction(async tx => {
      await postgresqlAffectedRows(tx, 'SET TRANSACTION READ ONLY');
      await postgresqlRows(tx, "SELECT set_config('statement_timeout', $1, true)", [String(remaining())]);
      remaining();
      return storagePage(await postgresqlRows(tx, text, values));
    })
    .catch((error: unknown) => {
      const seen = new Set<object>();
      let cause = error;
      while (cause && typeof cause === 'object' && !seen.has(cause)) {
        seen.add(cause);
        if (Reflect.get(cause, 'code') === '57014' || Reflect.get(cause, 'sqlState') === '57014')
          gridError('QUERY_TIMEOUT', 'Collection query timed out.');
        cause = Reflect.get(cause, 'cause');
      }
      throw error;
    });
}
